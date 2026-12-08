import type {
  CoordinatorBindingStatus,
  CoordinatorRun,
  CoordinatorRunSourceKind,
  CoordinatorRunStatus,
  CoordinatorSessionStatus,
  CoordinatorWatchMode,
} from '@/features/coordinator/api/types';

export const COORDINATOR_ACTIVE_RUN_STATUSES: readonly CoordinatorRunStatus[] = [
  'pending',
  'dispatching',
  'running',
  'waiting',
  'unknown',
];

export interface RunStatusMeta {
  readonly label: string;
  readonly hint: string;
  readonly tone: 'idle' | 'progress' | 'success' | 'warning' | 'danger' | 'muted';
}

export const RUN_STATUS_META: Readonly<Record<CoordinatorRunStatus, RunStatusMeta>> = {
  pending: { label: '已排队', hint: '运行已经提交，正在等待派发。', tone: 'idle' },
  dispatching: { label: '正在派发', hint: '正在创建或恢复 Coordinator 会话。', tone: 'progress' },
  running: { label: '处理中', hint: 'Coordinator 正在读取上下文并调用工具。', tone: 'progress' },
  waiting: {
    label: '需要你决定',
    hint: '运行需要用户决定；当前界面只提供取消，不会自动批准。',
    tone: 'warning',
  },
  succeeded: { label: '已完成', hint: 'Coordinator 已完成这次运行。', tone: 'success' },
  failed: { label: '失败', hint: '运行失败，可在没有活跃运行时重试。', tone: 'danger' },
  cancelled: { label: '已取消', hint: '运行已取消，可在没有活跃运行时重试。', tone: 'muted' },
  unknown: {
    label: '状态未知',
    hint: '运行可能因服务重启中断。它不会被当作成功；可取消后重新发送，或等服务恢复后刷新。',
    tone: 'warning',
  },
};

export const BINDING_STATUS_LABELS: Readonly<Record<CoordinatorBindingStatus, string>> = {
  active: '已启用',
  paused: '已暂停',
  revoked: '已撤销',
};

export const SESSION_STATUS_LABELS: Readonly<Record<CoordinatorSessionStatus, string>> = {
  pending: '会话待创建',
  active: '会话已连接',
  unavailable: '会话暂不可用',
};

export const RUN_SOURCE_LABELS: Readonly<Record<CoordinatorRunSourceKind, string>> = {
  direct: '私聊请求',
  group_invoke: '群聊调用',
  group_mention: '群聊 @',
  group_digest: '群聊摘要',
  task_followup: '任务跟进',
  retry: '重试',
  manual: '手动',
  proactive: 'Board 自动整理',
};

export const WATCH_MODE_LABELS: Readonly<Record<CoordinatorWatchMode, string>> = {
  mentions: '仅 @ 消息',
  digest: '群聊摘要',
};

export function isActiveRunStatus(status: CoordinatorRunStatus): boolean {
  return COORDINATOR_ACTIVE_RUN_STATUSES.includes(status);
}

export function findActiveRun(runs: readonly CoordinatorRun[]): CoordinatorRun | null {
  return runs.find((run) => isActiveRunStatus(run.status)) ?? null;
}

export function canCancelRun(run: CoordinatorRun | null): boolean {
  return run !== null && isActiveRunStatus(run.status);
}

export function canRetryRun(run: CoordinatorRun | null, hasActive: boolean): boolean {
  return run !== null && !hasActive && (run.status === 'failed' || run.status === 'cancelled');
}

/** Project role and the organization scope are both required by the server. */
export function canWriteCoordinator(
  role: 'owner' | 'admin' | 'member' | 'viewer',
  scopes: readonly string[],
): boolean {
  return role !== 'viewer' && scopes.includes('network:write');
}
