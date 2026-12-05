import { ApiError } from './api.ts';
import type {
  CoordinatorBinding,
  CoordinatorBindingStatus,
  CoordinatorRun,
  CoordinatorRunSourceKind,
  CoordinatorRunStatus,
  CoordinatorSessionStatus,
} from './coordinator-api.ts';

export const ACTIVE_RUN_STATUSES: readonly CoordinatorRunStatus[] = [
  'pending',
  'dispatching',
  'running',
  'waiting',
  'unknown',
];

export interface RunStatusMeta {
  readonly label: string;
  readonly tone: 'idle' | 'progress' | 'success' | 'warning' | 'danger' | 'muted';
  readonly hint: string;
}

export const RUN_STATUS_META: Readonly<Record<CoordinatorRunStatus, RunStatusMeta>> = {
  pending: {
    label: '已排队',
    tone: 'idle',
    hint: '运行已经提交，正在等待派发。',
  },
  dispatching: {
    label: '正在派发',
    tone: 'progress',
    hint: '正在创建或恢复 Coordinator 会话。',
  },
  running: {
    label: '处理中',
    tone: 'progress',
    hint: 'Coordinator 正在读取上下文并调用工具。',
  },
  waiting: {
    label: '需要你决定',
    tone: 'warning',
    hint: '运行需要用户决定；当前里程碑只提供取消，不会自动批准。',
  },
  succeeded: {
    label: '已完成',
    tone: 'success',
    hint: '本次运行已完成，结果引用在下方。',
  },
  failed: {
    label: '失败',
    tone: 'danger',
    hint: '运行失败。请查看错误信息后重试。',
  },
  cancelled: {
    label: '已取消',
    tone: 'muted',
    hint: '运行已取消；取消前已经提交的工具写入不会回滚。',
  },
  unknown: {
    label: '状态未知',
    tone: 'warning',
    hint: '应用正在与运行端对账；对账完成前不能发起新运行。',
  },
};

export const SOURCE_LABELS: Readonly<Record<CoordinatorRunSourceKind, string>> = {
  direct: '私聊请求',
  group_invoke: '群聊派发',
  group_mention: '群聊 @',
  group_digest: '群聊摘要',
  task_followup: '任务跟进',
  retry: '重试',
  manual: '手动触发',
};

export const BINDING_STATUS_META: Readonly<
  Record<CoordinatorBindingStatus, { readonly label: string; readonly tone: string }>
> = {
  active: { label: '已启用', tone: 'success' },
  paused: { label: '已暂停', tone: 'warning' },
  revoked: { label: '已撤销', tone: 'muted' },
};

export const SESSION_STATUS_LABELS: Readonly<Record<CoordinatorSessionStatus, string>> = {
  pending: '会话待创建',
  active: '会话已连接',
  unavailable: '会话暂不可用',
};

export function isActiveRunStatus(status: CoordinatorRunStatus): boolean {
  return ACTIVE_RUN_STATUSES.includes(status);
}

export function isTerminalRunStatus(status: CoordinatorRunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

export function findActiveRun(
  runs: readonly CoordinatorRun[],
): CoordinatorRun | null {
  return runs.find((run) => isActiveRunStatus(run.status)) ?? null;
}

export function canCancelRun(run: CoordinatorRun | null): boolean {
  return run !== null && isActiveRunStatus(run.status);
}

export function canRetryRun(run: CoordinatorRun | null, hasActive: boolean): boolean {
  return (
    run !== null &&
    !hasActive &&
    (run.status === 'failed' || run.status === 'cancelled')
  );
}

export function canWriteCoordinator(
  role: 'owner' | 'admin' | 'member' | 'viewer',
  scopes: readonly string[],
): boolean {
  return role !== 'viewer' && scopes.includes('network:write');
}

export function runElapsedMs(run: CoordinatorRun, now = Date.now()): number {
  const start = Date.parse(run.startedAt ?? run.createdAt);
  if (!Number.isFinite(start)) return 0;
  const endSource =
    run.completedAt ??
    run.cancelledAt ??
    (isTerminalRunStatus(run.status) ? run.updatedAt : null);
  const end = endSource === null ? now : Date.parse(endSource);
  return Math.max(0, (Number.isFinite(end) ? end : now) - start);
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${String(totalSeconds)} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${String(minutes)} 分 ${String(seconds)} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${String(hours)} 小时 ${String(minutes % 60)} 分`;
}

const DATE_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export function formatRunTime(value: string | null): string {
  if (value === null) return '—';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? DATE_FORMAT.format(new Date(parsed)) : '—';
}

export function shortId(value: string): string {
  return value.length <= 12 ? value : value.slice(0, 8);
}

export function sourceLabel(kind: CoordinatorRunSourceKind): string {
  return SOURCE_LABELS[kind] ?? kind;
}

export interface ToolSummary {
  readonly count: number;
  readonly names: readonly string[];
  readonly failed: number;
}

export function toolSummary(result: Readonly<Record<string, unknown>>): ToolSummary | null {
  const raw = asRecord(result.tool_calls);
  if (raw === null) return null;
  const count = typeof raw.count === 'number' && Number.isFinite(raw.count) ? raw.count : 0;
  const failed =
    typeof raw.failed === 'number' && Number.isFinite(raw.failed) ? raw.failed : 0;
  const names = Array.isArray(raw.names)
    ? [...new Set(raw.names.filter((name): name is string => typeof name === 'string'))].map(
        shortToolName,
      )
    : [];
  if (count === 0 && names.length === 0) return null;
  return { count, names, failed };
}

export function shortToolName(name: string): string {
  const match = /^mcp__[^_].*?__(.+)$/.exec(name);
  return match?.[1] ?? name;
}

export function resultIds(
  result: Readonly<Record<string, unknown>>,
  key: 'task_ids' | 'message_ids' | 'delivery_ids' | 'file_refs',
): readonly string[] {
  const value = result[key];
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(value.filter((entry): entry is string => typeof entry === 'string' && entry !== '')),
  ];
}

export function resultRefsCount(result: Readonly<Record<string, unknown>>): number {
  return (
    resultIds(result, 'task_ids').length +
    resultIds(result, 'message_ids').length +
    resultIds(result, 'file_refs').length
  );
}

export function formatUsage(result: Readonly<Record<string, unknown>>): string | null {
  const usage = asRecord(result.usage);
  if (usage === null) return null;
  const input = typeof usage.input_tokens === 'number' ? usage.input_tokens : null;
  const output = typeof usage.output_tokens === 'number' ? usage.output_tokens : null;
  if (input === null && output === null) return null;
  return `输入 ${String(input ?? 0)} · 输出 ${String(output ?? 0)} tokens`;
}

export function describeCoordinatorError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录。';
    if (error.status === 403) {
      return '没有权限执行这个操作：Coordinator 可能已暂停、被撤销，或你的项目角色已变为只读。';
    }
    if (error.status === 404) return '项目、绑定或运行不存在，或你已无权访问。';
    if (error.status === 409) {
      return '同一 Coordinator 已有运行中的请求，或该请求已被处理。请刷新后再试。';
    }
    if (error.status === 503 || error.code === 'UNAVAILABLE') {
      return 'Coordinator 运行端暂时不可用，请稍后重试。';
    }
    return error.message;
  }
  return '网络请求失败，请检查连接后重试。';
}

export function bindingBanner(binding: CoordinatorBinding): string | null {
  if (binding.status === 'paused') {
    const reason = binding.pausedReason?.trim();
    return reason === undefined || reason === ''
      ? 'Coordinator 已暂停，暂停期间不能发送新请求。请联系项目管理员恢复。'
      : `Coordinator 已暂停：${reason}。暂停期间不能发送新请求。`;
  }
  if (binding.status === 'revoked') {
    const reason = binding.revokedReason?.trim();
    return reason === undefined || reason === ''
      ? 'Coordinator 绑定已撤销。你仍可以查看历史，或重新启用一位新的 Coordinator。'
      : `Coordinator 绑定已撤销：${reason}。你仍可以查看历史，或重新启用一位新的 Coordinator。`;
  }
  return null;
}

export function runErrorText(run: CoordinatorRun): string | null {
  if (run.errorCode === null && run.errorClass === null) return null;
  const code = run.errorCode ?? 'ERROR';
  const errorClass = run.errorClass === null ? '' : ` · ${run.errorClass}`;
  return `${code}${errorClass}`;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}
