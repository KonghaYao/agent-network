import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockRooms } from '@/lib/mock/fixtures';
import { queryRoomMessages } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { FakeEventSource } from '@/test/fake-event-source';
import { makePage } from '@/test/message-fixtures';
import { renderAtPath } from '@/test/render';
import { RoomPage } from './room-page';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: {
    count: number;
    estimateSize: (index: number) => number;
    getItemKey: (index: number) => string | number | bigint;
  }) => {
    const items = Array.from({ length: options.count }, (_, index) => {
      const size = options.estimateSize(index);
      return {
        index,
        key: options.getItemKey(index),
        start: 0,
        end: size,
        size,
        lane: 0,
      };
    });
    return {
      getVirtualItems: () => items,
      getTotalSize: () => items.reduce((total, item) => total + item.size, 0),
      measureElement: () => undefined,
      scrollToIndex: () => undefined,
      scrollToEnd: () => undefined,
      isAtEnd: () => true,
      getDistanceFromEnd: () => 0,
    };
  },
}));

function renderRoom(entry: string) {
  return renderAtPath(<RoomPage />, { path: '/messages/:roomId', initialEntry: entry });
}

function messageRowCount(): number {
  return document.querySelectorAll('[data-message-row]').length;
}

describe('RoomPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the room header and the first page of 30 messages', async () => {
    renderRoom('/messages/room_peri_close');

    expect(
      await screen.findByRole('heading', { name: mockRooms[0]?.title ?? '' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });
    expect(
      screen.getByText('两边 CI 都绿了，正在先合 #718。#719 的端到端结果我明天上午再看。'),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Peri').length).toBeGreaterThan(0);
  });

  it('marks read only from the rendered watermark, after the timeline is visible', async () => {
    const reads: string[] = [];
    server.use(
      http.post('*/api/network/rooms/:roomId/read', async ({ params, request }) => {
        const body = (await request.json()) as { lastReadSeq?: string };
        const lastReadSeq = String(body.lastReadSeq ?? '');
        reads.push(lastReadSeq);
        return HttpResponse.json({
          roomId: String((params as { roomId?: string }).roomId ?? ''),
          lastReadSeq,
        });
      }),
    );

    renderRoom('/messages/room_peri_close');
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });
    // jsdom has no layout: nothing is visible, so opening alone must not mark
    // the room read from its head.
    expect(reads).toHaveLength(0);

    const log = screen.getByRole('log', { name: '消息时间线' });
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 600 });
    fireEvent.scroll(log);

    await waitFor(
      () => {
        expect(reads.length).toBeGreaterThan(0);
      },
      { timeout: 2_000 },
    );
    // The loaded window ends at seq 120 while the room head is 128: the read
    // marker must use the visible message, not the raw head.
    expect(reads[0]).toBe('120');
    expect(reads[0]).not.toBe('128');
  });

  it('never marks read when the timeline failed to load', async () => {
    let reads = 0;
    server.use(
      http.post('*/api/network/rooms/:roomId/read', () => {
        reads += 1;
        return HttpResponse.json({ roomId: 'room_peri_close', lastReadSeq: '128' });
      }),
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json({ error: { code: 'INTERNAL' } }, { status: 500 }),
      ),
    );

    renderRoom('/messages/room_peri_close');
    expect(await screen.findByText('消息加载失败')).toBeInTheDocument();
    expect(reads).toBe(0);
  });

  it('shows the unread divider from the room head and unread count', async () => {
    renderRoom('/messages/room_web_next');

    expect(await screen.findByRole('heading', { name: 'WebNext 前端重写' })).toBeInTheDocument();
    expect(await screen.findByRole('separator', { name: '4 条未读消息' })).toBeInTheDocument();
  });

  it('compares stream membership against the current member, not the room-level counter', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.reset();

    let messageFetches = 0;
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', ({ params, request }) => {
        const url = new URL(request.url);
        const beforeSeq = url.searchParams.get('beforeSeq') ?? undefined;
        const afterSeq = url.searchParams.get('afterSeq') ?? undefined;
        const roomId = String((params as { roomId?: string }).roomId ?? '');
        const result = queryRoomMessages(roomId, {
          ...(beforeSeq === undefined ? {} : { beforeSeq }),
          ...(afterSeq === undefined ? {} : { afterSeq }),
          limit: Number(url.searchParams.get('limit') ?? 30),
        });
        if (result.kind !== 'ok') {
          return HttpResponse.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
        }
        messageFetches += 1;
        // The server reports room_memberships.generation ('1'); this room's
        // room-level membershipGeneration is '7'.
        return HttpResponse.json({ ...result.page, membershipGeneration: '1' });
      }),
    );

    renderRoom('/messages/room_peri_close');
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });
    await waitFor(() => {
      expect(FakeEventSource.instances).toHaveLength(1);
    });
    const source = FakeEventSource.instances[0]!;
    const fetchesBeforeReady = messageFetches;

    act(() => {
      source.emit('ready', {
        streamKey: 'room:room_peri_close',
        headSeq: '128',
        readableFromSeq: '1',
        membershipGeneration: '1',
      });
    });

    await waitFor(() => {
      expect(messageFetches).toBeGreaterThan(fetchesBeforeReady);
    });
    expect(screen.queryByText('成员已变化，消息已重新加载')).not.toBeInTheDocument();

    const fetchesBeforeMembership = messageFetches;
    act(() => {
      source.emit('membership', {
        streamKey: 'room:room_peri_close',
        membershipGeneration: '2',
      });
    });

    expect(await screen.findByText('成员已变化，消息已重新加载')).toBeInTheDocument();
    await waitFor(() => {
      expect(messageFetches).toBeGreaterThan(fetchesBeforeMembership);
    });
  });

  it('drops the timeline and shows an access-lost state when membership is revoked', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.reset();

    renderRoom('/messages/room_peri_close');
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });
    await waitFor(() => {
      expect(FakeEventSource.instances).toHaveLength(1);
    });

    act(() => {
      FakeEventSource.instances[0]!.emit('membership', {
        streamKey: 'room:room_peri_close',
        membershipGeneration: null,
        reason: 'access_lost',
      });
    });

    expect(await screen.findByText('已离开该会话')).toBeInTheDocument();
    expect(messageRowCount()).toBe(0);
  });

  it('loads 50 older messages when the timeline reaches the top', async () => {
    renderRoom('/messages/room_peri_close');
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    const log = screen.getByRole('log', { name: '消息时间线' });
    log.scrollTop = 0;
    fireEvent.scroll(log);

    await waitFor(() => {
      expect(messageRowCount()).toBe(80);
    });
    const ids = new Set(
      Array.from(document.querySelectorAll('[data-message-id]')).map((element) =>
        element.getAttribute('data-message-id'),
      ),
    );
    expect(ids.size).toBe(80);
  });

  it('walks older pages for a deep-linked message and clears the query parameter', async () => {
    const { router } = renderRoom('/messages/room_peri_close?message=msg_room_peri_close_1');

    await waitFor(
      () => {
        expect(messageRowCount()).toBe(120);
      },
      { timeout: 5_000 },
    );
    await waitFor(() => {
      expect(router.state.location.search).toBe('');
    });
  });

  it('does not advance read for a deep link until the viewer scrolls to the bottom', async () => {
    const reads: string[] = [];
    server.use(
      http.post('*/api/network/rooms/:roomId/read', async ({ params, request }) => {
        const body = (await request.json()) as { lastReadSeq?: string };
        const lastReadSeq = String(body.lastReadSeq ?? '');
        reads.push(lastReadSeq);
        return HttpResponse.json({
          roomId: String((params as { roomId?: string }).roomId ?? ''),
          lastReadSeq,
        });
      }),
    );

    const { router } = renderRoom('/messages/room_peri_close?message=msg_room_peri_close_1');
    await waitFor(
      () => {
        expect(messageRowCount()).toBe(120);
      },
      { timeout: 5_000 },
    );
    await waitFor(() => {
      expect(router.state.location.search).toBe('');
    });
    // Let the jump settle past the 250ms read debounce. The destination window
    // was never actually read by scrolling.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(reads).toHaveLength(0);

    const log = screen.getByRole('log', { name: '消息时间线' });
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 600 });
    fireEvent.wheel(log);
    fireEvent.scroll(log);

    await waitFor(
      () => {
        expect(reads.length).toBeGreaterThan(0);
      },
      { timeout: 2_000 },
    );
    expect(reads[0]).toBe('120');
  });

  it('renders an empty timeline state', async () => {
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(
          makePage([], {
            watermark: '0',
            membershipGeneration: '4',
          }),
        ),
      ),
    );
    renderRoom('/messages/room_lin_ke');

    expect(await screen.findByText('还没有消息')).toBeInTheDocument();
  });

  it('renders a not-found state for an unknown room', async () => {
    renderRoom('/messages/room_missing');

    expect(await screen.findByText('会话不存在或无权访问')).toBeInTheDocument();
    const backLinks = screen.getAllByRole('link', { name: '返回会话列表' });
    expect(backLinks.length).toBeGreaterThan(0);
    expect(backLinks[0]).toHaveAttribute('href', '/messages');
  });
});
