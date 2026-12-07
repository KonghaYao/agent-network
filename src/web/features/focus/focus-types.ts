/**
 * 个人看板 Web 端类型。
 *
 * 只镜像 MCP 契约字段，不从服务端 domain 导入；所有时间保持毫秒字符串，
 * 展示层再统一格式化。列与归档是两个维度，归档卡不占三列。
 */

export type FocusColumnKey = 'needs_me' | 'tracking' | 'done';
export type FocusBindingStatus = 'disabled' | 'provisioning' | 'active' | 'paused' | 'failed';
export type FocusTab = 'current' | 'archived';
export type FocusTodoState = 'todo' | 'doing' | 'done';

export interface FocusTodo {
  id: string;
  text: string;
  state: FocusTodoState;
}

/** 卡片与详情共用的状态前缀；doing 只是当前进行项，不参与完成进度。 */
export const FOCUS_TODO_STATE_META: Record<
  FocusTodoState,
  { emoji: string; label: string }
> = {
  done: { emoji: '✅', label: '已完成' },
  doing: { emoji: '🔄', label: '进行中' },
  todo: { emoji: '⬜', label: '待办' },
};

export const FOCUS_CARD_TODO_LIMIT = 3;

const FOCUS_TODO_SORT_ORDER: Record<FocusTodoState, number> = {
  doing: 0,
  todo: 1,
  done: 2,
};

/**
 * 卡片外部清单：按 doing → todo → done 稳定排序后取前 3，确保正在做的项
 * 不会因为原顺序靠后而被折叠；详情仍按原顺序展示完整清单。
 */
export function focusCardTodos(todos: FocusTodo[]): { visible: FocusTodo[]; hidden: number } {
  const visible = todos
    .map((todo, index) => ({ todo, index }))
    .sort(
      (left, right) =>
        FOCUS_TODO_SORT_ORDER[left.todo.state] - FOCUS_TODO_SORT_ORDER[right.todo.state] ||
        left.index - right.index,
    )
    .slice(0, FOCUS_CARD_TODO_LIMIT)
    .map(({ todo }) => todo);
  return { visible, hidden: Math.max(0, todos.length - visible.length) };
}

export interface FocusCounts {
  needs_me: number;
  tracking: number;
  done: number;
  archived: number;
}

export interface FocusStatus {
  enabled: boolean;
  status: FocusBindingStatus;
  counts: FocusCounts;
  secretary_actor_id: string | null;
  runtime_ready: boolean;
}

export interface FocusItem {
  item_id: string;
  title: string;
  column_key: FocusColumnKey;
  /** 服务端按 todo 完成数计算的百分比。 */
  progress: number;
  todos: FocusTodo[];
  next_step: string;
  waiting_on: string | null;
  due_at: string | null;
  due_text: string | null;
  summary: string;
  version: number;
  source_count: number;
  restricted: boolean;
  archived_at: string | null;
  updated_at: string;
}

export interface FocusEvidence {
  evidence_id: string;
  source_kind: 'message' | 'delivery';
  purpose: string;
  readable: boolean;
  occurred_at: string;
  room_id?: string;
  /** 服务端按读取者授权返回；不可读证据不提供。 */
  room_name?: string;
  message_id?: string;
  delivery_id?: string;
  excerpt?: string;
  revision: number;
}

export interface FocusRevision {
  revision_id: string;
  version: number;
  reason: string;
  changes: unknown;
  evidence: unknown;
  created_at: string;
}

export interface FocusListPage {
  items: FocusItem[];
  next_cursor: string | null;
}

export interface FocusDetailData {
  item: FocusItem;
  evidence: FocusEvidence[];
  revisions: FocusRevision[];
}

export interface FocusJumpTarget {
  room_id: string;
  message_id: string;
  query: string;
  mode: 'exact' | 'fuzzy';
  scope: 'room' | 'all';
}

export interface FocusColumnMeta {
  key: FocusColumnKey;
  label: string;
  /** 列内没有卡时的轻文案，不解释后端状态。 */
  empty: string;
}

export const FOCUS_COLUMNS: readonly FocusColumnMeta[] = [
  { key: 'needs_me', label: '需要我', empty: '现在没有轮到你的事' },
  { key: 'tracking', label: '跟进中', empty: '暂无事在跟进' },
  { key: 'done', label: '已结束', empty: '完成的事项会留在这里，直到你归档' },
];

export const FOCUS_COLUMN_LABELS: Record<FocusColumnKey, string> = {
  needs_me: '需要我',
  tracking: '跟进中',
  done: '已结束',
};

/** 时间戳字符串转 `16:00` / `11月26日` 一类短标签；非法值返回 null。 */
export function focusTimeLabel(value: string | null, withYear = false): string | null {
  if (!value) return null;
  const at = Number(value);
  if (!Number.isFinite(at) || at <= 0) return null;
  const date = new Date(at);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', {
        ...(withYear ? { year: 'numeric' as const } : {}),
        month: 'numeric',
        day: 'numeric',
      });
}
