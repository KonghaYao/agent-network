import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import {
  createMockCoordinatorBinding,
  createMockCoordinatorRun,
  seedMockCoordinator,
} from '@/lib/mock/coordinator-state';
import { mockMe } from '@/lib/mock/fixtures';
import { server } from '@/lib/mock/server';

const PROJECT_ID = 'prj_peri_close';

function seedActiveCoordinator(): void {
  seedMockCoordinator({
    binding: createMockCoordinatorBinding(),
    coordinator: {
      userId: 'agent_coordinator_mock',
      displayName: 'Grok Build 的 Coordinator',
      kind: 'agent',
    },
  });
}

describe('coordinator page', () => {
  it('enables a coordinator and exposes the private room and watch settings', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    await user.click(await screen.findByRole('button', { name: '启用 Coordinator' }));

    expect(await screen.findByText('Grok Build 的 Coordinator')).toBeInTheDocument();
    const roomLink = screen.getByRole('link', { name: /打开私聊/ });
    expect(roomLink).toHaveAttribute('href', '/messages/room_coordinator');
    expect(screen.getByText('群聊观察')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: '观察 Peri 近端收口（非 V6）' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Coordinator 已启用')).toBeInTheDocument();
  });

  it('disables a coordinator after confirmation', async () => {
    const user = userEvent.setup();
    seedActiveCoordinator();
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    await user.click(await screen.findByRole('button', { name: '停用 Coordinator' }));
    const dialog = await screen.findByRole('dialog', { name: '停用 Coordinator' });
    await user.click(within(dialog).getByRole('button', { name: '确认停用' }));

    expect(await screen.findByText('已撤销')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新启用 Coordinator' })).toBeInTheDocument();
    expect(await screen.findByText('Coordinator 已停用')).toBeInTheDocument();
  });

  it('submits a run and blocks a second request while one is active', async () => {
    const user = userEvent.setup();
    seedActiveCoordinator();
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    const textarea = await screen.findByLabelText('发给 Coordinator');
    await user.type(textarea, '汇总本周阻塞项');
    await user.click(screen.getByRole('button', { name: '发送请求' }));

    expect(await screen.findByText('请求已提交')).toBeInTheDocument();
    expect((await screen.findAllByText('处理中')).length).toBeGreaterThan(0);
    expect(textarea).toBeDisabled();
    expect(screen.getByText(/当前有活跃运行（处理中）/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发送请求' })).toBeDisabled();
  });

  it('shows CONFLICT when a run starts between rendering and sending', async () => {
    const user = userEvent.setup();
    seedActiveCoordinator();
    server.use(
      http.post('*/api/projects/:projectId/coordinator/messages', () =>
        HttpResponse.json(
          {
            error: {
              code: 'CONFLICT',
              message: 'A coordinator run is already active for this binding',
            },
          },
          { status: 409 },
        ),
      ),
    );
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    const textarea = await screen.findByLabelText('发给 Coordinator');
    await user.type(textarea, '重复请求');
    await user.click(screen.getByRole('button', { name: '发送请求' }));

    expect(
      await screen.findByText('已有运行中的请求，请等待完成或取消后再发送。'),
    ).toBeInTheDocument();
    expect(textarea).toHaveValue('重复请求');
  });

  it('renders unknown runs as recoverable instead of successful', async () => {
    seedMockCoordinator({
      binding: createMockCoordinatorBinding(),
      coordinator: {
        userId: 'agent_coordinator_mock',
        displayName: 'Peri Coordinator',
        kind: 'agent',
      },
      runs: [
        createMockCoordinatorRun({
          status: 'unknown',
          errorCode: 'RECONNECT_TIMEOUT',
          startedAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      ],
    });
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    expect((await screen.findAllByText('状态未知')).length).toBeGreaterThan(0);
    expect(screen.getByText(/状态未知不是成功/)).toBeInTheDocument();
    expect(screen.getByLabelText('发给 Coordinator')).toBeDisabled();
    const runs = screen.getByRole('region', { name: /运行记录/ });
    expect(within(runs).queryByText('已完成')).not.toBeInTheDocument();
  });

  it('does not show another requester binding or watch controls', async () => {
    seedMockCoordinator({
      binding: createMockCoordinatorBinding({ requestingUserId: 'user_lin_ke' }),
      coordinator: {
        userId: 'agent_other_coordinator',
        displayName: '林可 的 Coordinator',
        kind: 'agent',
      },
    });
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    expect(await screen.findByRole('button', { name: '启用 Coordinator' })).toBeInTheDocument();
    expect(screen.queryByText('群聊观察')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /打开私聊/ })).not.toBeInTheDocument();
    expect(screen.getByText(/只对该发起人可见/)).toBeInTheDocument();
  });

  it('sends watch changes only for the requester binding', async () => {
    const user = userEvent.setup();
    let watchBody: Record<string, unknown> | null = null;
    seedActiveCoordinator();
    server.use(
      http.put('*/api/projects/:projectId/coordinator/watches/:roomId', async ({ request }) => {
        watchBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          watches: [
            {
              bindingId: 'cb_mock',
              roomId: 'room_peri_close',
              mode: 'mentions',
              enabled: true,
              lastEventSeq: '0',
              lastObservedAt: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        });
      }),
    );
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    const toggle = await screen.findByRole('checkbox', {
      name: '观察 Peri 近端收口（非 V6）',
    });
    await user.click(toggle);

    await waitFor(() => {
      expect(watchBody).toEqual({ enabled: true, mode: 'mentions' });
    });
    expect(await screen.findByText('已观察')).toBeInTheDocument();
  });

  it('toggles event-driven board triage from the requester card', async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    seedActiveCoordinator();
    server.use(
      http.patch('*/api/projects/:projectId/coordinator/proactive', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          binding: createMockCoordinatorBinding({ proactiveEnabled: false }),
          proactive: {
            enabled: false,
            pendingEvents: 0,
            lastEventAt: null,
            runsLastHour: 0,
            lastRunAt: null,
            windowSeconds: 20,
            runsPerHour: 6,
          },
        });
      }),
    );
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    expect(await screen.findByText('Board 自动整理')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '关闭自动整理' }));

    await waitFor(() => {
      expect(body).toEqual({ enabled: false });
    });
    expect(await screen.findByText('已关闭 Board 自动整理')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开启自动整理' })).toBeInTheDocument();
  });

  it('disables enable actions when the account lacks network:write', async () => {
    server.use(
      http.get('*/api/me', () =>
        HttpResponse.json({
          ...mockMe,
          scopes: ['network:read', 'task:read', 'task:write', 'file:read'],
        }),
      ),
    );
    renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    const button = await screen.findByRole('button', { name: '启用 Coordinator' });
    expect(button).toBeDisabled();
    expect(screen.getAllByText('当前账号缺少 network:write 权限。').length).toBeGreaterThan(0);
  });
});
