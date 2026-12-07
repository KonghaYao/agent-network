import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { server } from '@/lib/mock/server';

const PROJECT_ID = 'prj_peri_close';

describe('project activity', () => {
  it('renders the real activity timeline with mapped actions and details', async () => {
    renderProjectAt(`/projects/${PROJECT_ID}/activity`);

    expect(await screen.findByText('更新了任务')).toBeInTheDocument();
    expect(screen.getByText('完成了任务')).toBeInTheDocument();
    expect(screen.getByText('邀请了项目成员')).toBeInTheDocument();
    expect(screen.getByText('创建了项目')).toBeInTheDocument();
    expect(screen.getByText('待处理 → 进行中')).toBeInTheDocument();
    expect(screen.getAllByText('林可').length).toBeGreaterThan(0);
    expect(screen.getByText('“整理迁移清单”')).toBeInTheDocument();
  });

  it('shows the empty state for a project without events', async () => {
    server.use(
      http.get('*/api/projects/:projectId/activity', () => HttpResponse.json({ activity: [] })),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/activity`);

    expect(await screen.findByText('这个项目还没有任务或成员事件。')).toBeInTheDocument();
  });

  it('shows a retryable error state when activity fails', async () => {
    server.use(
      http.get('*/api/projects/:projectId/activity', () =>
        HttpResponse.json(
          { error: { code: 'UNAVAILABLE', message: 'Activity unavailable' } },
          { status: 500 },
        ),
      ),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/activity`);

    expect(await screen.findByText('Activity 加载失败')).toBeInTheDocument();
    expect(screen.getByText('Activity unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
