import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { createTodo, deleteTodo, updateTodo } from '@/features/tasks/api';
import { withTodoStatus } from '@/features/tasks/lib/task-cache';
import { invalidateTaskSurfaces } from '@/features/tasks/lib/invalidation';
import {
  canWriteTask,
  canWriteTodo,
  describeTaskError,
  isTerminalStatus,
  progressLabel,
} from '@/features/tasks/lib/task-rules';
import type { ProjectMemberView, TaskDetailView, TodoStatus, TodoView } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { cn } from '@/lib/utils/cn';
import { formatRelativeTime } from '@/lib/utils/format';

interface TodoListProps {
  readonly task: TaskDetailView;
  readonly members: readonly ProjectMemberView[];
  readonly currentUserId: string;
  readonly scopes: readonly string[];
}

function nextToggleStatus(todo: TodoView): TodoStatus | null {
  if (todo.status === 'done') return 'pending';
  if (todo.status === 'closed') return null;
  return 'done';
}

export function TodoList({ task, members, currentUserId, scopes }: TodoListProps) {
  const queryClient = useQueryClient();
  const detailKey = queryKeys.tasks.detail(task.id);
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const terminal = isTerminalStatus(task.status);
  const canAdd = !terminal && canWriteTask(task, currentUserId, scopes);

  const invalidate = async () => {
    await invalidateTaskSurfaces(queryClient, task.projectId);
  };

  const addMutation = useMutation({
    mutationFn: () =>
      createTodo(task.id, {
        title: title.trim(),
        assigneeUserId: assignee === '' ? null : assignee,
      }),
    onSuccess: async () => {
      setTitle('');
      setAssignee('');
      toast.success('Todo 已添加');
      await invalidate();
    },
    onError: (error) => {
      toast.error(describeTaskError(error, '添加 Todo 失败。'));
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (input: { readonly todo: TodoView; readonly status: TodoStatus }) =>
      updateTodo(task.id, input.todo.id, {
        revision: input.todo.revision,
        status: input.status,
      }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: detailKey });
      const previous = queryClient.getQueryData<TaskDetailView>(detailKey);
      if (previous !== undefined) {
        queryClient.setQueryData(detailKey, withTodoStatus(previous, input.todo.id, input.status));
      }
      return { previous };
    },
    onError: (error, _input, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(detailKey, context.previous);
      }
      toast.error(describeTaskError(error, '更新 Todo 失败。'));
    },
    onSettled: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (todo: TodoView) => deleteTodo(task.id, todo.id),
    onSuccess: async () => {
      setConfirmDelete(null);
      toast.success('Todo 已删除');
      await invalidate();
    },
    onError: (error) => {
      toast.error(describeTaskError(error, '删除 Todo 失败。'));
    },
  });

  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs" aria-labelledby="todos-title">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="todos-title" className="text-sm font-semibold">
          Todo
        </h2>
        <Badge variant="muted" className="h-5 px-1.5 text-[10px]">
          {progressLabel(task.progress)}
        </Badge>
        <span className="ml-auto text-[10px] text-muted-foreground">
          完成前必须关闭全部未完成 Todo
        </span>
      </div>

      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-emerald-500 transition-[width]"
          style={{ width: `${String(task.progress?.percent ?? 0)}%` }}
        />
      </div>

      {terminal ? (
        <p className="mt-3 rounded-md border border-dashed bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground">
          任务已{task.status === 'done' ? '完成' : '关闭'}，Todo 只读。重开任务后才能继续编辑。
        </p>
      ) : null}

      {task.todos.length === 0 ? (
        <p className="mt-3 text-[11px] text-muted-foreground">
          还没有 Todo。把任务拆成可勾选的小步骤，完成条件会更清晰。
        </p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y">
          {task.todos.map((todo) => {
            const writable = !terminal && canWriteTodo(task, todo, currentUserId, scopes);
            const next = nextToggleStatus(todo);
            const checked = todo.status === 'done';
            return (
              <li key={todo.id} className="flex items-start gap-2 py-2">
                <input
                  type="checkbox"
                  className="mt-1 size-4 shrink-0 rounded border-input accent-primary disabled:opacity-40"
                  checked={checked}
                  disabled={!writable || next === null || toggleMutation.isPending}
                  aria-label={checked ? `标记未完成：${todo.title}` : `标记完成：${todo.title}`}
                  onChange={() => {
                    if (next === null) return;
                    toggleMutation.mutate({ todo, status: next });
                  }}
                />
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      'text-[13px] leading-5',
                      checked && 'text-muted-foreground line-through',
                    )}
                  >
                    {todo.title}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
                    <span>{todo.assigneeDisplayName ?? '未指派'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatRelativeTime(todo.updatedAt)}</span>
                    {todo.status === 'blocked' ? (
                      <Badge
                        variant="muted"
                        className="h-4 px-1 text-[9px] text-amber-700 dark:text-amber-300"
                      >
                        受阻
                      </Badge>
                    ) : null}
                    {todo.status === 'closed' ? (
                      <Badge variant="muted" className="h-4 px-1 text-[9px]">
                        已关闭
                      </Badge>
                    ) : null}
                  </p>
                </div>
                {writable ? (
                  confirmDelete === todo.id ? (
                    <span className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="destructive"
                        size="sm"
                        className="h-6 px-2 text-[10px]"
                        disabled={deleteMutation.isPending}
                        onClick={() => deleteMutation.mutate(todo)}
                      >
                        确认
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-[10px]"
                        onClick={() => setConfirmDelete(null)}
                      >
                        取消
                      </Button>
                    </span>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={`删除 Todo：${todo.title}`}
                      onClick={() => setConfirmDelete(todo.id)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {canAdd ? (
        <form
          className="mt-3 flex flex-col gap-2 border-t pt-3 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim().length === 0 || addMutation.isPending) return;
            addMutation.mutate();
          }}
        >
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="新增 Todo，例如：补齐端到端用例"
            aria-label="新 Todo 标题"
            maxLength={200}
            className="h-8 text-xs"
          />
          <Select
            value={assignee}
            onChange={(event) => setAssignee(event.target.value)}
            aria-label="Todo 负责人"
            className="h-8 w-auto min-w-[120px] text-xs"
          >
            <option value="">未指派</option>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName}
              </option>
            ))}
          </Select>
          <Button
            type="submit"
            size="sm"
            className="h-8"
            disabled={title.trim().length === 0 || addMutation.isPending}
          >
            {addMutation.isPending ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Plus aria-hidden="true" />
            )}
            添加
          </Button>
        </form>
      ) : (
        <p className="mt-3 border-t pt-3 text-[11px] text-muted-foreground">
          只有任务创建者、负责人或项目管理员可以添加 Todo。
        </p>
      )}
    </section>
  );
}
