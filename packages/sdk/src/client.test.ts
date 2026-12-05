import { describe, expect, test } from 'bun:test';
import { NetworkClient } from './client.ts';
import { MemoryStateStore, emptyState } from './state.ts';
import { DeviceNotClaimedError, type Device, type StreamPage } from './types.ts';

describe('NetworkClient inbox wakeups', () => {
  test('falls back to event.entityId for task_assignment deliveries without payload.deliveryId', async () => {
    const page: StreamPage = {
      streamKey: 'inbox:user-1',
      events: [
        {
          id: 'event-1',
          streamKey: 'inbox:user-1',
          seq: '1',
          type: 'delivery.created',
          entityType: 'delivery',
          entityId: 'delivery-entity-id',
          payload: { taskId: 'task-1' },
          createdAt: new Date().toISOString(),
        },
        {
          id: 'event-2',
          streamKey: 'inbox:user-1',
          seq: '2',
          type: 'delivery.created',
          entityType: 'delivery',
          entityId: 'delivery-other',
          payload: { deliveryId: 'delivery-payload-id' },
          createdAt: new Date().toISOString(),
        },
      ],
      nextCursor: 'cursor-1',
      hasMore: false,
      watermark: '2',
      membershipGeneration: '1',
      resetRequired: false,
    };
    const state = new MemoryStateStore({
      ...emptyState(),
      deviceId: 'device-1',
      bindingId: 'binding-1',
    });
    const seen: string[] = [];
    const client = new NetworkClient({
      baseUrl: 'http://app.test',
      token: 'token-value',
      state,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/network/devices/device-1') {
          return Response.json({
            device: {
              id: 'device-1',
              ownerUserId: 'user-1',
              name: 'test',
              platform: null,
              status: 'active',
              createdAt: new Date().toISOString(),
              lastSeenAt: null,
              revokedAt: null,
              bindings: [{ status: 'active' }],
              activeConnectionCount: 0,
              recentConnections: [],
            },
          });
        }
        if (url.pathname.endsWith('/connections')) {
          return Response.json({
            connection: {
              id: 'connection-1',
              bindingId: 'binding-1',
              deviceId: 'device-1',
              userId: 'user-1',
              generation: '1',
              connectedAt: new Date().toISOString(),
              lastHeartbeatAt: new Date().toISOString(),
              closedAt: null,
              closedReason: null,
            },
          });
        }
        if (url.pathname === '/api/network/streams/inbox/events') {
          return Response.json(page);
        }
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    await client.openConnection();
    const result = await client.processInboxOnce(async (deliveryId) => {
      seen.push(deliveryId);
      return 'handled';
    });
    expect(result.handled).toBe(2);
    expect(seen).toEqual(['delivery-entity-id', 'delivery-payload-id']);
  });

  test('claimAgent persists the claim device/connection and openConnection reuses it', async () => {
    const calls: string[] = [];
    const state = new MemoryStateStore();
    const now = new Date().toISOString();
    const device: Device = {
      id: 'device-claim',
      ownerUserId: 'user-1',
      name: 'worker-a',
      platform: 'linux',
      status: 'active',
      createdAt: now,
      lastSeenAt: now,
      revokedAt: null,
      bindings: [
        {
          id: 'binding-claim',
          deviceId: 'device-claim',
          userId: 'user-1',
          status: 'active',
          connectionGeneration: '1',
          boundAt: now,
          revokedAt: null,
        },
      ],
      activeConnectionCount: 1,
      recentConnections: [],
    };
    const connection = {
      id: 'connection-claim',
      bindingId: 'binding-claim',
      deviceId: 'device-claim',
      userId: 'user-1',
      generation: '1',
      connectedAt: now,
      lastHeartbeatAt: now,
      closedAt: null,
      closedReason: null,
    };

    const client = new NetworkClient({
      baseUrl: 'http://app.test',
      token: 'token-value',
      deviceName: 'worker-a',
      state,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${url.pathname}`);
        if (url.pathname === '/api/agent-claims/confirm') {
          expect(JSON.parse(String(init?.body))).toEqual({
            code: 'wbc_claim-code-000000000000',
            deviceName: 'worker-a',
            platform: 'linux',
          });
          return Response.json({
            claim: {
              agent: {
                id: 'user-1',
                displayName: 'Worker A',
                organizationId: 'org-1',
              },
              claimCode: { id: 'code-1', usedAt: now },
              device,
              binding: device.bindings[0]!,
              connection,
            },
          });
        }
        if (url.pathname === '/api/network/devices/device-claim') {
          return Response.json({ device });
        }
        if (url.pathname === '/api/network/connections/connection-claim/heartbeat') {
          return Response.json({ connection });
        }
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    const claim = await client.claimAgent({
      code: 'wbc_claim-code-000000000000',
      deviceName: 'worker-a',
      platform: 'linux',
    });
    expect(claim.agent.id).toBe('user-1');
    expect(await state.load()).toMatchObject({
      deviceId: 'device-claim',
      bindingId: 'binding-claim',
      connectionId: 'connection-claim',
    });

    const opened = await client.openConnection();
    expect(opened.id).toBe('connection-claim');
    expect(calls).not.toContain('POST /api/network/devices/device-claim/connections');
  });

  test('ensureDevice never self-pairs and fails closed without a claim', async () => {
    const calls: string[] = [];
    const client = new NetworkClient({
      baseUrl: 'http://app.test',
      token: 'token-value',
      state: new MemoryStateStore(),
      fetchImpl: (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    await expect(client.ensureDevice()).rejects.toBeInstanceOf(DeviceNotClaimedError);
    expect(calls).toEqual([]);
  });

  test('delivery.retried re-enables a delivery that this worker already handled', async () => {
    const page: StreamPage = {
      streamKey: 'inbox:user-1',
      events: [
        {
          id: 'event-retry',
          streamKey: 'inbox:user-1',
          seq: '9',
          type: 'delivery.retried',
          entityType: 'delivery',
          entityId: 'delivery-1',
          payload: { deliveryId: 'delivery-1' },
          createdAt: new Date().toISOString(),
        },
      ],
      nextCursor: 'cursor-retry',
      hasMore: false,
      watermark: '9',
      membershipGeneration: '1',
      resetRequired: false,
    };
    const state = new MemoryStateStore({
      ...emptyState(),
      deviceId: 'device-1',
      bindingId: 'binding-1',
      processedDeliveryIds: ['delivery-1'],
    });
    const seen: string[] = [];
    const client = new NetworkClient({
      baseUrl: 'http://app.test',
      token: 'token-value',
      state,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/network/devices/device-1') {
          return Response.json({
            device: {
              id: 'device-1',
              ownerUserId: 'user-1',
              name: 'test',
              platform: null,
              status: 'active',
              createdAt: new Date().toISOString(),
              lastSeenAt: null,
              revokedAt: null,
              bindings: [{ status: 'active' }],
              activeConnectionCount: 0,
              recentConnections: [],
            },
          });
        }
        if (url.pathname === '/api/network/devices/device-1/connections') {
          expect(init?.method).toBe('POST');
          return Response.json({
            connection: {
              id: 'connection-1',
              bindingId: 'binding-1',
              deviceId: 'device-1',
              userId: 'user-1',
              generation: '1',
              connectedAt: new Date().toISOString(),
              lastHeartbeatAt: new Date().toISOString(),
              closedAt: null,
              closedReason: null,
            },
          });
        }
        if (url.pathname === '/api/network/streams/inbox/events') {
          return Response.json(page);
        }
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    await client.openConnection();
    const result = await client.processInboxOnce(async (deliveryId) => {
      seen.push(deliveryId);
      return 'handled';
    });

    expect(result.handled).toBe(1);
    expect(seen).toEqual(['delivery-1']);
    expect((await state.load()).processedDeliveryIds).toContain('delivery-1');
  });
});
