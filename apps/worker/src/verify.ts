import { WorkerMcpClient } from './mcp.ts';

export interface WorkerVerification {
  readonly ok: boolean;
  readonly issues: readonly string[];
  readonly taskId: string;
  readonly fileRefId: string | null;
  readonly todoId: string | null;
  readonly receiptMessageId: string | null;
  readonly taskStatus: string | null;
}

interface TaskPayload {
  readonly record: Record<string, unknown> | null;
  readonly projectId: string | null;
  readonly sourceRoomId: string | null;
  readonly revision: string | null;
  readonly assignmentRevision: string | null;
  readonly resultFileRefId: string | null;
  readonly assigneeUserId: string | null;
  readonly status: string | null;
  readonly todos: readonly Record<string, unknown>[];
}

/**
 * Host-side acceptance. The model's final text is not evidence: every check
 * re-reads Board/Files/Network with the Worker's own token.
 */
export async function verifyWorkerOutput(
  client: WorkerMcpClient,
  input: {
    readonly deliveryId: string;
    readonly taskId: string;
    readonly workerUserId: string;
  },
): Promise<WorkerVerification> {
  const issues: string[] = [];
  const task = await readTask(client, input.taskId);
  if (task.record === null) {
    return {
      ok: false,
      issues: ['task_missing'],
      taskId: input.taskId,
      fileRefId: null,
      todoId: null,
      receiptMessageId: null,
      taskStatus: null,
    };
  }
  if (task.assigneeUserId !== input.workerUserId) issues.push('task_assignee_mismatch');
  if (task.status !== 'running' && task.status !== 'done') issues.push('task_status_not_updated');
  if (task.resultFileRefId === null) issues.push('task_result_file_missing');

  const doneTodo = task.todos.find((todo) => todo.status === 'done');
  if (doneTodo === undefined) issues.push('todo_not_done');
  const todoId = typeof doneTodo?.id === 'string' ? doneTodo.id : null;

  let fileRefId = task.resultFileRefId;
  if (fileRefId !== null && task.projectId !== null) {
    try {
      const file = await client.call('file_read', {
        project_id: task.projectId,
        file_ref_id: fileRefId,
      });
      const content = typeof file.content_text === 'string' ? file.content_text : '';
      if (!content.includes(input.deliveryId)) issues.push('file_content_missing_delivery');
      if (!content.includes(input.taskId)) issues.push('file_content_missing_task');
      if (
        typeof file.author_user_id === 'string' &&
        file.author_user_id !== input.workerUserId
      ) {
        issues.push('file_author_mismatch');
      }
      const actualRef = file.file_ref_id;
      if (typeof actualRef === 'string') fileRefId = actualRef;
    } catch {
      issues.push('file_read_failed');
    }
  }

  let receiptMessageId: string | null = null;
  if (task.sourceRoomId === null) {
    issues.push('receipt_room_missing');
  } else {
    try {
      const page = await client.call('network_read', {
        room_id: task.sourceRoomId,
        limit: 50,
      });
      const messages = Array.isArray(page.messages) ? page.messages : [];
      for (const value of messages) {
        if (typeof value !== 'object' || value === null) continue;
        const message = value as Record<string, unknown>;
        if (
          message.sender_user_id === input.workerUserId &&
          typeof message.body === 'string' &&
          message.body.includes(input.deliveryId)
        ) {
          receiptMessageId = typeof message.message_id === 'string' ? message.message_id : null;
          break;
        }
      }
      if (receiptMessageId === null) issues.push('receipt_missing');
    } catch {
      issues.push('receipt_read_failed');
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    taskId: input.taskId,
    fileRefId,
    todoId,
    receiptMessageId,
    taskStatus: task.status,
  };
}

/**
 * After the delivery is terminal, the host marks the Task done. Doing this
 * before finish would cancel the active task_assignment delivery by design.
 */
export async function finalizeTaskDone(
  client: WorkerMcpClient,
  input: {
    readonly taskId: string;
    readonly expectedAssignmentRevision: string | null;
  },
): Promise<{ readonly status: string; readonly error: string | null }> {
  let task = await readTask(client, input.taskId);
  if (task.record === null) return { status: 'missing', error: 'task_missing' };
  if (task.status === 'done' || task.status === 'closed') {
    return { status: task.status, error: null };
  }
  try {
    for (const todo of task.todos) {
      if (todo.status === 'done' || todo.status === 'closed') continue;
      const todoId = typeof todo.id === 'string' ? todo.id : null;
      const revision = todo.revision;
      if (todoId === null || revision === undefined) continue;
      await client.call('todo_update', {
        operation: 'update',
        task_id: input.taskId,
        todo_id: todoId,
        revision,
        status: 'done',
      });
    }
    task = await readTask(client, input.taskId);
  } catch {
    return { status: task.status ?? 'unknown', error: 'todo_update_failed' };
  }
  if (task.revision === null) return { status: task.status ?? 'unknown', error: 'revision_missing' };
  try {
    const updated = await client.call('task_update', {
      task_id: input.taskId,
      revision: task.revision,
      ...(input.expectedAssignmentRevision === null
        ? {}
        : { expected_assignment_revision: input.expectedAssignmentRevision }),
      status: 'done',
    });
    const record = asTask(updated);
    return { status: String(record?.status ?? 'unknown'), error: null };
  } catch {
    return { status: task.status ?? 'unknown', error: 'task_update_failed' };
  }
}

async function readTask(client: WorkerMcpClient, taskId: string): Promise<TaskPayload> {
  const response = await client.call('task_read', { task_id: taskId });
  const record = asTask(response);
  const todos = Array.isArray(record?.todos)
    ? record.todos.filter(
        (todo): todo is Record<string, unknown> =>
          typeof todo === 'object' && todo !== null,
      )
    : [];
  return {
    record,
    projectId: typeof record?.project_id === 'string' ? record.project_id : null,
    sourceRoomId:
      typeof record?.source_room_id === 'string' ? record.source_room_id : null,
    revision:
      typeof record?.revision === 'string'
        ? record.revision
        : typeof record?.revision === 'number'
          ? String(record.revision)
          : null,
    assignmentRevision:
      typeof record?.assignment_revision === 'string'
        ? record.assignment_revision
        : typeof record?.assignment_revision === 'number'
          ? String(record.assignment_revision)
          : null,
    resultFileRefId:
      typeof record?.result_file_ref_id === 'string' ? record.result_file_ref_id : null,
    assigneeUserId:
      typeof record?.assignee_user_id === 'string' ? record.assignee_user_id : null,
    status: typeof record?.status === 'string' ? record.status : null,
    todos,
  };
}

function asTask(value: Record<string, unknown>): Record<string, unknown> | null {
  const task = value.task;
  return typeof task === 'object' && task !== null && !Array.isArray(task)
    ? (task as Record<string, unknown>)
    : null;
}
