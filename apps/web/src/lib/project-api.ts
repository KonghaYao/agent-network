import { ApiError, readCsrfToken, request } from './api.ts';

export type ProjectRole = 'owner' | 'admin' | 'member' | 'viewer';
export type TaskStatus = 'pending' | 'running' | 'blocked' | 'done' | 'closed';
export type TodoStatus = TaskStatus;

export interface ProjectView {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: 'active' | 'archived';
  readonly createdBy: string;
  readonly membershipGeneration: string;
  readonly role: ProjectRole;
  readonly memberCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectMember {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly role: ProjectRole;
  readonly joinedAt: string;
}

export interface ProjectRoom {
  readonly roomId: string;
  readonly roomKind: 'group';
  readonly title: string | null;
  readonly linkedAt: string;
}

export interface ProjectDetail {
  readonly project: ProjectView;
  readonly members: readonly ProjectMember[];
  readonly rooms: readonly ProjectRoom[];
}

export interface ProjectInvitation {
  readonly id: string;
  readonly projectId: string;
  readonly inviterUserId: string;
  readonly inviterDisplayName: string;
  readonly inviteeUserId: string;
  readonly inviteeDisplayName: string;
  readonly role: ProjectRole;
  readonly status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';
  readonly createdAt: string;
  readonly expiresAt: string | null;
}

export interface TaskProgress {
  readonly total: number;
  readonly done: number;
  readonly percent: number;
}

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
  readonly sourceHidden: boolean;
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

export interface TaskDetail extends TaskView {
  readonly todos: readonly TodoView[];
  readonly dependsOn: readonly DependencyView[];
  readonly projectRole: ProjectRole;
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

export interface ProjectsResponse {
  readonly organizationId: string | null;
  readonly projects: readonly ProjectView[];
}

export interface CreateProjectInput {
  readonly requestId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly memberUserIds?: readonly string[];
  readonly createGroup?: { readonly title?: string | null };
}

export interface CreateTaskInput {
  readonly requestId: string;
  readonly title: string;
  readonly description?: string | null;
  readonly assigneeUserId?: string | null;
  readonly sourceRoomId?: string | null;
}

export interface UpdateTaskInput {
  readonly revision: string;
  readonly title?: string;
  readonly description?: string | null;
  readonly status?: TaskStatus;
  readonly assigneeUserId?: string | null;
  readonly blockedReason?: string | null;
  readonly closedReason?: string | null;
  readonly expectedAssignmentRevision?: string;
}

export interface UpdateTodoInput {
  readonly revision: string;
  readonly title?: string;
  readonly status?: TodoStatus;
  readonly assigneeUserId?: string | null;
  readonly blockedReason?: string | null;
  readonly closedReason?: string | null;
}

export function isStaleRevision(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === 'STALE_REVISION';
}

export function isPermissionError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

export function describeApiError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录。';
    if (error.status === 403) return '没有权限执行这个操作。';
    if (error.status === 404) return '对象不存在，或你已没有访问权限。';
    if (error.code === 'STALE_REVISION') {
      return '其他人刚刚修改过这条记录，请基于最新值重试。';
    }
    if (error.code === 'TARGET_INVALID') return '目标用户不是当前组织的有效成员。';
    if (error.code === 'LIMIT') return '已超过允许的数量上限。';
    if (error.code === 'UNAVAILABLE') return '服务暂时不可用，请稍后重试。';
    return error.message;
  }
  return '网络请求失败，请检查连接后重试。';
}

function mutationHeaders(): Record<string, string> {
  const csrf = readCsrfToken();
  if (csrf === null) throw new ApiError(403, 'FORBIDDEN', '缺少 CSRF 令牌，请刷新页面');
  return { 'x-csrf-token': csrf };
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    headers: mutationHeaders(),
    body: JSON.stringify(body),
  });
}

function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'PATCH',
    headers: mutationHeaders(),
    body: JSON.stringify(body),
  });
}

function remove<T>(path: string): Promise<T> {
  return request<T>(path, {
    method: 'DELETE',
    headers: mutationHeaders(),
  });
}

export function listProjects(): Promise<ProjectsResponse> {
  return request<ProjectsResponse>('/api/projects');
}

export async function createProject(input: CreateProjectInput): Promise<ProjectDetail> {
  const body = await post<{ project: ProjectDetail; replayed: boolean }>(
    '/api/projects',
    input,
  );
  return body.project;
}

export function getProject(projectId: string): Promise<ProjectDetail> {
  return request<ProjectDetail>(`/api/projects/${encodeURIComponent(projectId)}`);
}

export async function listProjectMembers(projectId: string): Promise<readonly ProjectMember[]> {
  const body = await request<{ members: ProjectMember[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/members`,
  );
  return body.members;
}

export async function inviteProjectMember(
  projectId: string,
  input: { readonly inviteeUserId: string; readonly role: ProjectRole },
): Promise<ProjectInvitation> {
  const body = await post<{ invitation: ProjectInvitation }>(
    `/api/projects/${encodeURIComponent(projectId)}/invitations`,
    input,
  );
  return body.invitation;
}

export async function listProjectInvitations(
  projectId: string,
): Promise<readonly ProjectInvitation[]> {
  const body = await request<{ invitations: ProjectInvitation[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/invitations`,
  );
  return body.invitations;
}

export async function acceptProjectInvitation(
  projectId: string,
  invitationId: string,
): Promise<ProjectMember> {
  const body = await post<{ member: ProjectMember }>(
    `/api/projects/${encodeURIComponent(projectId)}/invitations/${encodeURIComponent(
      invitationId,
    )}/accept`,
    {},
  );
  return body.member;
}

export async function changeProjectMemberRole(
  projectId: string,
  userId: string,
  role: ProjectRole,
): Promise<ProjectMember> {
  const body = await patch<{ member: ProjectMember }>(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    { role },
  );
  return body.member;
}

export async function removeProjectMember(
  projectId: string,
  userId: string,
): Promise<void> {
  await remove<{ ok: boolean }>(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
  );
}

export async function listProjectTasks(
  projectId: string,
  input: {
    readonly status?: TaskStatus;
    readonly assigneeUserId?: string;
    readonly roomId?: string;
    readonly limit?: number;
  } = {},
): Promise<readonly TaskView[]> {
  const params = new URLSearchParams();
  if (input.status !== undefined) params.set('status', input.status);
  if (input.assigneeUserId !== undefined) params.set('assigneeUserId', input.assigneeUserId);
  if (input.roomId !== undefined) params.set('roomId', input.roomId);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  const body = await request<{ tasks: TaskView[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks${suffix}`,
  );
  return body.tasks;
}

export async function createTask(
  projectId: string,
  input: CreateTaskInput,
): Promise<TaskDetail> {
  const body = await post<{ task: TaskDetail; replayed: boolean }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks`,
    input,
  );
  return body.task;
}

export async function listMyTasks(input: {
  readonly filter: 'assigned' | 'created';
  readonly status?: TaskStatus;
  readonly limit?: number;
}): Promise<readonly TaskView[]> {
  const params = new URLSearchParams({ filter: input.filter });
  if (input.status !== undefined) params.set('status', input.status);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  const body = await request<{ tasks: TaskView[] }>(`/api/tasks/my?${params.toString()}`);
  return body.tasks;
}

export async function getTask(taskId: string): Promise<TaskDetail> {
  const body = await request<{ task: TaskDetail }>(
    `/api/tasks/${encodeURIComponent(taskId)}`,
  );
  return body.task;
}

export async function updateTask(
  taskId: string,
  input: UpdateTaskInput,
): Promise<TaskDetail> {
  const body = await patch<{ task: TaskDetail }>(
    `/api/tasks/${encodeURIComponent(taskId)}`,
    input,
  );
  return body.task;
}

export async function hideTask(taskId: string): Promise<TaskDetail> {
  const body = await post<{ task: TaskDetail }>(
    `/api/tasks/${encodeURIComponent(taskId)}/hide`,
    {},
  );
  return body.task;
}

export async function unhideTask(taskId: string): Promise<TaskDetail> {
  const body = await remove<{ task: TaskDetail }>(
    `/api/tasks/${encodeURIComponent(taskId)}/hide`,
  );
  return body.task;
}

export async function createTodo(
  taskId: string,
  input: {
    readonly title: string;
    readonly assigneeUserId?: string | null;
  },
): Promise<TodoView> {
  const body = await post<{ todo: TodoView }>(
    `/api/tasks/${encodeURIComponent(taskId)}/todos`,
    input,
  );
  return body.todo;
}

export async function updateTodo(
  taskId: string,
  todoId: string,
  input: UpdateTodoInput,
): Promise<TodoView> {
  const body = await patch<{ todo: TodoView }>(
    `/api/tasks/${encodeURIComponent(taskId)}/todos/${encodeURIComponent(todoId)}`,
    input,
  );
  return body.todo;
}

export async function deleteTodo(taskId: string, todoId: string): Promise<void> {
  await remove<{ ok: boolean }>(
    `/api/tasks/${encodeURIComponent(taskId)}/todos/${encodeURIComponent(todoId)}`,
  );
}

export async function addDependency(
  taskId: string,
  dependsOnTaskId: string,
): Promise<DependencyView> {
  const body = await post<{ dependency: DependencyView }>(
    `/api/tasks/${encodeURIComponent(taskId)}/dependencies`,
    { dependsOnTaskId },
  );
  return body.dependency;
}

export async function removeDependency(
  taskId: string,
  dependsOnTaskId: string,
): Promise<void> {
  await remove<{ ok: boolean }>(
    `/api/tasks/${encodeURIComponent(taskId)}/dependencies/${encodeURIComponent(
      dependsOnTaskId,
    )}`,
  );
}

export async function listActivity(
  projectId: string,
  input: { readonly taskId?: string; readonly limit?: number } = {},
): Promise<readonly ActivityView[]> {
  const params = new URLSearchParams();
  if (input.taskId !== undefined) params.set('taskId', input.taskId);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  const body = await request<{ activity: ActivityView[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/activity${suffix}`,
  );
  return body.activity;
}
