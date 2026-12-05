import {
  FileStateStore,
  NetworkApiError,
  NetworkClient,
  NetworkTransportError,
} from '@webots/sdk';

/**
 * Minimal worker: claim, renew and finish one delivery from the real inbox
 * stream. It deliberately has no model call; the CLI exists to prove the host
 * protocol end to end.
 */

const baseUrl = process.env.WEBOTS_BASE_URL ?? 'http://127.0.0.1:18090';
const token = process.env.WEBOTS_AGENT_TOKEN;
const statePath =
  process.env.WEBOTS_WORKER_STATE_FILE ?? '.webots-worker-state.json';
const deviceName =
  process.env.WEBOTS_WORKER_DEVICE_NAME ?? `worker-${process.pid}`;
const once = process.argv.includes('--once');

if (!token) {
  console.error('WEBOTS_AGENT_TOKEN is required');
  process.exit(2);
}

const client = new NetworkClient({
  baseUrl,
  token,
  deviceName,
  state: new FileStateStore(statePath),
});

let connectionId: string | null = null;
let stopping = false;

process.on('SIGINT', () => {
  stopping = true;
});
process.on('SIGTERM', () => {
  stopping = true;
});

try {
  const connection = await client.openConnection();
  connectionId = connection.id;
  output({
    event: 'connected',
    deviceId: connection.deviceId,
    connectionId: connection.id,
    generation: connection.generation,
  });

  if (once) {
    const result = await runPages(10);
    output({
      event: result.handled > 0 ? 'once_complete' : 'idle',
      handled: result.handled,
      pages: result.pages,
    });
  } else {
    await runForever();
  }
} catch (error) {
  output({
    event: 'worker_failed',
    code: errorCode(error),
    message: errorMessage(error),
  });
  process.exitCode = 1;
} finally {
  if (connectionId !== null) {
    try {
      await client.closeConnection(connectionId);
    } catch {
      // The device may already be revoked; shutdown still succeeds.
    }
  }
}

async function runForever(): Promise<void> {
  let backoff = 500;
  while (!stopping) {
    try {
      const result = await runPages(1);
      backoff = 500;
      if (result.pages === 0) await sleep(1_000);
    } catch (error) {
      if (!(isRetryable(error) || isRevoked(error))) throw error;
      output({
        event: 'worker_reconnect',
        code: errorCode(error),
        retryInMs: backoff,
      });
      await client.resetCursor({ kind: 'inbox' });
      if (connectionId !== null) {
        try {
          await client.closeConnection(connectionId);
        } catch {
          // Ignore; reconnect creates a new connection.
        }
        connectionId = null;
      }
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 30_000);
      const connection = await client.openConnection();
      connectionId = connection.id;
      output({
        event: 'reconnected',
        deviceId: connection.deviceId,
        connectionId: connection.id,
        generation: connection.generation,
      });
    }
  }
}

async function runPages(maxPages: number): Promise<{ handled: number; pages: number }> {
  let handled = 0;
  let pages = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await client.processInboxOnce(handleDelivery, {
      waitMs: page === 0 ? 300 : 0,
    });
    handled += result.handled;
    pages += 1;
    if (!result.hasMore) break;
  }
  return { handled, pages };
}

async function handleDelivery(deliveryId: string): Promise<'handled' | 'skipped'> {
  let delivery;
  try {
    delivery = await client.claim(deliveryId, { leaseSeconds: 30 });
  } catch (error) {
    if (
      error instanceof NetworkApiError &&
      ['CLAIM_CONFLICT', 'DELIVERY_STATE_INVALID', 'NOT_FOUND', 'STALE_ATTEMPT',
        'MEMBERSHIP_GENERATION_STALE'].includes(error.code)
    ) {
      output({ event: 'delivery_skipped', deliveryId, code: error.code });
      return 'skipped';
    }
    throw error;
  }

  try {
    delivery = await client.renew(delivery, { leaseSeconds: 30 });
  } catch (error) {
    if (
      error instanceof NetworkApiError &&
      ['STALE_ATTEMPT', 'DELIVERY_STATE_INVALID'].includes(error.code)
    ) {
      output({ event: 'delivery_skipped', deliveryId, code: error.code });
      return 'skipped';
    }
    throw error;
  }

  const completed = await client.finish(delivery, `worker:${delivery.id}`);
  output({
    event: 'delivery_completed',
    deliveryId: completed.id,
    status: completed.status,
    attempt: completed.attempt,
  });
  return 'handled';
}

function output(value: Readonly<Record<string, unknown>>): void {
  console.log(JSON.stringify(value));
}

function isRetryable(error: unknown): boolean {
  return (
    error instanceof NetworkTransportError ||
    (error instanceof NetworkApiError && error.status >= 500)
  );
}

function isRevoked(error: unknown): boolean {
  return (
    error instanceof NetworkApiError &&
    ['UNAUTHORIZED', 'RESET_REQUIRED'].includes(error.code)
  );
}

function errorCode(error: unknown): string {
  return error instanceof NetworkApiError ? error.code : 'TRANSPORT';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
