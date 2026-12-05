import { ApiError } from './api.ts';
import type {
  AgentClaimStatus,
  AgentTransferStatus,
  AgentView,
  ClaimCodeStatus,
} from './agent-api.ts';

export type AgentRuntimeState = 'active' | 'paused' | 'disabled' | 'archived';

export interface StateMeta {
  readonly label: string;
  readonly tone: 'active' | 'paused' | 'disabled' | 'archived';
  readonly hint: string;
}

const STATE_META: Record<AgentRuntimeState, StateMeta> = {
  active: { label: '运行中', tone: 'active', hint: '可接收消息与任务投递' },
  paused: { label: '已暂停', tone: 'paused', hint: '保留身份与设备，但暂停投递' },
  disabled: { label: '已禁用', tone: 'disabled', hint: '身份、设备与认领码已撤销' },
  archived: { label: '已归档', tone: 'archived', hint: '只读；不可再执行管理动作' },
};

export function agentRuntimeState(agent: AgentView): AgentRuntimeState {
  if (agent.status === 'archived' || agent.archivedAt !== null) return 'archived';
  if (agent.status === 'disabled' || agent.disabledAt !== null) return 'disabled';
  if (agent.suspendedAt !== null) return 'paused';
  return 'active';
}

export function stateMeta(agent: AgentView): StateMeta {
  return STATE_META[agentRuntimeState(agent)];
}

export function isArchived(agent: AgentView): boolean {
  return agentRuntimeState(agent) === 'archived';
}

export function canConfigure(agent: AgentView): boolean {
  return (
    !isArchived(agent) &&
    (agent.myRole === 'owner' || agent.myRole === 'manager')
  );
}

export function canOwnerAct(agent: AgentView): boolean {
  return !isArchived(agent) && agent.myRole === 'owner';
}

export function roleLabel(role: AgentView['myRole']): string {
  if (role === 'owner') return 'Owner';
  if (role === 'manager') return 'Manager';
  return 'Agent 自身';
}

const CLAIM_META: Record<AgentClaimStatus, { label: string; hint: string }> = {
  claimed: { label: '已认领', hint: '已有有效身份绑定与设备' },
  pending: { label: '待认领', hint: '已有未使用或未过期的认领码' },
  unclaimed: { label: '未认领', hint: '尚未绑定任何 Agent 身份' },
};

export function claimStatusMeta(status: AgentClaimStatus): {
  readonly label: string;
  readonly hint: string;
} {
  return CLAIM_META[status];
}

const CLAIM_CODE_META: Record<ClaimCodeStatus, string> = {
  active: '有效',
  used: '已使用',
  revoked: '已撤销',
  expired: '已过期',
};

export function claimCodeStatusLabel(status: ClaimCodeStatus): string {
  return CLAIM_CODE_META[status];
}

const TRANSFER_META: Record<AgentTransferStatus, string> = {
  pending: '等待对方确认',
  accepted: '已接受',
  rejected: '已拒绝',
  cancelled: '已取消',
  expired: '已过期',
};

export function transferStatusLabel(status: AgentTransferStatus): string {
  return TRANSFER_META[status];
}

const AUDIT_LABELS: Record<string, string> = {
  'agent.create': '创建 Agent',
  'agent.configure': '更新配置',
  'agent.manager_delegate': '新增 Manager',
  'agent.manager_remove': '移除 Manager',
  'agent.claim_code_create': '生成认领码',
  'agent.claim_code_revoke': '撤销认领码',
  'agent.claim_confirm': 'Agent 认领设备',
  'agent.disable': '禁用 Agent',
  'agent.restore': '恢复 Agent',
  'agent.archive': '归档 Agent',
  'agent.pause': '暂停 Agent',
  'agent.resume': '恢复运行',
  'agent.transfer_request': '发起移交',
  'agent.transfer_accept': '接受移交',
  'agent.transfer_reject': '拒绝移交',
  'agent.transfer_cancel': '取消移交',
};

export function auditActionLabel(action: string): string {
  return AUDIT_LABELS[action] ?? action;
}

export function shortId(value: string): string {
  return value.slice(0, 8);
}

export function formatDateTime(value: string | null): string {
  if (value === null) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatRelative(value: string | null): string {
  if (value === null) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const diffMs = date.getTime() - Date.now();
  const abs = Math.abs(diffMs);
  const formatter = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
  if (abs < 60_000) return formatter.format(Math.round(diffMs / 1000), 'second');
  if (abs < 3_600_000) return formatter.format(Math.round(diffMs / 60_000), 'minute');
  if (abs < 86_400_000) return formatter.format(Math.round(diffMs / 3_600_000), 'hour');
  return formatter.format(Math.round(diffMs / 86_400_000), 'day');
}

export interface DescribedError {
  readonly message: string;
  readonly status: number | null;
  readonly code: string | null;
}

export function describeAgentError(error: unknown, fallback = '操作失败，请重试。'): DescribedError {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return { message: '登录已失效，请重新登录。', status: 401, code: error.code };
    }
    if (error.status === 403) {
      return {
        message: '权限不足（403）：当前角色不能执行这个操作。',
        status: 403,
        code: error.code,
      };
    }
    if (error.status === 404) {
      return {
        message: 'Agent 不存在，或你不是它的 owner/manager。',
        status: 404,
        code: error.code,
      };
    }
    if (error.status === 409) {
      return {
        message: `状态冲突（409）：${error.message}`,
        status: 409,
        code: error.code,
      };
    }
    if (error.status === 503) {
      return {
        message: '服务暂时不可用，请稍后重试。',
        status: 503,
        code: error.code,
      };
    }
    return { message: error.message, status: error.status, code: error.code };
  }
  return { message: fallback, status: null, code: null };
}
