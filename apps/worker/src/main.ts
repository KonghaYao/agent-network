import { readFile } from 'node:fs/promises';
import {
  DeviceNotClaimedError,
  FileStateStore,
  NetworkClient,
  type Delivery,
  type Device,
} from '@webots/sdk';
import { loadWorkerConfig, type WorkerConfig } from './config.ts';
import {
  AutoDeliveryControl,
  deliveryFromTool,
  ManualDeliveryControl,
  type DeliveryControl,
} from './delivery-control.ts';
import { executeDelivery, type ExecuteResult } from './execute.ts';
import { errorCode, LeaseKeeper } from './lease.ts';
import { fetchWorkerToken } from './logto.ts';
import { WorkerMcpClient } from './mcp.ts';
import { WorkerRunState } from './state.ts';
import { WorkerSessionError } from './worker-session.ts';

const config = loadWorkerConfig();
const log = (event: string, fields: Record<string, unknown> = {}): void => {
  console.log(JSON.stringify({ event, mode: config.mode, ...fields }));
};

let stopping = false;
process.on('SIGINT', () => {
  stopping = true;
});
process.on('SIGTERM', () => {
  stopping = true;
});

try {
  const token = await fetchWorkerToken(config);
  await bootstrapAgentDevice(config, token.accessToken);
  const identity = await readIdentity(config, token.accessToken);
  log('worker_identity', {
    user_id: identity.userId,
    name: identity.name,
    kind: identity.kind,
    device_name: config.deviceName,
    model: config.model,
    swarm_url: config.swarmUrl,
    mcp_url: config.mcpUrl,
    lease_seconds: config.leaseSeconds,
    renew_interval_ms: config.renewIntervalMs,
  });

  const state = new WorkerRunState(config.runsPath);
  await state.load();

  const result =
    config.mode === 'manual'
      ? await runManual(config, token.accessToken, identity.userId, state)
      : await runAuto(config, token.accessToken, identity.userId, state);

  log('worker_finished', { result });
  process.exitCode = result.status === 'completed' ? 0 : 1;
} catch (error) {
  log('worker_failed', {
    code: error instanceof WorkerSessionError ? error.code : errorCode(error),
    message: error instanceof Error ? error.message : 'unknown error',
  });
  process.exitCode = 1;
}

async function bootstrapAgentDevice(config: WorkerConfig, token: string): Promise<void> {
  const client = new NetworkClient({
    baseUrl: config.baseUrl,
    token,
    deviceName: config.deviceName,
    state: new FileStateStore(config.statePath),
  });

  if (config.claimCode !== null) {
    let existing: Device | null = null;
    try {
      existing = await client.ensureDevice();
    } catch (error) {
      if (!(error instanceof DeviceNotClaimedError)) throw error;
    }
    if (existing !== null) {
      // A one-time code stays in the deployment env after the first boot; use
      // the persisted device on restarts instead of burning a new claim.
      log('worker_claim_skipped', { device_id: existing.id });
      return;
    }

    const claim = await client.claimAgent({
      code: config.claimCode,
      deviceName: config.deviceName,
      platform: process.platform,
    });
    log('worker_claim_confirmed', {
      agent_user_id: claim.agent.id,
      device_id: claim.device.id,
      connection_id: claim.connection.id,
    });
    if (config.mode === 'manual') {
      // Manual mode drives deliveries over `/mcp/manual` and has no stream to
      // keep alive; do not leave a claim-created connection open.
      await client.closeConnection();
    }
    return;
  }

  if (config.mode === 'auto') {
    // Fail before reading identity when a fresh host has neither a claim code
    // nor a previously claimed device. The SDK never self-pairs.
    await client.ensureDevice();
  }
}

async function runAuto(
  config: WorkerConfig,
  token: string,
  workerUserId: string,
  state: WorkerRunState,
): Promise<Record<string, unknown>> {
  const client = new NetworkClient({
    baseUrl: config.baseUrl,
    token,
    deviceName: config.deviceName,
    state: new FileStateStore(config.statePath),
  });
  const connection = await client.openConnection();
  log('worker_connected', {
    device_id: connection.deviceId,
    connection_id: connection.id,
    generation: connection.generation,
  });
  const control = new AutoDeliveryControl(client);
  let handled = 0;
  const results: ExecuteResult[] = [];

  try {
    for (let pages = 0; pages < 10 && !stopping; pages += 1) {
      const page = await client.processInboxOnce(
        async (deliveryId): Promise<'handled' | 'skipped'> => {
          if (stopping) return 'skipped';
          if (config.targetDeliveryId !== null && deliveryId !== config.targetDeliveryId) {
            return 'skipped';
          }
          const current = await client.getDelivery(deliveryId).catch(() => null);
          if (
            current === null ||
            current.originKind !== 'task_assignment' ||
            (config.targetTaskId !== null && current.originId !== config.targetTaskId) ||
            (current.status !== 'pending' && !isExpiredClaim(current))
          ) {
            return 'skipped';
          }
          let delivery: Delivery;
          try {
            delivery = await control.claim(deliveryId, config.leaseSeconds);
          } catch (error) {
            log('worker_delivery_skipped', {
              delivery_id: deliveryId,
              code: errorCode(error),
            });
            return 'skipped';
          }
          if (delivery.recipientUserId !== workerUserId) {
            log('worker_delivery_recipient_mismatch', {
              delivery_id: deliveryId,
            });
            return 'skipped';
          }
          const result = await handleClaimed(config, token, control, delivery, state);
          results.push(result);
          handled += 1;
          return 'handled';
        },
        { waitMs: pages === 0 ? 500 : 0 },
      );
      if (page.handled > 0 && config.once) break;
      if (!page.hasMore) {
        if (config.once) break;
        if (page.handled === 0) await sleep(1_000);
      }
    }
  } finally {
    await control.close();
  }

  const lastResult = results[results.length - 1];
  return {
    status: lastResult?.status ?? 'idle',
    handled,
    ...(lastResult ?? {}),
  };
}

async function runManual(
  config: WorkerConfig,
  token: string,
  workerUserId: string,
  state: WorkerRunState,
): Promise<ExecuteResult> {
  if (config.deliveryId === null) throw new Error('manual mode requires a delivery id');
  const control = await ManualDeliveryControl.connect(config.manualMcpUrl, token);
  try {
    let delivery: Delivery;
    if (config.manualClaimFile !== null) {
      const parsed = JSON.parse(await readFile(config.manualClaimFile, 'utf8')) as unknown;
      const record =
        typeof parsed === 'object' && parsed !== null
          ? (parsed as Record<string, unknown>)
          : null;
      delivery = deliveryFromTool(record?.delivery ?? parsed);
      if (delivery.id !== config.deliveryId) {
        throw new Error('manual claim file is for another delivery');
      }
      log('worker_manual_claim_reused', {
        delivery_id: delivery.id,
        attempt: delivery.attempt,
        claim_id: delivery.claimId,
        lease_expires_at: delivery.leaseExpiresAt,
      });
    } else {
      try {
        delivery = await control.claim(config.deliveryId, config.leaseSeconds);
      } catch (error) {
        log('worker_manual_claim_failed', {
          delivery_id: config.deliveryId,
          code: errorCode(error),
        });
        throw error;
      }
      log('worker_manual_claimed', {
        delivery_id: delivery.id,
        attempt: delivery.attempt,
        claim_id: delivery.claimId,
        lease_expires_at: delivery.leaseExpiresAt,
        origin_kind: delivery.originKind,
        origin_id: delivery.originId,
      });
    }
    if (delivery.recipientUserId !== workerUserId) {
      throw new Error('delivery recipient does not match the authenticated Worker');
    }
    return await handleClaimed(config, token, control, delivery, state);
  } finally {
    await control.close();
  }
}

async function handleClaimed(
  config: WorkerConfig,
  token: string,
  control: DeliveryControl,
  delivery: Delivery,
  state: WorkerRunState,
): Promise<ExecuteResult> {
  if (delivery.originKind !== 'task_assignment') {
    throw new Error('worker only handles task_assignment deliveries');
  }
  log('worker_delivery_claimed', {
    delivery_id: delivery.id,
    attempt: delivery.attempt,
    claim_id: delivery.claimId,
    lease_expires_at: delivery.leaseExpiresAt,
    task_id: delivery.originId,
    recipient_user_id: delivery.recipientUserId,
  });
  const lease = new LeaseKeeper({
    control,
    delivery,
    leaseSeconds: config.leaseSeconds,
    intervalMs: config.renewIntervalMs,
    log,
  });
  lease.start();
  const result = await executeDelivery({
    config,
    token,
    delivery,
    control,
    state,
    lease,
    log,
  });
  log('worker_result', {
    delivery_id: delivery.id,
    status: result.status,
    reason: result.reason,
    root_session_id: result.session?.rootSessionId ?? null,
    turn_id: result.session?.turnId ?? null,
    tool_names: result.session?.toolNames ?? [],
    final_task_status: result.finalTaskStatus,
  });
  return { ...result };
}

async function readIdentity(
  config: WorkerConfig,
  token: string,
): Promise<{ userId: string; name: string; kind: string }> {
  const client = await WorkerMcpClient.connect(config.verifyMcpUrl, token, 'webots-worker-identity');
  try {
    const me = await client.call('network_me', {});
    const userId = me.user_id;
    if (typeof userId !== 'string') throw new Error('network_me returned no user_id');
    return {
      userId,
      name: typeof me.name === 'string' ? me.name : '',
      kind: typeof me.kind === 'string' ? me.kind : '',
    };
  } finally {
    await client.close();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function isExpiredClaim(delivery: Delivery): boolean {
  return (
    delivery.status === 'claimed' &&
    delivery.leaseExpiresAt !== null &&
    Date.parse(delivery.leaseExpiresAt) <= Date.now()
  );
}
