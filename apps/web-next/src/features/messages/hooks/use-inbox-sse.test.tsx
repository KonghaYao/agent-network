import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/query/keys';
import { FakeEventSource } from '@/test/fake-event-source';
import { listInbox } from '../api/inbox';
import type { InboxEvent, InboxPage } from '../api/types';
import { applyInboxEvent, useInboxSse } from './use-inbox-sse';

vi.mock('../api/inbox', () => ({ listInbox: vi.fn() }));

const ALL_KEY = queryKeys.inbox.category('all');
const PENDING_KEY = queryKeys.inbox.pendingCount();

function inboxPage(overrides: Partial<InboxPage> = {}): InboxPage {
  return {
    events: [],
    nextCursor: null,
    hasMore: false,
    watermark: '1',
    pendingCount: 0,
    ...overrides,
  };
}

function inboxEvent(overrides: Partial<InboxEvent> = {}): InboxEvent {
  return {
    id: 'evt_2',
    streamKey: 'inbox:user_me',
    seq: '2',
    type: 'delivery.created',
    entityType: 'delivery',
    entityId: 'delivery_1',
    payload: { deliveryId: 'delivery_1', roomId: 'room_1', status: 'pending' },
    createdAt: '2026-11-04T10:00:00.000Z',
    ...overrides,
  };
}

function createClient(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(PENDING_KEY, inboxPage());
  client.setQueryData(ALL_KEY, { pages: [inboxPage()], pageParams: [null] });
  return client;
}

function wrapper(client: QueryClient) {
  return ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('inbox SSE cache merging', () => {
  beforeEach(() => {
    FakeEventSource.reset();
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  it('appends new events and adjusts the pending badge immediately', () => {
    const client = createClient();
    applyInboxEvent(client, inboxEvent());

    const all = client.getQueryData<{ pages: InboxPage[] }>(ALL_KEY);
    expect(all?.pages[0]?.events.map((event) => event.id)).toEqual(['evt_2']);
    expect(all?.pages[0]?.watermark).toBe('2');
    expect(client.getQueryData<InboxPage>(PENDING_KEY)?.pendingCount).toBe(1);

    applyInboxEvent(
      client,
      inboxEvent({
        id: 'evt_3',
        seq: '3',
        type: 'delivery.claimed',
        payload: { deliveryId: 'delivery_1', status: 'claimed' },
      }),
    );
    expect(client.getQueryData<InboxPage>(PENDING_KEY)?.pendingCount).toBe(0);
    const afterClaim = client.getQueryData<{ pages: InboxPage[] }>(ALL_KEY);
    expect(afterClaim?.pages[0]?.events.map((event) => event.id)).toEqual(['evt_2', 'evt_3']);
  });

  it('does not append duplicate or out-of-order events', () => {
    const client = createClient();
    applyInboxEvent(client, inboxEvent());
    applyInboxEvent(client, inboxEvent());

    const all = client.getQueryData<{ pages: InboxPage[] }>(ALL_KEY);
    expect(all?.pages[0]?.events).toHaveLength(1);
    expect(client.getQueryData<InboxPage>(PENDING_KEY)?.pendingCount).toBe(1);

    applyInboxEvent(client, inboxEvent({ id: 'evt_stale', seq: '0', type: 'delivery.completed' }));
    expect(
      client
        .getQueryData<{ pages: InboxPage[] }>(ALL_KEY)
        ?.pages[0]?.events.map((event) => event.id),
    ).toEqual(['evt_2']);
  });

  it('subscribes with credentials, handles events and closes on unmount', async () => {
    const client = createClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { unmount } = renderHook(() => useInboxSse(), { wrapper: wrapper(client) });
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe('/api/network/streams/web/inbox');
    expect(source.withCredentials).toBe(true);

    act(() => {
      source.emit('delivery.created', inboxEvent(), '2');
    });
    expect(client.getQueryData<InboxPage>(PENDING_KEY)?.pendingCount).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.inbox.all });

    unmount();
    expect(source.closed).toBe(true);
  });

  it('refreshes invitations when an invitation event arrives', async () => {
    const client = createClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    renderHook(() => useInboxSse(), { wrapper: wrapper(client) });
    const source = FakeEventSource.instances[0]!;

    act(() => {
      source.emit(
        'room.invitation.created',
        inboxEvent({
          id: 'evt_invite',
          seq: '4',
          type: 'room.invitation.created',
          entityType: 'room_invitation',
          payload: { invitationId: 'invitation_1', roomId: 'room_1' },
        }),
        '4',
      );
    });

    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.invitations.mine() });
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
});

describe('inbox SSE ready handshake', () => {
  beforeEach(() => {
    FakeEventSource.reset();
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.mocked(listInbox).mockReset();
  });

  it('backfills the gap between the loaded inbox cursor and ready', async () => {
    const client = createClient();
    client.setQueryData(ALL_KEY, {
      pages: [inboxPage({ watermark: '5' })],
      pageParams: [null],
    });
    client.setQueryData(PENDING_KEY, inboxPage({ watermark: '5' }));
    vi.mocked(listInbox).mockResolvedValue(
      inboxPage({
        events: [
          inboxEvent({ id: 'evt_6', seq: '6', type: 'delivery.created' }),
          inboxEvent({
            id: 'evt_7',
            seq: '7',
            type: 'room.invitation.created',
            entityType: 'room_invitation',
          }),
        ],
        watermark: '7',
        pendingCount: 1,
      }),
    );

    renderHook(() => useInboxSse(), { wrapper: wrapper(client) });
    const source = FakeEventSource.instances[0]!;
    act(() => {
      source.emit(
        'ready',
        {
          streamKey: 'inbox:user_me',
          headSeq: '7',
          readableFromSeq: '0',
          membershipGeneration: '1',
          afterSeq: '7',
        },
        '7',
      );
    });

    await vi.waitFor(() => {
      expect(listInbox).toHaveBeenCalledWith({
        category: 'all',
        afterSeq: '5',
        limit: 200,
      });
      const all = client.getQueryData<{ pages: InboxPage[] }>(ALL_KEY);
      expect(all?.pages[0]?.events.map((event) => event.id)).toEqual(['evt_6', 'evt_7']);
      expect(all?.pages[0]?.watermark).toBe('7');
      expect(client.getQueryData<InboxPage>(PENDING_KEY)?.pendingCount).toBe(1);
    });
  });

  it('does not refetch when the loaded cursor already covers ready', async () => {
    const client = createClient();
    client.setQueryData(ALL_KEY, {
      pages: [inboxPage({ watermark: '7' })],
      pageParams: [null],
    });
    renderHook(() => useInboxSse(), { wrapper: wrapper(client) });
    const source = FakeEventSource.instances[0]!;
    act(() => {
      source.emit(
        'ready',
        {
          streamKey: 'inbox:user_me',
          headSeq: '7',
          readableFromSeq: '0',
          membershipGeneration: '1',
          afterSeq: '7',
        },
        '7',
      );
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listInbox).not.toHaveBeenCalled();
  });
});
