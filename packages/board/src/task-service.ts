import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import { appendEvent } from '@webots/network';
import {
  claimIdempotency,
  completeIdempotency,
  hashIdempotencyInput,
  isConstraintViolation,
  isUniqueViolation,
  loadProjectAccess,
  optionalString,
  optionalUuid,
  parseRequestId,
  parseRevision,
  parseSortKey,
  parseUuid,
  projectStreamKey,
  recordActivity,
  requiredDateString,
  requiredString,
  staleRevision,
  trimmedOrNull,
  type IdempotencyKeyInput,
} from '@webots/project';
import {
  assertSourceRoom,
  loadTaskAccess,
  nextTaskSortKey,
  representativeViewerId,
  requireTaskWriter,
  validateProjectAssignee,
  type TaskAccess,
  type TaskRow,
} from './access.ts';
import type {
  CreateTaskInput,
  CreateTaskResult,
  DependencyView,
  TaskDetailView,
  TaskStatus,
  UpdateTaskInput,
} from './contracts.ts';
import { parseTaskStatus } from './contracts.ts';
import { BOARD_LIMITS } from './limits.ts';
import { assertStatusTransition, isReopen, isTerminal } from './status.ts';
import { insertTodoRow, normalizeTodoInput, type NormalizedTodoInput } from './todo-service.ts';
import { taskDetail } from './views.ts';
import type { TaskAssignmentPort, TaskFileRefPort } from './ports.ts';

interface NormalizedCreateTask {
  readonly requestId: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly assigneeUserId: string | null;
  readonly sourceRoomId: string | null;
  readonly sourceMessageId: string | null;
  readonly sortKey: string | null;
  readonly todos: readonly NormalizedTodoInput[];
}

interface NormalizedTaskUpdate {
  readonly revision: bigint;
  readonly expectedAssignmentRevision: bigint | null;
  readonly title: string | undefined;
  readonly description: string | null | undefined;
  readonly status: TaskStatus | undefined;
  readonly assigneeUserId: string | null | undefined;
  readonly sortKey: string | undefined;
  readonly blockedReason: string | null | undefined;
  readonly closedReason: string | null | undefined;
  readonly resultSummary: string | null | undefined;
  readonly resultFileRefId: string | null | undefined;
}

interface DependencyRow {
  readonly task_id: string;
  readonly depends_on_task_id: string;
  readonly depends_on_title: string;
  readonly depends_on_status: TaskStatus;
  readonly created_at: Date;
}

export class TaskService {
  readonly #db: Db;
  readonly #assignments: TaskAssignmentPort | null;
  readonly #fileRefs: TaskFileRefPort | null;

  constructor(
    db: Db,
    options: {
      readonly assignments?: TaskAssignmentPort | null;
      readonly fileRefs?: TaskFileRefPort | null;
    } = {},
  ) {
    this.#db = db;
    this.#assignments = options.assignments ?? null;
    this.#fileRefs = options.fileRefs ?? null;
  }

  async createTask(
    principal: ActorPrincipal,
    projectIdInput: string,
    input: CreateTaskInput,
  ): Promise<CreateTaskResult> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const normalized = normalizeCreateTask(input);
    const idempotencyKey: IdempotencyKeyInput | null =
      normalized.requestId === null
        ? null
        : {
            organizationId: principal.organizationId,
            userId: principal.userId,
            operation: 'board.task.create',
            requestId: normalized.requestId,
            requestHash: hashIdempotencyInput({
              operation: 'board.task.create',
              projectId,
              ...normalized,
            }),
          };

    return this.#db.begin(async (tx) => {
      const access = await loadProjectAccess(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        true,
        principal.representative ?? null,
      );
      if (access.role === 'viewer') {
        throw new AppError('FORBIDDEN', 'Project viewers cannot create tasks');
      }

      if (idempotencyKey !== null) {
        const claim = await claimIdempotency(tx, idempotencyKey);
        if (claim.replay !== null) {
          const taskId = claim.replay.taskId;
          if (typeof taskId !== 'string') {
            throw new AppError('CONFLICT', 'Idempotent result is invalid');
          }
          const replay = await loadTaskAccess(
            tx,
            principal.userId,
            principal.organizationId,
            taskId,
            false,
            principal.representative ?? null,
          );
          if (replay.task.project_id !== projectId) {
            throw new AppError('CONFLICT', 'Idempotent result belongs to another project');
          }
          return {
            task: await taskDetail(
              tx,
              representativeViewerId(principal),
              replay,
              principal.userId,
            ),
            replayed: true,
          };
        }
      }

      if (normalized.assigneeUserId !== null) {
        await validateProjectAssignee(tx, projectId, normalized.assigneeUserId);
      }
      if (normalized.sourceRoomId !== null) {
        await assertSourceRoom(
          tx,
          representativeViewerId(principal),
          projectId,
          normalized.sourceRoomId,
          normalized.sourceMessageId,
        );
      }

      const sortKey = normalized.sortKey ?? (await nextTaskSortKey(tx, projectId));
      const tasks = (await tx`
        insert into tasks (
          project_id, title, description, status, created_by, assignee_user_id,
          source_room_id, source_message_id, sort_key
        ) values (
          ${projectId}, ${normalized.title}, ${normalized.description}, 'pending',
          ${principal.userId}, ${normalized.assigneeUserId},
          ${normalized.sourceRoomId}, ${normalized.sourceMessageId}, ${sortKey}
        )
        returning *
      `) as unknown as TaskRow[];
      const task = tasks[0];
      if (!task) throw new Error('task insert failed');

      for (const todo of normalized.todos) {
        if (todo.assigneeUserId !== null) {
          await validateProjectAssignee(tx, projectId, todo.assigneeUserId);
        }
        await insertTodoRow(tx, {
          taskId: task.id,
          title: todo.title,
          assigneeUserId: todo.assigneeUserId,
          sortKey: todo.sortKey,
          createdBy: principal.userId,
        });
      }

      // The Task row and its first dispatch commit or roll back together.
      if (task.assignee_user_id !== null && this.#assignments !== null) {
        await this.#assignments.createForTask(tx, {
          taskId: task.id,
          projectId,
          assignmentRevision: String(task.assignment_revision),
          assigneeUserId: task.assignee_user_id,
          actorUserId: principal.userId,
          onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
          sourceRoomId: task.source_room_id,
          sourceMessageId: task.source_message_id,
        });
      }

      const action = 'board.task.created';
      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(projectId),
        type: action,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'task',
        entityId: task.id,
        payload: {
          taskId: task.id,
          title: task.title,
          status: task.status,
          assigneeUserId: task.assignee_user_id,
          ...(task.source_room_id === null
            ? {}
            : {
                sourceRoomId: task.source_room_id,
                sourceMessageId: task.source_message_id,
              }),
        },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId,
        taskId: task.id,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action,
        ref: {
          title: task.title,
          status: task.status,
          assigneeUserId: task.assignee_user_id,
          ...(task.source_room_id === null
            ? {}
            : {
                sourceRoomId: task.source_room_id,
                sourceMessageId: task.source_message_id,
              }),
        },
      });

      if (idempotencyKey !== null) {
        await completeIdempotency(tx, idempotencyKey, { taskId: task.id });
      }

      return {
        task: await taskDetail(
          tx,
          representativeViewerId(principal),
          { task, role: access.role },
          principal.userId,
        ),
        replayed: false,
      };
    });
  }

  async updateTask(
    principal: ActorPrincipal,
    taskIdInput: string,
    input: UpdateTaskInput,
  ): Promise<TaskDetailView> {
    const taskId = parseUuid(taskIdInput, 'taskId');
    const normalized = normalizeUpdateTask(input);

    return this.#db.begin(async (tx) => {
      const access = await loadTaskAccess(
        tx,
        principal.userId,
        principal.organizationId,
        taskId,
        true,
        principal.representative ?? null,
      );

      const task = access.task;
      // A reassigned Worker may no longer be a writer, but the old dispatch
      // generation must still produce the documented STALE_REVISION answer.
      if (
        normalized.expectedAssignmentRevision !== null &&
        normalized.expectedAssignmentRevision !== BigInt(task.assignment_revision)
      ) {
        throw staleRevision('assignmentRevision');
      }
      requireTaskWriter(access, principal.userId);
      if (normalized.revision !== BigInt(task.revision)) {
        throw staleRevision();
      }

      const nextStatus: TaskStatus =
        normalized.status === undefined ? task.status : normalized.status;
      if (nextStatus !== task.status) {
        assertStatusTransition(task.status, nextStatus);
        if (nextStatus === 'done') {
          await assertTaskCanComplete(tx, taskId);
        }
      }

      const title =
        normalized.title === undefined
          ? task.title
          : trimmedOrNull(requiredString(normalized.title, 'title', BOARD_LIMITS.titleMax));
      if (title === null) throw new AppError('INVALID_ARGUMENT', 'title cannot be blank');
      const description =
        normalized.description === undefined
          ? task.description
          : trimmedOrNull(
              optionalString(
                normalized.description,
                'description',
                BOARD_LIMITS.descriptionMax,
              ),
            );
      const sortKey =
        normalized.sortKey === undefined
          ? task.sort_key
          : (parseSortKey(normalized.sortKey) ?? task.sort_key);
      const resultSummary =
        normalized.resultSummary === undefined
          ? task.result_summary
          : trimmedOrNull(
              optionalString(normalized.resultSummary, 'resultSummary', BOARD_LIMITS.resultMax),
            );
      let resultFileRefId = task.result_file_ref_id;
      if (normalized.resultFileRefId !== undefined) {
        resultFileRefId =
          normalized.resultFileRefId === null
            ? null
            : parseUuid(normalized.resultFileRefId, 'resultFileRefId');
        const fileRefs = this.#fileRefs;
        if (resultFileRefId !== null && fileRefs === null) {
          throw new AppError(
            'UNAVAILABLE',
            'File references cannot be validated without the Files service',
          );
        }
        if (resultFileRefId !== null && fileRefs !== null) {
          await fileRefs.assertBelongsToProject(tx, {
            projectId: task.project_id,
            organizationId: principal.organizationId,
            userId: principal.userId,
            fileRefId: resultFileRefId,
            ...(principal.representative === undefined
              ? {}
              : { representative: principal.representative }),
          });
        }
      }

      let assignee = task.assignee_user_id;
      if (normalized.assigneeUserId !== undefined) {
        assignee =
          normalized.assigneeUserId === null
            ? null
            : parseUuid(normalized.assigneeUserId, 'assigneeUserId');
        if (assignee !== task.assignee_user_id && assignee !== null) {
          await validateProjectAssignee(tx, task.project_id, assignee);
        }
      }
      const assigneeChanged = assignee !== task.assignee_user_id;
      const enteringTerminal = isTerminal(nextStatus) && !isTerminal(task.status);
      const reopened = isReopen(task.status, nextStatus);
      const dispatchChanged = assigneeChanged || enteringTerminal || reopened;

      const blockedReason = nextStatus === 'blocked'
        ? normalizeReason(
            normalized.blockedReason === undefined
              ? task.blocked_reason
              : normalized.blockedReason,
            'blockedReason',
          )
        : null;
      const closedReason = nextStatus === 'closed'
        ? normalizeReason(
            normalized.closedReason === undefined
              ? task.closed_reason
              : normalized.closedReason,
            'closedReason',
          )
        : null;
      const closedAt =
        nextStatus === 'done' || nextStatus === 'closed'
          ? (task.closed_at ?? new Date())
          : null;

      const unchanged =
        title === task.title &&
        description === task.description &&
        nextStatus === task.status &&
        sortKey === task.sort_key &&
        assignee === task.assignee_user_id &&
        blockedReason === task.blocked_reason &&
        closedReason === task.closed_reason &&
        resultSummary === task.result_summary &&
        resultFileRefId === task.result_file_ref_id;
      if (unchanged) {
        return taskDetail(tx, representativeViewerId(principal), access, principal.userId);
      }

      const updated = (await tx`
        update tasks
        set title = ${title},
            description = ${description},
            status = ${nextStatus},
            assignee_user_id = ${assignee},
            sort_key = ${sortKey},
            blocked_reason = ${blockedReason},
            closed_reason = ${closedReason},
            closed_at = ${closedAt},
            result_summary = ${resultSummary},
            result_file_ref_id = ${resultFileRefId},
            revision = revision + 1,
            assignment_revision = assignment_revision + ${dispatchChanged ? 1 : 0},
            updated_at = clock_timestamp()
        where id = ${taskId} and revision = ${String(normalized.revision)}
        returning *
      `) as unknown as TaskRow[];
      const updatedTask = updated[0];
      if (!updatedTask) throw staleRevision();

      if (dispatchChanged && this.#assignments !== null) {
        await this.#assignments.cancelForTask(tx, {
          taskId,
          reason: enteringTerminal
            ? 'task_terminal'
            : reopened
              ? 'task_reopened'
              : 'task_reassigned',
          exceptRevision: String(updatedTask.assignment_revision),
          actorUserId: principal.userId,
          onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        });
        if (!isTerminal(nextStatus) && updatedTask.assignee_user_id !== null) {
          await this.#assignments.createForTask(tx, {
            taskId,
            projectId: task.project_id,
            assignmentRevision: String(updatedTask.assignment_revision),
            assigneeUserId: updatedTask.assignee_user_id,
            actorUserId: principal.userId,
            onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
            sourceRoomId: task.source_room_id,
            sourceMessageId: task.source_message_id,
          });
        }
      }

      const action = taskAction(access, updatedTask, assigneeChanged, principal.userId);
      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(task.project_id),
        type: action,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'task',
        entityId: taskId,
        payload: {
          taskId,
          title,
          status: nextStatus,
          fromStatus: task.status,
          assigneeUserId: assignee,
          assignmentRevision: String(updatedTask.assignment_revision),
          ...(task.source_room_id === null
            ? {}
            : {
                sourceRoomId: task.source_room_id,
                sourceMessageId: task.source_message_id,
              }),
        },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId: task.project_id,
        taskId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action,
        ref: {
          title,
          status: nextStatus,
          fromStatus: task.status,
          assigneeUserId: assignee,
          ...(task.source_room_id === null
            ? {}
            : {
                sourceRoomId: task.source_room_id,
                sourceMessageId: task.source_message_id,
              }),
        },
      });

      return taskDetail(
        tx,
        representativeViewerId(principal),
        { ...access, task: updatedTask },
        principal.userId,
      );
    });
  }

  /**
   * A personal hide is an overlay: it never touches the Task row, revision,
   * Activity or Delivery, so other members keep the shared state unchanged.
   */
  async setPersonalHidden(
    principal: ActorPrincipal,
    taskIdInput: string,
    hidden: boolean,
  ): Promise<TaskDetailView> {
    const taskId = parseUuid(taskIdInput, 'taskId');
    return this.#db.begin(async (tx) => {
      const access = await loadTaskAccess(
        tx,
        principal.userId,
        principal.organizationId,
        taskId,
        false,
        principal.representative ?? null,
      );
      if (hidden) {
        await tx`
          insert into task_personal_hides (task_id, project_id, user_id)
          values (${taskId}, ${access.task.project_id}, ${principal.userId})
          on conflict (task_id, user_id) do nothing
        `;
      } else {
        await tx`
          delete from task_personal_hides
          where task_id = ${taskId} and user_id = ${principal.userId}
        `;
      }
      return taskDetail(
        tx,
        representativeViewerId(principal),
        access,
        principal.userId,
      );
    });
  }

  hideTask(principal: ActorPrincipal, taskId: string): Promise<TaskDetailView> {
    return this.setPersonalHidden(principal, taskId, true);
  }

  unhideTask(principal: ActorPrincipal, taskId: string): Promise<TaskDetailView> {
    return this.setPersonalHidden(principal, taskId, false);
  }

  async addDependency(
    principal: ActorPrincipal,
    taskIdInput: string,
    dependsOnTaskIdInput: string,
  ): Promise<DependencyView> {
    const taskId = parseUuid(taskIdInput, 'taskId');
    const dependsOnTaskId = parseUuid(dependsOnTaskIdInput, 'dependsOnTaskId');
    if (taskId === dependsOnTaskId) {
      throw new AppError('INVALID_ARGUMENT', 'A task cannot depend on itself');
    }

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

      const dependsRows = (await tx`
        select id from tasks
        where id = ${dependsOnTaskId} and project_id = ${access.task.project_id}
        limit 1
      `) as unknown as { id: string }[];
      if (!dependsRows[0]) throw new AppError('NOT_FOUND', 'Task not found');

      const cycle = (await tx`
        with recursive chain(task_id) as (
          select ${dependsOnTaskId}::uuid
          union
          select d.depends_on_task_id
          from task_dependencies d
          join chain c on d.task_id = c.task_id
        )
        select 1 from chain where task_id = ${taskId} limit 1
      `) as unknown as { '?column?': number }[];
      if (cycle.length > 0) {
        throw new AppError('INVALID_ARGUMENT', 'Dependency would create a cycle');
      }

      try {
        await tx`
          insert into task_dependencies (
            project_id, task_id, depends_on_task_id, created_by
          ) values (
            ${access.task.project_id}, ${taskId}, ${dependsOnTaskId}, ${principal.userId}
          )
        `;
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError('CONFLICT', 'Dependency already exists');
        }
        if (isConstraintViolation(error, 'task_dependencies_no_cycle')) {
          throw new AppError('INVALID_ARGUMENT', 'Dependency would create a cycle');
        }
        throw error;
      }

      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(access.task.project_id),
        type: 'board.dependency.added',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'task',
        entityId: taskId,
        payload: {
          taskId,
          dependsOnTaskId,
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
        action: 'board.dependency.added',
        ref: {
          taskId,
          dependsOnTaskId,
          ...(access.task.source_room_id === null
            ? {}
            : { sourceRoomId: access.task.source_room_id }),
        },
      });

      return this.#dependency(tx, taskId, dependsOnTaskId);
    });
  }

  async removeDependency(
    principal: ActorPrincipal,
    taskIdInput: string,
    dependsOnTaskIdInput: string,
  ): Promise<void> {
    const taskId = parseUuid(taskIdInput, 'taskId');
    const dependsOnTaskId = parseUuid(dependsOnTaskIdInput, 'dependsOnTaskId');

    await this.#db.begin(async (tx) => {
      const access = await loadTaskAccess(
        tx,
        principal.userId,
        principal.organizationId,
        taskId,
        true,
        principal.representative ?? null,
      );
      requireTaskWriter(access, principal.userId);

      const deleted = (await tx`
        delete from task_dependencies
        where task_id = ${taskId} and depends_on_task_id = ${dependsOnTaskId}
        returning task_id
      `) as unknown as { task_id: string }[];
      if (!deleted[0]) throw new AppError('NOT_FOUND', 'Dependency not found');

      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(access.task.project_id),
        type: 'board.dependency.removed',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'task',
        entityId: taskId,
        payload: { taskId, dependsOnTaskId },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId: access.task.project_id,
        taskId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action: 'board.dependency.removed',
        ref: { taskId, dependsOnTaskId },
      });
    });
  }

  async #dependency(
    tx: DbExecutor,
    taskId: string,
    dependsOnTaskId: string,
  ): Promise<DependencyView> {
    const rows = (await tx`
      select
        d.task_id, d.depends_on_task_id, d.created_at,
        dep.title as depends_on_title, dep.status as depends_on_status
      from task_dependencies d
      join tasks dep on dep.id = d.depends_on_task_id
      where d.task_id = ${taskId} and d.depends_on_task_id = ${dependsOnTaskId}
    `) as unknown as DependencyRow[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Dependency not found');
    return {
      taskId: row.task_id,
      dependsOnTaskId: row.depends_on_task_id,
      dependsOnTitle: row.depends_on_title,
      dependsOnStatus: row.depends_on_status,
      createdAt: requiredDateString(row.created_at),
    };
  }
}

export function createTaskService(db: Db): TaskService {
  return new TaskService(db);
}

function normalizeCreateTask(input: CreateTaskInput): NormalizedCreateTask {
  const requestId = parseRequestId(input.requestId);
  const title = trimmedOrNull(requiredString(input.title, 'title', BOARD_LIMITS.titleMax));
  if (title === null) throw new AppError('INVALID_ARGUMENT', 'title cannot be blank');
  const description = trimmedOrNull(
    optionalString(input.description, 'description', BOARD_LIMITS.descriptionMax),
  );
  const assigneeUserId = optionalUuid(input.assigneeUserId, 'assigneeUserId');
  const sourceRoomId = optionalUuid(input.sourceRoomId, 'sourceRoomId');
  const sourceMessageId = optionalUuid(input.sourceMessageId, 'sourceMessageId');
  if (sourceMessageId !== null && sourceRoomId === null) {
    throw new AppError('INVALID_ARGUMENT', 'sourceMessageId requires sourceRoomId');
  }
  const sortKey = parseSortKey(input.sortKey);

  if (input.todos !== undefined && !Array.isArray(input.todos)) {
    throw new AppError('INVALID_ARGUMENT', 'todos must be an array');
  }
  const rawTodos = input.todos ?? [];
  if (rawTodos.length > BOARD_LIMITS.initialTodosMax) {
    throw new AppError(
      'LIMIT',
      `At most ${BOARD_LIMITS.initialTodosMax} todos can be created with a task`,
    );
  }
  const todos = rawTodos.map((todo) => normalizeTodoInput(todo));

  return {
    requestId,
    title,
    description,
    assigneeUserId,
    sourceRoomId,
    sourceMessageId,
    sortKey,
    todos,
  };
}

function normalizeUpdateTask(input: UpdateTaskInput): NormalizedTaskUpdate {
  const revision = parseRevision(input.revision);
  const expectedAssignmentRevision =
    input.expectedAssignmentRevision === undefined
      ? null
      : parseRevision(input.expectedAssignmentRevision, 'expectedAssignmentRevision');

  const hasField =
    input.title !== undefined ||
    input.description !== undefined ||
    input.status !== undefined ||
    input.assigneeUserId !== undefined ||
    input.sortKey !== undefined ||
    input.blockedReason !== undefined ||
    input.closedReason !== undefined ||
    input.resultSummary !== undefined ||
    input.resultFileRefId !== undefined;
  if (!hasField) {
    throw new AppError('INVALID_ARGUMENT', 'At least one task field is required');
  }

  return {
    revision,
    expectedAssignmentRevision,
    title: input.title,
    description: input.description,
    status: input.status === undefined ? undefined : parseTaskStatus(input.status),
    assigneeUserId: input.assigneeUserId,
    sortKey: input.sortKey,
    blockedReason: input.blockedReason,
    closedReason: input.closedReason,
    resultSummary: input.resultSummary,
    resultFileRefId: input.resultFileRefId,
  };
}

async function assertTaskCanComplete(tx: DbExecutor, taskId: string): Promise<void> {
  const todos = (await tx`
    select count(*)::int as open
    from todos where task_id = ${taskId} and status <> 'done'
  `) as unknown as { open: number }[];
  if ((todos[0]?.open ?? 0) > 0) {
    throw new AppError('CONFLICT', 'All todos must be done before completing the task', {
      details: [{ field: 'todos', reason: 'unfinished_todos' }],
    });
  }
  const dependencies = (await tx`
    select count(*)::int as open
    from task_dependencies d
    join tasks dep on dep.id = d.depends_on_task_id
    where d.task_id = ${taskId} and dep.status <> 'done'
  `) as unknown as { open: number }[];
  if ((dependencies[0]?.open ?? 0) > 0) {
    throw new AppError('CONFLICT', 'Dependencies must be done before completing the task', {
      details: [{ field: 'dependencies', reason: 'unmet_dependencies' }],
    });
  }
}

function taskAction(
  before: TaskAccess,
  after: TaskRow,
  assigneeChanged: boolean,
  actorUserId: string,
): string {
  if (assigneeChanged) return 'board.task.assigned';
  if (isReopen(before.task.status, after.status)) return 'board.task.reopened';
  if (after.status === 'blocked' && before.task.status !== 'blocked') {
    return 'board.task.blocked';
  }
  if (after.status === 'done' && before.task.status !== 'done') {
    return 'board.task.completed';
  }
  if (after.status === 'closed' && before.task.status !== 'closed') {
    return 'board.task.closed';
  }
  if (
    before.task.status === 'pending' &&
    after.status === 'running' &&
    actorUserId === after.assignee_user_id
  ) {
    return 'board.task.claimed';
  }
  return 'board.task.updated';
}

function normalizeReason(value: string | null | undefined, field: string): string {
  if (value === undefined || value === null) {
    throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  }
  const text = trimmedOrNull(optionalString(value, field, BOARD_LIMITS.reasonMax));
  if (text === null) throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  return text;
}
