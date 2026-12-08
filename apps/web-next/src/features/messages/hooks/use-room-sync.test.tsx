import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomsResponse } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { FakeEventSource } from '@/test/fake-event-source';
import { listMessages, TIMELINE_PAGE_SIZE } from '../api';
import type { ChatMessage, MessagePage, RoomDetail } from '../api/types';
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
});
