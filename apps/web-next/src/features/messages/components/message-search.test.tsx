import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '@/lib/mock/server';
import { queryRoomMessages } from '@/lib/mock/network-state';
import { makeMessage, makePage } from '@/test/message-fixtures';
import { renderAtPath } from '@/test/render';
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

describe('message search', () => {
  it('scans older pages without changing the timeline, then jumps to the hit', async () => {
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
});
