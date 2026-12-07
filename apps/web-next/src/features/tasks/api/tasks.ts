import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import type {
  MyTasksFilter,
  TaskDetailView,
  TaskReceiptView,
  TaskStatus,
  TaskView,
  TodoView,
} from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

/** The HTTP surface only exposes `limit`; the server caps it at 200. */
export const PROJECT_TASKS_LIMIT = 200;
export const MY_TASKS_LIMIT = 200;
export const RECEIPTS_LIMIT = 200;

export interface CreateTaskInput {
  readonly requestId: string;
  readonly title: string;
  readonly description?: string | null;
  readonly assigneeUserId?: string | null;
  readonly sourceRoomId?: string | null;
  readonly todos?: readonly { readonly title: string }[];
}

export interface UpdateTaskInput {
  readonly revision: string;
  readonly title?: string;
  readonly description?: string | null;
  readonly status?: TaskStatus;
  readonly assigneeUserId?: string | null;
  readonly blockedReason?: string | null;
  readonly closedReason?: string | null;
  readonly resultSummary?: string | null;
  readonly expectedAssignmentRevision?: string;
}

export interface UpdateTodoInput {
  readonly revision: string;
  readonly title?: string;
  readonly status?: TaskStatus;
  readonly assigneeUserId?: string | null;
  readonly blockedReason?: string | null;
  readonly closedReason?: string | null;
}

export function fetchProjectTasks(
  projectId: string,
  limit = PROJECT_TASKS_LIMIT,
): Promise<readonly TaskView[]> {
  return apiRequest<{ tasks: readonly TaskView[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks?limit=${String(limit)}`,
  ).then((body) => body.tasks);
}

export function projectTasksQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.tasks.project(projectId),
    queryFn: () => fetchProjectTasks(projectId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}

export interface MyTasksInput {
  readonly filter: MyTasksFilter;
  readonly status?: TaskStatus;
  readonly limit?: number;
}

export function fetchMyTasks(input: MyTasksInput): Promise<readonly TaskView[]> {
  const params = new URLSearchParams({ filter: input.filter });
  if (input.status !== undefined) params.set('status', input.status);
  params.set('limit', String(input.limit ?? MY_TASKS_LIMIT));
  return apiRequest<{ tasks: readonly TaskView[] }>(`/api/tasks/my?${params.toString()}`).then(
    (body) => body.tasks,
  );
}

export function myTasksQueryOptions(input: MyTasksInput) {
  return queryOptions({
    queryKey: queryKeys.tasks.my(input.filter, input.status ?? null),
    queryFn: () => fetchMyTasks(input),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}

export function fetchTask(taskId: string): Promise<TaskDetailView> {
  return apiRequest<{ task: TaskDetailView }>(`/api/tasks/${encodeURIComponent(taskId)}`).then(
    (body) => body.task,
  );
}

export function taskDetailQueryOptions(taskId: string) {
  return queryOptions({
    queryKey: queryKeys.tasks.detail(taskId),
    queryFn: () => fetchTask(taskId),
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });
}

export function createTask(projectId: string, input: CreateTaskInput): Promise<TaskDetailView> {
  return apiRequest<{ task: TaskDetailView; replayed: boolean }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks`,
    { method: 'POST', body: JSON.stringify(input) },
  ).then((body) => body.task);
}

export function updateTask(taskId: string, input: UpdateTaskInput): Promise<TaskDetailView> {
  return apiRequest<{ task: TaskDetailView }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  }).then((body) => body.task);
}

export function hideTask(taskId: string): Promise<TaskDetailView> {
  return apiRequest<{ task: TaskDetailView }>(`/api/tasks/${encodeURIComponent(taskId)}/hide`, {
    method: 'POST',
  }).then((body) => body.task);
}

export function unhideTask(taskId: string): Promise<TaskDetailView> {
  return apiRequest<{ task: TaskDetailView }>(`/api/tasks/${encodeURIComponent(taskId)}/hide`, {
    method: 'DELETE',
  }).then((body) => body.task);
}

export function createTodo(
  taskId: string,
  input: { readonly title: string; readonly assigneeUserId?: string | null },
): Promise<TodoView> {
  return apiRequest<{ todo: TodoView }>(`/api/tasks/${encodeURIComponent(taskId)}/todos`, {
    method: 'POST',
    body: JSON.stringify(input),
  }).then((body) => body.todo);
}

export function updateTodo(
  taskId: string,
  todoId: string,
  input: UpdateTodoInput,
): Promise<TodoView> {
  return apiRequest<{ todo: TodoView }>(
    `/api/tasks/${encodeURIComponent(taskId)}/todos/${encodeURIComponent(todoId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  ).then((body) => body.todo);
}

export function deleteTodo(taskId: string, todoId: string): Promise<void> {
  return apiRequest<{ ok: true }>(
    `/api/tasks/${encodeURIComponent(taskId)}/todos/${encodeURIComponent(todoId)}`,
    { method: 'DELETE' },
  ).then(() => undefined);
}

export interface DependencyResult {
  readonly taskId: string;
  readonly dependsOnTaskId: string;
  readonly dependsOnTitle: string;
  readonly dependsOnStatus: TaskStatus;
  readonly createdAt: string;
}

export function addDependency(taskId: string, dependsOnTaskId: string): Promise<DependencyResult> {
  return apiRequest<{ dependency: DependencyResult }>(
    `/api/tasks/${encodeURIComponent(taskId)}/dependencies`,
    { method: 'POST', body: JSON.stringify({ dependsOnTaskId }) },
  ).then((body) => body.dependency);
}

export function removeDependency(taskId: string, dependsOnTaskId: string): Promise<void> {
  return apiRequest<{ ok: true }>(
    `/api/tasks/${encodeURIComponent(taskId)}/dependencies/${encodeURIComponent(dependsOnTaskId)}`,
    { method: 'DELETE' },
  ).then(() => undefined);
}

/**
 * The endpoint always scopes to the caller's inbox, so this only ever shows
 * dispatch receipts addressed to the signed-in user.
 */
export function fetchMyDeliveries(): Promise<readonly TaskReceiptView[]> {
  return apiRequest<{ deliveries: readonly TaskReceiptView[] }>(
    `/api/network/deliveries?limit=${String(RECEIPTS_LIMIT)}`,
  ).then((body) => body.deliveries);
}

export function myDeliveriesQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.tasks.deliveries(),
    queryFn: fetchMyDeliveries,
    staleTime: 20_000,
    retry: false,
  });
}
