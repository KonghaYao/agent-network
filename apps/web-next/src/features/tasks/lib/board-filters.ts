import type { TaskStatus, TaskView } from '@/lib/api/types';
import { TASK_STATUSES } from './task-rules';

export interface BoardFilters {
  readonly assignee: string;
  readonly sourceRoom: string;
  readonly query: string;
}

export const EMPTY_BOARD_FILTERS: BoardFilters = {
  assignee: 'all',
  sourceRoom: 'all',
  query: '',
};

export function hasBoardFilters(filters: BoardFilters): boolean {
  return (
    filters.assignee !== 'all' || filters.sourceRoom !== 'all' || filters.query.trim().length > 0
  );
}

export function filterBoardTasks(
  tasks: readonly TaskView[],
  filters: BoardFilters,
): readonly TaskView[] {
  const query = filters.query.trim().toLocaleLowerCase('zh-CN');
  return tasks.filter((task) => {
    if (filters.assignee === 'unassigned' && task.assigneeUserId !== null) return false;
    if (
      filters.assignee !== 'all' &&
      filters.assignee !== 'unassigned' &&
      task.assigneeUserId !== filters.assignee
    ) {
      return false;
    }
    if (filters.sourceRoom !== 'all' && task.sourceRoomId !== filters.sourceRoom) return false;
    if (query.length === 0) return true;
    return `${task.title} ${task.assigneeDisplayName ?? ''} ${task.sourceRoomTitle ?? ''}`
      .toLocaleLowerCase('zh-CN')
      .includes(query);
  });
}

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

export function laneCounts(lanes: TaskLanes): Readonly<Record<TaskStatus, number>> {
  return Object.fromEntries(
    TASK_STATUSES.map((status) => [status, lanes[status].length]),
  ) as Record<TaskStatus, number>;
}
