import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import { appendEvent } from '@webots/network';
import {
  optionalString,
  parseRevision,
  parseSortKey,
  parseUuid,
  projectStreamKey,
  recordActivity,
  requiredString,
  staleRevision,
  trimmedOrNull,
} from '@webots/project';
import {
  loadTaskAccess,
  loadTodoAccess,
  nextTodoSortKey,
  requireTaskWriter,
  requireTodoWriter,
  validateProjectAssignee,
  type TaskAccess,
  type TodoRow,
} from './access.ts';
import type {
  CreateTodoInput,
  DeleteTodoInput,
  TodoStatus,
  TodoView,
  UpdateTodoInput,
} from './contracts.ts';
import { parseTaskStatus } from './contracts.ts';
import { BOARD_LIMITS } from './limits.ts';
import { assertStatusTransition, isReopen } from './status.ts';
import { todoView } from './views.ts';

export interface NormalizedTodoInput {
  readonly title: string;
  readonly assigneeUserId: string | null;
  readonly sortKey: string | null;
}

interface TodoNameRow extends TodoRow {
  readonly assignee_display_name: string | null;
}

export class TodoService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async createTodo(
    principal: ActorPrincipal,
    taskIdInput: string,
    input: CreateTodoInput,
  ): Promise<TodoView> {
    const taskId = parseUuid(taskIdInput, 'taskId');
    const normalized = normalizeTodoInput(input);

    return this.#db.begin(async (tx) => {
      const access = await loadTaskAccess(
        tx,
        principal.userId,
        principal.organizationId,
        taskId,
        true,
        principal.representative ?? null,
      );
      requireTaskWriter(access, principal.userId);
      assertTaskOpen(access);

      const counts = (await tx`
        select count(*)::int as count from todos where task_id = ${taskId}
      `) as unknown as { count: number }[];
      if ((counts[0]?.count ?? 0) >= BOARD_LIMITS.todosPerTaskMax) {
        throw new AppError(
          'LIMIT',
          `A task can have at most ${BOARD_LIMITS.todosPerTaskMax} todos`,
        );
      }

      if (normalized.assigneeUserId !== null) {
        await validateProjectAssignee(
          tx,
          access.task.project_id,
          normalized.assigneeUserId,
        );
      }

      const row = await insertTodoRow(tx, {
        taskId,
        title: normalized.title,
        assigneeUserId: normalized.assigneeUserId,
        sortKey: normalized.sortKey,
        createdBy: principal.userId,
      });

      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(access.task.project_id),
        type: 'board.todo.created',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'todo',
        entityId: row.id,
        payload: {
          taskId,
          todoId: row.id,
          title: row.title,
          status: row.status,
          assigneeUserId: row.assignee_user_id,
          ...(access.task.source_room_id === null
            ? {}
            : { sourceRoomId: access.task.source_room_id }),
        },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId: access.task.project_id,
        taskId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action: 'board.todo.created',
        ref: {
          todoId: row.id,
          title: row.title,
          ...(access.task.source_room_id === null
            ? {}
            : { sourceRoomId: access.task.source_room_id }),
        },
      });

      return this.#view(tx, row.id);
    });
  }

  async updateTodo(
    principal: ActorPrincipal,
    taskIdInput: string,
    todoIdInput: string,
    input: UpdateTodoInput,
  ): Promise<TodoView> {
    const taskId = parseUuid(taskIdInput, 'taskId');
    const todoId = parseUuid(todoIdInput, 'todoId');
    const revision = parseRevision(input.revision);

    return this.#db.begin(async (tx) => {
      const access = await loadTodoAccess(
        tx,
        principal.userId,
        principal.organizationId,
        taskId,
        todoId,
        true,
        principal.representative ?? null,
      );
      requireTodoWriter(access, principal.userId);
      assertTaskOpen(access.task);
      if (revision !== BigInt(access.todo.revision)) {
        throw staleRevision();
      }

      const todo = access.todo;
      const nextStatus: TodoStatus =
        input.status === undefined ? todo.status : parseTaskStatus(input.status);
      if (nextStatus !== todo.status) {
        assertStatusTransition(todo.status, nextStatus);
      }

      const title =
        input.title === undefined
          ? todo.title
          : trimmedOrNull(requiredString(input.title, 'title', BOARD_LIMITS.titleMax));
      if (title === null) throw new AppError('INVALID_ARGUMENT', 'title cannot be blank');

      const sortKey =
        input.sortKey === undefined
          ? todo.sort_key
          : (parseSortKey(input.sortKey) ?? todo.sort_key);

      let assignee = todo.assignee_user_id;
      if (input.assigneeUserId !== undefined) {
        assignee =
          input.assigneeUserId === null
            ? null
            : parseUuid(input.assigneeUserId, 'assigneeUserId');
        if (assignee !== todo.assignee_user_id && assignee !== null) {
          await validateProjectAssignee(tx, access.task.task.project_id, assignee);
        }
      }
      const assigneeChanged = assignee !== todo.assignee_user_id;

      const blockedReason = nextStatus === 'blocked'
        ? normalizeReason(
            input.blockedReason === undefined ? todo.blocked_reason : input.blockedReason,
            'blockedReason',
          )
        : null;
      const closedReason = nextStatus === 'closed'
        ? normalizeReason(
            input.closedReason === undefined ? todo.closed_reason : input.closedReason,
            'closedReason',
          )
        : null;
      const closedAt = nextStatus === 'done' || nextStatus === 'closed'
        ? (todo.closed_at ?? new Date())
        : null;

      const unchanged =
        title === todo.title &&
        nextStatus === todo.status &&
        sortKey === todo.sort_key &&
        assignee === todo.assignee_user_id &&
        blockedReason === todo.blocked_reason &&
        closedReason === todo.closed_reason;
      if (unchanged) return this.#view(tx, todoId);

      const updated = (await tx`
        update todos
        set title = ${title},
            status = ${nextStatus},
            assignee_user_id = ${assignee},
            sort_key = ${sortKey},
            blocked_reason = ${blockedReason},
            closed_reason = ${closedReason},
            closed_at = ${closedAt},
            revision = revision + 1,
            updated_at = clock_timestamp()
        where id = ${todoId} and task_id = ${taskId} and revision = ${String(revision)}
        returning *
      `) as unknown as TodoRow[];
      if (!updated[0]) throw staleRevision();

      const action = todoAction(todo, nextStatus, assigneeChanged);
      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(access.task.task.project_id),
        type: action,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'todo',
        entityId: todoId,
        payload: {
          taskId,
          todoId,
          title,
          status: nextStatus,
          fromStatus: todo.status,
          assigneeUserId: assignee,
          ...(access.task.task.source_room_id === null
            ? {}
            : { sourceRoomId: access.task.task.source_room_id }),
        },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId: access.task.task.project_id,
        taskId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action,
        ref: {
          todoId,
          title,
          status: nextStatus,
          fromStatus: todo.status,
          assigneeUserId: assignee,
          ...(access.task.task.source_room_id === null
            ? {}
            : { sourceRoomId: access.task.task.source_room_id }),
        },
      });

      return this.#view(tx, todoId);
    });
  }

  async deleteTodo(
    principal: ActorPrincipal,
    taskIdInput: string,
    todoIdInput: string,
    input: DeleteTodoInput = {},
  ): Promise<void> {
    const taskId = parseUuid(taskIdInput, 'taskId');
    const todoId = parseUuid(todoIdInput, 'todoId');
    const revision =
      input.revision === undefined ? null : parseRevision(input.revision);

    await this.#db.begin(async (tx) => {
      const access = await loadTodoAccess(
        tx,
        principal.userId,
        principal.organizationId,
        taskId,
        todoId,
        true,
        principal.representative ?? null,
      );
      requireTodoWriter(access, principal.userId);
      assertTaskOpen(access.task);
      if (revision !== null && revision !== BigInt(access.todo.revision)) {
        throw staleRevision();
      }

      await tx`delete from todos where id = ${todoId} and task_id = ${taskId}`;
      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(access.task.task.project_id),
        type: 'board.todo.deleted',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'todo',
        entityId: todoId,
        payload: {
          taskId,
          todoId,
          title: access.todo.title,
          ...(access.task.task.source_room_id === null
            ? {}
            : { sourceRoomId: access.task.task.source_room_id }),
        },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId: access.task.task.project_id,
        taskId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action: 'board.todo.deleted',
        ref: {
          todoId,
          title: access.todo.title,
          ...(access.task.task.source_room_id === null
            ? {}
            : { sourceRoomId: access.task.task.source_room_id }),
        },
      });
    });
  }

  async #view(tx: DbExecutor, todoId: string): Promise<TodoView> {
    const rows = (await tx`
      select td.*, u.display_name as assignee_display_name
      from todos td
      left join users u on u.id = td.assignee_user_id
      where td.id = ${todoId}
    `) as unknown as TodoNameRow[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Todo not found');
    return todoView(row);
  }
}

export function createTodoService(db: Db): TodoService {
  return new TodoService(db);
}

export function normalizeTodoInput(input: CreateTodoInput): NormalizedTodoInput {
  const title = trimmedOrNull(requiredString(input.title, 'title', BOARD_LIMITS.titleMax));
  if (title === null) throw new AppError('INVALID_ARGUMENT', 'title cannot be blank');
  const assigneeUserId =
    input.assigneeUserId === undefined || input.assigneeUserId === null
      ? null
      : parseUuid(input.assigneeUserId, 'assigneeUserId');
  return {
    title,
    assigneeUserId,
    sortKey: parseSortKey(input.sortKey),
  };
}

export async function insertTodoRow(
  tx: DbExecutor,
  input: {
    readonly taskId: string;
    readonly title: string;
    readonly assigneeUserId: string | null;
    readonly sortKey: string | null;
    readonly createdBy: string;
  },
): Promise<TodoRow> {
  const sortKey = input.sortKey ?? (await nextTodoSortKey(tx, input.taskId));
  const rows = (await tx`
    insert into todos (
      task_id, title, status, assignee_user_id, created_by, sort_key
    ) values (
      ${input.taskId}, ${input.title}, 'pending', ${input.assigneeUserId},
      ${input.createdBy}, ${sortKey}
    )
    returning *
  `) as unknown as TodoRow[];
  const row = rows[0];
  if (!row) throw new Error('todo insert failed');
  return row;
}

function assertTaskOpen(access: TaskAccess): void {
  if (access.task.status === 'done' || access.task.status === 'closed') {
    throw new AppError('CONFLICT', 'Task is finished; reopen it before changing todos');
  }
}

function normalizeReason(value: string | null | undefined, field: string): string {
  if (value === undefined || value === null) {
    throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  }
  const text = trimmedOrNull(optionalString(value, field, BOARD_LIMITS.reasonMax));
  if (text === null) throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  return text;
}

function todoAction(
  previous: TodoRow,
  next: TodoStatus,
  assigneeChanged: boolean,
): string {
  if (assigneeChanged) return 'board.todo.assigned';
  if (isReopen(previous.status, next)) return 'board.todo.reopened';
  if (next === 'blocked' && previous.status !== 'blocked') return 'board.todo.blocked';
  if (next === 'done' && previous.status !== 'done') return 'board.todo.completed';
  if (next === 'closed' && previous.status !== 'closed') return 'board.todo.closed';
  return 'board.todo.updated';
}
