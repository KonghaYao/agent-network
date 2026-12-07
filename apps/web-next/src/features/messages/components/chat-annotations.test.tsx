import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatHeader } from '@/features/messages/components/chat-header';
import { RoomMembersDialog } from '@/features/messages/components/room-members-dialog';
import { seedMockAnnotation, seedMockTag } from '@/lib/mock/contact-state';
import { mockMe } from '@/lib/mock/fixtures';
import { getRoomDetail } from '@/lib/mock/network-state';
import { renderAtPath } from '@/test/render';

function roomOrThrow(roomId: string) {
  const room = getRoomDetail(roomId);
  if (room === null) throw new Error(`Missing mock room ${roomId}`);
  return room;
}

describe('chat annotation surfaces', () => {
  it('shows the remark first, the original name and tag chips in a direct header', async () => {
    const partner = seedMockTag('合作伙伴');
    seedMockAnnotation('user_lin_ke', {
      remark: '林可 · 设计负责人',
      tagIds: [partner.id],
    });

    renderAtPath(
      <ChatHeader
        room={roomOrThrow('room_lin_ke')}
        currentUserId={mockMe.user.id}
        onSync={() => undefined}
        searchOpen={false}
        onToggleSearch={() => undefined}
        onOpenInbox={() => undefined}
      />,
      { path: '/messages/:roomId', initialEntry: '/messages/room_lin_ke' },
    );

    expect(await screen.findByRole('heading', { name: '林可 · 设计负责人' })).toBeInTheDocument();
    expect(screen.getByText('原名：林可 · 直接消息')).toBeInTheDocument();
    expect(screen.getByText('合作伙伴')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑备注与标签' })).toBeInTheDocument();
  });

  it('renders group members with remarks and tags', async () => {
    const important = seedMockTag('重点');
    seedMockAnnotation('user_chen_mo', {
      remark: '陈默 · 后端',
      tagIds: [important.id],
    });

    renderAtPath(
      <RoomMembersDialog
        room={roomOrThrow('room_peri_close')}
        currentUserId={mockMe.user.id}
        open
        onOpenChange={() => undefined}
      />,
      { path: '/messages/:roomId', initialEntry: '/messages/room_peri_close' },
    );

    const dialog = await screen.findByRole('dialog', { name: '群成员' });
    expect(await screen.findByText('陈默 · 后端')).toBeInTheDocument();
    expect(screen.getByText('原名：陈默')).toBeInTheDocument();
    expect(screen.getByText('重点')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑备注与标签：陈默' })).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
  });
});
