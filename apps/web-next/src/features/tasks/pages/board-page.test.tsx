import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { createMockTask, listMockTasks, updateMockTask } from '@/lib/mock/project-state';
import { server } from '@/lib/mock/server';

const PROJECT_ID = 'prj_peri_close';

function lane(name: string) {
  return screen.getByRole('region', { name });
}

describe('project board', () => {
  it('renders five status lanes with real task cards and counts', async () => {
    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    expect(await screen.findByRole('heading', { level: 2, name: /Board/ })).toBeInTheDocument();
    expect(await screen.findByText('共 5 条任务')).toBeInTheDocument();

    for (const status of ['待处理', '进行中', '受阻', '已完成', '已关闭']) {
      expect(lane(`${status}泳道`)).toBeInTheDocument();
    }

    expect(within(lane('待处理泳道')).getByText('补齐验收截图')).toBeInTheDocument();
    expect(within(lane('进行中泳道')).getByText('整理迁移清单')).toBeInTheDocument();
    expect(within(lane('受阻泳道')).getByText('数据保留条款复核')).toBeInTheDocument();
    expect(within(lane('已完成泳道')).getByText('关闭旧工单')).toBeInTheDocument();
    expect(within(lane('已关闭泳道')).getByText('整理 #718 发布说明')).toBeInTheDocument();

    expect(within(lane('进行中泳道')).getByText('林可')).toBeInTheDocument();
    expect(within(lane('进行中泳道')).getByText('1/2 · 50%')).toBeInTheDocument();
  });

  it('filters loaded tasks by assignee, source and search', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    await screen.findByText('共 5 条任务');

    await user.selectOptions(screen.getByLabelText('按负责人筛选'), 'user_lin_ke');
    expect(await screen.findByText('显示 1 / 共 5')).toBeInTheDocument();
    expect(screen.getByText('整理迁移清单')).toBeInTheDocument();
    expect(screen.queryByText('补齐验收截图')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '清除' }));
    await user.type(screen.getByLabelText('搜索任务'), '数据保留');
    expect(await screen.findByText('显示 1 / 共 5')).toBeInTheDocument();
    expect(screen.getByText('数据保留条款复核')).toBeInTheDocument();
    expect(screen.queryByText('整理迁移清单')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '清除' }));
    expect(await screen.findByText('共 5 条任务')).toBeInTheDocument();
  });

  it('shows the 200-row cap warning', async () => {
    const base = listMockTasks(PROJECT_ID)[0];
    if (base === undefined) throw new Error('Mock task missing');
    server.use(
      http.get('*/api/projects/:projectId/tasks', () =>
        HttpResponse.json({
          tasks: Array.from({ length: 200 }, (_, index) => ({
            ...base,
            id: `task_cap_${String(index)}`,
            title: `容量任务 ${String(index)}`,
          })),
        }),
      ),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    expect(await screen.findByText(/最多加载 200 条任务/)).toBeInTheDocument();
  });

  it('creates a task with the expected payload and opens its detail', async () => {
    const user = userEvent.setup();
    const payloads: Record<string, unknown>[] = [];
    server.use(
      http.post('*/api/projects/:projectId/tasks', async ({ params, request }) => {
        const payload = (await request.json()) as Record<string, unknown>;
        payloads.push(payload);
        const todos = Array.isArray(payload.todos)
          ? payload.todos
              .filter(
                (item): item is { title: string } =>
                  typeof item === 'object' &&
                  item !== null &&
                  typeof (item as { title?: unknown }).title === 'string',
              )
              .map((item) => ({ title: item.title }))
          : [];
        const task = createMockTask(String(params.projectId), {
          title: String(payload.title),
          description: typeof payload.description === 'string' ? payload.description : null,
          assigneeUserId:
            typeof payload.assigneeUserId === 'string' ? payload.assigneeUserId : null,
          sourceRoomId: typeof payload.sourceRoomId === 'string' ? payload.sourceRoomId : null,
          todos,
        });
        return HttpResponse.json({ task, replayed: false }, { status: 201 });
      }),
    );

    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board`);
    await screen.findByText('共 5 条任务');

    await user.click(screen.getByRole('button', { name: '新建任务' }));
    await user.type(screen.getByLabelText(/任务标题/), '验证 Board 新建任务');
    await user.type(screen.getByLabelText(/初始 Todo/), '拆分子任务');
    await user.selectOptions(screen.getByLabelText('负责人'), 'agent_peri');
    await user.type(screen.getByLabelText('描述'), '验收创建任务的 payload');
    await user.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(payloads).toHaveLength(1);
    });
    const payload = payloads[0];
    if (payload === undefined) throw new Error('Create payload missing');
    expect(payload).toMatchObject({
      title: '验证 Board 新建任务',
      description: '验收创建任务的 payload',
      assigneeUserId: 'agent_peri',
      sourceRoomId: null,
      todos: [{ title: '拆分子任务' }],
    });
    expect(typeof payload.requestId).toBe('string');

    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/tasks\/task_/);
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: '验证 Board 新建任务' }),
    ).toBeInTheDocument();
  });

  it('moves a task through the mobile-friendly menu with its revision', async () => {
    const user = userEvent.setup();
    let patched: Record<string, unknown> | null = null;
    server.use(
      http.patch('*/api/tasks/task_acceptance_shots', async ({ request }) => {
        patched = (await request.json()) as Record<string, unknown>;
        const task = updateMockTask('task_acceptance_shots', {
          revision: String(patched.revision),
          status: 'running',
        });
        return HttpResponse.json({ task });
      }),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/board`);
    await screen.findByText('共 5 条任务');

    await user.click(screen.getByRole('button', { name: '任务操作：补齐验收截图' }));
    const menu = await screen.findByRole('menu');
    await user.click(within(menu).getByRole('menuitem', { name: '进行中' }));

    await waitFor(() => {
      expect(patched).toMatchObject({ revision: '1', status: 'running' });
    });
    expect(await within(lane('进行中泳道')).findByText('补齐验收截图')).toBeInTheDocument();
  });
});
