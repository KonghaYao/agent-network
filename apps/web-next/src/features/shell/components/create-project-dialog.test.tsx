import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { CreateProjectDialog } from '@/features/shell/components/create-project-dialog';
import { server } from '@/lib/mock/server';

function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <CreateProjectDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
      }}
    />
  );
}

function renderDialog() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: '/', element: <Harness /> },
      { path: '/projects/:projectId/*', element: <div>项目工作区</div> },
    ],
    { initialEntries: ['/'] },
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

const CREATED_PROJECT = {
  project: {
    id: 'prj_created',
    organizationId: 'org_peri',
    name: '发布群项目',
    description: null,
    status: 'active' as const,
    createdBy: 'user_grok_build',
    membershipGeneration: '1',
    role: 'owner' as const,
    memberCount: 3,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  members: [],
  rooms: [
    {
      roomId: 'room_created_group',
      roomKind: 'group' as const,
      title: '发布群项目',
      linkedAt: new Date().toISOString(),
    },
  ],
};

describe('create project dialog', () => {
  it('always creates a group named after the project and enables Coordinator', async () => {
    const user = userEvent.setup();
    let createBody: Record<string, unknown> | null = null;
    let coordinatorPath: string | null = null;
    server.use(
      http.post('*/api/projects', async ({ request }) => {
        createBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ project: CREATED_PROJECT, replayed: false }, { status: 201 });
      }),
      http.post('*/api/projects/:projectId/coordinator', ({ params }) => {
        coordinatorPath = `/api/projects/${String(params['projectId'])}/coordinator`;
        return HttpResponse.json({ binding: { id: 'cb_created' }, replayed: false });
      }),
    );

    const { router } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: '新建项目' });
    await user.type(screen.getByLabelText(/项目名称/), '发布群项目');
    await user.click(await screen.findByRole('checkbox', { name: '选择 林可' }));
    await user.click(screen.getByRole('checkbox', { name: '选择 Peri' }));

    expect(
      within(dialog).queryByRole('checkbox', { name: '同时创建项目群聊' }),
    ).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '创建项目' }));

    await waitFor(() => {
      expect(createBody).not.toBeNull();
    });
    expect(createBody).toMatchObject({
      name: '发布群项目',
      memberUserIds: ['user_lin_ke', 'agent_peri'],
      createGroup: {
        title: '发布群项目',
        memberUserIds: ['user_lin_ke', 'agent_peri'],
      },
    });
    expect(String(createBody?.['requestId'])).toMatch(/^[0-9a-f-]{36}$/);

    await waitFor(() => {
      expect(coordinatorPath).toBe('/api/projects/prj_created/coordinator');
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/projects/prj_created/board');
    });
    expect(router.state.location.search).toBe('?room=room_created_group');
    expect(await screen.findByText('项目工作区')).toBeInTheDocument();
    expect(await screen.findByText('项目「发布群项目」已创建，项目群已就绪')).toBeInTheDocument();
  });

  it('requires at least one other member', async () => {
    const user = userEvent.setup();
    let posted = false;
    server.use(
      http.post('*/api/projects', () => {
        posted = true;
        return HttpResponse.json({ project: CREATED_PROJECT, replayed: false }, { status: 201 });
      }),
    );

    renderDialog();
    await screen.findByRole('dialog', { name: '新建项目' });
    await user.type(screen.getByLabelText(/项目名称/), '空群项目');
    await user.click(screen.getByRole('button', { name: '创建项目' }));

    expect(
      await screen.findByText(/至少选择 1 名其他成员：创建者 \+ 1 = 2 人才能建立项目群/),
    ).toBeInTheDocument();
    expect(posted).toBe(false);
  });

  it('keeps the project when Coordinator cannot be enabled and offers a retry path', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/projects', () =>
        HttpResponse.json({ project: CREATED_PROJECT, replayed: false }, { status: 201 }),
      ),
      http.post('*/api/projects/:projectId/coordinator', () =>
        HttpResponse.json(
          { error: { code: 'UNAVAILABLE', message: 'Coordinator unavailable' } },
          { status: 503 },
        ),
      ),
    );

    const { router } = renderDialog();
    await screen.findByRole('dialog', { name: '新建项目' });
    await user.type(screen.getByLabelText(/项目名称/), '发布群项目');
    await user.click(await screen.findByRole('checkbox', { name: '选择 林可' }));
    await user.click(screen.getByRole('button', { name: '创建项目' }));

    expect(await screen.findByText(/项目已创建，但 Coordinator 未能自动开启/)).toBeInTheDocument();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/projects/prj_created/board');
    });
    expect(await screen.findByText('项目工作区')).toBeInTheDocument();
  });
});
