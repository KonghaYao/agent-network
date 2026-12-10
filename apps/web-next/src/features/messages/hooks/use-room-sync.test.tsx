import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomsResponse } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { FakeEventSource } from '@/test/fake-event-source';
import { listMessages, TIMELINE_PAGE_SIZE } from '../api';
import type { ChatMessage, MessageDelivery, MessagePage, RoomDetail } from '../api/types';
import type { TimelineData } from '../lib/timeline-cache';
import { useRoomSync } from './use-room-sync';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, listMessages: vi.fn() };
});

const ROOM_ID = 'room_sse';

function message(seq: string): ChatMessage {
  return {
    id: `msg_${seq}`,
    roomId: ROOM_ID,
    senderUserId: 'user_yi',
    senderDisplayName: 'Yi',
    senderKind: 'human',
    roomSeq: seq,
    clientMessageId: `client_${seq}`,
    body: `message ${seq}`,
    bodyFormat: 'text',
    replyToMessageId: null,
    tombstone: false,
    pinned: false,
    recalledAt: null,
    recalledByUserId: null,
    createdAt: '2026-11-04T10:00:00.000Z',
    targets: [],
    attachments: [],
  };
}

function page(overrides: Partial<MessagePage> = {}): MessagePage {
  return {
    messages: [],
    nextCursor: null,
    hasMore: false,
    watermark: '5',
    membershipGeneration: '1',
    resetRequired: false,
    ...overrides,
  };
}

function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE), {
    pages: [page()],
    pageParams: [null],
  });
  client.setQueryData<RoomsResponse>(queryKeys.rooms.list(50), {
    rooms: [
      {
        id: ROOM_ID,
        organizationId: 'org_1',
        kind: 'group',
        title: 'Room',
        status: 'active',
        headSeq: '5',
        lastMessageSeq: '5',
        lastMessageAt: null,
        membershipGeneration: '1',
        unreadCount: 0,
        memberCount: 2,
        directPeer: null,
        lastMessagePreview: null,
        lastMessageSenderName: null,
        createdAt: '2026-11-04T09:00:00.000Z',
      },
    ],
  });
  client.setQueryData<RoomDetail>(queryKeys.rooms.detail(ROOM_ID), {
    id: ROOM_ID,
    organizationId: 'org_1',
    kind: 'group',
    title: 'Room',
    status: 'active',
    headSeq: '5',
    lastMessageSeq: '5',
    lastMessageAt: null,
    membershipGeneration: '1',
    unreadCount: 0,
    memberCount: 2,
    directPeer: null,
    lastMessagePreview: null,
    lastMessageSenderName: null,
    createdAt: '2026-11-04T09:00:00.000Z',
    members: [],
    readableFromSeq: '1',
    unreadFromSeq: null,
    projectId: null,
    policies: {
      memberMessage: 'members',
      memberInvite: 'owner_admin',
      memberHistory: 'full',
      memberJoin: 'open',
      memberProfile: 'owner_admin',
      memberMentionAll: 'owner_admin',
    },
    policyRevision: '1',
    myRoleRevision: '1',
    announcement: { body: '', revision: '1', updatedAt: null, updatedByUserId: null },
    capabilities: { managePolicy: false, manageAnnouncement: false, mentionAll: false },
  });
  return client;
}

function wrapper(client: QueryClient) {
  return ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

function renderSync(
  client: QueryClient,
  overrides: Partial<Parameters<typeof useRoomSync>[0]> = {},
) {
  return renderHook(
    () =>
      useRoomSync({
        roomId: ROOM_ID,
        currentUserId: 'user_me',
        enabled: true,
        currentSeq: '5',
        membershipGeneration: '1',
        isNearBottom: () => true,
        onNewMessages: vi.fn(),
        onMembershipChanged: vi.fn(),
        ...overrides,
      }),
    { wrapper: wrapper(client) },
  );
}

describe('useRoomSync over SSE', () => {
  beforeEach(() => {
    FakeEventSource.reset();
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.mocked(listMessages).mockReset();
  });

  it('merges an event-driven afterSeq fetch into the timeline and room caches', async () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());

    renderSync(client);
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe(`/api/network/streams/web/rooms/${ROOM_ID}`);

    act(() => {
      source.emit('ready', {
        streamKey: `room:${ROOM_ID}`,
        headSeq: '10',
        readableFromSeq: '1',
        membershipGeneration: '1',
      });
    });
    await waitFor(() => {
      expect(listMessages).toHaveBeenCalledTimes(1);
    });

    act(() => {
      source.emit(
        'room.message.created',
        {
          id: 'evt_6',
          streamKey: `room:${ROOM_ID}`,
          seq: '9',
          type: 'room.message.created',
          entityType: 'message',
          entityId: 'msg_6',
          payload: { messageId: 'msg_6', roomSeq: '6' },
          message: message('6'),
          createdAt: '2026-11-04T10:00:00.000Z',
        },
        '9',
      );
    });

    await waitFor(() => {
      expect(listMessages).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      const timeline = client.getQueryData<{
        pages: MessagePage[];
      }>(queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE));
      expect(timeline?.pages[0]?.messages.map((item) => item.roomSeq)).toEqual(['6']);
    });

    const rooms = client.getQueryData<RoomsResponse>(queryKeys.rooms.list(50));
    expect(rooms?.rooms[0]?.headSeq).toBe('6');
    expect(rooms?.rooms[0]?.lastMessagePreview).toBe('message 6');
    const detail = client.getQueryData<RoomDetail>(queryKeys.rooms.detail(ROOM_ID));
    expect(detail?.lastMessagePreview).toBe('message 6');
  });

  it('falls back to an afterSeq fetch when the event has no message view', async () => {
    const client = createQueryClient();
    vi.mocked(listMessages)
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(page({ messages: [message('7')], watermark: '7' }));
    renderSync(client);
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit('ready', {
        streamKey: `room:${ROOM_ID}`,
        headSeq: '10',
        readableFromSeq: '1',
        membershipGeneration: '1',
      });
    });
    await waitFor(() => {
      expect(listMessages).toHaveBeenCalledTimes(1);
    });

    act(() => {
      source.emit('room.message.created', { seq: '10' }, '10');
    });
    await waitFor(() => {
      expect(listMessages).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      const timeline = client.getQueryData<{ pages: MessagePage[] }>(
        queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE),
      );
      expect(timeline?.pages[0]?.messages.map((item) => item.roomSeq)).toEqual(['7']);
    });
  });

  it('continues catch-up past the page budget without treating the watermark as read', async () => {
    const client = createQueryClient();
    let call = 0;
    let releaseTail: (() => void) | null = null;
    const tailGate = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    vi.mocked(listMessages).mockImplementation((_roomId, input) => {
      call += 1;
      const after = Number(input?.afterSeq ?? '0');
      const seq = String(after + 1);
      const result = page({
        messages: [message(seq)],
        watermark: '21',
        nextCursor: seq,
        hasMore: call < 21,
      });
      // Hold the second pass open so the "catching up" state is observable.
      return call === 21 ? tailGate.then(() => result) : Promise.resolve(result);
    });

    const hook = renderSync(client, { currentSeq: '0' });
    const source = FakeEventSource.instances[0]!;
    act(() => {
      source.emit('ready', {
        streamKey: `room:${ROOM_ID}`,
        headSeq: '21',
        readableFromSeq: '1',
        membershipGeneration: '1',
      });
    });

    await waitFor(
      () => {
        expect(call).toBe(21);
      },
      { timeout: 5_000 },
    );
    expect(hook.result.current.catchingUp).toBe(true);

    act(() => {
      releaseTail?.();
    });
    await waitFor(() => {
      const timeline = client.getQueryData<{ pages: MessagePage[] }>(
        queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE),
      );
      expect(timeline?.pages[0]?.messages.map((item) => item.roomSeq)).toHaveLength(21);
      expect(hook.result.current.catchingUp).toBe(false);
    });

    // Receiving someone else's messages must not clear unread (G37).
    const rooms = client.getQueryData<RoomsResponse>(queryKeys.rooms.list(50));
    expect(rooms?.rooms[0]?.headSeq).toBe('21');
    expect(rooms?.rooms[0]?.unreadCount).toBeGreaterThan(0);
  });

  it('closes the active connection and reports membership changes', () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());
    const onMembershipChanged = vi.fn();
    renderSync(client, { onMembershipChanged });
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit('membership', { streamKey: `room:${ROOM_ID}`, membershipGeneration: '2' });
    });

    expect(onMembershipChanged).toHaveBeenCalledWith('self');
    expect(source.closed).toBe(true);
  });

  it('accepts a ready payload that matches the member generation without reporting a change', async () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page({ membershipGeneration: '1' }));
    const onMembershipChanged = vi.fn();
    renderSync(client, { membershipGeneration: '1', onMembershipChanged });
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit('ready', {
        streamKey: `room:${ROOM_ID}`,
        headSeq: '10',
        readableFromSeq: '1',
        membershipGeneration: '1',
      });
    });

    await waitFor(() => {
      expect(listMessages).toHaveBeenCalledTimes(1);
    });
    expect(onMembershipChanged).not.toHaveBeenCalled();
  });

  it('reports a ready payload with a newer member generation exactly once', () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());
    const onMembershipChanged = vi.fn();
    renderSync(client, { membershipGeneration: '1', onMembershipChanged });
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit('ready', {
        streamKey: `room:${ROOM_ID}`,
        headSeq: '10',
        readableFromSeq: '1',
        membershipGeneration: '2',
      });
    });

    expect(onMembershipChanged).toHaveBeenCalledTimes(1);
  });

  it('stops reconnecting when room access is lost', () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());
    const onMembershipChanged = vi.fn();
    renderSync(client, { onMembershipChanged });
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit('membership', {
        streamKey: `room:${ROOM_ID}`,
        membershipGeneration: null,
        reason: 'access_lost',
      });
    });

    expect(onMembershipChanged).toHaveBeenCalledWith('access_lost');
    expect(source.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('drops the room and its preview from the sidebar as soon as access is lost', () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());
    renderSync(client);
    const source = FakeEventSource.instances[0]!;

    expect(client.getQueryData<RoomsResponse>(queryKeys.rooms.list(50))?.rooms).toHaveLength(1);

    act(() => {
      source.emit('membership', {
        streamKey: `room:${ROOM_ID}`,
        membershipGeneration: null,
        reason: 'access_lost',
      });
    });

    expect(client.getQueryData<RoomsResponse>(queryKeys.rooms.list(50))?.rooms).toEqual([]);
    expect(client.getQueryData<RoomDetail>(queryKeys.rooms.detail(ROOM_ID))).toBeUndefined();
    expect(
      client.getQueryData<{ pages: MessagePage[] }>(
        queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE),
      ),
    ).toBeUndefined();
  });

  it('drops a dissolved room from the sidebar without waiting for the list poll', () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());
    const onMembershipChanged = vi.fn();
    renderSync(client, { onMembershipChanged });
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit('room.dissolved', { roomId: ROOM_ID }, '11');
    });

    expect(client.getQueryData<RoomsResponse>(queryKeys.rooms.list(50))?.rooms).toEqual([]);
    expect(onMembershipChanged).toHaveBeenCalledWith('access_lost');
    expect(source.closed).toBe(true);
  });

  it('applies recall and pin events from the server envelope', async () => {
    const client = createQueryClient();
    client.setQueryData<TimelineData>(queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE), {
      pages: [page({ messages: [message('5')] })],
      pageParams: [null],
    });
    client.setQueryData(queryKeys.messages.pins(ROOM_ID), []);
    vi.mocked(listMessages).mockResolvedValue(page());
    renderSync(client);
    const source = FakeEventSource.instances[0]!;

    const timelineMessage = () =>
      client
        .getQueryData<{ pages: MessagePage[] }>(
          queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE),
        )
        ?.pages[0]?.messages.find((item) => item.id === 'msg_5');

    act(() => {
      source.emit(
        'room.message.pinned',
        {
          seq: '10',
          type: 'room.message.pinned',
          payload: { roomId: ROOM_ID, messageId: 'msg_5', messageSeq: '5' },
        },
        '10',
      );
    });
    await waitFor(() => {
      expect(timelineMessage()?.pinned).toBe(true);
    });

    act(() => {
      source.emit(
        'room.message.unpinned',
        {
          seq: '11',
          type: 'room.message.unpinned',
          payload: { roomId: ROOM_ID, messageId: 'msg_5', messageSeq: '5' },
        },
        '11',
      );
    });
    await waitFor(() => {
      expect(timelineMessage()?.pinned).toBe(false);
    });

    act(() => {
      source.emit(
        'message.recalled',
        {
          seq: '12',
          type: 'message.recalled',
          payload: {
            roomId: ROOM_ID,
            messageId: 'msg_5',
            messageSeq: '5',
            senderUserId: 'user_yi',
            recalledByUserId: 'user_yi',
            scope: 'author',
          },
        },
        '12',
      );
    });
    await waitFor(() => {
      expect(timelineMessage()).toMatchObject({ body: '', tombstone: true, pinned: false });
    });
    expect(timelineMessage()?.recalledByUserId).toBe('user_yi');
    await waitFor(() => {
      expect(client.getQueryState(queryKeys.messages.pins(ROOM_ID))?.isInvalidated).toBe(true);
    });
  });

  it('refreshes room members without rebuilding the timeline', () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());
    const onMembershipChanged = vi.fn();
    const onRoomMembersChanged = vi.fn();
    renderSync(client, { onMembershipChanged, onRoomMembersChanged });
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit('room.membership.added', { userId: 'user_new', roomId: ROOM_ID }, '10');
    });

    expect(onRoomMembersChanged).toHaveBeenCalledTimes(1);
    expect(onMembershipChanged).not.toHaveBeenCalled();
    expect(source.closed).toBe(false);
  });

  it('restarts from a fresh stream after a reset and reports it', () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());
    const onReset = vi.fn();
    renderSync(client, { onReset });
    const first = FakeEventSource.instances[0]!;

    act(() => {
      first.emit('reset', { streamKey: `room:${ROOM_ID}`, reason: 'cursor_mismatch' });
    });

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[1]?.url).toBe(`/api/network/streams/web/rooms/${ROOM_ID}`);
  });

  it('keeps at most one connection and closes the old one when the room changes', () => {
    const client = createQueryClient();
    vi.mocked(listMessages).mockResolvedValue(page());
    const { rerender } = renderHook(
      ({ roomId }: { readonly roomId: string }) =>
        useRoomSync({
          roomId,
          currentUserId: 'user_me',
          enabled: true,
          currentSeq: '5',
          membershipGeneration: '1',
          isNearBottom: () => true,
          onNewMessages: vi.fn(),
          onMembershipChanged: vi.fn(),
        }),
      { wrapper: wrapper(client), initialProps: { roomId: ROOM_ID } },
    );
    const first = FakeEventSource.instances[0]!;

    rerender({ roomId: 'room_other' });
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[1]?.url).toContain('/rooms/room_other');
  });

  it('falls back to a 20s poll after repeated stream failures', async () => {
    vi.useFakeTimers();
    try {
      const client = createQueryClient();
      vi.mocked(listMessages).mockResolvedValue(page());
      renderSync(client);
      const source = FakeEventSource.instances[0]!;

      act(() => {
        source.fail();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      act(() => {
        FakeEventSource.instances[1]?.fail();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      act(() => {
        FakeEventSource.instances[2]?.fail();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const before = vi.mocked(listMessages).mock.calls.length;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(vi.mocked(listMessages).mock.calls.length).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('patches receipts and the message chip from room delivery events without refetching', async () => {
    const client = createQueryClient();
    const messageId = 'msg_delivery';
    const deliveryId = 'delivery_1';
    const ownMessage: ChatMessage = {
      ...message('5'),
      id: messageId,
      senderUserId: 'user_me',
      deliveryStates: {
        total: 1,
        pending: 1,
        claimed: 0,
        completed: 0,
        failed: 0,
        cancelled: 0,
        claimedAt: null,
        updatedAt: null,
        recipients: [
          {
            deliveryId: 'delivery_1',
            recipientUserId: 'agent_coordinator',
            status: 'pending',
            attempt: 0,
            claimedAt: null,
            updatedAt: '2026-11-04T10:00:00.000Z',
          },
        ],
      },
    };
    client.setQueryData(queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE), {
      pages: [page({ messages: [ownMessage] })],
      pageParams: [null],
    });
    const delivery: MessageDelivery = {
      id: deliveryId,
      recipientUserId: 'agent_coordinator',
      originKind: 'message',
      originId: messageId,
      sourceMessageId: messageId,
      roomId: ROOM_ID,
      status: 'pending',
      attempt: 0,
      maxAttempts: 3,
      claimId: null,
      claimedByUserId: null,
      claimedByDeviceId: null,
      claimedByConnectionId: null,
      claimedAt: null,
      leaseExpiresAt: null,
      nextAttemptAt: null,
      lastError: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: '2026-11-04T10:00:00.000Z',
      updatedAt: '2026-11-04T10:00:00.000Z',
    };
    client.setQueryData(queryKeys.messages.deliveries(ROOM_ID), [delivery]);
    vi.mocked(listMessages).mockResolvedValue(page({ messages: [ownMessage] }));

    renderSync(client);
    const source = FakeEventSource.instances[0]!;
    const emitDelivery = (
      status: 'completed' | 'failed',
      previousStatus: 'pending' | 'claimed',
    ) => {
      act(() => {
        source.emit(
          `delivery.${status}`,
          {
            id: `evt_${status}`,
            streamKey: `room:${ROOM_ID}`,
            seq: '12',
            type: `delivery.${status}`,
            entityType: 'delivery',
            entityId: deliveryId,
            payload: {
              deliveryId,
              messageId,
              recipientUserId: 'agent_coordinator',
              previousStatus,
              status,
              attempt: 1,
              claimId: 'claim-1',
              ...(status === 'failed' ? { reason: 'run failed' } : {}),
            },
            createdAt: '2026-11-04T10:00:01.000Z',
          },
          '12',
        );
      });
    };

    emitDelivery('completed', 'pending');
    await waitFor(() => {
      const deliveries = client.getQueryData<MessageDelivery[]>(
        queryKeys.messages.deliveries(ROOM_ID),
      );
      expect(deliveries?.[0]?.status).toBe('completed');
      const timeline = client.getQueryData<{ pages: MessagePage[] }>(
        queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE),
      );
      const view = timeline?.pages[0]?.messages.find((item) => item.id === messageId);
      expect(view?.deliveryStates).toMatchObject({
        pending: 0,
        claimed: 0,
        completed: 1,
        total: 1,
        recipients: [
          expect.objectContaining({
            deliveryId: 'delivery_1',
            recipientUserId: 'agent_coordinator',
            status: 'completed',
          }),
        ],
      });
    });
    // A delivery event is not a new message: no afterSeq fetch is triggered.
    expect(listMessages).toHaveBeenCalledTimes(0);

    client.setQueryData(queryKeys.messages.deliveries(ROOM_ID), [
      { ...delivery, status: 'claimed', claimedAt: '2026-11-04T10:00:01.000Z' },
    ]);
    client.setQueryData<TimelineData>(queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE), {
      pages: [
        page({
          messages: [
            {
              ...ownMessage,
              deliveryStates: {
                ...ownMessage.deliveryStates!,
                pending: 0,
                claimed: 1,
                completed: 0,
                recipients: [
                  {
                    ...ownMessage.deliveryStates!.recipients![0]!,
                    status: 'claimed',
                    attempt: 1,
                    claimedAt: '2026-11-04T10:00:01.000Z',
                    updatedAt: '2026-11-04T10:00:01.000Z',
                  },
                ],
              },
            },
          ],
        }),
      ],
      pageParams: [null],
    });
    emitDelivery('failed', 'claimed');
    await waitFor(() => {
      const deliveries = client.getQueryData<MessageDelivery[]>(
        queryKeys.messages.deliveries(ROOM_ID),
      );
      expect(deliveries?.[0]?.status).toBe('failed');
      expect(deliveries?.[0]?.lastError).toBe('run failed');
      const timeline = client.getQueryData<{ pages: MessagePage[] }>(
        queryKeys.messages.infinite(ROOM_ID, TIMELINE_PAGE_SIZE),
      );
      const view = timeline?.pages[0]?.messages.find((item) => item.id === messageId);
      expect(view?.deliveryStates).toMatchObject({
        claimed: 0,
        failed: 1,
        completed: 0,
        total: 1,
        recipients: [
          expect.objectContaining({
            deliveryId: 'delivery_1',
            status: 'failed',
          }),
        ],
      });
    });
    expect(listMessages).toHaveBeenCalledTimes(0);
  });

  it('invalidates meeting and room detail caches when a meeting ends', async () => {
    const client = createQueryClient();
    client.setQueryData(queryKeys.meetings.detail('meeting_1'), { id: 'meeting_1' });
    renderSync(client);
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit('meeting.ended', {
        payload: { meetingId: 'meeting_1', roomId: ROOM_ID },
      });
    });

    await waitFor(() => {
      expect(
        client.getQueryState(queryKeys.meetings.detail('meeting_1'))?.isInvalidated,
      ).toBe(true);
      expect(
        client.getQueryState(queryKeys.rooms.detail(ROOM_ID))?.isInvalidated,
      ).toBe(true);
    });
  });
});
