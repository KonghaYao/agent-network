/** 搜索弹窗的前端类型；不从 domain 导入，避免服务端模块进入浏览器 chunk。 */
export type MessageSearchMode = 'exact' | 'fuzzy';
export type MessageSearchScope = 'room' | 'all';

/** `snippet` 内的 UTF-16 左闭右开区间；与服务端 `match_ranges` 同义。 */
export interface SearchMatchRange {
  start: number;
  end: number;
}

export interface MessageSearchHit {
  message_id: string;
  room_id: string;
  room_kind: 'direct' | 'group';
  room_display_name: string;
  sender_id: string;
  sender_name: string;
  sender_kind: string;
  snippet: string;
  preview: string;
  body_bytes: number;
  created_at: number;
  created_seq: number;
  reply_to: string | null;
  match_ranges?: SearchMatchRange[];
}

export interface MessageSearchPage {
  items: MessageSearchHit[];
  next_cursor: string | null;
  has_more: boolean;
  scan_limited?: boolean;
  scanned_count?: number;
}

/** 定位请求只描述结果，不携带授权或房间快照；每次定位重新向服务端鉴权。 */
export interface SearchNavigationTarget {
  room_id: string;
  message_id: string;
  query: string;
  mode: MessageSearchMode;
  scope: MessageSearchScope;
}

/** 日期按本地自然日选择，发送前转成绝对 ISO 时刻；发言人空数组表示全部。 */
export interface MessageSearchFilters {
  /** 包含下界。 */
  from: string | null;
  /** 排他上界。 */
  to: string | null;
  sender_ids: readonly string[];
}

export const EMPTY_MESSAGE_SEARCH_FILTERS: MessageSearchFilters = {
  from: null,
  to: null,
  sender_ids: [],
};

export function hasMessageSearchFilters(filters: MessageSearchFilters): boolean {
  return filters.from !== null || filters.to !== null || filters.sender_ids.length > 0;
}

export function sameMessageSearchFilters(
  left: MessageSearchFilters,
  right: MessageSearchFilters,
): boolean {
  if (left.from !== right.from || left.to !== right.to) return false;
  if (left.sender_ids.length !== right.sender_ids.length) return false;
  return left.sender_ids.every((id, index) => id === right.sender_ids[index]);
}

export type LocateResult = { ok: true } | { ok: false; error: string };
