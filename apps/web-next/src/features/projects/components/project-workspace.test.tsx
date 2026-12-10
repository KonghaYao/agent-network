import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { createMockCoordinatorBinding, seedMockCoordinator } from '@/lib/mock/coordinator-state';
import { getMockProjectDetail } from '@/lib/mock/project-state';
import { server } from '@/lib/mock/server';

const PROJECT_ID = 'prj_peri_close';
const GROUP_TITLE = 'Peri 近端收口（非 V6）';

function withSecondRoom(): void {
  const detail = getMockProjectDetail(PROJECT_ID);
  const room = detail?.rooms[0];
  if (detail === null || room === undefined) throw new Error('Mock project fixture missing');
  server.use(
    http.get(`*/api/projects/${PROJECT_ID}`, () =>
      HttpResponse.json({
        ...detail,
        rooms: [
          room,
          {
            roomId: 'room_web_next',
            roomKind: 'group',
            title: 'WebNext 前端重写',
            linkedAt: room.linkedAt,
          },
        ],
      }),
    ),
  );
}

function seedCoordinator(): void {
  seedMockCoordinator({
    binding: createMockCoordinatorBinding(),
    coordinator: {
      userId: 'agent_coordinator_mock',
      displayName: 'Grok Build 的 Coordinator',
      kind: 'agent',
    },
  });
}

describe('project chat workspace', () => {
  it('renders group tabs in the middle and project surfaces in the right pane', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board`);

    const groupTab = await screen.findByRole('tab', { name: GROUP_TITLE });
    expect(groupTab).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByLabelText('消息正文')).toBeInTheDocument();

    const panel = await screen.findByRole('complementary', { name: '项目上下文' });
    expect(within(panel).getByText('5 名成员')).toBeInTheDocument();

    await user.click(within(panel).getByRole('link', { name: '资料库' }));
    expect(router.state.location.pathname).toBe(`/projects/${PROJECT_ID}/library`);
    const table = await within(panel).findByRole('table');
    expect(within(table).getByRole('button', { name: 'Research' })).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: '资料库' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('keeps the meeting entry reachable in the embedded group chat', async () => {
    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    expect(await screen.findByRole('button', { name: '会议' })).toBeInTheDocument();
  });

  it('switches, closes and reopens group tabs', async () => {
    const user = userEvent.setup();
    withSecondRoom();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board`);

    const first = await screen.findByRole('tab', { name: GROUP_TITLE });
    const second = await screen.findByRole('tab', { name: 'WebNext 前端重写' });
    expect(first).toHaveAttribute('aria-selected', 'true');

    await user.click(second);
    await waitFor(() => {
      expect(router.state.location.search).toBe('?room=room_web_next');
    });
    expect(second).toHaveAttribute('aria-selected', 'true');

    await user.click(screen.getByRole('button', { name: '关闭 WebNext 前端重写' }));
    await waitFor(() => {
      expect(router.state.location.search).toBe('?room=room_peri_close');
    });
    expect(screen.queryByRole('tab', { name: 'WebNext 前端重写' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '打开更多群聊' }));
    await user.click(await screen.findByRole('menuitem', { name: 'WebNext 前端重写' }));
    expect(await screen.findByRole('tab', { name: 'WebNext 前端重写' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('maps legacy section URLs to the right pane without a 404', async () => {
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/members`);

    const panel = await screen.findByRole('complementary', { name: '项目上下文' });
    expect(within(panel).getByRole('link', { name: '成员' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(await within(panel).findByRole('button', { name: '邀请成员' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/projects/${PROJECT_ID}/members`);
  });

  it('accepts the ?pane= alias and redirects to the pane path', async () => {
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}?pane=library`);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/projects/${PROJECT_ID}/library`);
    });
    const panel = await screen.findByRole('complementary', { name: '项目上下文' });
    expect(await within(panel).findByRole('table')).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('maps the legacy coordinator URL to the Coordinator chat tab', async () => {
    seedCoordinator();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/coordinator`);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/projects/${PROJECT_ID}/board`);
    });
    expect(router.state.location.search).toBe('?room=coordinator');
    const coordinatorTab = await screen.findByRole('tab', { name: 'Coordinator' });
    expect(coordinatorTab).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('Grok Build 的 Coordinator')).toBeInTheDocument();
  });

  it('shows a concise empty state and can open Coordinator for retry', async () => {
    const user = userEvent.setup();
    renderProjectAt('/projects/prj_docs/board');

    expect(await screen.findByText('这个项目还没有群聊')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '启用 Coordinator' }));
    expect(await screen.findByRole('button', { name: '启用 Coordinator' })).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: 'Coordinator' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});
