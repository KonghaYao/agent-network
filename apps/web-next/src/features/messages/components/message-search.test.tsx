import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '@/lib/mock/server';
import { queryRoomMessages } from '@/lib/mock/network-state';
import { makeMessage, makePage } from '@/test/message-fixtures';
import { renderAtPath } from '@/test/render';
import type { MessageSearchHit, MessageSearchPage } from '../api/types';
import { RoomPage } from '../pages/room-page';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: {
    count: number;
    estimateSize: (index: number) => number;
    getItemKey: (index: number) => string | number | bigint;
  }) => {
    const items = Array.from({ length: options.count }, (_, index) => {
      const size = options.estimateSize(index);
      return { index, key: options.getItemKey(index), start: 0, end: size, size, lane: 0 };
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

const HIDDEN_ID = 'msg_hidden_42';

function renderRoom() {
  return renderAtPath(<RoomPage />, {
    path: '/messages/:roomId',
    initialEntry: '/messages/room_peri_close',
  });
}

function messageRowCount(): number {
  return document.querySelectorAll('[data-message-row]').length;
}

function mockOlderHistory() {
  server.use(
    http.get('*/api/network/rooms/:roomId/messages', ({ params, request }) => {
      const url = new URL(request.url);
      const roomId = String((params as { roomId?: string }).roomId ?? '');
      const beforeSeq = url.searchParams.get('beforeSeq');
      if (beforeSeq === null) {
        const result = queryRoomMessages(roomId, { limit: 30 });
        if (result.kind !== 'ok') {
          return HttpResponse.json(
            { error: { code: 'NOT_FOUND', message: 'missing' } },
            { status: 404 },
          );
        }
        return HttpResponse.json(result.page);
      }
      return HttpResponse.json(
        makePage(
          [
            makeMessage({
              id: HIDDEN_ID,
              roomId,
              roomSeq: '42',
              senderUserId: 'user_lin_ke',
              senderDisplayName: '林可',
              body: '这里是只存在于更早历史里的验收关键词。',
              createdAt: '2026-10-01T09:30:00.000Z',
            }),
          ],
          { watermark: '120', membershipGeneration: '7' },
        ),
      );
    }),
  );
}

function mockLegacySearch() {
  server.use(
    http.get('*/api/network/rooms/:roomId/messages/search', () =>
      HttpResponse.json(
        { error: { code: 'NOT_FOUND', message: 'search endpoint is not available' } },
        { status: 404 },
      ),
    ),
  );
}

function searchHit(overrides: Partial<MessageSearchHit> = {}): MessageSearchHit {
  return {
    messageId: 'msg_server_hit',
    roomId: 'room_peri_close',
    roomKind: 'group',
    roomTitle: 'Peri 近端收口（非 V6）',
    roomSeq: '77',
    senderUserId: 'user_lin_ke',
    senderDisplayName: '林可',
    senderKind: 'human',
    createdAt: '2026-10-01T09:30:00.000Z',
    snippet: '这里是验收关键词',
    matchRanges: [{ start: 3, end: 5 }],
    ...overrides,
  };
}

function searchPage(
  hits: readonly MessageSearchHit[],
  overrides: Partial<MessageSearchPage> = {},
): MessageSearchPage {
  return {
    hits,
    nextCursor: null,
    hasMore: false,
    scanned: hits.length,
    scanLimited: false,
    mode: 'exact',
    scope: 'room',
    snapshot: { headSeq: '128', snapshotAt: '2026-10-01T09:30:00.000Z' },
    ...overrides,
  };
}

describe('message search', () => {
  it('scans older pages without changing the timeline, then jumps to the hit', async () => {
    mockLegacySearch();
    mockOlderHistory();
    const user = userEvent.setup();
    renderRoom();

    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '验收关键词');
    await user.click(screen.getByRole('button', { name: '搜索' }));

    const hit = await screen.findByTestId(`message-search-hit-${HIDDEN_ID}`);
    expect(hit).toHaveTextContent('林可');
    expect(hit).toHaveTextContent('这里是只存在于更早历史里的验收关键词。');
    expect(messageRowCount()).toBe(30);

    await user.click(hit);
    expect(screen.queryByTestId('message-search')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector(`[data-message-id="${HIDDEN_ID}"]`)).not.toBeNull();
    });
  });

  it('caps results at 20 and stops scanning once full', async () => {
    mockLegacySearch();
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get('beforeSeq') !== null) {
          return HttpResponse.json(
            { error: { code: 'UNAVAILABLE', message: '不应继续扫描' } },
            { status: 500 },
          );
        }
        const messages = Array.from({ length: 30 }, (_, index) =>
          makeMessage({
            id: `msg_cap_${String(index + 1)}`,
            roomSeq: String(index + 1),
            body: `关键词命中 ${String(index + 1)}`,
          }),
        );
        return HttpResponse.json(
          makePage(messages, { hasMore: true, nextCursor: '1', watermark: '30' }),
        );
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '关键词命中');
    await user.click(screen.getByRole('button', { name: '搜索' }));

    expect(await screen.findByText(/找到 20 条/)).toBeInTheDocument();
    expect(screen.getAllByTestId(/^message-search-hit-/)).toHaveLength(20);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a no-match state instead of inventing results', async () => {
    mockOlderHistory();
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '绝对不存在的词');
    await user.click(screen.getByRole('button', { name: '搜索' }));

    expect(await screen.findByText(/没有匹配消息/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: '消息搜索结果' })).not.toBeInTheDocument();
  });

  it('surfaces older-history failures and keeps the timeline intact', async () => {
    mockLegacySearch();
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', ({ params, request }) => {
        const url = new URL(request.url);
        const roomId = String((params as { roomId?: string }).roomId ?? '');
        if (url.searchParams.get('beforeSeq') === null) {
          const result = queryRoomMessages(roomId, { limit: 30 });
          if (result.kind === 'ok') return HttpResponse.json(result.page);
        }
        return HttpResponse.json(
          { error: { code: 'UNAVAILABLE', message: '历史消息暂不可用' } },
          { status: 500 },
        );
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '随便搜点');
    await user.click(screen.getByRole('button', { name: '搜索' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('历史消息暂不可用');
    expect(messageRowCount()).toBe(30);
  });

  it('uses the server search endpoint, highlights ranges and jumps', async () => {
    const current = queryRoomMessages('room_peri_close', { limit: 30 });
    if (current.kind !== 'ok') throw new Error('mock room missing');
    const target = current.page.messages[10];
    if (target === undefined) throw new Error('mock message missing');
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('q')).toBe('验收');
        expect(url.searchParams.get('mode')).toBe('exact');
        expect(url.searchParams.get('scope')).toBe('room');
        return HttpResponse.json(
          searchPage([
            searchHit({
              messageId: target.id,
              roomSeq: target.roomSeq,
              senderDisplayName: target.senderDisplayName,
              createdAt: target.createdAt,
            }),
          ]),
        );
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '验收');
    await user.click(screen.getByRole('button', { name: '搜索' }));

    const hit = await screen.findByTestId(`message-search-hit-${target.id}`);
    expect(hit.querySelector('mark')).toHaveTextContent('验收');
    expect(messageRowCount()).toBe(30);
    await user.click(hit);
    expect(screen.queryByTestId('message-search')).not.toBeInTheDocument();
    expect(document.querySelector(`[data-message-id="${target.id}"]`)).not.toBeNull();
  });

  it('paginates server results with the snapshot cursor', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', ({ request }) => {
        const url = new URL(request.url);
        calls += 1;
        const cursor = url.searchParams.get('cursor');
        if (cursor === null) {
          return HttpResponse.json(
            searchPage(
              [
                searchHit({ messageId: 'msg_page_1', snippet: '第一页关键词' }),
                searchHit({ messageId: 'msg_page_2', snippet: '第二页关键词' }),
              ],
              { hasMore: true, nextCursor: 'page-2' },
            ),
          );
        }
        expect(cursor).toBe('page-2');
        return HttpResponse.json(
          searchPage([searchHit({ messageId: 'msg_page_3', snippet: '第三页关键词' })]),
        );
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '关键词');
    await user.click(screen.getByRole('button', { name: '搜索' }));
    expect(await screen.findByTestId('message-search-hit-msg_page_1')).toBeInTheDocument();
    expect(screen.getByTestId('message-search-hit-msg_page_2')).toBeInTheDocument();

    await user.click(screen.getByTestId('message-search-more'));
    expect(await screen.findByTestId('message-search-hit-msg_page_3')).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('opens a hit from another room with all-scope search', async () => {
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('scope')).toBe('all');
        return HttpResponse.json(
          searchPage(
            [
              searchHit({
                messageId: 'msg_other_room',
                roomId: 'room_peri_agent',
                roomKind: 'direct',
                roomTitle: 'Peri Agent',
                snippet: '跨房命中',
                matchRanges: [{ start: 0, end: 2 }],
              }),
            ],
            { scope: 'all' },
          ),
        );
      }),
    );
    const user = userEvent.setup();
    const { router } = renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.click(screen.getByRole('button', { name: '全部会话' }));
    await user.type(screen.getByLabelText('搜索消息正文'), '跨房命中');
    await user.click(screen.getByRole('button', { name: '搜索' }));

    const hit = await screen.findByTestId('message-search-hit-msg_other_room');
    await user.click(hit);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/messages/room_peri_agent');
    });
  });

  it('sends the picked date range and sender list with the query', async () => {
    const requests: URLSearchParams[] = [];
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', ({ request }) => {
        requests.push(new URL(request.url).searchParams);
        return HttpResponse.json(
          searchPage([searchHit({ messageId: 'msg_filtered', snippet: '筛选命中' })]),
        );
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '筛选命中');
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-03-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-03-03' } });
    await user.click(screen.getByTestId('message-search-senders-toggle'));
    await user.click(screen.getByRole('checkbox', { name: '只看 林可 的发言' }));
    await user.click(screen.getByRole('checkbox', { name: '只看 Peri 的发言' }));
    await user.click(screen.getByRole('button', { name: '搜索' }));

    await screen.findByTestId('message-search-hit-msg_filtered');
    const params = requests[0];
    if (params === undefined) throw new Error('search request missing');
    // Local days are sent as instants: `to` is exclusive, i.e. the next day.
    expect(params.get('from')).toBe(new Date(2026, 2, 1).toISOString());
    expect(params.get('to')).toBe(new Date(2026, 2, 4).toISOString());
    expect(params.getAll('senderUserIds')).toEqual(['user_lin_ke', 'agent_peri']);
    expect(params.get('q')).toBe('筛选命中');

    expect(screen.getByTestId('message-search-applied-filters')).toHaveTextContent(
      '筛选：2026-03-01 ~ 2026-03-03 · 发言人：林可、Peri',
    );
  });

  it('clears the applied filters and re-runs the same query without them', async () => {
    const requests: URLSearchParams[] = [];
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(params);
        return HttpResponse.json(
          searchPage(
            params.get('from') === null
              ? [searchHit({ messageId: 'msg_clear_2', snippet: '清空后再搜' })]
              : [searchHit({ messageId: 'msg_clear_1', snippet: '清空之前' })],
          ),
        );
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '清空');
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-03-01' } });
    await user.click(screen.getByRole('button', { name: '搜索' }));
    await screen.findByTestId('message-search-hit-msg_clear_1');
    expect(screen.getByTestId('message-search-applied-filters')).toBeInTheDocument();

    await user.click(screen.getByTestId('message-search-clear-filters'));
    await screen.findByTestId('message-search-hit-msg_clear_2');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.get('from')).toBeNull();
    expect(requests[1]?.get('to')).toBeNull();
    expect(requests[1]?.getAll('senderUserIds')).toEqual([]);
    expect(requests[1]?.get('q')).toBe('清空');
    expect(screen.queryByTestId('message-search-applied-filters')).not.toBeInTheDocument();
    expect(screen.getByLabelText('开始日期')).toHaveValue('');
    expect(screen.getByTestId('message-search-clear-filters')).toBeDisabled();
  });

  it('blocks an inverted date range before searching', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', () => {
        calls += 1;
        return HttpResponse.json(searchPage([searchHit()]));
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '倒序');
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-03-05' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-03-01' } });

    expect(screen.getByRole('alert')).toHaveTextContent('开始日期不能晚于结束日期。');
    expect(screen.getByRole('button', { name: '搜索' })).toBeDisabled();
    expect(calls).toBe(0);
  });

  it('keeps date and sender filters while loading more', async () => {
    const requests: URLSearchParams[] = [];
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(params);
        if (params.get('cursor') === null) {
          return HttpResponse.json(
            searchPage([searchHit({ messageId: 'msg_filter_page_1', snippet: '第一页筛选' })], {
              hasMore: true,
              nextCursor: 'filter-page-2',
            }),
          );
        }
        return HttpResponse.json(
          searchPage([searchHit({ messageId: 'msg_filter_page_2', snippet: '第二页筛选' })]),
        );
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '筛选');
    await user.click(screen.getByTestId('message-search-senders-toggle'));
    await user.click(screen.getByRole('checkbox', { name: '只看 陈默 的发言' }));
    await user.click(screen.getByRole('button', { name: '搜索' }));
    await screen.findByTestId('message-search-hit-msg_filter_page_1');

    await user.click(screen.getByTestId('message-search-more'));
    await screen.findByTestId('message-search-hit-msg_filter_page_2');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.get('cursor')).toBe('filter-page-2');
    expect(requests[1]?.getAll('senderUserIds')).toEqual(['user_chen_mo']);
  });

  it('applies sender and date filters to the offline fallback scan', async () => {
    mockLegacySearch();
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '验收');
    await user.click(screen.getByTestId('message-search-senders-toggle'));
    await user.click(screen.getByRole('checkbox', { name: '只看 林可 的发言' }));
    await user.click(screen.getByRole('button', { name: '搜索' }));

    const hits = await screen.findAllByTestId(/^message-search-hit-/);
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit).toHaveTextContent('林可');
    expect(screen.getByTestId('message-search-applied-filters')).toHaveTextContent('发言人：林可');
  });

  it('excludes every message when the end date is before the loaded history', async () => {
    mockLegacySearch();
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '验收');
    const past = new Date();
    past.setDate(past.getDate() - 3);
    const pastDay = `${String(past.getFullYear())}-${String(past.getMonth() + 1).padStart(2, '0')}-${String(past.getDate()).padStart(2, '0')}`;
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: pastDay } });
    await user.click(screen.getByRole('button', { name: '搜索' }));

    expect(await screen.findByText(/没有匹配消息/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: '消息搜索结果' })).not.toBeInTheDocument();
  });

  it('renders the filter row without horizontal overflow at 390px', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      const user = userEvent.setup();
      renderRoom();
      await waitFor(() => {
        expect(messageRowCount()).toBe(30);
      });

      await user.click(screen.getByTestId('open-message-search'));
      const filters = screen.getByTestId('message-search-filters');
      expect(filters).toHaveClass('flex-wrap');
      expect(screen.getByLabelText('开始日期')).toHaveClass('min-w-0');
      expect(screen.getByLabelText('结束日期')).toHaveClass('min-w-0');
      expect(screen.getByTestId('message-search-senders-toggle')).toHaveAttribute(
        'aria-expanded',
        'false',
      );

      await user.click(screen.getByTestId('message-search-senders-toggle'));
      const list = screen.getByTestId('message-search-sender-list');
      // The list expands inline; the chat pane clips overflow, so a floating
      // popover would be painted under the timeline.
      expect(list).not.toHaveClass('absolute');
      expect(list).toHaveClass('w-full');
      expect(within(list).getAllByRole('checkbox').length).toBeGreaterThan(0);
      expect(within(list).getByRole('button', { name: '全部发言人' })).toBeEnabled();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: originalWidth,
      });
    }
  });

  it('shows permission errors instead of falling back', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/network/rooms/:roomId/messages/search', () => {
        calls += 1;
        return HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: '当前账号无权读取更早的消息历史。' } },
          { status: 403 },
        );
      }),
    );
    const user = userEvent.setup();
    renderRoom();
    await waitFor(() => {
      expect(messageRowCount()).toBe(30);
    });

    await user.click(screen.getByTestId('open-message-search'));
    await user.type(screen.getByLabelText('搜索消息正文'), '权限');
    await user.click(screen.getByRole('button', { name: '搜索' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('当前账号无权读取更早的消息历史。');
    expect(calls).toBe(1);
  });
});
