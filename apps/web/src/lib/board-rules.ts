import type { ProjectRole, TaskDetail, TaskStatus, TodoView } from './project-api.ts';

export interface StatusMeta {
  readonly status: TaskStatus;
  readonly icon: string;
  readonly label: string;
  readonly hint: string;
}

export const TASK_STATUSES: readonly TaskStatus[] = [
  'pending',
  'running',
  'blocked',
  'done',
  'closed',
];

export const STATUS_META: Readonly<Record<TaskStatus, StatusMeta>> = {
  pending: { status: 'pending', icon: '⏳', label: '待执行', hint: '等待开始' },
  running: { status: 'running', icon: '🟡', label: '执行中', hint: '正在处理' },
  blocked: { status: 'blocked', icon: '🚧', label: '受阻', hint: '需要原因与下一步' },
  done: { status: 'done', icon: '✅', label: '已完成', hint: '可重开' },
  closed: { status: 'closed', icon: '❌', label: '已关闭', hint: '失败或取消，需原因' },
};

const TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  pending: ['running', 'blocked', 'done', 'closed'],
  running: ['blocked', 'done', 'closed'],
  blocked: ['running', 'done', 'closed'],
  done: ['pending', 'running', 'closed'],
  closed: ['pending', 'running'],
};

export function allowedStatuses(current: TaskStatus): readonly TaskStatus[] {
  return [current, ...TRANSITIONS[current]];
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return status === 'done' || status === 'closed';
}

export function isWriterRole(role: ProjectRole): boolean {
  return role !== 'viewer';
}

export function canWriteTask(
  task: Pick<TaskDetail, 'projectRole' | 'createdBy' | 'assigneeUserId'>,
  userId: string,
): boolean {
  if (task.projectRole === 'viewer') return false;
  if (task.projectRole === 'owner' || task.projectRole === 'admin') return true;
  return task.createdBy === userId || task.assigneeUserId === userId;
}

export function canWriteTodo(
  task: Pick<TaskDetail, 'projectRole' | 'createdBy' | 'assigneeUserId' | 'status'>,
  todo: Pick<TodoView, 'assigneeUserId'>,
  userId: string,
): boolean {
  if (isTerminalStatus(task.status)) return false;
  if (task.projectRole === 'viewer') return false;
  if (task.projectRole === 'owner' || task.projectRole === 'admin') return true;
  return (
    task.createdBy === userId ||
    task.assigneeUserId === userId ||
    todo.assigneeUserId === userId
  );
}

export function canCreateTask(role: ProjectRole): boolean {
  return role !== 'viewer';
}

export function canManageMembers(role: ProjectRole): boolean {
  return role === 'owner' || role === 'admin';
}

export function progressLabel(progress: { done: number; total: number; percent: number } | null): string {
  if (progress === null || progress.total === 0) return '无 Todo';
  return `${String(progress.done)}/${String(progress.total)} · ${String(progress.percent)}%`;
}

export function roleLabel(role: string): string {
  const labels: Readonly<Record<string, string>> = {
    Owner: '所有者',
    Admin: '管理员',
    Member: '成员',
    Viewer: '只读',
    owner: '所有者',
    admin: '管理员',
    member: '成员',
    viewer: '只读',
  };
  return labels[role] ?? role;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function formatDateTime(value: string | null): string {
  if (value === null) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatRelative(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${String(Math.floor(diff / 60_000))} 分钟前`;
  if (diff < 86_400_000) return `${String(Math.floor(diff / 3_600_000))} 小时前`;
  return formatDateTime(value);
}
