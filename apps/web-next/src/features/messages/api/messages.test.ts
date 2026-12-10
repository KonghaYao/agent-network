import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '@/lib/mock/server';
import { listMessages, markRoomRead, searchRoomMessages, sendMessage } from './messages';
import { makeMessage, makePage } from '@/test/message-fixtures';

describe('messages API', () => {
  it('sends beforeSeq or afterSeq, never both', async () => {
    const urls: string[] = [];
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', ({ request }) => {
        urls.push(request.url);
        return HttpResponse.json(makePage([]));
      }),
    );

    await listMessages('room_test', { beforeSeq: '90', limit: 50 });
    await listMessages('room_test', { afterSeq: '10', limit: 30 });

    const first = new URL(urls[0] ?? '');
    expect(first.searchParams.get('beforeSeq')).toBe('90');
    expect(first.searchParams.get('afterSeq')).toBeNull();
    expect(first.searchParams.get('limit')).toBe('50');

    const second = new URL(urls[1] ?? '');
    expect(second.searchParams.get('afterSeq')).toBe('10');
    expect(second.searchParams.get('beforeSeq')).toBeNull();
    expect(second.searchParams.get('limit')).toBe('30');

    expect(() => listMessages('room_test', { beforeSeq: '1', afterSeq: '2' })).toThrow(
      /mutually exclusive/,
    );
  });

  it('encodes the room id and parses error envelopes', async () => {
    let path = '';
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', ({ request }) => {
        path = new URL(request.url).pathname;
        return HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'Room not found' } },
          { status: 404 },
        );
      }),
    );

    await expect(listMessages('room with space')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(path).toContain('/api/network/rooms/room%20with%20space/messages');
  });

  it('serializes search filters and omits empty ones', async () => {
    const urls: string[] = [];
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', ({ request }) => {
        urls.push(request.url);
        return HttpResponse.json({
          hits: [],
          nextCursor: null,
          hasMore: false,
          scanned: 0,
          scanLimited: false,
          mode: 'exact',
          scope: 'room',
          snapshot: { headSeq: '1', snapshotAt: '2026-01-01T00:00:00.000Z' },
        });
      }),
    );

    await searchRoomMessages('room_test', {
      query: '筛选',
      mode: 'fuzzy',
      scope: 'all',
      from: '2026-03-01T00:00:00.000Z',
      to: '2026-03-04T00:00:00.000Z',
      senderUserIds: ['user_a', 'agent_b'],
      limit: 20,
    });
    const filtered = new URL(urls[0] ?? '');
    expect(filtered.searchParams.get('from')).toBe('2026-03-01T00:00:00.000Z');
    expect(filtered.searchParams.get('to')).toBe('2026-03-04T00:00:00.000Z');
    expect(filtered.searchParams.getAll('senderUserIds')).toEqual(['user_a', 'agent_b']);

    await searchRoomMessages('room_test', {
      query: '无筛选',
      from: null,
      to: null,
      senderUserIds: [],
    });
    const plain = new URL(urls[1] ?? '');
    expect(plain.searchParams.get('from')).toBeNull();
    expect(plain.searchParams.get('to')).toBeNull();
    expect(plain.searchParams.getAll('senderUserIds')).toEqual([]);
  });

  it('marks a room read with a CSRF header and JSON body', async () => {
    let header: string | null = null;
    let body: unknown = null;
    server.use(
      http.post('*/api/network/rooms/:roomId/read', async ({ request }) => {
        header = request.headers.get('x-csrf-token');
        body = await request.json();
        return HttpResponse.json({ roomId: 'room_test', lastReadSeq: '42' });
      }),
    );

    const result = await markRoomRead('room_test', '42');
    expect(result).toEqual({ roomId: 'room_test', lastReadSeq: '42' });
    expect(header).toBe('test-csrf-token');
    expect(body).toEqual({ lastReadSeq: '42' });
  });

  it('posts the send payload with CSRF and idempotency ids', async () => {
    let header: string | null = null;
    let body: unknown = null;
    const message = makeMessage({ body: '发送测试', senderUserId: 'me' });
    server.use(
      http.post('*/api/network/rooms/:roomId/messages', async ({ request }) => {
        header = request.headers.get('x-csrf-token');
        body = await request.json();
        return HttpResponse.json({ message, deliveries: [], replayed: false });
      }),
    );

    const result = await sendMessage('room_test', {
      requestId: 'req-1',
      clientMessageId: 'client-1',
      senderMembershipGeneration: '4',
      body: '发送测试',
      bodyFormat: 'markdown',
      replyToMessageId: 'msg-9',
      targets: [{ userId: 'agent_peri', mention: true, invoke: true }],
    });

    expect(result.message.body).toBe('发送测试');
    expect(header).toBe('test-csrf-token');
    expect(body).toEqual({
      requestId: 'req-1',
      clientMessageId: 'client-1',
      senderMembershipGeneration: '4',
      body: '发送测试',
      bodyFormat: 'markdown',
      replyToMessageId: 'msg-9',
      targets: [{ userId: 'agent_peri', mention: true, invoke: true }],
    });
  });

  it('replays the same clientMessageId and only creates deliveries for invoke', async () => {
    const mention = await sendMessage('room_peri_close', {
      requestId: 'req-mention',
      clientMessageId: 'client-mention',
      body: '只提醒',
      targets: [{ userId: 'agent_peri', mention: true }],
    });
    expect(mention.replayed).toBe(false);
    expect(mention.deliveries).toHaveLength(0);

    const replay = await sendMessage('room_peri_close', {
      requestId: 'req-mention',
      clientMessageId: 'client-mention',
      body: '只提醒',
      targets: [{ userId: 'agent_peri', mention: true }],
    });
    expect(replay.replayed).toBe(true);
    expect(replay.message.id).toBe(mention.message.id);

    const invoke = await sendMessage('room_peri_close', {
      requestId: 'req-invoke',
      clientMessageId: 'client-invoke',
      body: '请处理',
      targets: [{ userId: 'agent_peri', invoke: true }],
    });
    expect(invoke.deliveries).toHaveLength(1);
    expect(invoke.deliveries[0]?.recipientUserId).toBe('agent_peri');
    expect(invoke.deliveries[0]?.status).toBe('pending');
  });
});
