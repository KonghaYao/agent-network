import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { updateTodo } from '@/features/tasks/api';
import { invalidateTaskSurfaces } from '@/features/tasks/lib/invalidation';
import { withTodoStatus } from '@/features/tasks/lib/task-cache';
import { describeTaskError } from '@/features/tasks/lib/task-rules';
import type { TaskView, TodoStatus } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

export interface ToggleBoardTodoInput {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly todoId: string;
  readonly revision: string;
  readonly status: TodoStatus;
}

interface ToggleContext {
  readonly previous: readonly TaskView[] | undefined;
}

/**
 * Inline Board TODO checkbox: patch the shared project list optimistically so
 * the checkbox and progress badge move together, then restore the snapshot
 * (including the old revision) when the server rejects the change.
 */
export function useBoardTodoToggle(projectId: string) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.tasks.project(projectId);

  return useMutation({
    mutationFn: (input: ToggleBoardTodoInput) =>
      updateTodo(input.taskId, input.todoId, {
        revision: input.revision,
        status: input.status,
      }),
    onMutate: async (input): Promise<ToggleContext> => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<readonly TaskView[]>(queryKey);
      queryClient.setQueryData<readonly TaskView[]>(queryKey, (tasks) =>
        tasks?.map((task) =>
          task.id === input.taskId ? withTodoStatus(task, input.todoId, input.status) : task,
        ),
      );
      return { previous };
    },
    onError: (error, input, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(queryKey, context.previous);
      }
      toast.error(describeTaskError(error, '更新 Todo 失败。'), {
        description: `「${input.taskTitle}」的 Todo 没有保存。`,
      });
    },
    onSettled: async () => {
      await invalidateTaskSurfaces(queryClient, projectId);
    },
  });
}
