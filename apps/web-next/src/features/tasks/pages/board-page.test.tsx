import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import {
  createMockTask,
  listMockTasks,
  updateMockTask,
  updateMockTodo,
} from '@/lib/mock/project-state';
import { server } from '@/lib/mock/server';
import type { TaskView, TodoView } from '@/lib/api/types';

const PROJECT_ID = 'prj_peri_close';

function group(name: string) {
  return screen.getByRole('region', { name: `${name}分组` });
}

function lane(name: string) {
  return screen.getByRole('region', { name });
}

function taskRow(name: string): HTMLElement {
  const row = screen.getByRole('link', { name: new RegExp(name) }).closest('li');
  if (row === null) throw new Error(`Task row missing: ${name}`);
  return row;
}

function todo(id: string, title: string, status: TodoView['status'] = 'pending'): TodoView {
  const now = new Date().toISOString();
  return {
    id,
    taskId: 'task_inline',
    title,
    status,
    assigneeUserId: null,
    assigneeDisplayName: null,
    createdBy: 'user_chen_mo',
    sortKey: `a${id}`,
    revision: '1',
    blockedReason: null,
    closedReason: null,
    createdAt: now,
    updatedAt: now,
    closedAt: status === 'done' || status === 'closed' ? now : null,
  };
}

function taskWithTodos(base: TaskView, todos: readonly TodoView[]): TaskView {
  const done = todos.filter((item) => item.status === 'done').length;
  return {
    ...base,
    id: 'task_inline',
    title: '多 Todo 任务',
    status: 'pending',
    todos,
    todoCount: todos.length,
    doneTodoCount: done,
    progress: { total: todos.length, done, percent: Math.round((done / todos.length) * 100) },
  };
}

describe('project board', () => {
  it('renders a grouped list by default with counts, row fields and collapsible groups', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    expect(await screen.findByRole('heading', { level: 2, name: /Board/ })).toBeInTheDocument();
    expect(await screen.findByText('共 5 条任务')).toBeInTheDocument();
    expect(screen.getByText(/5 个状态分组/)).toBeInTheDocument();

    for (const status of ['待处理', '进行中', '受阻', '已完成', '已关闭']) {
      expect(group(status)).toBeInTheDocument();
    }

    const pending = group('待处理');
    const pendingHeader = within(pending).getByRole('button', { name: /待处理/ });
    expect(pendingHeader).toHaveAttribute('aria-expanded', 'true');
    expect(pendingHeader).toHaveTextContent(/待处理\s*1/);
    expect(within(pending).getByText('补齐验收截图')).toBeInTheDocument();
    expect(within(pending).getAllByText('陈默').length).toBeGreaterThan(0);
    expect(within(pending).getByText('补充桌面端截图')).toBeInTheDocument();

    const running = group('进行中');
    expect(within(running).getByText('整理迁移清单')).toBeInTheDocument();
    expect(within(running).getAllByText('林可').length).toBeGreaterThan(0);
    expect(within(running).getByText('整理两端差异清单')).toBeInTheDocument();
    expect(within(running).getByText('与 QA 对齐回归范围')).toBeInTheDocument();
    expect(within(running).getByText('Peri 近端收口（非 V6）')).toBeInTheDocument();
    expect(within(running).getByText('1/2')).toBeInTheDocument();
    expect(within(running).getByText(/分钟/)).toBeInTheDocument();

    expect(within(group('受阻')).getByText(/受阻：等待法务确认/)).toBeInTheDocument();
    expect(within(group('已关闭')).getByText(/关闭：已并入发布说明汇总/)).toBeInTheDocument();

    await user.click(pendingHeader);
    expect(pendingHeader).toHaveAttribute('aria-expanded', 'false');
    expect(within(pending).queryByText('补齐验收截图')).not.toBeInTheDocument();
    expect(pendingHeader).toHaveTextContent(/待处理\s*1/);

    await user.click(pendingHeader);
    expect(pendingHeader).toHaveAttribute('aria-expanded', 'true');
    expect(within(pending).getByText('补齐验收截图')).toBeInTheDocument();
  });

  it('opens task detail from a list row', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board`);

    await screen.findByText('共 5 条任务');
    await user.click(within(group('进行中')).getByRole('link', { name: /整理迁移清单/ }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/tasks/task_migration_list');
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: '整理迁移清单' }),
    ).toBeInTheDocument();
  });

  it('opens task detail from a focused row with the keyboard', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board`);

    await screen.findByText('共 5 条任务');
    within(group('进行中'))
      .getByRole('link', { name: /整理迁移清单/ })
      .focus();
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/tasks/task_migration_list');
    });
  });

  it('renders inline todos and toggles one optimistically without opening detail', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board`);

    await screen.findByText('共 5 条任务');
    const running = group('进行中');
    const row = taskRow('整理迁移清单');
    expect(within(row).getByText('整理两端差异清单')).toBeInTheDocument();
    expect(within(row).getByText('与 QA 对齐回归范围')).toBeInTheDocument();
    expect(within(row).getByText('1/2')).toBeInTheDocument();

    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    server.use(
      http.patch('*/api/tasks/:taskId/todos/:todoId', async ({ params, request }) => {
        const body = (await request.json()) as {
          readonly revision: string;
          readonly status: TodoView['status'];
        };
        await requestGate;
        const updated = updateMockTodo(String(params.taskId), String(params.todoId), {
          revision: body.revision,
          status: body.status,
        });
        if (!('id' in updated)) {
          return HttpResponse.json(
            { error: { code: updated.code, message: updated.message } },
            { status: updated.status },
          );
        }
        return HttpResponse.json({ todo: updated });
      }),
    );

    const checkbox = within(row).getByRole('checkbox', {
      name: '标记完成：与 QA 对齐回归范围',
    });
    await user.click(checkbox);

    // The list cache flips before the PATCH resolves; the row stays on Board.
    await waitFor(() => {
      expect(checkbox).toBeChecked();
    });
    expect(within(row).getByText('2/2')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/projects/${PROJECT_ID}/board`);

    releaseRequest();
    await waitFor(() => {
      const refreshed = taskRow('整理迁移清单');
      expect(
        within(refreshed).getByRole('checkbox', { name: '标记未完成：与 QA 对齐回归范围' }),
      ).toBeChecked();
      expect(within(refreshed).getByText('2/2')).toBeInTheDocument();
    });
    expect(within(running).getByText('与 QA 对齐回归范围')).toBeInTheDocument();
  });

  it('rolls back an inline todo and shows a toast when the update fails', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board`);

    await screen.findByText('共 5 条任务');
    const row = taskRow('整理迁移清单');
    const checkbox = within(row).getByRole('checkbox', {
      name: '标记完成：与 QA 对齐回归范围',
    });

    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    server.use(
      http.patch('*/api/tasks/:taskId/todos/:todoId', async () => {
        await requestGate;
        return HttpResponse.json(
          {
            error: {
              code: 'STALE_REVISION',
              message: 'The record changed; reload before retrying',
            },
          },
          { status: 409 },
        );
      }),
    );

    await user.click(checkbox);
    await waitFor(() => {
      expect(checkbox).toBeChecked();
    });
    releaseRequest();

    await waitFor(() => {
      expect(checkbox).not.toBeChecked();
    });
    expect(
      await screen.findByText(
        '其他人刚刚修改过这条记录，已保留你的输入。请采用最新值或基于最新值重试。',
      ),
    ).toBeInTheDocument();
    expect(within(row).getByText('1/2')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/projects/${PROJECT_ID}/board`);
  });

  it('disables inline todos for closed tasks and explains why', async () => {
    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    await screen.findByText('共 5 条任务');
    const row = taskRow('整理 #718 发布说明');
    const checkbox = within(row).getByRole('checkbox', { name: '标记未完成：合并发布说明' });
    expect(checkbox).toBeDisabled();
    expect(checkbox).toHaveAttribute('title', '任务已关闭，Todo 只读');
    expect(within(row).getByText('任务已关闭，Todo 只读')).toBeInTheDocument();
  });

  it('disables inline todos when the caller may see but not edit the task', async () => {
    const base = listMockTasks('prj_agent_ops')[0];
    if (base === undefined) throw new Error('Mock task missing');
    const otherTodo = todo('todo_other_member', '别人的 Todo');
    server.use(
      http.get('*/api/projects/:projectId/tasks', () =>
        HttpResponse.json({
          tasks: [
            {
              ...base,
              id: 'task_other_member',
              title: '别人的任务',
              createdBy: 'user_chen_mo',
              assigneeUserId: 'user_lin_ke',
              assigneeDisplayName: '林可',
              status: 'running',
              todos: [otherTodo],
              todoCount: 1,
              doneTodoCount: 0,
              progress: { total: 1, done: 0, percent: 0 },
            },
          ],
        }),
      ),
    );

    renderProjectAt('/projects/prj_agent_ops/board');

    const row = await screen.findByRole('link', { name: /别人的任务/ }).then((link) => {
      const item = link.closest('li');
      if (item === null) throw new Error('Task row missing');
      return item;
    });
    const checkbox = within(row).getByRole('checkbox', { name: '标记完成：别人的 Todo' });
    expect(checkbox).toBeDisabled();
    expect(
      within(row).getByText('只有任务创建者、负责人、Todo 负责人或项目管理员可以勾选'),
    ).toBeInTheDocument();
  });

  it('collapses long inline todo lists and expands them on demand', async () => {
    const user = userEvent.setup();
    const base = listMockTasks(PROJECT_ID)[0];
    if (base === undefined) throw new Error('Mock task missing');
    const todos = [
      todo('todo_1', '步骤一'),
      todo('todo_2', '步骤二'),
      todo('todo_3', '步骤三'),
      todo('todo_4', '步骤四'),
      todo('todo_5', '步骤五'),
    ];
    server.use(
      http.get('*/api/projects/:projectId/tasks', () =>
        HttpResponse.json({ tasks: [taskWithTodos(base, todos)] }),
      ),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    expect(await screen.findByText('多 Todo 任务')).toBeInTheDocument();
    expect(screen.getByText('步骤一')).toBeInTheDocument();
    expect(screen.getByText('步骤三')).toBeInTheDocument();
    expect(screen.queryByText('步骤四')).not.toBeInTheDocument();

    const expand = screen.getByRole('button', { name: '展开更多（+2）' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    await user.click(expand);

    expect(screen.getByText('步骤四')).toBeInTheDocument();
    expect(screen.getByText('步骤五')).toBeInTheDocument();
    const collapse = screen.getByRole('button', { name: '收起' });
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    await user.click(collapse);

    expect(screen.queryByText('步骤四')).not.toBeInTheDocument();
    expect(screen.queryByText('步骤五')).not.toBeInTheDocument();
  });

  it('does not render an empty todo block for tasks without todos', async () => {
    const base = listMockTasks(PROJECT_ID)[0];
    if (base === undefined) throw new Error('Mock task missing');
    server.use(
      http.get('*/api/projects/:projectId/tasks', () =>
        HttpResponse.json({
          tasks: [
            {
              ...base,
              id: 'task_no_todos',
              title: '无 Todo 任务',
              todos: [],
              todoCount: 0,
              doneTodoCount: 0,
              progress: null,
            },
          ],
        }),
      ),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    expect(await screen.findByText('无 Todo 任务')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: '无 Todo 任务 的 Todo' })).not.toBeInTheDocument();
  });

  it('keeps inline todos rendered at a 390px viewport', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      renderProjectAt(`/projects/${PROJECT_ID}/board`);

      await screen.findByText('共 5 条任务');
      const row = taskRow('整理迁移清单');
      const list = within(row).getByRole('list', { name: '整理迁移清单 的 Todo' });
      expect(list).toHaveClass('min-w-0');
      expect(
        within(row).getByRole('checkbox', { name: '标记完成：与 QA 对齐回归范围' }),
      ).toBeEnabled();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: originalWidth,
      });
    }
  });

  it('filters loaded tasks by assignee, source and search and hides empty groups', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    await screen.findByText('共 5 条任务');

    await user.selectOptions(screen.getByLabelText('按负责人筛选'), 'user_lin_ke');
    expect(await screen.findByText('显示 1 / 共 5')).toBeInTheDocument();
    expect(screen.getByText('整理迁移清单')).toBeInTheDocument();
    expect(screen.queryByText('补齐验收截图')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '待处理分组' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '清除' }));
    await user.selectOptions(screen.getByLabelText('按来源筛选'), 'room_peri_close');
    expect(await screen.findByText('显示 1 / 共 5')).toBeInTheDocument();
    expect(screen.getByText('整理迁移清单')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '受阻分组' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '清除' }));
    await user.type(screen.getByLabelText('搜索任务'), '数据保留');
    expect(await screen.findByText('显示 1 / 共 5')).toBeInTheDocument();
    expect(screen.getByText('数据保留条款复核')).toBeInTheDocument();
    expect(screen.queryByText('整理迁移清单')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '清除' }));
    expect(await screen.findByText('共 5 条任务')).toBeInTheDocument();
  });

  it('switches between the default list and the legacy kanban with the same filters', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    await screen.findByText('共 5 条任务');
    const listButton = screen.getByRole('button', { name: '列表' });
    const boardButton = screen.getByRole('button', { name: '看板' });
    expect(listButton).toHaveAttribute('aria-pressed', 'true');
    expect(boardButton).toHaveAttribute('aria-pressed', 'false');

    await user.type(screen.getByLabelText('搜索任务'), '数据保留');
    expect(await screen.findByText('显示 1 / 共 5')).toBeInTheDocument();

    await user.click(boardButton);
    expect(await screen.findByRole('region', { name: '受阻泳道' })).toBeInTheDocument();
    expect(within(lane('受阻泳道')).getByText('数据保留条款复核')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '受阻分组' })).not.toBeInTheDocument();
    expect(boardButton).toHaveAttribute('aria-pressed', 'true');
    expect(listButton).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/5 个状态泳道/)).toBeInTheDocument();

    await user.click(listButton);
    expect(await screen.findByRole('region', { name: '受阻分组' })).toBeInTheDocument();
    expect(screen.getByText('数据保留条款复核')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '受阻泳道' })).not.toBeInTheDocument();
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

  it('moves a task through the list row menu with its revision', async () => {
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
    expect(within(menu).getByRole('menuitem', { name: '打开详情' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: '仅自己隐藏' })).toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: '进行中' }));

    await waitFor(() => {
      expect(patched).toMatchObject({ revision: '1', status: 'running' });
    });
    expect(await within(group('进行中')).findByText('补齐验收截图')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '待处理分组' })).not.toBeInTheDocument();
  });

  it('hides a task only for the current user from the row menu', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/board`);
    await screen.findByText('共 5 条任务');

    await user.click(screen.getByRole('button', { name: '任务操作：数据保留条款复核' }));
    const menu = await screen.findByRole('menu');
    await user.click(within(menu).getByRole('menuitem', { name: '仅自己隐藏' }));

    expect(await screen.findByText('已仅对你隐藏')).toBeInTheDocument();
    expect(await screen.findByText('共 4 条任务')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '受阻分组' })).not.toBeInTheDocument();
  });

  it('shows the project empty state', async () => {
    server.use(http.get('*/api/projects/:projectId/tasks', () => HttpResponse.json({ tasks: [] })));

    renderProjectAt(`/projects/${PROJECT_ID}/board`);

    expect(await screen.findByText('这个项目还没有任务')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '新建任务' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: '待处理分组' })).not.toBeInTheDocument();
  });

  it('shows the filtered empty state when no task matches', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/board`);
    await screen.findByText('共 5 条任务');

    await user.type(screen.getByLabelText('搜索任务'), '不存在的任务');

    expect(await screen.findByText('没有匹配的任务')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除筛选' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '待处理分组' })).not.toBeInTheDocument();
  });
});
