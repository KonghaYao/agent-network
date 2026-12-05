import {
  createSwarmClient,
  SwarmError,
  type SwarmClient,
  type SwarmItem,
  type SwarmSessionStatus,
  type SwarmTurn,
} from '@webots/peri-swarm';
import type { Delivery } from '@webots/sdk';
import type { WorkerConfig } from './config.ts';
import { buildWorkerInput, WORKER_INSTRUCTIONS, WORKER_TOOL_NAMES } from './prompt.ts';
import type { WorkerRunState } from './state.ts';

export interface LeaseState {
  readonly lost: boolean;
  readonly reason: string | null;
}

export class WorkerSessionError extends Error {
  readonly code: string;
  readonly detail: string | null;

  constructor(code: string, detail: string | null = null) {
    super(detail === null ? code : `${code}: ${detail}`);
    this.name = 'WorkerSessionError';
    this.code = code;
    this.detail = detail;
  }
}

export interface WorkerSessionResult {
  readonly logicalId: string;
  readonly rootSessionId: string;
  readonly inputId: string;
  readonly turnId: string;
  readonly itemCount: number;
  readonly toolNames: readonly string[];
}

export interface WorkerSessionOptions {
  readonly config: WorkerConfig;
  readonly token: string;
  readonly delivery: Delivery;
  readonly workerUserId: string;
  readonly state: WorkerRunState;
  readonly lease: LeaseState;
  readonly log: (event: string, fields?: Record<string, unknown>) => void;
}

/**
 * Creates or reopens `worker-<userId>-<deliveryId>` and waits for its single
 * turn. A restart reuses the session, turn and deterministic input instead of
 * executing the delivery twice.
 */
export async function runWorkerSession(
  options: WorkerSessionOptions,
): Promise<WorkerSessionResult> {
  const { config, delivery, workerUserId, state, lease } = options;
  const logicalId = `worker-${workerUserId}-${delivery.id}-a${delivery.attempt}`;
  const taskId = delivery.originId;
  const filePath = `Deliverables/${taskId}-${workerUserId}.md`;
  const swarm = createSwarmClient({
    baseUrl: config.swarmUrl,
    apiKey: config.swarmApiKey,
  });

  const session = await ensureSession(swarm, options, logicalId, taskId, filePath);
  if (session.rootSessionId === null) {
    throw new WorkerSessionError('worker_session_missing_root');
  }
  const rootSessionId = session.rootSessionId;
  const turns = await swarm.listTurns(logicalId, 20);
  let inputId: string;

  const saved = state.get(delivery.id);
  const reusable = turns.length > 0 ? findTurn(turns, saved?.inputId ?? null) : null;
  if (turns.length > 0 && reusable === null) {
    throw new WorkerSessionError('worker_turn_missing');
  }
  if (reusable !== null && !isTerminalFailure(reusable.status)) {
    inputId = turnInputId(reusable) ?? saved?.inputId ?? 'unknown';
    options.log('worker_session_reused', {
      delivery_id: delivery.id,
      logical_id: logicalId,
      turn_id: reusable.id,
      turn_status: reusable.status,
      input_id: inputId,
    });
  } else {
    if (reusable !== null) {
      // A failed/cancelled turn must not be reported again as if it were the
      // current attempt. Append a new input with an attempt-scoped key so a
      // model/provider failure can recover without creating a second delivery.
      options.log('worker_turn_retry', {
        delivery_id: delivery.id,
        logical_id: logicalId,
        turn_id: reusable.id,
        turn_status: reusable.status,
        attempt: delivery.attempt,
      });
    }
    const text = buildWorkerInput({
      deliveryId: delivery.id,
      taskId,
      workerUserId,
      filePath,
    });
    const receipt = await swarm.appendInput(
      logicalId,
      text,
      `worker-${delivery.id}:input:${delivery.attempt}`,
    );
    if (!receipt.accepted) {
      throw new WorkerSessionError('worker_input_rejected', receipt.disposition);
    }
    inputId = receipt.inputId;
    options.log('worker_input_accepted', {
      delivery_id: delivery.id,
      logical_id: logicalId,
      input_id: inputId,
      mode: receipt.mode,
    });
    await state.put({
      deliveryId: delivery.id,
      logicalId,
      workerUserId,
      taskId,
      rootSessionId,
      inputId,
      turnId: null,
      phase: 'input_accepted',
      updatedAt: new Date().toISOString(),
    });
  }

  const deadline = Date.now() + config.sessionTimeoutMs;
  let lastStatus: string | null = null;
  while (Date.now() < deadline) {
    if (lease.lost) {
      throw new WorkerSessionError('lease_lost', lease.reason);
    }
    const current = await getSessionOrThrow(swarm, logicalId);
    if (current.requiredActions.length > 0) {
      throw new WorkerSessionError(
        'worker_requires_action',
        current.requiredActions.join(','),
      );
    }
    if (current.error !== null) {
      throw new WorkerSessionError('worker_session_failed', current.error);
    }

    const currentTurns = await swarm.listTurns(logicalId, 20);
    const currentTurn = findTurn(currentTurns, inputId);
    lastStatus = currentTurn?.status ?? current.status ?? null;
    if (currentTurn?.status === 'completed') {
      const items = await swarm.listItems(logicalId);
      const result: WorkerSessionResult = {
        logicalId,
        rootSessionId,
        inputId,
        turnId: currentTurn.id,
        itemCount: items.length,
        toolNames: toolNames(items),
      };
      await state.put({
        deliveryId: delivery.id,
        logicalId,
        workerUserId,
        taskId,
        rootSessionId,
        inputId,
        turnId: currentTurn.id,
        phase: 'turn_completed',
        updatedAt: new Date().toISOString(),
      });
      return result;
    }
    if (
      currentTurn?.status === 'failed' ||
      currentTurn?.status === 'error' ||
      currentTurn?.status === 'cancelled' ||
      currentTurn?.status === 'canceled'
    ) {
      throw new WorkerSessionError(
        currentTurn.status === 'cancelled' || currentTurn.status === 'canceled'
          ? 'worker_cancelled'
          : 'worker_turn_failed',
        currentTurn.error,
      );
    }

    await sleep(config.pollIntervalMs);
  }

  try {
    await swarm.cancel(logicalId, `worker-${delivery.id}:timeout`);
  } catch {
    // Timeout still fails the delivery; cancellation is best effort.
  }
  throw new WorkerSessionError('worker_timeout', lastStatus);
}

async function ensureSession(
  swarm: SwarmClient,
  options: WorkerSessionOptions,
  logicalId: string,
  taskId: string,
  filePath: string,
): Promise<SwarmSessionStatus> {
  try {
    const existing = await swarm.getSession(logicalId);
    if (existing.rootSessionId === null) {
      throw new WorkerSessionError('worker_session_missing_root');
    }
    options.log('worker_session_reopened', {
      delivery_id: options.delivery.id,
      logical_id: logicalId,
      root_session_id: existing.rootSessionId,
      status: existing.status,
    });
    return existing;
  } catch (error) {
    if (!(error instanceof SwarmError) || error.category !== 'not_found') throw error;
  }

  let session: SwarmSessionStatus;
  try {
    session = await swarm.createSession({
      logicalId,
      cwd: options.config.swarmCwd,
      model: options.config.model,
      instructions: WORKER_INSTRUCTIONS,
      metadata: {
        webots_kind: 'worker',
        webots_delivery: options.delivery.id,
        webots_task: taskId,
        webots_worker: options.workerUserId,
        webots_deliverable: filePath,
      },
      tools: [
        {
          type: 'mcp',
          server_label: 'webots_worker',
          transport: {
            type: 'http',
            server_url: options.config.mcpUrl,
            headers: [
              { name: 'Authorization', value: `Bearer ${options.token}` },
            ],
          },
          allowed_tools: [...WORKER_TOOL_NAMES],
          require_approval: 'never',
        },
      ],
    });
  } catch (error) {
    if (!(error instanceof SwarmError) || error.category !== 'conflict') throw error;
    session = await swarm.getSession(logicalId);
  }
  if (session.rootSessionId === null) {
    throw new WorkerSessionError('worker_session_missing_root');
  }
  await options.state.put({
    deliveryId: options.delivery.id,
    logicalId,
    workerUserId: options.workerUserId,
    taskId,
    rootSessionId: session.rootSessionId,
    inputId: null,
    turnId: null,
    phase: 'session_created',
    updatedAt: new Date().toISOString(),
  });
  options.log('worker_session_ready', {
    delivery_id: options.delivery.id,
    logical_id: logicalId,
    root_session_id: session.rootSessionId,
    model: options.config.model,
    mcp_url: options.config.mcpUrl,
    environment: 'none',
    allowed_tools: WORKER_TOOL_NAMES.length,
  });
  return session;
}

async function getSessionOrThrow(
  swarm: SwarmClient,
  logicalId: string,
): Promise<SwarmSessionStatus> {
  try {
    return await swarm.getSession(logicalId);
  } catch (error) {
    if (error instanceof SwarmError && error.category === 'not_found') {
      throw new WorkerSessionError('worker_session_missing');
    }
    throw error;
  }
}

function findTurn(
  turns: readonly SwarmTurn[],
  inputId: string | null,
): SwarmTurn | null {
  if (inputId !== null) {
    const matching = turns.find((turn) => turn.id === `turn_input_${inputId}`);
    if (matching !== undefined) return matching;
  }
  return turns[0] ?? null;
}

function turnInputId(turn: SwarmTurn): string | null {
  return turn.id.startsWith('turn_input_')
    ? turn.id.slice('turn_input_'.length)
    : null;
}

function isTerminalFailure(status: string | null): boolean {
  return (
    status === 'failed' ||
    status === 'error' ||
    status === 'cancelled' ||
    status === 'canceled'
  );
}

function toolNames(items: readonly SwarmItem[]): readonly string[] {
  const calls = new Map<string, SwarmItem>();
  for (const item of items) {
    if (item.type !== 'function_call' || item.callId === null) continue;
    const existing = calls.get(item.callId);
    if (existing === undefined || priority(item) > priority(existing)) {
      calls.set(item.callId, item);
    }
  }
  return [...new Set([...calls.values()].map((item) => item.name).filter(isString))];
}

function priority(item: SwarmItem): number {
  if (item.name?.startsWith('mcp__') === true) return 3;
  if (item.name === 'ToolInvoke' || item.name === 'ToolSearch') return 1;
  return 2;
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}
