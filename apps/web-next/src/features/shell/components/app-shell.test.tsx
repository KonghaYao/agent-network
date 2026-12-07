import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppShell } from '@/features/shell/components/app-shell';
import { mockMe, mockProjects, mockRooms } from '@/lib/mock/fixtures';

function renderShell(initialPath: string) {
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
      </TooltipProvider>
    </QueryClientProvider>,
  );

  return { router, queryClient };
}

describe('AppShell', () => {
  it('renders account, projects and rooms from the mocked API', async () => {
    renderShell('/projects/prj_peri_close');

    expect((await screen.findAllByText(mockProjects[0]?.name ?? '')).length).toBeGreaterThan(0);
    expect(
      await screen.findByRole('button', { name: `账号菜单：${mockMe.user.displayName}` }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '退出登录' })).toHaveAttribute('href', '/auth/logout');
    expect(await screen.findByText('项目详情占位')).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '项目上下文' })).not.toBeInTheDocument();
    expect(screen.getByText(mockRooms[0]?.title ?? '')).toBeInTheDocument();
  });

  it('hides the project side panel on the project list and outside project routes', async () => {
    renderShell('/projects');

    expect(await screen.findByText('项目内容占位')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: '项目上下文' })).not.toBeInTheDocument();
    });
  });

  it('uses a full-height, internally scrolled chat layout without the global header', async () => {
    renderShell('/messages');
    expect(await screen.findByText('消息内容占位')).toBeInTheDocument();

    expect(screen.queryByText('Shell 预览')).not.toBeInTheDocument();
    const main = document.getElementById('main-content');
    expect(main).toHaveClass('overflow-hidden');
    expect(main).not.toHaveClass('overflow-y-auto');
  });

  it('opens the mobile navigation sheet', async () => {
    const user = userEvent.setup();
    renderShell('/projects');

    await user.click(screen.getByRole('button', { name: '打开主导航' }));

    const dialog = await screen.findByRole('dialog', { name: '工作空间导航' });
    expect(within(dialog).getByText(mockProjects[0]?.name ?? '')).toBeInTheDocument();
  });
});
