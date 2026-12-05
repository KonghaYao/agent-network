import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import {
  loadProjectAccess,
  taskNotFound,
  todoNotFound,
  type ProjectRole,
} from '@webots/project';
import type { TaskStatus, TodoStatus } from './contracts.ts';

export interface TaskRow {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly description: string | null;
  readonly status: TaskStatus;
  readonly created_by: string;
  readonly assignee_user_id: string | null;
  readonly source_room_id: string | null;
  readonly source_message_id: string | null;
  readonly result_summary: string | null;
  readonly result_file_ref_id: string | null;
  readonly blocked_reason: string | null;
  readonly closed_reason: string | null;
  readonly sort_key: string;
  readonly revision: string | number | bigint;
  readonly assignment_revision: string | number | bigint;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly closed_at: Date | null;
}

export interface TodoRow {
  readonly id: string;
  readonly task_id: string;
  readonly title: string;
  readonly status: TodoStatus;
  readonly assignee_user_id: string | null;
  readonly created_by: string;
  readonly sort_key: string;
  readonly revision: string | number | bigint;
  readonly blocked_reason: string | null;
  readonly closed_reason: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly closed_at: Date | null;
}

export interface TaskAccess {
  readonly task: TaskRow;
  readonly role: ProjectRole;
}

export interface TodoAccess {
  readonly todo: TodoRow;
  readonly task: TaskAccess;
}

export async function loadTaskAccess(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  taskId: string,
  forUpdate = false,
): Promise<TaskAccess> {
  const rows = forUpdate
    ? ((await tx`
        select t.*, pm.role
        from tasks t
        join projects p
          on p.id = t.project_id
         and p.organization_id = ${organizationId}
         and p.status = 'active'
        join project_members pm
          on pm.project_id = t.project_id
         and pm.user_id = ${userId}
         and pm.removed_at is null
        where t.id = ${taskId}
        for update of t
      `) as unknown as (TaskRow & { role: ProjectRole })[])
    : ((await tx`
        select t.*, pm.role
        from tasks t
        join projects p
          on p.id = t.project_id
         and p.organization_id = ${organizationId}
         and p.status = 'active'
        join project_members pm
          on pm.project_id = t.project_id
         and pm.user_id = ${userId}
         and pm.removed_at is null
        where t.id = ${taskId}
      `) as unknown as (TaskRow & { role: ProjectRole })[]);

  const row = rows[0];
  if (!row) throw taskNotFound();
  const { role, ...task } = row;
  return { task: task as TaskRow, role };
}

export function requireTaskWriter(access: TaskAccess, userId: string): void {
  if (access.role === 'viewer') {
    throw new AppError('FORBIDDEN', 'Project viewers cannot change tasks');
  }
  if (
    access.role === 'owner' ||
    access.role === 'admin' ||
    access.task.created_by === userId ||
    access.task.assignee_user_id === userId
  ) {
    return;
  }
  throw new AppError(
    'FORBIDDEN',
    'Only the task creator, assignee or a project admin can change this task',
  );
}

export function requireTaskCreatorOrAdmin(access: TaskAccess, userId: string): void {
  if (
    access.role === 'owner' ||
    access.role === 'admin' ||
    access.task.created_by === userId
  ) {
    return;
  }
  throw new AppError('FORBIDDEN', 'Only the task creator or a project admin can do this');
}

export async function loadTodoAccess(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  taskId: string,
  todoId: string,
  forUpdate = false,
): Promise<TodoAccess> {
  const rows = forUpdate
    ? ((await tx`
        select * from todos where id = ${todoId} and task_id = ${taskId} for update
      `) as unknown as TodoRow[])
    : ((await tx`
        select * from todos where id = ${todoId} and task_id = ${taskId}
      `) as unknown as TodoRow[]);
  const todo = rows[0];
  if (!todo) throw todoNotFound();
  const task = await loadTaskAccess(tx, userId, organizationId, taskId, forUpdate);
  return { todo, task };
}

export function requireTodoWriter(access: TodoAccess, userId: string): void {
  if (access.task.role === 'viewer') {
    throw new AppError('FORBIDDEN', 'Project viewers cannot change todos');
  }
  if (
    access.task.role === 'owner' ||
    access.task.role === 'admin' ||
    access.task.task.created_by === userId ||
    access.task.task.assignee_user_id === userId ||
    access.todo.assignee_user_id === userId
  ) {
    return;
  }
  throw new AppError(
    'FORBIDDEN',
    'Only the task creator, task assignee, todo assignee or a project admin can change this todo',
  );
}

export async function validateProjectAssignee(
  tx: DbExecutor,
  projectId: string,
  userId: string,
): Promise<void> {
  const rows = (await tx`
    select 1 from project_members
    where project_id = ${projectId} and user_id = ${userId} and removed_at is null
    limit 1
  `) as unknown as { '?column?': number }[];
  if (rows.length === 0) {
    throw new AppError('TARGET_INVALID', 'Assignee must be an active project member', {
      details: [{ field: 'assigneeUserId', reason: `not_a_project_member:${userId}` }],
    });
  }
}

export async function roomMembership(
  tx: DbExecutor,
  userId: string,
  roomId: string,
): Promise<{ room_id: string } | null> {
  const rows = (await tx`
    select room_id from room_memberships
    where room_id = ${roomId} and user_id = ${userId} and left_at is null
    limit 1
  `) as unknown as { room_id: string }[];
  return rows[0] ?? null;
}

export async function visibleRoomIds(
  tx: DbExecutor,
  userId: string,
  roomIds: readonly string[],
): Promise<Set<string>> {
  if (roomIds.length === 0) return new Set();
  const rows = (await tx`
    select room_id from room_memberships
    where user_id = ${userId}
      and left_at is null
      and room_id = any(${roomIds}::uuid[])
  `) as unknown as { room_id: string }[];
  return new Set(rows.map((row) => row.room_id));
}

export async function assertSourceRoom(
  tx: DbExecutor,
  userId: string,
  projectId: string,
  roomId: string,
  messageId: string | null,
): Promise<void> {
  const rooms = (await tx`
    select 1 from project_rooms
    where project_id = ${projectId} and room_id = ${roomId}
    limit 1
  `) as unknown as { '?column?': number }[];
  if (rooms.length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'Source room is not linked to this project');
  }
  if (await roomMembership(tx, userId, roomId) === null) {
    throw new AppError('FORBIDDEN', 'Not a member of the source room');
  }
  if (messageId !== null) {
    const messages = (await tx`
      select 1 from messages where id = ${messageId} and room_id = ${roomId} limit 1
    `) as unknown as { '?column?': number }[];
    if (messages.length === 0) {
      throw new AppError('INVALID_ARGUMENT', 'Source message is not in the source room');
    }
  }
}

export async function nextTaskSortKey(tx: DbExecutor, projectId: string): Promise<string> {
  const rows = (await tx`
    select coalesce(max(sort_key::numeric), 0) + 1000 as next
    from tasks where project_id = ${projectId}
  `) as unknown as { next: string | number }[];
  return String(rows[0]?.next ?? 1000).padStart(20, '0');
}

export async function nextTodoSortKey(tx: DbExecutor, taskId: string): Promise<string> {
  const rows = (await tx`
    select coalesce(max(sort_key::numeric), 0) + 1000 as next
    from todos where task_id = ${taskId}
  `) as unknown as { next: string | number }[];
  return String(rows[0]?.next ?? 1000).padStart(20, '0');
}

export { loadProjectAccess };
