import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Delivery } from '@webots/sdk';
import { SwarmError } from '@webots/peri-swarm';
import { loadWorkerConfig } from './config.ts';
import type { DeliveryControl } from './delivery-control.ts';
import { errorCode, LeaseKeeper } from './lease.ts';
import { WorkerRunState } from './state.ts';

const ENV = {
  WEBOTS_SWARM_API_KEY: 'test-swarm-key',
  WEBOTS_AGENT_APP_ID: 'app-a',
  WEBOTS_AGENT_APP_SECRET: 'secret-a',
};

const temporary: string[] = [];
afterEach(async () => {
  for (const path of temporary.splice(0)) {
    await rm(path, { recursive: true, force: true });
  }
});

describe('worker configuration', () => {
  test('defaults to 60s renewals and automatic mode', () => {
    const config = loadWorkerConfig(ENV, []);
    expect(config.mode).toBe('auto');
    expect(config.renewIntervalMs).toBe(60_000);
    expect(config.leaseSeconds).toBe(180);
    expect(config.mcpUrl).toBe('http://app:18090/mcp');
    expect(config.manualMcpUrl).toBe('http://127.0.0.1:18090/mcp/manual');
    expect(config.scopes).toContain('file:write');
  });

  test('manual mode requires an explicit delivery', () => {
    expect(() => loadWorkerConfig(ENV, ['--manual'])).toThrow('--delivery');
    const config = loadWorkerConfig(ENV, ['--manual', '--delivery', 'delivery-1']);
    expect(config.mode).toBe('manual');
    expect(config.deliveryId).toBe('delivery-1');
  });
});

describe('worker run state', () => {
  test('persists a recovery record atomically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'webots-worker-'));
    temporary.push(dir);
    const path = join(dir, 'runs.json');
    const state = new WorkerRunState(path);
    await state.load();
    await state.put({
      deliveryId: 'delivery-1',
      logicalId: 'worker-user-delivery-1',
      workerUserId: 'user-1',
      taskId: 'task-1',
      rootSessionId: 'session-1',
      inputId: 'input-1',
      turnId: null,
      phase: 'input_accepted',
      updatedAt: new Date().toISOString(),
    });
    const reopened = new WorkerRunState(path);
    await reopened.load();
    expect(reopened.get('delivery-1')).toMatchObject({
      logicalId: 'worker-user-delivery-1',
      inputId: 'input-1',
      phase: 'input_accepted',
    });
  });
});

describe('lease keeper', () => {
  test('renews on the configured interval and stops on STALE_ATTEMPT', async () => {
    let renewals = 0;
    let stale = false;
    const delivery = sampleDelivery();
    const control = {
      mode: 'auto',
      renew: async () => {
        renewals += 1;
        if (stale) {
          const error = new Error('stale');
          Object.assign(error, { code: 'STALE_ATTEMPT' });
          throw error;
        }
        return delivery;
      },
    } as unknown as DeliveryControl;
    const lease = new LeaseKeeper({
      control,
      delivery,
      leaseSeconds: 180,
      intervalMs: 5,
      log: () => undefined,
    });
    lease.start();
    await Bun.sleep(25);
    expect(renewals).toBeGreaterThan(0);
    stale = true;
    await Bun.sleep(20);
    expect(lease.lost).toBe(true);
    lease.stop();
  });
});

describe('worker error classification', () => {
  test('surfaces the Swarm category instead of UNKNOWN', () => {
    expect(errorCode(new SwarmError('unavailable'))).toBe('SWARM_UNAVAILABLE');
    expect(errorCode(new SwarmError('rejected', 422))).toBe('SWARM_REJECTED');
    expect(errorCode(new Error('plain'))).toBe('UNKNOWN');
  });
});

function sampleDelivery(): Delivery {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    recipientUserId: '11111111-1111-4111-8111-111111111111',
    originKind: 'task_assignment',
    originId: '33333333-3333-4333-8333-333333333333',
    sourceMessageId: null,
    roomId: null,
    status: 'claimed',
    attempt: 1,
    maxAttempts: 3,
    claimId: '44444444-4444-4444-8444-444444444444',
    claimedByUserId: '11111111-1111-4111-8111-111111111111',
    claimedByDeviceId: null,
    claimedByConnectionId: null,
    claimedAt: new Date().toISOString(),
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    nextAttemptAt: null,
    lastError: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}
