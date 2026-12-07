import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { mockRooms } from '@/lib/mock/fixtures';
import { server } from '@/lib/mock/server';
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

  it('shows the unread divider from the room head and unread count', async () => {
    renderRoom('/messages/room_web_next');

    expect(await screen.findByRole('heading', { name: 'WebNext 前端重写' })).toBeInTheDocument();
    expect(await screen.findByRole('separator', { name: '4 条未读消息' })).toBeInTheDocument();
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
