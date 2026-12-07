import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppShell } from '@/features/shell/components/app-shell';
import { mockProjects } from '@/lib/mock/fixtures';
import {
  getRoomDetail,
  leaveMockRoom,
  markMockRoomRead,
  resetNetworkState,
} from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';

function renderShell(initialPath: string) {
  resetNetworkState();
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: <AppShell />,
        children: [
          { index: true, element: <div>首页内容占位</div> },
          { path: 'projects', element: <div>项目内容占位</div> },
          { path: 'projects/:projectId', element: <div>项目详情占位</div> },
          { path: 'projects/:projectId/:section', element: <div>项目分区占位</div> },
          { path: 'messages', element: <div>消息内容占位</div> },
          { path: 'messages/:roomId', element: <div>会话内容占位</div> },
        ],
      },
    ],
    { initialEntries: [initialPath] },
  );

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  return { router, queryClient };
}

describe('Shell actions', () => {
  it('creates a project with a trimmed payload and a stable request id', async () => {
    const user = userEvent.setup();
    let createBody: Record<string, unknown> | null = null;

    server.use(
      http.post('*/api/projects', async ({ request }) => {
        createBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            project: {
              project: {
                id: 'prj_created',
                name: '新项目',
                description: '交付描述',
                status: 'active',
                role: 'owner',
                updatedAt: new Date().toISOString(),
              },
              members: [],
              rooms: [],
            },
            replayed: false,
          },
          { status: 201 },
        );
      }),
    );

    renderShell('/projects');
    await user.click(await screen.findByRole('button', { name: '新建项目' }));

    const dialog = await screen.findByRole('dialog', { name: '新建项目' });
    await user.type(within(dialog).getByLabelText(/项目名称/), '  新项目  ');
    await user.type(within(dialog).getByLabelText(/项目描述/), '交付描述');
    await user.click(await within(dialog).findByRole('checkbox', { name: '选择 林可' }));
    await user.click(within(dialog).getByRole('button', { name: '创建项目' }));

    await waitFor(() => {
      expect(createBody).toMatchObject({
        name: '新项目',
        description: '交付描述',
        createGroup: { title: '新项目', memberUserIds: ['user_lin_ke'] },
      });
    });
    expect(createBody?.['requestId']).toMatch(/^[0-9a-f-]{36}$/);

    expect(await screen.findByText('项目分区占位')).toBeInTheDocument();
    expect(await screen.findByText('项目「新项目」已创建，项目群已就绪')).toBeInTheDocument();
  });

  it('opens a direct conversation from the contact list', async () => {
    const user = userEvent.setup();
    let directBody: Record<string, unknown> | null = null;

    server.use(
      http.post('*/api/network/rooms/direct', async ({ request }) => {
        directBody = (await request.json()) as Record<string, unknown>;
        const room = getRoomDetail('room_lin_ke');
        return HttpResponse.json({ room });
      }),
    );

    renderShell('/projects');
    await user.click(await screen.findByRole('button', { name: '发起会话' }));

    const dialog = await screen.findByRole('dialog', { name: '发起会话' });
    await user.click(await within(dialog).findByRole('button', { name: /林可/ }));

    await waitFor(() => {
      expect(directBody).toEqual({ peerUserId: 'user_lin_ke' });
    });
    expect(await screen.findByText('会话内容占位')).toBeInTheDocument();
    expect(await screen.findByText('已打开与 林可 的会话')).toBeInTheDocument();
  });

  it('offers project shortcuts from the row menu', async () => {
    const user = userEvent.setup();
    const project = mockProjects[0];
    if (project === undefined) throw new Error('Mock project fixture missing');

    renderShell('/projects');
    await user.click(await screen.findByRole('button', { name: `项目操作：${project.name}` }));

    expect(await screen.findByRole('menuitem', { name: /打开项目/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Board' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /成员/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /资料库/ })).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: 'Board' }));
    expect(await screen.findByText('项目分区占位')).toBeInTheDocument();
  });

  it('marks a room read with its head sequence', async () => {
    const user = userEvent.setup();
    let readBody: Record<string, unknown> | null = null;

    server.use(
      http.post('*/api/network/rooms/:roomId/read', async ({ params, request }) => {
        readBody = (await request.json()) as Record<string, unknown>;
        const result = markMockRoomRead(String(params['roomId']), String(readBody['lastReadSeq']));
        if (result === null) {
          return HttpResponse.json(
            { error: { code: 'NOT_FOUND', message: 'Room not found' } },
            { status: 404 },
          );
        }
        return HttpResponse.json(result);
      }),
    );

    renderShell('/messages/room_peri_agent');
    await user.click(await screen.findByRole('button', { name: '会话操作：Peri' }));
    await user.click(await screen.findByRole('menuitem', { name: '标记已读' }));

    await waitFor(() => {
      expect(readBody).toEqual({ lastReadSeq: '54' });
    });
    expect(await screen.findByText('已标记为已读')).toBeInTheDocument();
  });

  it('confirms before leaving a room and returns to the room list', async () => {
    const user = userEvent.setup();
    let leaveRoomId: string | null = null;

    server.use(
      http.post('*/api/network/rooms/:roomId/leave', ({ params }) => {
        leaveRoomId = String(params['roomId']);
        const result = leaveMockRoom(leaveRoomId);
        if (result === null) {
          return HttpResponse.json(
            { error: { code: 'NOT_FOUND', message: 'Room not found' } },
            { status: 404 },
          );
        }
        return HttpResponse.json(result);
      }),
    );

    renderShell('/messages/room_peri_agent');
    await user.click(await screen.findByRole('button', { name: '会话操作：Peri' }));
    await user.click(await screen.findByRole('menuitem', { name: /离开会话/ }));

    const dialog = await screen.findByRole('dialog', { name: '离开会话' });
    await user.click(within(dialog).getByRole('button', { name: '离开会话' }));

    await waitFor(() => {
      expect(leaveRoomId).toBe('room_peri_agent');
    });
    expect(await screen.findByText('消息内容占位')).toBeInTheDocument();
    expect(await screen.findByText('已离开「Peri」')).toBeInTheDocument();
  });
});
