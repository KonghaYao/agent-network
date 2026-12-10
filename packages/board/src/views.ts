import type { DbExecutor } from '@webots/db';
import { dateString, requiredDateString, seqString } from '@webots/project';
import type {
  DependencyView,
  TaskDetailView,
  TaskProgress,
  TaskView,
  TodoView,
} from './contracts.ts';
import { visibleRoomIds, type TaskAccess, type TaskRow, type TodoRow } from './access.ts';

interface CountRow {
  readonly task_id: string;
  readonly total: number;
  readonly done: number;
}

interface TodoNameRow extends TodoRow {
  readonly assignee_display_name: string | null;
}

interface DependencyRow {
  readonly task_id: string;
  readonly depends_on_task_id: string;
  readonly depends_on_title: string;
  readonly depends_on_status: TaskView['status'];
  readonly created_at: Date;
}

export interface TaskViewOptions {
  readonly projectNames?: ReadonlyMap<string, string>;
  /** Applies to the single row returned by `taskDetail`, never a shared flag. */
  readonly personalHidden?: boolean;
}

/**
 * Maps task rows with source-permission filtering. A project member who is not
 * a member of the source room still sees the task but never its discussion id.
 */
export async function taskViews(
  tx: DbExecutor,
  userId: string,
  rows: readonly TaskRow[],
  options: TaskViewOptions = {},
): Promise<TaskView[]> {
  if (rows.length === 0) return [];

  const taskIds = rows.map((row) => row.id);
  const assigneeIds = unique(rows.map((row) => row.assignee_user_id).filter(nonNull));
  const sourceRoomIds = unique(rows.map((row) => row.source_room_id).filter(nonNull));

  const assignees = (await tx`
    select id, display_name from users where id = any(${assigneeIds}::uuid[])
  `) as unknown as { id: string; display_name: string }[];
  const assigneeNames = new Map(assignees.map((row) => [row.id, row.display_name]));

  const rooms = (await tx`
    select id, title from rooms where id = any(${sourceRoomIds}::uuid[])
  `) as unknown as { id: string; title: string | null }[];
  const roomTitles = new Map(rooms.map((row) => [row.id, row.title]));
  const visibleRooms = await visibleRoomIds(tx, userId, sourceRoomIds);

  const counts = (await tx`
    select
      task_id,
      count(*)::int as total,
      count(*) filter (where status = 'done')::int as done
    from todos
    where task_id = any(${taskIds}::uuid[])
    group by task_id
  `) as unknown as CountRow[];
  const countByTask = new Map(counts.map((row) => [row.task_id, row]));

  // One batch regardless of row count: Board rows render these directly.
  const todoRows = (await tx`
    select td.*, u.display_name as assignee_display_name
    from todos td
    left join users u on u.id = td.assignee_user_id
    where td.task_id = any(${taskIds}::uuid[])
    order by td.task_id, td.sort_key, td.id
  `) as unknown as TodoNameRow[];
  const todosByTask = new Map<string, TodoView[]>();
  for (const row of todoRows) {
    const todos = todosByTask.get(row.task_id);
    if (todos === undefined) {
      todosByTask.set(row.task_id, [todoView(row)]);
    } else {
      todos.push(todoView(row));
    }
  }

  return rows.map((row) => {
    const count = countByTask.get(row.id);
    const total = count?.total ?? 0;
    const done = count?.done ?? 0;
    const progress: TaskProgress | null =
      total === 0 ? null : { total, done, percent: Math.round((done / total) * 100) };
    const sourceVisible =
      row.source_room_id === null || visibleRooms.has(row.source_room_id);
    return {
      id: row.id,
      projectId: row.project_id,
      projectName: options.projectNames?.get(row.project_id) ?? null,
      title: row.title,
      description: row.description,
      status: row.status,
      createdBy: row.created_by,
      assigneeUserId: row.assignee_user_id,
      assigneeDisplayName:
        row.assignee_user_id === null
          ? null
          : (assigneeNames.get(row.assignee_user_id) ?? null),
      sourceRoomId: sourceVisible ? row.source_room_id : null,
      sourceRoomTitle: sourceVisible && row.source_room_id !== null
        ? (roomTitles.get(row.source_room_id) ?? null)
        : null,
      sourceMessageId: sourceVisible ? row.source_message_id : null,
      sourceHidden: !sourceVisible,
      personalHidden: options.personalHidden === true,
      resultSummary: row.result_summary,
      resultFileRefId: row.result_file_ref_id,
      blockedReason: row.blocked_reason,
      closedReason: row.closed_reason,
      sortKey: row.sort_key,
      revision: seqString(row.revision),
      assignmentRevision: seqString(row.assignment_revision),
      createdAt: requiredDateString(row.created_at),
      updatedAt: requiredDateString(row.updated_at),
      closedAt: dateString(row.closed_at),
      progress,
      todos: todosByTask.get(row.id) ?? [],
      todoCount: total,
      doneTodoCount: done,
    };
  });
}

export async function taskDetail(
  tx: DbExecutor,
  userId: string,
  access: TaskAccess,
  hideUserId: string = userId,
): Promise<TaskDetailView> {
  const hidden = (await tx`
    select 1 from task_personal_hides
    where task_id = ${access.task.id} and user_id = ${hideUserId}
    limit 1
  `) as unknown as { '?column?': number }[];
  const [view] = await taskViews(tx, userId, [access.task], {
    personalHidden: hidden.length > 0,
  });
  if (!view) throw new Error('task view missing');

  const dependencies = (await tx`
    select
      d.task_id, d.depends_on_task_id, d.created_at,
      dep.title as depends_on_title, dep.status as depends_on_status
    from task_dependencies d
    join tasks dep on dep.id = d.depends_on_task_id
    where d.task_id = ${access.task.id}
    order by dep.sort_key, dep.id
  `) as unknown as DependencyRow[];

  return {
    ...view,
    dependsOn: dependencies.map(
      (row): DependencyView => ({
        taskId: row.task_id,
        dependsOnTaskId: row.depends_on_task_id,
        dependsOnTitle: row.depends_on_title,
        dependsOnStatus: row.depends_on_status,
        createdAt: requiredDateString(row.created_at),
      }),
    ),
    projectRole: access.role,
  };
}

export function todoView(row: TodoNameRow): TodoView {
  return {
    id: row.id,
    taskId: row.task_id,
    title: row.title,
    status: row.status,
    assigneeUserId: row.assignee_user_id,
    assigneeDisplayName: row.assignee_display_name ?? null,
    createdBy: row.created_by,
    sortKey: row.sort_key,
    revision: seqString(row.revision),
    blockedReason: row.blocked_reason,
    closedReason: row.closed_reason,
    createdAt: requiredDateString(row.created_at),
    updatedAt: requiredDateString(row.updated_at),
    closedAt: dateString(row.closed_at),
  };
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function nonNull<T>(value: T | null): value is T {
  return value !== null;
}
