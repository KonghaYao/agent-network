import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useBoardTodoToggle } from '@/features/tasks/hooks/use-board-todo-toggle';
import { canWriteTodo, nextTodoStatus } from '@/features/tasks/lib/task-rules';
import type { ProjectRole, TaskView, TodoView } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';

/** Keep the dense list row short even when a task has many todos. */
const COLLAPSED_TODO_COUNT = 3;

interface TaskRowTodosProps {
  readonly task: TaskView;
  readonly projectRole: ProjectRole;
  readonly currentUserId: string;
  readonly scopes: readonly string[];
}

function todoLockReason(
  task: TaskView,
  todo: TodoView,
  projectRole: ProjectRole,
  currentUserId: string,
  scopes: readonly string[],
): string | null {
  if (task.status === 'closed') return '任务已关闭，Todo 只读';
  if (task.status === 'done') return '任务已完成，Todo 只读';
  if (!scopes.includes('task:write')) return '当前账号没有任务写权限，Todo 只读';
  if (projectRole === 'viewer') return '只读成员不能修改 Todo';
  if (todo.status === 'closed') return 'Todo 已关闭，不能勾选';
  if (
    !canWriteTodo(
      {
        projectRole,
        createdBy: task.createdBy,
        assigneeUserId: task.assigneeUserId,
        status: task.status,
      },
      todo,
      currentUserId,
      scopes,
    )
  ) {
    return '只有任务创建者、负责人、Todo 负责人或项目管理员可以勾选';
  }
  return null;
}

/**
 * Inline todo checklist under a Board list row. It lives beside the task
 * Link, so ticking a checkbox never navigates to the detail page.
 */
export function TaskRowTodos({ task, projectRole, currentUserId, scopes }: TaskRowTodosProps) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useBoardTodoToggle(task.projectId);
  const todos = task.todos;
  if (todos.length === 0) return null;

  const visible = expanded ? todos : todos.slice(0, COLLAPSED_TODO_COUNT);
  const hiddenCount = todos.length - visible.length;
  const readOnlyReason =
    todos
      .map((todo) => todoLockReason(task, todo, projectRole, currentUserId, scopes))
      .find((reason) => reason !== null) ?? null;

  return (
    <div className="min-w-0 pr-2.5 pb-2 pl-8">
      <ul className="flex min-w-0 flex-col gap-0.5" aria-label={`${task.title} 的 Todo`}>
        {visible.map((todo) => {
          const checked = todo.status === 'done';
          const next = nextTodoStatus(todo);
          const reason = todoLockReason(task, todo, projectRole, currentUserId, scopes);
          const pending = toggle.isPending;
          return (
            <li key={todo.id} className="flex min-w-0 items-center gap-1.5">
              <input
                type="checkbox"
                className="size-3.5 shrink-0 rounded border-input accent-primary disabled:opacity-40"
                checked={checked}
                disabled={reason !== null || next === null || pending}
                aria-label={checked ? `标记未完成：${todo.title}` : `标记完成：${todo.title}`}
                title={reason ?? undefined}
                onClick={(event) => {
                  event.stopPropagation();
                }}
                onChange={() => {
                  if (next === null) return;
                  toggle.mutate({
                    taskId: task.id,
                    taskTitle: task.title,
                    todoId: todo.id,
                    revision: todo.revision,
                    status: next,
                  });
                }}
              />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate text-[12px] leading-5',
                  checked && 'text-muted-foreground line-through',
                  todo.status === 'closed' && 'text-muted-foreground',
                )}
                title={todo.title}
              >
                {todo.title}
              </span>
              {todo.assigneeDisplayName === null ? null : (
                <span className="max-w-[38%] shrink-0 truncate text-[10px] text-muted-foreground">
                  {todo.assigneeDisplayName}
                </span>
              )}
              {todo.status === 'blocked' ? (
                <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/5 px-1 text-[9px] leading-4 text-amber-700 dark:text-amber-300">
                  受阻
                </span>
              ) : null}
              {todo.status === 'closed' ? (
                <span className="shrink-0 rounded border bg-muted/40 px-1 text-[9px] leading-4 text-muted-foreground">
                  已关闭
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>

      {todos.length > COLLAPSED_TODO_COUNT ? (
        <button
          type="button"
          className="mt-0.5 inline-flex items-center gap-1 rounded text-[10px] leading-4 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/40 focus-visible:outline-none"
          aria-expanded={expanded}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((current) => !current);
          }}
        >
          <ChevronDown
            className={cn('size-3 shrink-0 transition-transform', !expanded && '-rotate-90')}
            aria-hidden="true"
          />
          {expanded ? '收起' : `展开更多（+${String(hiddenCount)}）`}
        </button>
      ) : null}

      {readOnlyReason === null ? null : (
        <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">{readOnlyReason}</p>
      )}
    </div>
  );
}
