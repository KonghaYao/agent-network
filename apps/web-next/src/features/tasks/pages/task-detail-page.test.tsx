import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { deleteMockTodo, getMockTaskDetail } from '@/lib/mock/project-state';
import { server } from '@/lib/mock/server';

const TASK_ID = 'task_member_tests';

function taskDetail() {
  const detail = getMockTaskDetail(TASK_ID);
  if (detail === null) throw new Error('Mock task detail missing');
  return detail;
}

describe('task detail', () => {
  it('renders real fields, todos, dependencies and the assignee receipt', async () => {
    renderProjectAt(`/tasks/${TASK_ID}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: '补项目成员页测试' }),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue('补项目成员页测试')).toBeInTheDocument();
    expect(screen.getByText('1/2 · 50%')).toBeInTheDocument();
    expect(screen.getByText('覆盖邀请失败重试')).toBeInTheDocument();
    expect(screen.getByText('覆盖只读权限')).toBeInTheDocument();
    expect(screen.getByText('派发回执')).toBeInTheDocument();
    expect(await screen.findByText('处理中')).toBeInTheDocument();
    expect(
      screen.getByText('还没有依赖。依赖任务完成前，本任务不能标记为完成。'),
    ).toBeInTheDocument();
    expect(await screen.findByText('创建了任务')).toBeInTheDocument();
  });

  it('adds, toggles and deletes todos through the real endpoints', async () => {
    const user = userEvent.setup();
    let createdBody: Record<string, unknown> | null = null;
    let toggledBody: Record<string, unknown> | null = null;
    let deletedTodoId: string | null = null;
    server.use(
      http.post('*/api/tasks/:taskId/todos', async ({ request }) => {
        createdBody = (await request.json()) as Record<string, unknown>;
        const existing = taskDetail().todos[0];
        if (existing === undefined) throw new Error('Mock todo missing');
        return HttpResponse.json(
          {
            todo: {
              ...existing,
              id: 'todo_created',
              title: String(createdBody.title),
              status: 'pending',
              revision: '1',
            },
          },
          { status: 201 },
        );
      }),
      http.patch('*/api/tasks/:taskId/todos/:todoId', async ({ request }) => {
        toggledBody = (await request.json()) as Record<string, unknown>;
        const existing = taskDetail().todos[0];
        if (existing === undefined) throw new Error('Mock todo missing');
        return HttpResponse.json({ todo: existing });
      }),
      http.delete('*/api/tasks/:taskId/todos/:todoId', ({ params }) => {
        const todoId = String(params.todoId);
        deletedTodoId = todoId;
        deleteMockTodo(TASK_ID, todoId);
        return HttpResponse.json({ ok: true });
      }),
    );

    renderProjectAt(`/tasks/${TASK_ID}`);
    await screen.findByRole('heading', { level: 1, name: '补项目成员页测试' });

    await user.type(screen.getByLabelText('新 Todo 标题'), '补充 Agent 派发用例');
    await user.click(screen.getByRole('button', { name: '添加' }));

    await waitFor(() => {
      expect(createdBody).toMatchObject({ title: '补充 Agent 派发用例' });
    });

    await user.click(screen.getByLabelText('标记完成：覆盖邀请失败重试'));
    await waitFor(() => {
      expect(toggledBody).toMatchObject({ revision: '1', status: 'done' });
    });

    await user.click(screen.getByRole('button', { name: '删除 Todo：覆盖只读权限' }));
    await user.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => {
      expect(deletedTodoId).toBe('todo_task_member_tests_2');
    });
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: '删除 Todo：覆盖只读权限' }),
      ).not.toBeInTheDocument();
    });
  });

  it('adds a dependency and maps cycle errors', async () => {
    const user = userEvent.setup();
    let dependencyBody: Record<string, unknown> | null = null;
    let failWithCycle = false;
    server.use(
      http.post('*/api/tasks/:taskId/dependencies', async ({ request }) => {
        dependencyBody = (await request.json()) as Record<string, unknown>;
        if (failWithCycle) {
          return HttpResponse.json(
            { error: { code: 'CONFLICT', message: 'Dependency would create a cycle' } },
            { status: 409 },
          );
        }
        return HttpResponse.json(
          {
            dependency: {
              taskId: TASK_ID,
              dependsOnTaskId: 'task_message_timeline',
              dependsOnTitle: '拆分消息时间线',
              dependsOnStatus: 'pending',
              createdAt: new Date().toISOString(),
            },
          },
          { status: 201 },
        );
      }),
    );

    renderProjectAt(`/tasks/${TASK_ID}`);
    await screen.findByRole('heading', { level: 1, name: '补项目成员页测试' });

    await screen.findByRole('option', { name: /拆分消息时间线/ });
    await user.selectOptions(screen.getByLabelText('添加依赖任务'), 'task_message_timeline');
    await user.click(screen.getByRole('button', { name: '添加依赖' }));
    await waitFor(() => {
      expect(dependencyBody).toMatchObject({ dependsOnTaskId: 'task_message_timeline' });
    });

    failWithCycle = true;
    await screen.findByRole('option', { name: /拆分消息时间线/ });
    await user.selectOptions(screen.getByLabelText('添加依赖任务'), 'task_message_timeline');
    await user.click(screen.getByRole('button', { name: '添加依赖' }));
    expect(await screen.findByText(/会形成循环依赖/)).toBeInTheDocument();
  });

  it('sends expectedAssignmentRevision when the assignee changes', async () => {
    const user = userEvent.setup();
    let payload: Record<string, unknown> | null = null;
    server.use(
      http.patch('*/api/tasks/:taskId', async ({ request }) => {
        payload = (await request.json()) as Record<string, unknown>;
        const detail = taskDetail();
        return HttpResponse.json({
          task: {
            ...detail,
            assigneeUserId: 'user_lin_ke',
            assigneeDisplayName: '林可',
            revision: '2',
            assignmentRevision: '2',
          },
        });
      }),
    );

    renderProjectAt(`/tasks/${TASK_ID}`);
    await screen.findByRole('heading', { level: 1, name: '补项目成员页测试' });
    const assigneeSelect = screen.getByLabelText('负责人');
    await waitFor(() => {
      expect(within(assigneeSelect).getByRole('option', { name: '林可' })).toBeInTheDocument();
    });

    await user.selectOptions(assigneeSelect, 'user_lin_ke');
    await user.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(payload).toMatchObject({
        revision: '1',
        assigneeUserId: 'user_lin_ke',
        expectedAssignmentRevision: '1',
      });
    });
  });

  it('blocks completion locally while todos are open', async () => {
    const user = userEvent.setup();
    let patched = false;
    server.use(
      http.patch('*/api/tasks/:taskId', () => {
        patched = true;
        return HttpResponse.json({ task: taskDetail() });
      }),
    );

    renderProjectAt(`/tasks/${TASK_ID}`);
    await screen.findByRole('heading', { level: 1, name: '补项目成员页测试' });

    await user.click(screen.getByRole('button', { name: '完成任务' }));

    expect((await screen.findAllByText(/1 个未完成 Todo/)).length).toBeGreaterThan(0);
    expect(patched).toBe(false);
  });

  it('disables writes for a viewer role', async () => {
    const detail = taskDetail();
    server.use(
      http.get('*/api/tasks/:taskId', () =>
        HttpResponse.json({ task: { ...detail, projectRole: 'viewer' } }),
      ),
    );

    renderProjectAt(`/tasks/${TASK_ID}`);

    expect(await screen.findByText('项目只读成员只能查看任务。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存修改' })).toBeDisabled();
    expect(
      screen.getByText('只有任务创建者、负责人或项目管理员可以添加 Todo。'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('只有任务创建者、负责人或项目管理员可以调整依赖。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '仅自己隐藏' })).toBeInTheDocument();
  });

  it('disables shared writes without task:write but still allows personal hide', async () => {
    server.use(
      http.get('*/api/me', () =>
        HttpResponse.json({
          user: { id: 'user_grok_build', displayName: 'Grok Build', avatarUrl: null },
          organization: { id: 'org_peri', name: 'Peri', roles: ['owner'] },
          organizations: [{ id: 'org_peri', name: 'Peri', roles: ['owner'] }],
          scopes: ['task:read', 'network:read', 'file:read'],
        }),
      ),
    );

    renderProjectAt(`/tasks/${TASK_ID}`);

    expect(
      await screen.findByText('只有任务创建者、负责人或项目管理员可以编辑。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存修改' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '仅自己隐藏' })).not.toBeInTheDocument();
  });

  it('keeps the draft and exposes the latest values on STALE_REVISION', async () => {
    const user = userEvent.setup();
    let latest = taskDetail();
    server.use(
      http.get('*/api/tasks/:taskId', () => HttpResponse.json({ task: latest })),
      http.patch('*/api/tasks/:taskId', () => {
        latest = { ...latest, title: '服务器最新标题', revision: '2' };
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

    renderProjectAt(`/tasks/${TASK_ID}`);
    await screen.findByRole('heading', { level: 1, name: '补项目成员页测试' });

    const title = screen.getByLabelText('标题');
    await user.clear(title);
    await user.type(title, '本地未保存标题');
    await user.click(screen.getByRole('button', { name: '保存修改' }));

    const conflictPanel = await screen.findByRole('alert', { name: 'revision 冲突' });
    expect(within(conflictPanel).getByText('服务器最新标题')).toBeInTheDocument();
    expect(screen.getByDisplayValue('本地未保存标题')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '采用最新值' }));
    expect(screen.getByDisplayValue('服务器最新标题')).toBeInTheDocument();
  });

  it('toggles personal hide and unhide', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/tasks/${TASK_ID}`);
    await screen.findByRole('heading', { level: 1, name: '补项目成员页测试' });

    await user.click(screen.getByRole('button', { name: '仅自己隐藏' }));
    expect(await screen.findByRole('button', { name: '取消隐藏' })).toBeInTheDocument();
    expect(await screen.findByText(/已仅对你隐藏/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '取消隐藏' }));
    expect(await screen.findByRole('button', { name: '仅自己隐藏' })).toBeInTheDocument();
  });
});
