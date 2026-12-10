import { BusinessError } from './errors';
import { LIMITS } from './limits';

/**
 * 消息搜索的日期/发言人过滤。
 *
 * 日期语义与 V2 对齐：`from` 是 `messages.created_at` 的包含下界，`to` 是排他
 * 上界；仅日期或省略偏移的时间按 UTC 解析，带偏移的时间按偏移换算。发言人
 * 使用 actor id，空数组表示全部。
 */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const HAS_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/;

export interface MessageSearchFilterInput {
  from?: string;
  to?: string;
  sender_ids?: string[];
}

export interface MessageSearchFilters {
  /** 包含下界（epoch 毫秒）；null 表示不限制。 */
  from: number | null;
  /** 排他上界（epoch 毫秒）；null 表示不限制。 */
  to: number | null;
  /** 规范化后的 UTC ISO 时间，用于游标指纹。 */
  fromIso: string | null;
  /** 规范化后的 UTC ISO 时间，用于游标指纹。 */
  toIso: string | null;
  /** 去重并排序的 actor id；空数组表示全部发言人。 */
  senderIds: string[];
}

export const EMPTY_MESSAGE_SEARCH_FILTERS: MessageSearchFilters = {
  from: null,
  to: null,
  fromIso: null,
  toIso: null,
  senderIds: [],
};

function parseInstant(value: string, field: 'from' | 'to'): string {
  const raw = value.trim();
  const utc = DATE_ONLY.test(raw)
    ? `${raw}T00:00:00Z`
    : DATE_TIME.test(raw) && !HAS_OFFSET.test(raw)
      ? `${raw.replace(' ', 'T')}Z`
      : raw;
  const parsed = Date.parse(utc);
  if (Number.isNaN(parsed)) {
    throw new BusinessError('INVALID_ARGUMENT', `${field} 必须是 ISO 8601 时间`);
  }
  return new Date(parsed).toISOString();
}

function normalizeBound(value: string | undefined, field: 'from' | 'to'): string | null {
  if (value === undefined || value.trim() === '') return null;
  return parseInstant(value, field);
}

function normalizeSenderIds(value: string[] | undefined): string[] {
  if (value === undefined) return [];
  const ids = new Set<string>();
  for (const entry of value) {
    const id = entry.trim();
    if (id.length === 0) continue;
    ids.add(id);
  }
  if (ids.size > LIMITS.messageSearchSenderMax) {
    throw new BusinessError(
      'INVALID_ARGUMENT',
      `sender_ids 最多 ${LIMITS.messageSearchSenderMax} 个`,
    );
  }
  return [...ids].sort();
}

/** 解析并校验过滤条件；`from >= to` 属于空区间，直接拒绝。 */
export function normalizeMessageSearchFilters(
  input: MessageSearchFilterInput,
): MessageSearchFilters {
  const fromIso = normalizeBound(input.from, 'from');
  const toIso = normalizeBound(input.to, 'to');
  if (fromIso !== null && toIso !== null && Date.parse(fromIso) >= Date.parse(toIso)) {
    throw new BusinessError('INVALID_ARGUMENT', 'from 必须早于 to');
  }
  return {
    from: fromIso === null ? null : Date.parse(fromIso),
    to: toIso === null ? null : Date.parse(toIso),
    fromIso,
    toIso,
    senderIds: normalizeSenderIds(input.sender_ids),
  };
}

/** 游标指纹只覆盖过滤条件；查询文本与模式由各自游标字段覆盖。 */
export function messageSearchFilterFingerprintInput(filters: MessageSearchFilters): string {
  return JSON.stringify([filters.fromIso, filters.toIso, filters.senderIds]);
}

export function hasMessageSearchFilters(filters: MessageSearchFilters): boolean {
  return filters.from !== null || filters.to !== null || filters.senderIds.length > 0;
}
