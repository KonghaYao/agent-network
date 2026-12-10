import type { TaskStatus, TaskView } from '@/lib/api/types';

export type TaskLanes = Readonly<Record<TaskStatus, readonly TaskView[]>>;

export function groupTasksByStatus(tasks: readonly TaskView[]): TaskLanes {
  const lanes: Record<TaskStatus, TaskView[]> = {
    pending: [],
    running: [],
    blocked: [],
    done: [],
    closed: [],
  };
  for (const task of tasks) lanes[task.status].push(task);
  return lanes;
}
