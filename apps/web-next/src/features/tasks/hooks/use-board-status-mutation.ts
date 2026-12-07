import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { updateTask } from '@/features/tasks/api';
import { invalidateTaskSurfaces } from '@/features/tasks/lib/invalidation';
import { describeTaskError, TASK_STATUS_META } from '@/features/tasks/lib/task-rules';
import type { TaskStatus, TaskView } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

export interface MoveTaskInput {
  readonly taskId: string;
  readonly revision: string;
  readonly status: TaskStatus;
  readonly blockedReason?: string;
  readonly closedReason?: string;
}

interface MoveContext {
  readonly previous: readonly TaskView[] | undefined;
}

/**
 * Cross-lane status change with an optimistic patch of the shared project task
 * query. Any failure (including STALE_REVISION and unfinished prerequisites)
 * restores the snapshot before invalidating, so a failed drag never leaves the
 * card in the wrong lane.
 */
export function useBoardStatusMutation(projectId: string) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.tasks.project(projectId);

  return useMutation({
    mutationFn: (input: MoveTaskInput) =>
      updateTask(input.taskId, {
        revision: input.revision,
        status: input.status,
        ...(input.blockedReason === undefined ? {} : { blockedReason: input.blockedReason }),
        ...(input.closedReason === undefined ? {} : { closedReason: input.closedReason }),
      }),
    onMutate: async (input): Promise<MoveContext> => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<readonly TaskView[]>(queryKey);
      queryClient.setQueryData<readonly TaskView[]>(queryKey, (tasks) =>
        tasks?.map((task) => (task.id === input.taskId ? { ...task, status: input.status } : task)),
      );
      return { previous };
    },
    onError: (error, input, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(queryKey, context.previous);
      }
      toast.error(describeTaskError(error, '移动任务失败，请重试。'), {
        description: `目标泳道「${TASK_STATUS_META[input.status].label}」没有生效。`,
      });
    },
    onSuccess: () => {
      toast.success('任务状态已更新');
    },
    onSettled: async () => {
      await invalidateTaskSurfaces(queryClient, projectId);
    },
  });
}
