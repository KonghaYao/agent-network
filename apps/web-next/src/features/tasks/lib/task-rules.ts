import type {
  DeliveryStatus,
  ProjectRole,
  TaskDetailView,
  TaskProgress,
  TaskStatus,
  TaskView,
  TodoStatus,
  TodoView,
} from '@/lib/api/types';
import { ApiError } from '@/lib/api/types';

export const TASK_STATUSES: readonly TaskStatus[] = [
  'pending',
  'running',
  'blocked',
  'done',
  'closed',
];

export interface TaskStatusMeta {
  readonly label: string;
  readonly hint: string;
  readonly dot: string;
  readonly lane: string;
}

export const TASK_STATUS_META: Readonly<Record<TaskStatus, TaskStatusMeta>> = {
  pending: {
    label: '待处理',
    hint: '等待开始',
    dot: 'bg-slate-400',
    lane: 'border-t-slate-400/70',
  },
  running: {
    label: '进行中',
    hint: '正在处理',
    dot: 'bg-sky-500',
    lane: 'border-t-sky-500/70',
  },
  blocked: {
    label: '受阻',
    hint: '需要原因与下一步',
    dot: 'bg-amber-500',
    lane: 'border-t-amber-500/70',
  },
  done: {
    label: '已完成',
    hint: '可重开',
    dot: 'bg-emerald-500',
    lane: 'border-t-emerald-500/70',
  },
  closed: {
    label: '已关闭',
    hint: '失败或取消，需原因',
    dot: 'bg-muted-foreground/40',
    lane: 'border-t-border',
  },
};

const TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  pending: ['running', 'blocked', 'done', 'closed'],
  running: ['blocked', 'done', 'closed'],
  blocked: ['running', 'done', 'closed'],
  done: ['pending', 'running', 'closed'],
  closed: ['pending', 'running'],
};

/** Targets excluding the current status, in server transition order. */
export function allowedTargetStatuses(current: TaskStatus): readonly TaskStatus[] {
  return TRANSITIONS[current];
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return status === 'done' || status === 'closed';
}

export function canCreateTask(role: ProjectRole, scopes: readonly string[]): boolean {
  return role !== 'viewer' && scopes.includes('task:write');
}

export function canWriteTask(
  task: Pick<TaskDetailView, 'projectRole' | 'createdBy' | 'assigneeUserId'>,
  userId: string,
  scopes: readonly string[],
): boolean {
  if (!scopes.includes('task:write')) return false;
  if (task.projectRole === 'viewer') return false;
  if (task.projectRole === 'owner' || task.projectRole === 'admin') return true;
  return task.createdBy === userId || task.assigneeUserId === userId;
}

export function canWriteTodo(
  task: Pick<TaskDetailView, 'projectRole' | 'createdBy' | 'assigneeUserId' | 'status'>,
  todo: Pick<TodoView, 'assigneeUserId'>,
  userId: string,
  scopes: readonly string[],
): boolean {
  if (isTerminalStatus(task.status)) return false;
  if (!scopes.includes('task:write')) return false;
  if (task.projectRole === 'viewer') return false;
  if (task.projectRole === 'owner' || task.projectRole === 'admin') return true;
  return (
    task.createdBy === userId || task.assigneeUserId === userId || todo.assigneeUserId === userId
  );
}

/** Checkbox transition shared by the detail page and inline Board rows. */
export function nextTodoStatus(todo: Pick<TodoView, 'status'>): TodoStatus | null {
  if (todo.status === 'done') return 'pending';
  if (todo.status === 'closed') return null;
  return 'done';
}

export function progressLabel(progress: TaskProgress | null | undefined): string {
  if (progress === null || progress === undefined || progress.total === 0) return '无 Todo';
  return `${String(progress.done)}/${String(progress.total)} · ${String(progress.percent)}%`;
}

export function shortTaskId(taskId: string): string {
  return taskId.slice(0, 8);
}

export function assignmentChanged(task: TaskView, assigneeUserId: string | null): boolean {
  return (task.assigneeUserId ?? null) !== assigneeUserId;
}

export function unfinishedTodoCount(task: Pick<TaskDetailView, 'todos'>): number {
  return task.todos.filter((todo) => todo.status !== 'done').length;
}

export function unmetDependencyCount(task: Pick<TaskDetailView, 'dependsOn'>): number {
  return task.dependsOn.filter((dependency) => dependency.dependsOnStatus !== 'done').length;
}

/** Client-side pre-check for the "done" target; dependencies stay server-side. */
export function completionPrecheck(
  task: Pick<TaskView, 'todoCount' | 'doneTodoCount'>,
): string | null {
  const open = task.todoCount - task.doneTodoCount;
  if (open <= 0) return null;
  return `还有 ${String(open)} 个未完成 Todo，不能把任务标记为完成。请先完成 Todo，或打开任务详情处理。`;
}

export const DELIVERY_STATUS_LABELS: Readonly<Record<DeliveryStatus, string>> = {
  pending: '待领取',
  claimed: '处理中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export function deliveryTone(status: DeliveryStatus): string {
  if (status === 'completed') return 'text-emerald-600 dark:text-emerald-400';
  if (status === 'failed') return 'text-destructive';
  if (status === 'claimed') return 'text-sky-600 dark:text-sky-400';
  if (status === 'cancelled') return 'text-muted-foreground';
  return 'text-amber-600 dark:text-amber-400';
}

function detailReason(error: ApiError): string | null {
  for (const detail of error.details) {
    if (detail.reason === 'unfinished_todos') {
      return '还有未完成的 Todo，不能把任务标记为完成。请先完成 Todo。';
    }
    if (detail.reason === 'unmet_dependencies') {
      return '依赖任务尚未完成，不能把任务标记为完成。请先完成依赖任务。';
    }
    if (detail.reason.startsWith('not_a_project_member:')) {
      return '负责人不是当前项目的有效成员，请重新选择。';
    }
  }
  return null;
}

/**
 * Server errors use stable codes but English prose. Keep the user-facing
 * mapping here so the Board, task detail and Todo rows agree.
 */
export function describeTaskError(error: unknown, fallback = '操作失败，请稍后重试。'): string {
  if (!(error instanceof ApiError)) {
    if (error instanceof Error && error.message.length > 0) return error.message;
    return fallback;
  }
  if (error.status === 401) return '登录已失效，请重新登录后再试。';

  const mapped = detailReason(error);
  if (mapped !== null) return mapped;

  if (error.code === 'STALE_REVISION') {
    return '其他人刚刚修改过这条记录，已保留你的输入。请采用最新值或基于最新值重试。';
  }
  if (error.code === 'AGENT_UNAVAILABLE') {
    return '该 Agent 已暂停、停用或归档，无法接收新的派发。请选择其他负责人。';
  }
  if (error.code === 'TARGET_INVALID') return '目标用户不是当前组织的有效成员。';
  if (error.code === 'LIMIT') return '已超过允许的数量上限。';
  if (error.code === 'CONFLICT') {
    const message = error.message.toLowerCase();
    if (message.includes('cannot move')) return '当前状态不能直接变更为目标状态。';
    if (message.includes('reason')) return '进入受阻或关闭状态必须填写原因。';
    if (message.includes('dependency already exists')) return '这个依赖已经存在。';
    if (message.includes('itself')) return '任务不能依赖自己。';
    if (message.includes('cycle')) return '不能添加这个依赖：会形成循环依赖。';
    if (message.includes('todos')) return '还有未完成的 Todo，不能完成任务。';
    if (message.includes('dependencies')) return '依赖任务尚未完成，不能完成任务。';
    return error.message;
  }
  if (error.code === 'FORBIDDEN') return '当前角色没有执行该操作的权限。';
  if (error.code === 'NOT_FOUND') return '任务或项目不存在，可能已被删除或你已无权访问。';
  if (error.code === 'INVALID_ARGUMENT') return '提交的内容不合法，请检查后重试。';
  if (error.code === 'UNAVAILABLE') return '服务暂时不可用，请稍后重试。';
  return error.message.length > 0 ? error.message : fallback;
}

export function describeDependencyError(error: unknown): string {
  const message = describeTaskError(error, '调整依赖失败，请重试。');
  if (message.toLowerCase().includes('cycle')) {
    return '不能添加这个依赖：会形成循环依赖。请先移除链路上的其他依赖。';
  }
  return message;
}

export function describeStatusTarget(task: TaskView, target: TaskStatus): string {
  return `将「${task.title}」从${TASK_STATUS_META[task.status].label}移动到${
    TASK_STATUS_META[target].label
  }`;
}
