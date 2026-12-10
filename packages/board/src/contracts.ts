import { AppError } from '@webots/contracts';

export type TaskStatus = 'pending' | 'running' | 'blocked' | 'done' | 'closed';
export type TodoStatus = TaskStatus;
export type TaskProgress = {
  readonly total: number;
  readonly done: number;
  readonly percent: number;
};

export const TASK_STATUSES: readonly TaskStatus[] = [
  'pending',
  'running',
  'blocked',
  'done',
  'closed',
];

export interface TaskView {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly status: TaskStatus;
  readonly createdBy: string;
  readonly assigneeUserId: string | null;
  readonly assigneeDisplayName: string | null;
  readonly sourceRoomId: string | null;
  readonly sourceRoomTitle: string | null;
  readonly sourceMessageId: string | null;
  /** True when the caller may see the task but not its source discussion. */
  readonly sourceHidden: boolean;
  /** True when the caller hid this task for themselves only. */
  readonly personalHidden: boolean;
  readonly resultSummary: string | null;
  readonly resultFileRefId: string | null;
  readonly blockedReason: string | null;
  readonly closedReason: string | null;
  readonly sortKey: string;
  readonly revision: string;
  readonly assignmentRevision: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
  readonly progress: TaskProgress | null;
  /**
   * Loaded in one batch with the list so Board rows can render and toggle
   * todos without opening the detail view or issuing an N+1 query.
   */
  readonly todos: readonly TodoView[];
  readonly todoCount: number;
  readonly doneTodoCount: number;
}

export interface TodoView {
  readonly id: string;
  readonly taskId: string;
  readonly title: string;
  readonly status: TodoStatus;
  readonly assigneeUserId: string | null;
  readonly assigneeDisplayName: string | null;
  readonly createdBy: string;
  readonly sortKey: string;
  readonly revision: string;
  readonly blockedReason: string | null;
  readonly closedReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
}

export interface DependencyView {
  readonly taskId: string;
  readonly dependsOnTaskId: string;
  readonly dependsOnTitle: string;
  readonly dependsOnStatus: TaskStatus;
  readonly createdAt: string;
}

export interface TaskDetailView extends TaskView {
  readonly dependsOn: readonly DependencyView[];
  readonly projectRole: string;
}

export interface CreateTodoInput {
  readonly title: string;
  readonly assigneeUserId?: string | null;
  readonly sortKey?: string;
}

export interface CreateTaskInput {
  readonly requestId?: string;
  readonly title: string;
  readonly description?: string | null;
  readonly assigneeUserId?: string | null;
  readonly sourceRoomId?: string | null;
  readonly sourceMessageId?: string | null;
  readonly sortKey?: string;
  readonly todos?: readonly CreateTodoInput[];
}

export interface CreateTaskResult {
  readonly task: TaskDetailView;
  readonly replayed: boolean;
}

export interface UpdateTaskInput {
  readonly revision: string | number;
  readonly title?: string;
  readonly description?: string | null;
  readonly status?: TaskStatus;
  readonly assigneeUserId?: string | null;
  readonly sortKey?: string;
  readonly blockedReason?: string | null;
  readonly closedReason?: string | null;
  readonly resultSummary?: string | null;
  readonly resultFileRefId?: string | null;
  readonly expectedAssignmentRevision?: string | number;
}

export interface ListTasksInput {
  readonly status?: TaskStatus;
  readonly assigneeUserId?: string;
  readonly roomId?: string;
  readonly limit?: number;
  /** Zero-based page offset; omitted starts at the first row. */
  readonly offset?: number;
}

export interface MyTasksInput {
  readonly status?: TaskStatus;
  readonly filter?: 'assigned' | 'created';
  readonly limit?: number;
  /** Zero-based page offset; omitted starts at the first row. */
  readonly offset?: number;
}

export interface UpdateTodoInput {
  readonly revision: string | number;
  readonly title?: string;
  readonly status?: TodoStatus;
  readonly assigneeUserId?: string | null;
  readonly sortKey?: string;
  readonly blockedReason?: string | null;
  readonly closedReason?: string | null;
}

export interface DeleteTodoInput {
  /** MCP callers must pass the revision they read; HTTP may omit it. */
  readonly revision?: string | number;
}

export interface ActivityView {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string | null;
  readonly actorUserId: string | null;
  readonly actorDisplayName: string | null;
  readonly action: string;
  readonly ref: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface ListActivityInput {
  readonly taskId?: string;
  readonly limit?: number;
}

export function parseTaskStatus(value: unknown, field = 'status'): TaskStatus {
  if (typeof value !== 'string' || !TASK_STATUSES.includes(value as TaskStatus)) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `${field} must be pending, running, blocked, done or closed`,
    );
  }
  return value as TaskStatus;
}
