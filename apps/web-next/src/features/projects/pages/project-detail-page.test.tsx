import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { mockProjects } from '@/lib/mock/fixtures';
import { server } from '@/lib/mock/server';

const project = mockProjects[0];
if (project === undefined) throw new Error('Mock project fixture missing');

describe('project detail layout', () => {
  it('renders the chat workspace and defaults /projects/:id to Board in the right pane', async () => {
    const { router } = renderProjectAt(`/projects/${project.id}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: project.name }),
    ).toBeInTheDocument();
    expect(screen.getByText('5 名成员')).toBeInTheDocument();

    expect(screen.getByRole('tab', { name: 'Peri 近端收口（非 V6）' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Board' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '资料库' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '成员' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '活动' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Coordinator' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Groups' })).not.toBeInTheDocument();

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/projects/${project.id}/board`);
    });
    expect(await screen.findByRole('heading', { level: 2, name: /Board/ })).toBeInTheDocument();
    expect(screen.getByText(/5 个状态分组/)).toBeInTheDocument();
  });

  it('shows the access card for a missing or unauthorized project', async () => {
    server.use(
      http.get('*/api/projects/:projectId', () =>
        HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'Project not found' } },
          { status: 404 },
        ),
      ),
    );

    renderProjectAt('/projects/prj_missing');

    expect(await screen.findByText('项目不存在或无权访问')).toBeInTheDocument();
    expect(screen.queryByText(project.name)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /返回项目列表/ })).toHaveAttribute('href', '/projects');
  });

  it('offers invitation acceptance only on a 404 project with an invitation id', async () => {
    const user = userEvent.setup();
    let acceptedPath: string | null = null;
    server.use(
      http.get('*/api/projects/:projectId', () =>
        HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'Project not found' } },
          { status: 404 },
        ),
      ),
      http.post('*/api/projects/:projectId/invitations/:invitationId/accept', ({ request }) => {
        acceptedPath = new URL(request.url).pathname;
        return HttpResponse.json({
          member: {
            userId: 'user_grok_build',
            displayName: 'Grok Build',
            kind: 'human',
            role: 'member',
            joinedAt: new Date().toISOString(),
          },
        });
      }),
    );

    renderProjectAt('/projects/prj_invited?invitation=inv_test');

    expect(await screen.findByText('加入项目')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /接受邀请/ }));

    await waitFor(() => {
      expect(acceptedPath).toBe('/api/projects/prj_invited/invitations/inv_test/accept');
    });
    expect(await screen.findByText('已加入项目')).toBeInTheDocument();
  });

  it('keeps the project header for an unknown section', async () => {
    renderProjectAt(`/projects/${project.id}/not-a-section`);

    expect(
      await screen.findByRole('heading', { level: 1, name: project.name }),
    ).toBeInTheDocument();
    expect(screen.getByText('项目分区不存在')).toBeInTheDocument();
  });
});
