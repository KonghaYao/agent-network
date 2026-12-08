import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { BOARD_LIMITS, type BoardService, type TaskDetailView, type TaskView, type TodoView } from '@webots/board';
import { AppError, toErrorBody, type ActorPrincipal } from '@webots/contracts';
import type { FileRefView, FileService } from '@webots/files';
import type { Logger } from '@webots/kernel';
import { z } from 'zod';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID = z.string().regex(UUID_PATTERN, 'must be a UUID');
const TITLE = z.string().min(1).max(BOARD_LIMITS.titleMax);
const REVISION = z.union([z.string().min(1).max(20), z.number().int().min(1)]);
const STATUS = z.enum(['pending', 'running', 'blocked', 'done', 'closed']);
const LIMIT = z.number().int().min(1).max(BOARD_LIMITS.listMax);
const CURSOR = z.string().regex(/^\d{1,7}$/, 'must be a numeric offset');

export interface TaskToolOptions {
  readonly principal: ActorPrincipal;
  readonly board: BoardService;
  /** Optional metadata lookup for a Task's fixed delivery ref. */
  readonly files?: FileService | null;
  readonly logger: Logger;
  /** Adds the dependency write tool; only the Coordinator composition sets it. */
  readonly dependencyTools?: boolean;
}

/**
 * Registers the five Task tools. Every handler re-checks the token scope and
 * Board re-checks project/room membership plus representative bounds.
 */
export function registerTaskTools(server: McpServer, options: TaskToolOptions): void {
  const scopes = new Set(options.principal.scopes);
  if (scopes.has('task:read')) {
    registerList(server, options);
    registerRead(server, options);
  }
  if (scopes.has('task:write')) {
    registerCreate(server, options);
    registerUpdate(server, options);
    registerTodoUpdate(server, options);
    if (options.dependencyTools === true) registerDependencyUpdate(server, options);
  }
}

type ListInput = {
  project_id?: string;
  status?: 'pending' | 'running' | 'blocked' | 'done' | 'closed';
  assignee_user_id?: string;
  room_id?: string;
  filter?: 'assigned' | 'created';
  limit?: number;
  cursor?: string;
};

function registerList(server: McpServer, options: TaskToolOptions): void {
  server.registerTool(
    'task_list',
    {
      title: 'Tasks list',
      description:
        'List one project\'s tasks (optionally filtered by status, assignee or source room) or My Tasks across projects. Without project_id, filter is required and must be assigned or created; status can narrow it to blocked or closed. Results are ordered deterministically; pass next_cursor as cursor to read the next page.',
      inputSchema: z
        .object({
          project_id: UUID.optional(),
          status: STATUS.optional(),
          assignee_user_id: UUID.optional(),
          room_id: UUID.optional(),
          filter: z.enum(['assigned', 'created']).optional(),
          limit: LIMIT.optional(),
          cursor: CURSOR.optional(),
        })
        .strict(),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input: ListInput): Promise<CallToolResult> =>
      runTool('task_list', options, async () => {
        requireScope(options.principal, 'task:read');
        const offset = input.cursor === undefined ? 0 : Number(input.cursor);
        const limit = input.limit ?? BOARD_LIMITS.listDefault;
        if (input.project_id === undefined) {
          if (input.filter === undefined) {
            throw new AppError(
              'INVALID_ARGUMENT',
              'filter is required when project_id is omitted',
            );
          }
          if (input.assignee_user_id !== undefined || input.room_id !== undefined) {
            throw new AppError(
              'INVALID_ARGUMENT',
              'assignee_user_id and room_id require project_id',
            );
          }
          const tasks = await options.board.queries.myTasks(options.principal, {
            filter: input.filter,
            limit,
            offset,
            ...(input.status === undefined ? {} : { status: input.status }),
          });
          return {
            filter: input.filter,
            tasks: tasks.map(taskPayload),
            next_cursor: nextCursor(tasks.length, limit, offset),
          };
        }
        if (input.filter !== undefined) {
          throw new AppError(
            'INVALID_ARGUMENT',
            'filter is only valid when project_id is omitted',
          );
        }
        const tasks = await options.board.queries.listTasks(
          options.principal,
          input.project_id,
          {
            limit,
            offset,
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.assignee_user_id === undefined
              ? {}
              : { assigneeUserId: input.assignee_user_id }),
            ...(input.room_id === undefined ? {} : { roomId: input.room_id }),
          },
        );
        return {
          tasks: tasks.map(taskPayload),
          next_cursor: nextCursor(tasks.length, limit, offset),
        };
      }),
  );
}

function nextCursor(count: number, limit: number, offset: number): string | null {
  return count === limit ? String(offset + count) : null;
}

function registerRead(server: McpServer, options: TaskToolOptions): void {
  server.registerTool(
    'task_read',
    {
      title: 'Tasks read',
      description:
        'Read one task with its todos, dependencies, project role and fixed result file ref. Source room/message ids are null when the caller cannot see the source discussion.',
      inputSchema: z.object({ task_id: UUID }).strict(),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input: { task_id: string }): Promise<CallToolResult> =>
      runTool('task_read', options, async () => {
        requireScope(options.principal, 'task:read');
        const task = await options.board.queries.getTask(options.principal, input.task_id);
        return { task: await taskDetailPayload(task, options) };
      }),
  );
}

function registerCreate(server: McpServer, options: TaskToolOptions): void {
  server.registerTool(
    'task_create',
    {
      title: 'Tasks create',
      description:
        'Create a task with a required request_id for idempotent retries. Optional todos are one level deep. When assignee_user_id is set the server creates exactly one task_assignment Delivery in the same transaction, unless the source message already invoked that recipient; mentions alone never dispatch.',
      inputSchema: z
        .object({
          project_id: UUID,
          request_id: z.string().min(8).max(64),
          title: TITLE,
          description: z.string().max(BOARD_LIMITS.descriptionMax).nullable().optional(),
          assignee_user_id: UUID.nullable().optional(),
          source_room_id: UUID.nullable().optional(),
          source_message_id: UUID.nullable().optional(),
          sort_key: z.string().max(20).optional(),
          todos: z
            .array(
              z
                .object({
                  title: TITLE,
                  assignee_user_id: UUID.nullable().optional(),
                  sort_key: z.string().max(20).optional(),
                })
                .strict(),
            )
            .max(BOARD_LIMITS.initialTodosMax)
            .optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      project_id: string;
      request_id: string;
      title: string;
      description?: string | null;
      assignee_user_id?: string | null;
      source_room_id?: string | null;
      source_message_id?: string | null;
      sort_key?: string;
      todos?: readonly {
        title: string;
        assignee_user_id?: string | null;
        sort_key?: string;
      }[];
    }): Promise<CallToolResult> =>
      runTool('task_create', options, async () => {
        requireScope(options.principal, 'task:write');
        const result = await options.board.tasks.createTask(
          options.principal,
          input.project_id,
          {
            requestId: input.request_id,
            title: input.title,
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.assignee_user_id === undefined
              ? {}
              : { assigneeUserId: input.assignee_user_id }),
            ...(input.source_room_id === undefined
              ? {}
              : { sourceRoomId: input.source_room_id }),
            ...(input.source_message_id === undefined
              ? {}
              : { sourceMessageId: input.source_message_id }),
            ...(input.sort_key === undefined ? {} : { sortKey: input.sort_key }),
            ...(input.todos === undefined
              ? {}
              : {
                  todos: input.todos.map((todo) => ({
                    title: todo.title,
                    ...(todo.assignee_user_id === undefined
                      ? {}
                      : { assigneeUserId: todo.assignee_user_id }),
                    ...(todo.sort_key === undefined ? {} : { sortKey: todo.sort_key }),
                  })),
                }),
          },
        );
        return {
          task: await taskDetailPayload(result.task, options),
          replayed: result.replayed,
        };
      }),
  );
}

function registerUpdate(server: McpServer, options: TaskToolOptions): void {
  server.registerTool(
    'task_update',
    {
      title: 'Tasks update',
      description:
        'Update a task using its revision. Reassignment, entering done/closed, or reopening increments assignment_revision, cancels old open task_assignment Deliveries and dispatches the new generation when the task stays open. Pass expected_assignment_revision to reject a stale Worker. result_file_ref_id must belong to the same project library.',
      inputSchema: z
        .object({
          task_id: UUID,
          revision: REVISION,
          expected_assignment_revision: REVISION.optional(),
          title: TITLE.optional(),
          description: z.string().max(BOARD_LIMITS.descriptionMax).nullable().optional(),
          status: STATUS.optional(),
          assignee_user_id: UUID.nullable().optional(),
          blocked_reason: z.string().max(BOARD_LIMITS.reasonMax).nullable().optional(),
          closed_reason: z.string().max(BOARD_LIMITS.reasonMax).nullable().optional(),
          result_summary: z.string().max(BOARD_LIMITS.resultMax).nullable().optional(),
          result_file_ref_id: UUID.nullable().optional(),
          sort_key: z.string().max(20).optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input: {
      task_id: string;
      revision: string | number;
      expected_assignment_revision?: string | number;
      title?: string;
      description?: string | null;
      status?: 'pending' | 'running' | 'blocked' | 'done' | 'closed';
      assignee_user_id?: string | null;
      blocked_reason?: string | null;
      closed_reason?: string | null;
      result_summary?: string | null;
      result_file_ref_id?: string | null;
      sort_key?: string;
    }): Promise<CallToolResult> =>
      runTool('task_update', options, async () => {
        requireScope(options.principal, 'task:write');
        const task = await options.board.tasks.updateTask(options.principal, input.task_id, {
          revision: input.revision,
          ...(input.expected_assignment_revision === undefined
            ? {}
            : { expectedAssignmentRevision: input.expected_assignment_revision }),
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.assignee_user_id === undefined
            ? {}
            : { assigneeUserId: input.assignee_user_id }),
          ...(input.blocked_reason === undefined
            ? {}
            : { blockedReason: input.blocked_reason }),
          ...(input.closed_reason === undefined
            ? {}
            : { closedReason: input.closed_reason }),
          ...(input.result_summary === undefined
            ? {}
            : { resultSummary: input.result_summary }),
          ...(input.result_file_ref_id === undefined
            ? {}
            : { resultFileRefId: input.result_file_ref_id }),
          ...(input.sort_key === undefined ? {} : { sortKey: input.sort_key }),
        });
        return { task: await taskDetailPayload(task, options) };
      }),
  );
}

function registerTodoUpdate(server: McpServer, options: TaskToolOptions): void {
  server.registerTool(
    'todo_update',
    {
      title: 'Todos update',
      description:
        'Create, update or delete one one-level Todo. update and delete require todo_id and the revision that was read; a stale revision returns STALE_REVISION. Todos cannot be nested.',
      inputSchema: z
        .object({
          operation: z.enum(['create', 'update', 'delete']),
          task_id: UUID,
          todo_id: UUID.optional(),
          revision: REVISION.optional(),
          title: TITLE.optional(),
          status: STATUS.optional(),
          assignee_user_id: UUID.nullable().optional(),
          sort_key: z.string().max(20).optional(),
          blocked_reason: z.string().max(BOARD_LIMITS.reasonMax).nullable().optional(),
          closed_reason: z.string().max(BOARD_LIMITS.reasonMax).nullable().optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input: {
      operation: 'create' | 'update' | 'delete';
      task_id: string;
      todo_id?: string;
      revision?: string | number;
      title?: string;
      status?: 'pending' | 'running' | 'blocked' | 'done' | 'closed';
      assignee_user_id?: string | null;
      sort_key?: string;
      blocked_reason?: string | null;
      closed_reason?: string | null;
    }): Promise<CallToolResult> =>
      runTool('todo_update', options, async () => {
        requireScope(options.principal, 'task:write');
        if (input.operation === 'create') {
          if (input.todo_id !== undefined || input.revision !== undefined) {
            throw new AppError(
              'INVALID_ARGUMENT',
              'create does not accept todo_id or revision',
            );
          }
          if (input.title === undefined) {
            throw new AppError('INVALID_ARGUMENT', 'title is required for create');
          }
          const todo = await options.board.todos.createTodo(
            options.principal,
            input.task_id,
            {
              title: input.title,
              ...(input.assignee_user_id === undefined
                ? {}
                : { assigneeUserId: input.assignee_user_id }),
              ...(input.sort_key === undefined ? {} : { sortKey: input.sort_key }),
            },
          );
          return { operation: 'create', todo: todoPayload(todo) };
        }
        if (input.todo_id === undefined || input.revision === undefined) {
          throw new AppError(
            'INVALID_ARGUMENT',
            `${input.operation} requires todo_id and revision`,
          );
        }
        if (input.operation === 'delete') {
          rejectDeleteFields(input);
          await options.board.todos.deleteTodo(
            options.principal,
            input.task_id,
            input.todo_id,
            { revision: input.revision },
          );
          return { operation: 'delete', todo_id: input.todo_id, deleted: true };
        }
        const todo = await options.board.todos.updateTodo(
          options.principal,
          input.task_id,
          input.todo_id,
          {
            revision: input.revision,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.assignee_user_id === undefined
              ? {}
              : { assigneeUserId: input.assignee_user_id }),
            ...(input.sort_key === undefined ? {} : { sortKey: input.sort_key }),
            ...(input.blocked_reason === undefined
              ? {}
              : { blockedReason: input.blocked_reason }),
            ...(input.closed_reason === undefined
              ? {}
              : { closedReason: input.closed_reason }),
          },
        );
        return { operation: 'update', todo: todoPayload(todo) };
      }),
  );
}

function registerDependencyUpdate(server: McpServer, options: TaskToolOptions): void {
  server.registerTool(
    'task_dependency_update',
    {
      title: 'Task dependency update',
      description:
        'Add or remove one dependency edge between two tasks in the same project. Adding a dependency that would create a cycle returns INVALID_ARGUMENT; a dependency already present returns CONFLICT on add and NOT_FOUND on remove.',
      inputSchema: z
        .object({
          operation: z.enum(['add', 'remove']),
          task_id: UUID,
          depends_on_task_id: UUID,
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input: {
      operation: 'add' | 'remove';
      task_id: string;
      depends_on_task_id: string;
    }): Promise<CallToolResult> =>
      runTool('task_dependency_update', options, async () => {
        requireScope(options.principal, 'task:write');
        if (input.operation === 'add') {
          const dependency = await options.board.tasks.addDependency(
            options.principal,
            input.task_id,
            input.depends_on_task_id,
          );
          return {
            operation: 'add',
            dependency: {
              task_id: dependency.taskId,
              depends_on_task_id: dependency.dependsOnTaskId,
              depends_on_title: dependency.dependsOnTitle,
              depends_on_status: dependency.dependsOnStatus,
              created_at: dependency.createdAt,
            },
          };
        }
        await options.board.tasks.removeDependency(
          options.principal,
          input.task_id,
          input.depends_on_task_id,
        );
        return {
          operation: 'remove',
          task_id: input.task_id,
          depends_on_task_id: input.depends_on_task_id,
          deleted: true,
        };
      }),
  );
}

function rejectDeleteFields(input: {
  readonly title?: string;
  readonly status?: string;
  readonly assignee_user_id?: string | null;
  readonly sort_key?: string;
  readonly blocked_reason?: string | null;
  readonly closed_reason?: string | null;
}): void {
  if (
    input.title !== undefined ||
    input.status !== undefined ||
    input.assignee_user_id !== undefined ||
    input.sort_key !== undefined ||
    input.blocked_reason !== undefined ||
    input.closed_reason !== undefined
  ) {
    throw new AppError('INVALID_ARGUMENT', 'delete does not accept other fields');
  }
}

async function taskDetailPayload(
  task: TaskDetailView,
  options: TaskToolOptions,
): Promise<Record<string, unknown>> {
  return {
    ...taskPayload(task),
    project_role: task.projectRole,
    todos: task.todos.map(todoPayload),
    depends_on: task.dependsOn.map((dependency) => ({
      task_id: dependency.taskId,
      depends_on_task_id: dependency.dependsOnTaskId,
      depends_on_title: dependency.dependsOnTitle,
      depends_on_status: dependency.dependsOnStatus,
      created_at: dependency.createdAt,
    })),
    result_file_ref: await resultFileRef(task, options),
  };
}

function taskPayload(task: TaskView): Record<string, unknown> {
  return {
    id: task.id,
    project_id: task.projectId,
    project_name: task.projectName,
    title: task.title,
    description: task.description,
    status: task.status,
    created_by: task.createdBy,
    assignee_user_id: task.assigneeUserId,
    assignee_display_name: task.assigneeDisplayName,
    source_room_id: task.sourceRoomId,
    source_room_title: task.sourceRoomTitle,
    source_message_id: task.sourceMessageId,
    source_hidden: task.sourceHidden,
    result_summary: task.resultSummary,
    result_file_ref_id: task.resultFileRefId,
    blocked_reason: task.blockedReason,
    closed_reason: task.closedReason,
    sort_key: task.sortKey,
    revision: task.revision,
    assignment_revision: task.assignmentRevision,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
    closed_at: task.closedAt,
    progress: task.progress,
    todo_count: task.todoCount,
    done_todo_count: task.doneTodoCount,
  };
}

function todoPayload(todo: TodoView): Record<string, unknown> {
  return {
    id: todo.id,
    task_id: todo.taskId,
    title: todo.title,
    status: todo.status,
    assignee_user_id: todo.assigneeUserId,
    assignee_display_name: todo.assigneeDisplayName,
    created_by: todo.createdBy,
    sort_key: todo.sortKey,
    revision: todo.revision,
    blocked_reason: todo.blockedReason,
    closed_reason: todo.closedReason,
    created_at: todo.createdAt,
    updated_at: todo.updatedAt,
    closed_at: todo.closedAt,
  };
}

async function resultFileRef(
  task: TaskDetailView,
  options: TaskToolOptions,
): Promise<Record<string, unknown> | null> {
  if (task.resultFileRefId === null || options.files == null) return null;
  try {
    const ref = await options.files.describeRef(options.principal, {
      projectId: task.projectId,
      fileRefId: task.resultFileRefId,
    });
    return ref === null ? null : fileRefPayload(ref);
  } catch {
    // The task itself stays readable even if its library was removed later.
    return null;
  }
}

function fileRefPayload(ref: FileRefView): Record<string, unknown> {
  return {
    file_ref_id: ref.fileRefId,
    file_id: ref.fileId,
    version_id: ref.versionId,
    version_seq: ref.versionSeq,
    path: ref.path,
    name: ref.name,
    media_type: ref.mediaType,
    size_bytes: ref.sizeBytes,
    hash: ref.hash,
    author_user_id: ref.authorUserId,
    author_actor_id: ref.authorActorId,
    author_name: ref.authorName,
    metadata: ref.metadata,
    created_at: ref.createdAt,
  };
}

async function runTool(
  tool: string,
  options: TaskToolOptions,
  work: () => Promise<unknown>,
): Promise<CallToolResult> {
  try {
    return ok(await work());
  } catch (error) {
    const body = toErrorBody(error);
    options.logger.warn('mcp_tool_error', {
      tool,
      code: body.error.code,
      error_name: error instanceof Error ? error.name : typeof error,
    });
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(body) }],
    };
  }
}

function ok(payload: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function requireScope(principal: ActorPrincipal, scope: string): void {
  if (!principal.scopes.includes(scope)) {
    throw new AppError('FORBIDDEN', `The ${scope} scope is required`);
  }
}
