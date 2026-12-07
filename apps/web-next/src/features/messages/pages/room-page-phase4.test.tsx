import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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

function renderRoom(roomId = 'room_peri_close') {
  return renderAtPath(<RoomPage />, {
    path: '/messages/:roomId',
    initialEntry: `/messages/${roomId}`,
  });
}

describe('message phase 4 entries', () => {
  it('opens the inbox from the chat header with the pending badge', async () => {
    const user = userEvent.setup();
    renderRoom();

    const inboxButton = await screen.findByRole('button', { name: '收件箱（1 条待处理）' });
    await user.click(inboxButton);

    const dialog = await screen.findByRole('dialog', { name: '收件箱' });
    expect(await within(dialog).findByText('收到新的处理请求')).toBeInTheDocument();
    expect(within(dialog).getByRole('tab', { name: /我的邀请/ })).toBeInTheDocument();
  });

  it('opens group governance from the header and defaults to members', async () => {
    const user = userEvent.setup();
    renderRoom();

    await user.click(await screen.findByRole('button', { name: '群成员与治理' }));
    const dialog = await screen.findByRole('dialog', { name: '群成员' });

    expect(within(dialog).getByRole('tab', { name: '成员' })).toBeInTheDocument();
    expect(within(dialog).getByRole('tab', { name: /邀请（0）/ })).toBeInTheDocument();
    await waitFor(() => {
      expect(within(dialog).getByTestId('governance-member-user_lin_ke')).toBeInTheDocument();
    });
  });

  it('does not show group governance on a direct chat', async () => {
    renderRoom('room_lin_ke');
    expect(await screen.findByRole('heading', { name: '林可' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '群成员与治理' })).not.toBeInTheDocument();
  });
});
