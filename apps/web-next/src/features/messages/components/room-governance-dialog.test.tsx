import { useQuery } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { mockMe } from '@/lib/mock/fixtures';
import { getRoomDetail, seedMockJoinRequest } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { renderAtPath } from '@/test/render';
import { roomDetailQueryOptions } from '../api/rooms';
import { RoomGovernanceDialog } from './room-governance-dialog';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function GovernanceHarness({
  roomId,
  onExited,
}: {
  readonly roomId: string;
  readonly onExited: () => void;
}) {
  const room = useQuery(roomDetailQueryOptions(roomId));
  if (room.data === undefined) return <p>正在加载群信息…</p>;
  return (
    <RoomGovernanceDialog
      room={room.data}
      currentUserId={mockMe.user.id}
      open
      onOpenChange={() => undefined}
      onExited={onExited}
    />
  );
}

function renderGovernance(roomId: string) {
  const onExited = vi.fn();
  const result = renderAtPath(<GovernanceHarness roomId={roomId} onExited={onExited} />, {
    path: '*',
    initialEntry: `/messages/${roomId}`,
  });
  return { ...result, onExited };
}

async function openDialog(): Promise<HTMLElement> {
  return screen.findByRole('dialog', { name: '群成员' });
}

beforeEach(() => {
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('room governance', () => {
  it('shows owner controls, manager tabs and annotated members', async () => {
    renderGovernance('room_peri_close');
    const dialog = await openDialog();

    expect(within(dialog).getByRole('tab', { name: '成员' })).toBeInTheDocument();
    expect(within(dialog).getByRole('tab', { name: /邀请（0）/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('tab', { name: /申请（0）/ })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('设置 林可 的角色')).toBeInTheDocument();
    expect(within(dialog).getByTestId('governance-transfer-user_lin_ke')).toBeInTheDocument();
    expect(within(dialog).getByTestId('governance-remove-user_chen_mo')).toBeInTheDocument();
    expect(within(dialog).getByTestId('governance-leave')).toBeInTheDocument();
    expect(within(dialog).getByTestId('governance-dissolve')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Agent').length).toBeGreaterThan(0);
  });

  it('invites a contact and lists the pending invitation', async () => {
    const user = userEvent.setup();
    renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByRole('tab', { name: /邀请（0）/ }));
    const checkbox = await within(dialog).findByRole('checkbox', { name: '选择 Peri' });
    await user.click(checkbox);
    await user.click(within(dialog).getByTestId('governance-invite-submit'));

    const pending = await within(dialog).findByRole('list', { name: '待处理群邀请' });
    expect(within(pending).getByText('Peri')).toBeInTheDocument();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('邀请已发送');
  });

  it('removes a member after confirmation', async () => {
    const user = userEvent.setup();
    renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByTestId('governance-remove-user_lin_ke'));
    const confirm = await screen.findByRole('dialog', { name: '移除 林可' });
    await user.click(within(confirm).getByTestId('governance-confirm'));

    await waitFor(() => {
      expect(screen.queryByTestId('governance-member-user_lin_ke')).not.toBeInTheDocument();
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已移除 林可');
  });

  it('transfers ownership and updates roles', async () => {
    const user = userEvent.setup();
    renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByTestId('governance-transfer-user_lin_ke'));
    const confirm = await screen.findByRole('dialog', { name: '转让群主给 林可' });
    await user.click(within(confirm).getByTestId('governance-confirm'));

    await waitFor(() => {
      expect(
        within(screen.getByTestId('governance-member-user_lin_ke')).getByText('群主'),
      ).toBeInTheDocument();
    });
    expect(
      within(screen.getByTestId('governance-member-user_grok_build')).getByText('管理员'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('governance-dissolve')).not.toBeInTheDocument();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已把群主转让给 林可');
  });

  it('leaves the room after confirmation', async () => {
    const user = userEvent.setup();
    const { onExited } = renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByTestId('governance-leave'));
    const confirm = await screen.findByRole('dialog', { name: '离开群聊' });
    await user.click(within(confirm).getByTestId('governance-confirm'));

    await waitFor(() => {
      expect(onExited).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已离开群聊');
  });

  it('dissolves the room after confirmation', async () => {
    const user = userEvent.setup();
    const { onExited } = renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByTestId('governance-dissolve'));
    const confirm = await screen.findByRole('dialog', { name: '解散群聊' });
    await user.click(within(confirm).getByTestId('governance-confirm'));

    await waitFor(() => {
      expect(onExited).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('群聊已解散');
  });

  it('hides management controls from plain members', async () => {
    server.use(
      http.get('*/api/network/rooms/:roomId', ({ params }) => {
        const room = getRoomDetail(String((params as { roomId?: string }).roomId ?? ''));
        if (room === null) {
          return HttpResponse.json(
            { error: { code: 'NOT_FOUND', message: 'Room not found' } },
            { status: 404 },
          );
        }
        const members = room.members.map((member) => {
          if (member.userId === mockMe.user.id) return { ...member, role: 'member' as const };
          if (member.userId === 'user_lin_ke') return { ...member, role: 'owner' as const };
          return member;
        });
        return HttpResponse.json({ room: { ...room, members } });
      }),
    );
    renderGovernance('room_peri_close');
    const dialog = await openDialog();

    expect(within(dialog).queryByRole('tab', { name: /邀请/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('tab', { name: /申请/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('设置 林可 的角色')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('governance-remove-user_chen_mo')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByTestId('governance-transfer-user_chen_mo'),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('governance-dissolve')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('governance-leave')).toBeInTheDocument();
  });

  it('approves a join request and adds the member', async () => {
    const request = seedMockJoinRequest({ roomId: 'room_web_next', userId: 'user_mira' });
    const user = userEvent.setup();
    renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByRole('tab', { name: /申请/ }));
    const row = await within(dialog).findByTestId(`join-request-${request.id}`);
    await user.click(within(row).getByTestId(`approve-join-${request.id}`));

    await waitFor(() => {
      expect(within(dialog).queryByTestId(`join-request-${request.id}`)).not.toBeInTheDocument();
    });
    await user.click(within(dialog).getByRole('tab', { name: '成员' }));
    expect(await screen.findByTestId('governance-member-user_mira')).toBeInTheDocument();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已批准 Mira 的加入申请');
  });

  it('surfaces invite target failures as a toast', async () => {
    server.use(
      http.post('*/api/network/rooms/:roomId/invitations', () =>
        HttpResponse.json(
          { error: { code: 'TARGET_INVALID', message: 'Invitee is not a project member' } },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByRole('tab', { name: /邀请（0）/ }));
    await user.click(await within(dialog).findByRole('checkbox', { name: '选择 Peri' }));
    await user.click(within(dialog).getByTestId('governance-invite-submit'));

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        '该项目群只能邀请项目成员；请先把对方加入项目。',
      );
    });
  });

  it('surfaces permission failures as a toast', async () => {
    server.use(
      http.patch('*/api/network/rooms/:roomId/members/:userId', () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'Owner role required' } },
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderGovernance('room_peri_close');
    const dialog = await openDialog();

    await user.selectOptions(within(dialog).getByLabelText('设置 林可 的角色'), 'member');
    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('当前角色无权执行这个群治理操作。');
    });
  });

  it('lets the owner change group policies with the current revision', async () => {
    const user = userEvent.setup();
    renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByRole('tab', { name: '策略' }));
    const tab = await within(dialog).findByTestId('governance-policy-tab');
    await user.selectOptions(within(tab).getByLabelText('群历史'), 'from_join');
    await user.click(within(tab).getByRole('button', { name: '保存策略' }));

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith('群策略已更新');
    });
    const room = getRoomDetail('room_web_next');
    expect(room?.policies.memberHistory).toBe('from_join');
  });

  it('lets a manager publish and clear the announcement', async () => {
    const user = userEvent.setup();
    renderGovernance('room_web_next');
    const dialog = await openDialog();

    await user.click(within(dialog).getByRole('tab', { name: '公告' }));
    const tab = await within(dialog).findByTestId('governance-announcement-tab');
    const input = within(tab).getByLabelText('群公告内容');
    await user.type(input, '周五发布窗口');
    await user.click(within(tab).getByRole('button', { name: '保存公告' }));

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith('群公告已更新');
    });
    expect(getRoomDetail('room_web_next')?.announcement.body).toBe('周五发布窗口');

    await user.clear(input);
    await user.click(within(tab).getByRole('button', { name: '保存公告' }));
    await waitFor(() => {
      expect(getRoomDetail('room_web_next')?.announcement.body).toBe('');
    });
  });

  it('hides policy and announcement tabs from plain members', async () => {
    server.use(
      http.get('*/api/network/rooms/:roomId', ({ params }) => {
        const room = getRoomDetail(String((params as { roomId?: string }).roomId ?? ''));
        if (room === null) {
          return HttpResponse.json(
            { error: { code: 'NOT_FOUND', message: 'Room not found' } },
            { status: 404 },
          );
        }
        const members = room.members.map((member) =>
          member.userId === mockMe.user.id ? { ...member, role: 'member' as const } : member,
        );
        return HttpResponse.json({
          room: {
            ...room,
            members,
            capabilities: {
              ...room.capabilities,
              managePolicy: false,
              manageAnnouncement: false,
            },
          },
        });
      }),
    );
    renderGovernance('room_web_next');
    const dialog = await openDialog();
    expect(within(dialog).queryByRole('tab', { name: '策略' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('tab', { name: '公告' })).not.toBeInTheDocument();
  });
});
