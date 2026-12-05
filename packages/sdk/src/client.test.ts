import { describe, expect, test } from 'bun:test';
import { NetworkClient } from './client.ts';
import { MemoryStateStore, emptyState } from './state.ts';
import type { StreamPage } from './types.ts';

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
});
