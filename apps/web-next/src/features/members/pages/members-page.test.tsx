import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { mockMe } from '@/lib/mock/fixtures';
import { getMockProjectDetail } from '@/lib/mock/project-state';
import { server } from '@/lib/mock/server';

const PROJECT_ID = 'prj_peri_close';

function currentRoleDetail(role: 'owner' | 'admin' | 'member' | 'viewer') {
  const detail = getMockProjectDetail(PROJECT_ID);
  if (detail === null) throw new Error('Mock project detail missing');
  return {
    ...detail,
    project: { ...detail.project, role },
    members: detail.members.map((member) =>
      member.userId === mockMe.user.id ? { ...member, role } : member,
    ),
  };
}

describe('members page', () => {
  it('shows real members and disables the last owner controls', async () => {
    renderProjectAt(`/projects/${PROJECT_ID}/members`);
    await screen.findByRole('button', { name: '邀请成员' });

    const table = await screen.findByRole('table');
    expect(within(table).getAllByText('林可').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('陈默').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('Peri').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('Orion').length).toBeGreaterThan(0);
    expect(within(table).getByText('你')).toBeInTheDocument();

    const lastOwnerLock = within(table).getByTitle(
      '项目必须保留至少一位所有者，最后一位所有者不能降级。',
    );
    expect(lastOwnerLock).toBeDisabled();
    expect(
      within(table).getByRole('button', { name: `移除 ${mockMe.user.displayName}` }),
    ).toBeDisabled();
    expect(within(table).getByRole('button', { name: '修改 陈默 的角色' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '邀请成员' })).toBeInTheDocument();
  });

  it('updates a member role with the expected payload', async () => {
    const user = userEvent.setup();
    let patchPath: string | null = null;
    let patchBody: Record<string, unknown> | null = null;
    server.use(
      http.patch('*/api/projects/:projectId/members/:userId', async ({ params, request }) => {
        patchPath = `/api/projects/${String(params['projectId'])}/members/${String(
          params['userId'],
        )}`;
        patchBody = (await request.json()) as Record<string, unknown>;
        const detail = getMockProjectDetail(PROJECT_ID);
        const member = detail?.members.find((row) => row.userId === String(params['userId']));
        if (member === undefined) {
          return HttpResponse.json(
            { error: { code: 'NOT_FOUND', message: 'Member not found' } },
            { status: 404 },
          );
        }
        return HttpResponse.json({
          member: { ...member, role: String(patchBody['role']) },
        });
      }),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/members`);
    await screen.findByRole('button', { name: '邀请成员' });
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: '修改 陈默 的角色' }));
    await user.click(await screen.findByRole('menuitem', { name: '管理员' }));

    await waitFor(() => {
      expect(patchPath).toBe(`/api/projects/${PROJECT_ID}/members/user_chen_mo`);
      expect(patchBody).toEqual({ role: 'admin' });
    });
    expect(await screen.findByText('已将「陈默」设为管理员')).toBeInTheDocument();
  });

  it('removes a member only after confirmation', async () => {
    const user = userEvent.setup();
    let deletePath: string | null = null;
    server.use(
      http.delete('*/api/projects/:projectId/members/:userId', ({ params }) => {
        deletePath = `/api/projects/${String(params['projectId'])}/members/${String(
          params['userId'],
        )}`;
        return HttpResponse.json({ ok: true });
      }),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/members`);
    await screen.findByRole('button', { name: '邀请成员' });
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: '移除 陈默' }));

    const dialog = await screen.findByRole('dialog', { name: '移除成员' });
    expect(within(dialog).getByText(/陈默/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '确认移除' }));

    await waitFor(() => {
      expect(deletePath).toBe(`/api/projects/${PROJECT_ID}/members/user_chen_mo`);
    });
    expect(await screen.findByText('已移除「陈默」')).toBeInTheDocument();
  });

  it('limits admins to member/viewer roles and owner rows', async () => {
    const user = userEvent.setup();
    const detail = currentRoleDetail('admin');
    server.use(
      http.get('*/api/projects/:projectId', () =>
        HttpResponse.json({
          ...detail,
          members: detail.members.map((member) =>
            member.userId === 'user_lin_ke' ? { ...member, role: 'owner' } : member,
          ),
        }),
      ),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/members`);
    await screen.findByRole('button', { name: '邀请成员' });
    const table = await screen.findByRole('table');

    expect(
      within(table).queryByRole('button', { name: '修改 林可 的角色' }),
    ).not.toBeInTheDocument();
    expect(within(table).getByRole('button', { name: '移除 林可' })).toBeDisabled();

    await user.click(within(table).getByRole('button', { name: '修改 陈默 的角色' }));
    expect(await screen.findByRole('menuitem', { name: '成员' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '只读' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '所有者' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '管理员' })).not.toBeInTheDocument();
  });

  it('hides management controls from read-only project roles', async () => {
    const detail = currentRoleDetail('viewer');
    server.use(http.get('*/api/projects/:projectId', () => HttpResponse.json(detail)));

    renderProjectAt(`/projects/${PROJECT_ID}/members`);
    const table = await screen.findByRole('table');

    expect(screen.queryByRole('button', { name: '邀请成员' })).not.toBeInTheDocument();
    expect(
      within(table).queryByRole('button', { name: '修改 陈默 的角色' }),
    ).not.toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: '移除 陈默' })).not.toBeInTheDocument();
    expect(screen.queryByText('可管理成员')).not.toBeInTheDocument();
  });

  it('sends one invitation per selected candidate with the chosen role', async () => {
    const user = userEvent.setup();
    let invitePath: string | null = null;
    let inviteBody: Record<string, unknown> | null = null;
    server.use(
      http.post('*/api/projects/:projectId/invitations', async ({ params, request }) => {
        invitePath = `/api/projects/${String(params['projectId'])}/invitations`;
        inviteBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            invitation: {
              id: 'inv_created',
              projectId: String(params['projectId']),
              inviterUserId: mockMe.user.id,
              inviterDisplayName: mockMe.user.displayName,
              inviteeUserId: String(inviteBody['inviteeUserId']),
              inviteeDisplayName: 'Peri',
              role: String(inviteBody['role']),
              status: 'pending',
              createdAt: new Date().toISOString(),
              expiresAt: null,
            },
          },
          { status: 201 },
        );
      }),
    );

    renderProjectAt('/projects/prj_web_next/members');
    await user.click(await screen.findByRole('button', { name: '邀请成员' }));

    const dialog = await screen.findByRole('dialog', { name: '邀请成员' });
    const peri = await within(dialog).findByRole('checkbox', { name: '选择 Peri' });
    await user.click(peri);
    await user.selectOptions(within(dialog).getByLabelText('邀请角色'), 'viewer');
    await user.click(within(dialog).getByRole('button', { name: '发送邀请' }));

    await waitFor(() => {
      expect(invitePath).toBe('/api/projects/prj_web_next/invitations');
      expect(inviteBody).toEqual({ inviteeUserId: 'agent_peri', role: 'viewer' });
    });
    expect(await screen.findByText('邀请已发送')).toBeInTheDocument();
  });

  it('shows pending invitations with an accept link and no unsupported reject/cancel actions', async () => {
    server.use(
      http.get('*/api/projects/:projectId/invitations', () =>
        HttpResponse.json({
          invitations: [
            {
              id: 'inv_pending',
              projectId: PROJECT_ID,
              inviterUserId: mockMe.user.id,
              inviterDisplayName: mockMe.user.displayName,
              inviteeUserId: 'user_chen_mo',
              inviteeDisplayName: '陈默',
              role: 'member',
              status: 'pending',
              createdAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
            },
            {
              id: 'inv_accepted',
              projectId: PROJECT_ID,
              inviterUserId: mockMe.user.id,
              inviterDisplayName: mockMe.user.displayName,
              inviteeUserId: 'user_lin_ke',
              inviteeDisplayName: '林可',
              role: 'admin',
              status: 'accepted',
              createdAt: new Date(Date.now() - 86_400_000).toISOString(),
              expiresAt: null,
            },
          ],
        }),
      ),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/members`);

    expect(await screen.findByText('1 个待接受')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制 陈默 的接受链接' })).toBeInTheDocument();
    expect(screen.getByText('历史邀请（1）')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /拒绝|取消邀请/ })).not.toBeInTheDocument();
  });
});
