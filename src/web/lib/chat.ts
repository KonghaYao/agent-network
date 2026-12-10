import { LIMITS } from '../../contracts/limits';

/**
 * Chat 页的只读数据模型与纯函数。
 *
 * 这里不发起请求：时间线合并、回执文案、时间胶囊、@ 目标解析都可以用
 * bun:test/Playwright 直接验证；HTTP 细节留在 `mcp-client` 与 hooks。
 */

export type ActorKind = 'human' | 'agent';

export interface MentionView {
  actor_id: string;
  kind: ActorKind;
  source: 'explicit' | 'text' | 'all';
}

export interface HistoryMessage {
  kind?: 'message';
  message_id: string;
  room_id: string;
  sender_id: string;
  created_seq: string;
  preview: string;
  body_bytes: number;
  created_at: string;
  reply_to: string | null;
  root_id: string | null;
  hop: number;
  delivery_states: Record<string, number>;
  mentions: MentionView[];
  delivery_claimed_at: string | null;
  delivery_updated_at: string | null;
  sender_kind: ActorKind | null;
  /** 发送者同源头像；旧响应或未知 actor 为 null/缺失。 */
  sender_avatar_url?: string | null;
}

export interface PresenceItem {
  kind: 'presence';
  presence_event_id: string;
  room_id: string;
  agent_id: string;
  transition: 'online' | 'offline';
  occurred_at: string;
  recorded_at: string;
  timeline_seq: string;
  time_basis: 'observed' | 'inferred';
}

export type HistoryItem = HistoryMessage | PresenceItem;

export interface HistoryPage {
  items: HistoryMessage[];
  next_cursor: string | null;
  has_more: boolean;
  snapshot: string;
  head_seq: string;
  timeline_items?: HistoryItem[];
  timeline_next_cursor?: string | null;
  timeline_has_more?: boolean;
  timeline_snapshot?: string;
  timeline_resume_cursor?: string;
  /** 本次读取使用的授权快照；成员代次变化时旧窗口必须重建。 */
  authorization?: {
    policy_revision: number;
    history_from_seq: string;
    member_generation: string;
  };
  /** 仅 anchor 请求返回：锚点及窗口两侧是否还有消息。 */
  anchor_window?: {
    message_id: string;
    has_older: boolean;
    has_newer: boolean;
  };
}

export interface RoomMember {
  actor_id: string;
  kind: ActorKind;
  name: string;
  agent_session_id: string | null;
  role: 'owner' | 'admin' | 'member';
  role_revision?: number;
  online: boolean | null;
  /** 同源 `/f/<fileId>`；旧服务端缺失时按无头像处理。 */
  avatar_url?: string | null;
  /** 服务端按调用者角色计算的成员操作；旧响应缺失时按不可操作处理。 */
  actions?: {
    can_remove: boolean;
    can_set_admin: boolean;
    can_revoke_admin: boolean;
    can_transfer_owner: boolean;
  } | null;
}

/** 选择器与发送计划需要的最小目标字段；成员与可拉入 Agent 共用。 */
export type MentionTarget = Pick<RoomMember, 'actor_id' | 'name' | 'kind'>;

/**
 * `network_room_get.invitable_agents`：当前人类可拉入本群、且不在群内的
 * Agent。旧服务端缺失该字段时按空数组处理。
 */
export interface InvitableAgent {
  actor_id: string;
  kind: 'agent';
  name: string;
  avatar_url: string | null;
  relation: 'manager' | 'delegate' | 'friend';
  /** 目标 Agent 的 active manager 展示名；未认领为 null。 */
  manager_name: string | null;
}

export interface RoomView {
  room_id: string;
  kind: 'direct' | 'group';
  owner_id: string | null;
  title: string;
  head_seq: string;
  member_seq: string;
  member_count: number;
  my_role: 'owner' | 'admin' | 'member';
  my_role_revision?: number;
  my_last_read_seq: string;
  policy_revision?: number;
  policies?: {
    member_message: 'members' | 'owner_admin';
    member_invite: 'members' | 'owner_admin';
    member_history: 'from_join' | 'full';
    member_join: 'open' | 'approval';
    member_profile: 'members' | 'owner_admin';
    member_mention_all: 'members' | 'owner_admin';
  } | null;
  announcement: string;
  announcement_revision?: number;
  capabilities?: {
    edit_profile?: boolean;
    invite_members?: boolean;
    manage_announcement?: boolean;
    manage_policy?: boolean;
    approve_joins?: boolean;
    /** 群 owner 的消息管理；admin 不继承，旧服务端缺失时按 false。 */
    manage_messages?: boolean;
    [key: string]: boolean | undefined;
  } | null;
  can_leave?: boolean;
  can_dissolve?: boolean;
  /** direct 对端 Agent 的查看者管理权限；群聊不返回。 */
  peer_can_manage?: boolean;
  status: 'active' | 'dissolved';
  read_only: boolean;
  created_at: string;
  updated_at: string;
}

export interface RoomDetail {
  room: RoomView;
  members: RoomMember[];
  /** 群置顶消息；旧服务端缺失或 direct 房间按空数组处理。 */
  pinned_messages?: PinnedMessage[];
  /**
   * 当前查看者的高频 @ 对象；旧服务端缺失按空数组处理。
   *
   * 只用于 @ 选择器分区，已由服务端按次数/最近时间排序并限制条数。
   */
  mention_suggestions?: MentionSuggestion[];
  /**
   * 可拉入本群的 Agent；旧服务端缺失按空数组处理。
   *
   * 只在群聊、可发言且人类查看者时返回；发送时显式 invoke 会先入群。
   */
  invitable_agents?: InvitableAgent[];
  owner_transfer?: OwnerTransferView | null;
}

/** “常 @ 的人”：查看者自己在该房间的历史提及统计。 */
export interface MentionSuggestion {
  actor_id: string;
  kind: ActorKind;
  name: string;
  avatar_url: string | null;
  mention_count: number;
  /** 毫秒时间戳字符串，不是 ISO 时间。 */
  last_mentioned_at: string;
}

/** 群置顶消息的只读投影；预览取当前消息，不缓存正文。 */
export interface PinnedMessage {
  message_id: string;
  preview: string;
  sender: {
    actor_id: string;
    name: string | null;
    kind: ActorKind | null;
  };
  created_seq: string;
  /** 毫秒时间戳字符串，不是 ISO 时间。 */
  pinned_at: string;
}

/** 群主转让提议；`can_*` 由服务端按调用者身份计算。 */
export interface OwnerTransferView {
  transfer_id: string;
  room_id: string;
  from_owner_id: string;
  from_owner_name: string;
  to_actor_id: string;
  to_actor_name: string;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired';
  version: number;
  expires_at: string;
  created_at: string;
  can_accept: boolean;
  can_reject: boolean;
  can_cancel: boolean;
}

export interface HistoryFetch {
  detail: RoomDetail;
  page: HistoryPage;
}

export interface SendResult {
  message: HistoryMessage;
  delivery_ids: string[];
}

export interface SendStatusItem {
  client_message_id: string;
  found: boolean;
  message_id: string | null;
  room_id: string | null;
  created_seq: string | null;
  delivery_ids: string[];
  body_bytes: number | null;
  created_at: string | null;
  recalled?: boolean;
}

export interface MentionSelection {
  actor_id: string;
  name: string;
  kind: ActorKind;
}

export interface SendPlan {
  body: string;
  invoke: string[];
  invokeExplicit: boolean;
  mentions: string[];
  error: string | null;
}

const TIME_GAP = 5 * 60 * 1000;
const textEncoder = new TextEncoder();
const AUTO_MENTION_MAINTAINER = 'WeBots 维护员';
/** 与服务端正文 @ 解析同一边界：只把独立 token 当作已提及。 */
const MENTION_PREV_BLOCKED = /[\p{L}\p{N}_.%+\-]/u;
const MENTION_WORD = /[\p{L}\p{N}_]/u;
/** 成员显示名匹配只拦 ASCII 单词边界，中文与名字可直接相连。 */
const NAME_ASCII_WORD = /[A-Za-z0-9_]/;

export function historyItemKey(item: HistoryItem): string {
  return item.kind === 'presence'
    ? `presence:${item.presence_event_id}`
    : `message:${item.message_id}`;
}

export function timelineTimestamp(item: HistoryItem): number {
  return Number(item.kind === 'presence' ? item.occurred_at : item.created_at) || 0;
}

export function timelineCommitSeq(item: HistoryItem): number {
  return Number(item.kind === 'presence' ? item.timeline_seq : item.created_seq) || 0;
}

/**
 * 已读水位只取真正渲染过的消息序号，不使用 room.head_seq 或补读目标。
 * presence 是系统提示，不推进消息阅读水位。
 */
export function renderedWatermark(items: HistoryItem[]): string | null {
  let max = 0;
  for (const item of items) {
    if (item.kind === 'presence') continue;
    const seq = Number(item.created_seq);
    if (Number.isSafeInteger(seq) && seq > max) max = seq;
  }
  return max > 0 ? String(max) : null;
}

/**
 * 合并时间线：稳定 key 去重，同一消息以最新响应为准；按服务端时间与
 * commit seq 排序，跨页/实时刷新不会出现重复或倒序。
 */
export function mergeTimelineItems(
  base: HistoryItem[],
  incoming: HistoryItem[],
): HistoryItem[] {
  const indexes = new Map<string, number>();
  const merged: HistoryItem[] = [];
  for (const item of base) {
    const key = historyItemKey(item);
    if (indexes.has(key)) continue;
    indexes.set(key, merged.length);
    merged.push(item);
  }
  for (const item of incoming) {
    const key = historyItemKey(item);
    const existing = indexes.get(key);
    if (existing !== undefined) {
      merged[existing] = item;
      continue;
    }
    indexes.set(key, merged.length);
    merged.push(item);
  }
  merged.sort((left, right) => {
    const byTime = timelineTimestamp(left) - timelineTimestamp(right);
    if (byTime !== 0) return byTime;
    return timelineCommitSeq(left) - timelineCommitSeq(right);
  });
  return merged;
}

export function reverseChronological(page: HistoryPage, humanTimeline: boolean): HistoryItem[] {
  const items = humanTimeline ? (page.timeline_items ?? []) : page.items;
  return items.slice().reverse();
}

export function nextOlderCursor(page: HistoryPage, humanTimeline: boolean): string | null {
  return humanTimeline
    ? page.timeline_has_more
      ? (page.timeline_next_cursor ?? null)
      : null
    : page.has_more
      ? page.next_cursor
      : null;
}

export function messageTime(value: string | number | null | undefined): number {
  return Number(value) || 0;
}

export function clockTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** 气泡时间胶囊：今天只显示时分，更早带日期。 */
export function chatTime(value: string | number | null | undefined): string {
  const ms = messageTime(value);
  if (!ms) return '';
  const date = new Date(ms);
  const now = new Date();
  const clock = clockTime(date);
  if (date.toDateString() === now.toDateString()) return clock;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${clock}`;
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  if (date.getFullYear() === now.getFullYear()) return `${day} ${clock}`;
  return `${date.getFullYear()}年${day} ${clock}`;
}

export function fullTime(value: string | number | null | undefined): string {
  const ms = messageTime(value);
  if (!ms) return '';
  return new Date(ms).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * 置顶区只展示安全纯文本：不渲染 Markdown/HTML，也不把附件 URL 原样露出。
 *
 * 服务端 preview 是截断后的正文，可能含图片/链接；置顶行没有文件卡片，
 * 因此图片与同源文件链接折叠成可读标记。
 */
export function pinnedPreviewText(preview: string): string {
  const compact = preview
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_match, label: string, url: string) =>
      /\/f\//.test(url) ? '[文件]' : label,
    )
    .replace(/(?:https?:\/\/[^\s/]+\/f\/|\/f\/)[^\s)]+/g, '[文件]')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return compact.length > 160 ? `${compact.slice(0, 160)}…` : compact;
}

export function isAgentMessage(
  item: HistoryMessage,
  members: Map<string, RoomMember>,
): boolean {
  if (item.sender_kind === 'agent') return true;
  if (item.sender_kind === 'human') return false;
  return members.get(item.sender_id)?.kind === 'agent';
}

export function senderName(
  senderId: string,
  members: Map<string, RoomMember>,
  identityName: string | null,
  identityId: string | null,
): string {
  if (identityId && senderId === identityId) return '我';
  return members.get(senderId)?.name ?? senderId;
}

const DELIVERY_STATES = ['pending', 'claimed', 'completed', 'failed', 'cancelled'] as const;

export function deliveryTotal(states: Record<string, number>): number {
  let total = 0;
  for (const state of DELIVERY_STATES) total += Number(states[state] ?? 0);
  return total;
}

/** 只有收件人数恰好等于房间内其他 Agent 数时才列出名字，避免猜测。 */
export function receiptRecipients(
  states: Record<string, number>,
  members: Map<string, RoomMember>,
  identityId: string | null,
): string {
  const total = deliveryTotal(states);
  if (total === 0) return '';
  const agents: string[] = [];
  for (const member of members.values()) {
    if (member.kind !== 'agent' || !member.name) continue;
    if (identityId && member.actor_id === identityId) continue;
    agents.push(member.name);
  }
  if (agents.length === 1 && total === 1) return `${agents[0]} `;
  if (agents.length > 1 && agents.length === total) return `${agents.join('、')} · `;
  return '';
}

export function receiptStatus(states: Record<string, number>, named: boolean): string {
  const pending = Number(states.pending ?? 0);
  const claimed = Number(states.claimed ?? 0);
  const completed = Number(states.completed ?? 0);
  const failed = Number(states.failed ?? 0);
  const cancelled = Number(states.cancelled ?? 0);
  const total = pending + claimed + completed + failed + cancelled;
  if (total === 0) return '已发送';
  if (total === 1) {
    if (pending === 1) return '已送达';
    if (claimed === 1) return named ? '已接收' : 'Agent 已接收';
    if (completed === 1) return '已处理';
    if (failed === 1) return '发送失败';
    return '已取消';
  }
  const parts: string[] = [];
  if (pending > 0) parts.push(`${pending}/${total} 已送达`);
  if (claimed > 0) parts.push(`${claimed}/${total} 已接收`);
  if (completed > 0) parts.push(`${completed} 已处理`);
  if (failed > 0) parts.push(`${failed} 发送失败`);
  if (cancelled > 0) parts.push(`${cancelled} 已取消`);
  return parts.join(' · ');
}

export function claimStale(item: HistoryMessage, now = Date.now()): boolean {
  if (!Number(item.delivery_states.claimed ?? 0)) return false;
  const last = messageTime(item.delivery_updated_at ?? item.delivery_claimed_at);
  return last > 0 && now - last >= LIMITS.claimedStaleMs;
}

export function receiptText(
  item: HistoryMessage,
  members: Map<string, RoomMember>,
  identityId: string | null,
  now = Date.now(),
): string {
  const names = receiptRecipients(item.delivery_states, members, identityId);
  let text = names + receiptStatus(item.delivery_states, names.length > 0);
  const time = chatTime(item.delivery_updated_at ?? item.delivery_claimed_at ?? item.created_at);
  if (time) text += ` · ${time}`;
  if (claimStale(item, now)) text += ' · 处理中未更新';
  return text;
}

/** 已知成员名按最长优先，Markdown/纯文本 @ 高亮共用同一份列表。 */
export function mentionNames(
  members: Map<string, RoomMember>,
  identityName: string | null,
): string[] {
  const names = new Set<string>();
  for (const member of members.values()) {
    if (member.name) names.add(member.name);
  }
  if (identityName) names.add(identityName);
  return [...names].sort((left, right) => right.length - left.length);
}

/** 独立 `@名字` token：与服务端正文解析共用前后边界。 */
function mentionTokenAt(body: string, at: number, name: string): boolean {
  const start = at + 1;
  if (!body.startsWith(name, start)) return false;
  if (at > 0 && MENTION_PREV_BLOCKED.test(body.charAt(at - 1))) return false;
  const after = body.charAt(start + name.length);
  if (after && MENTION_WORD.test(after)) return false;
  return true;
}

/** 正文是否已有独立 `@名字` token；与发送计划的正文解析共用边界。 */
export function bodyHasMention(body: string, name: string): boolean {
  if (!name || !body.includes('@')) return false;
  const token = `@${name}`;
  let from = 0;
  while (from <= body.length - token.length) {
    const at = body.indexOf(token, from);
    if (at < 0) return false;
    if (mentionTokenAt(body, at, name)) return true;
    from = at + 1;
  }
  return false;
}

/**
 * 把 `@名字 ` 追加到正文末尾，供回复时自动提及。
 *
 * 已有该独立 token 时保持原文，不重复插入；正文非空且末尾不是空白时先补
 * 一个分隔空格，格式与 `insertMention` 一致（尾随空格）。
 */
export function appendMention(text: string, name: string): string {
  if (!name || bodyHasMention(text, name)) return text;
  const separator = text.length === 0 || /\s$/u.test(text) ? '' : ' ';
  return `${text}${separator}@${name} `;
}

/**
 * 回复时自动 @ 的目标：优先被回复消息的发送者（Agent 且不是自己），否则
 * 沿 `reply_to` 父链向上，返回最上面的非自己 Agent；已加载的 `root_id`
 * 直接作为线程顶部参与判断。只用已加载数据，找不到时返回 null。
 */
export function resolveReplyAgentTarget(input: {
  items: HistoryItem[];
  messageId: string;
  members: Map<string, RoomMember>;
  identityId: string;
}): RoomMember | null {
  const messages = new Map<string, HistoryMessage>();
  for (const item of input.items) {
    if (item.kind === 'presence') continue;
    messages.set(item.message_id, item);
  }
  const target = messages.get(input.messageId);
  if (!target) return null;
  const agentFor = (message: HistoryMessage): RoomMember | null => {
    if (message.sender_id === input.identityId) return null;
    if (!isAgentMessage(message, input.members)) return null;
    return input.members.get(message.sender_id) ?? null;
  };

  const direct = agentFor(target);
  if (direct) return direct;

  // 线程根在父链最上方；已加载且是 Agent 时就是“最上面的非自己 Agent”。
  const root = target.root_id ? messages.get(target.root_id) : null;
  const rootAgent = root ? agentFor(root) : null;
  if (rootAgent) return rootAgent;

  let topmost: RoomMember | null = null;
  let parentId = target.reply_to;
  const visited = new Set<string>([target.message_id]);
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = messages.get(parentId);
    if (!parent) break;
    // 越靠近线程根越优先，循环结束后保留的是最上面的 Agent。
    topmost = agentFor(parent) ?? topmost;
    parentId = parent.reply_to;
  }
  return topmost;
}

/** 正文已提到任何 active 成员时，不再追加自动 @。 */
function bodyHasAnyMention(body: string, members: Map<string, RoomMember>): boolean {
  if (!body.includes('@')) return false;
  for (const member of members.values()) {
    if (member.name && bodyHasMention(body, member.name)) return true;
  }
  return false;
}

function nameHitAt(body: string, start: number, name: string): boolean {
  const end = start + name.length;
  if (start > 0 && NAME_ASCII_WORD.test(body.charAt(start - 1))) return false;
  if (end < body.length && NAME_ASCII_WORD.test(body.charAt(end))) return false;
  return true;
}

/**
 * 正文优先的自动 @：唯一命中一个其他 active 成员时返回 `@名字`。
 *
 * `null` 表示正文没有命中成员，调用方回退到上一位发送者；空串表示重名
 * 或命中多个成员，无法唯一解析，此时不猜。名字最长优先并收集已覆盖区间，
 * 避免“WeBots 维护员”同时命中“WeBots”。
 */
function bodyMemberMention(
  body: string,
  members: Map<string, RoomMember>,
  identityId: string,
): string | null {
  const byName = new Map<string, RoomMember[]>();
  for (const member of members.values()) {
    if (!member.name) continue;
    const list = byName.get(member.name);
    if (list) list.push(member);
    else byName.set(member.name, [member]);
  }
  const hits: { start: number; end: number; members: RoomMember[] }[] = [];
  for (const [name, list] of byName) {
    let from = 0;
    while (from <= body.length - name.length) {
      const at = body.indexOf(name, from);
      if (at < 0) break;
      if (nameHitAt(body, at, name)) hits.push({ start: at, end: at + name.length, members: list });
      from = at + 1;
    }
  }
  if (hits.length === 0) return null;
  hits.sort(
    (left, right) => right.end - right.start - (left.end - left.start) || left.start - right.start,
  );
  const claimed: { start: number; end: number }[] = [];
  const targets = new Map<string, string>();
  let ambiguous = false;
  for (const hit of hits) {
    if (claimed.some((range) => hit.start < range.end && range.start < hit.end)) continue;
    claimed.push({ start: hit.start, end: hit.end });
    // 同名多个成员时服务端无法唯一解析，不能生成自动 @。
    if (hit.members.length > 1) ambiguous = true;
    for (const member of hit.members) {
      if (member.actor_id === identityId) continue;
      targets.set(member.actor_id, member.name);
    }
  }
  if (ambiguous || targets.size > 1) return '';
  const name = targets.values().next().value;
  return name ? `@${name}` : null;
}

/** 上一位有效成员：只看最新一条消息；presence 与自己的消息都不追加。 */
function previousMemberMention(
  items: HistoryItem[],
  members: Map<string, RoomMember>,
  identityId: string,
): string {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (!item || item.kind === 'presence') continue;
    if (!item.sender_id || item.sender_id === identityId) return '';
    const member = members.get(item.sender_id);
    if (!member || !member.name) return '';
    let named = 0;
    for (const other of members.values()) {
      if (other.name === member.name) named += 1;
    }
    if (named !== 1) return '';
    return `@${member.name}`;
  }
  return '';
}

/** 附件兜底：群里恰有一个精确的 `WeBots 维护员` Agent 时才追加。 */
function maintainerMention(members: Map<string, RoomMember>, identityId: string): string {
  let target: RoomMember | null = null;
  for (const member of members.values()) {
    if (member.kind !== 'agent' || member.name !== AUTO_MENTION_MAINTAINER) continue;
    // 重名 Agent 会让服务端无法唯一解析；发送者本人也不作为目标。
    if (target) return '';
    target = member;
  }
  if (!target || target.actor_id === identityId) return '';
  return `@${AUTO_MENTION_MAINTAINER}`;
}

/** 已解析到正文 @ 的选择器目标数；与 buildSendPlan 的 resolved 判定一致。 */
function resolvedSelectionCount(
  selections: MentionSelection[],
  members: Map<string, RoomMember>,
  body: string,
  invitable?: ReadonlyMap<string, MentionTarget>,
): number {
  let resolved = 0;
  for (const selection of selections) {
    const target = members.get(selection.actor_id) ?? invitable?.get(selection.actor_id);
    if (!target) continue;
    if (!body.includes(`@${target.name}`)) continue;
    resolved += 1;
  }
  return resolved;
}

/** 自动 @ 只依赖不会因窗口变化而改变输入的字段。 */
export interface AutoMentionProbeInput {
  room: RoomView | null;
  members: Map<string, RoomMember>;
  /** 选择器里可拉入的非成员 Agent；用于避免把有效的资源选择误判为未解析。 */
  invitableAgents?: ReadonlyMap<string, MentionTarget>;
  identityId: string;
  identityKind: ActorKind;
  body: string;
  selections: MentionSelection[];
  items?: HistoryItem[];
  hasReply?: boolean;
  /**
   * 窗口是否处在恢复轮/查询刷新/历史补读中。
   *
   * 这些阶段房间详情与已加载窗口可能同时停在旧值：`head_seq` 与窗口最大
   * `created_seq` 看起来一致，实际都还没追上服务端。调用方把该信号传进来，
   * 发送前的回读就不再只依赖两者之差。
   */
  historyStale?: boolean;
}

/** 已加载消息窗口的最大 created_seq；presence 没有消息序号，不参与。 */
function latestLoadedMessageSeq(items: HistoryItem[]): number {
  let latest = 0;
  for (const item of items) {
    if (item.kind === 'presence') continue;
    const seq = Number(item.created_seq);
    if (Number.isFinite(seq) && seq > latest) latest = seq;
  }
  return latest;
}

/**
 * 已加载窗口是否落后于房间 head。
 *
 * 窗口冻结在旧页、补读尚未完成或读取失败时，窗口里的“最后一条”不是房间
 * 真正的最后一条；此时不能把它当成自动 @ 的权威答案。
 */
export function historyWindowLagsHead(room: RoomView | null, items: HistoryItem[]): boolean {
  if (!room) return false;
  const head = Number(room.head_seq);
  if (!Number.isFinite(head) || head <= 0) return false;
  return head > latestLoadedMessageSeq(items);
}

/**
 * 是否需要在发送前回读服务端最新一条消息。
 *
 * 已加载历史窗口是易失的：长时间挂起、恢复轮/刷新进行中、历史补读失败或只加载
 * 了旧页时，`items` 可能为空或停在旧消息。出现下面任一信号时回读一次：
 *
 * - 窗口落后于 `room.head_seq`；
 * - 调用方标记 `historyStale`（恢复轮/查询刷新/补读进行中）。
 *
 * 第二种信号专门覆盖「head 与窗口同时滞后」：两者都停在旧消息时差值看不出来，
 * 但窗口里的最后一条并不是房间真正的最后一条。正文命中、选择器目标、回复状态
 * 与 Agent 身份保持原语义。
 *
 * 新鲜窗口不探测：最后一条是自己时探测也只会得到自己，最后一条是其他成员
 * 时窗口已能给出目标，两种情况都不需要额外请求。滞后窗口即使能给出旧成员
 * 也必须回读，避免把旧 Agent 当成最新发送者；回读结果仍按原规则判断，
 * 最新一条是发送者自己时不补 @。
 */
export function needsLatestMentionProbe(input: AutoMentionProbeInput): boolean {
  const {
    room,
    members,
    invitableAgents,
    identityId,
    identityKind,
    body,
    selections,
    items = [],
    hasReply = false,
    historyStale = false,
  } = input;
  if (!room || room.kind !== 'group') return false;
  if (identityKind !== 'human') return false;
  if (hasReply) return false;
  if (bodyHasAnyMention(body, members)) return false;
  if (bodyMemberMention(body, members, identityId) !== null) return false;
  if (resolvedSelectionCount(selections, members, body, invitableAgents) > 0) return false;
  if (historyWindowLagsHead(room, items)) return true;
  return historyStale === true;
}

/**
 * 发送计划。
 *
 * - 只信选择器保存的 actor_id：Agent 进 invoke，人类进 mentions；
 * - 选择器里的可拉入 Agent 与群成员同等解析；非成员 Agent 仍进 invoke，
 *   由服务端在发送事务内自动入群，不在前端伪造成员关系；
 * - 人类群聊没有存活选择器目标时不传 invoke（`invokeExplicit = false`），
 *   把正文唯一精确成员的兜底解析留给服务端；有目标时显式发送，包含空列表；
 * - Agent 身份始终显式发送 invoke（无目标时为空数组），避免服务端把省略
 *   invoke 的 Agent 群消息按发送者/正文猜测并自动 @ 上一位成员；
 * - 人类群聊在正文与选择器都没有有效 @ 时恢复 legacy 自动 @：正文优先
 *   命中唯一其他成员，其次最新一条消息的发送者，附件再兜底维护员；
 *   回复（引用）状态下不再追加 legacy 自动 @，让用户删除自动提及后发送
 *   不会产生投递；
 * - direct 自动唤醒对端 Agent（人类对端不派活），不做文本自动 @。
 */
export function buildSendPlan(input: {
  room: RoomView | null;
  members: Map<string, RoomMember>;
  /** 服务端返回的可拉入 Agent；缺失时只允许当前成员。 */
  invitableAgents?: ReadonlyMap<string, MentionTarget>;
  identityId: string;
  identityKind: ActorKind;
  body: string;
  selections: MentionSelection[];
  items?: HistoryItem[];
  hasAttachments?: boolean;
  hasReply?: boolean;
}): SendPlan {
  const {
    room,
    members,
    invitableAgents,
    identityId,
    identityKind,
    body,
    selections,
    items = [],
    hasAttachments = false,
    hasReply = false,
  } = input;
  if (!room) {
    return { body, invoke: [], invokeExplicit: false, mentions: [], error: '房间尚未加载' };
  }
  if (room.kind === 'direct') {
    const targets: string[] = [];
    for (const member of members.values()) {
      if (member.actor_id === identityId) continue;
      if (member.kind === 'agent') targets.push(member.actor_id);
    }
    return {
      body,
      invoke: targets,
      // Agent 身份始终显式携带 invoke（可为空），关闭服务端按发送者猜测。
      invokeExplicit: identityKind === 'agent' || targets.length > 0,
      mentions: [],
      error: null,
    };
  }

  const invoke: string[] = [];
  const mentions: string[] = [];
  let resolved = 0;
  for (const selection of selections) {
    const target =
      members.get(selection.actor_id) ?? invitableAgents?.get(selection.actor_id) ?? null;
    if (!target) {
      return {
        body,
        invoke: [],
        invokeExplicit: false,
        mentions: [],
        error: '所选成员或 Agent 已不可用，请重新选择',
      };
    }
    if (!body.includes(`@${target.name}`)) continue;
    resolved += 1;
    if (target.kind === 'agent') invoke.push(target.actor_id);
    else mentions.push(target.actor_id);
  }
  const failed = (error: string): SendPlan => ({
    body,
    invoke: [],
    invokeExplicit: false,
    mentions: [],
    error,
  });
  if (invoke.length > LIMITS.invokeMax) {
    return failed(`一次最多 @ ${LIMITS.invokeMax} 个 Agent，请减少目标后重试`);
  }
  if (mentions.length > LIMITS.invokeMax) {
    return failed(`一次最多提醒 ${LIMITS.invokeMax} 个成员，请减少目标后重试`);
  }

  let outgoing = body;
  if (
    identityKind === 'human' &&
    resolved === 0 &&
    !hasReply &&
    !bodyHasAnyMention(body, members)
  ) {
    let autoMention = bodyMemberMention(body, members, identityId);
    if (autoMention === null) {
      autoMention = previousMemberMention(items, members, identityId);
      if (!autoMention && hasAttachments) autoMention = maintainerMention(members, identityId);
    }
    if (autoMention && !bodyHasMention(body, autoMention.slice(1))) {
      const candidate = `${body}\n${autoMention}`;
      if (messageBodyBytes(candidate) <= LIMITS.messageBodyBytes) outgoing = candidate;
    }
  }
  // Agent 身份必须显式发送 invoke：省略会让服务端自动 @ 上一位成员并
  // 追加 text 提及；前端只传选择器解析出的目标，不参与正文猜测。
  return {
    body: outgoing,
    invoke,
    invokeExplicit: identityKind === 'agent' || resolved > 0,
    mentions,
    error: null,
  };
}

/** 正文 + 附件公开链接；每行一个 URL，与 legacy 发送格式一致。 */
export function composeMessageBody(text: string, urls: string[]): string {
  const parts: string[] = [];
  const trimmed = text.trim();
  if (trimmed) parts.push(trimmed);
  for (const url of urls) if (url) parts.push(url);
  return parts.join('\n');
}

export function messageBodyBytes(body: string): number {
  return textEncoder.encode(body).length;
}

export function isBase64Block(text: string): boolean {
  const clean = text.replace(/\s+/gu, '');
  if (clean.length < LIMITS.webBase64CollapseChars) return false;
  if (!/[A-Za-z]/u.test(clean) || !/[0-9]/u.test(clean)) return false;
  let allowed = 0;
  for (const char of text) {
    if ('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/='.includes(char)) {
      allowed += 1;
    }
  }
  return text.length > 0 && allowed / text.length >= 0.95;
}

export function base64CleanLength(text: string): number {
  return text.replace(/\s+/gu, '').length;
}

export function base64SizeLabel(text: string): string {
  const kb = base64CleanLength(text) / 1024;
  const value = kb >= 10 ? String(Math.round(kb)) : (Math.round(kb * 10) / 10).toFixed(1);
  return `base64 内容 · 约 ${value} KB`;
}

/** 把正文切成普通文本与连续 base64 块，避免把整个长正文塞进一个折叠区。 */
export function splitBase64Segments(text: string): { text: string; base64: boolean }[] {
  const lines = text.split('\n');
  const segments: { text: string; base64: boolean }[] = [];
  let buffer: string[] = [];
  let base64 = false;
  const flush = () => {
    if (buffer.length === 0) return;
    segments.push({ text: buffer.join('\n'), base64 });
    buffer = [];
  };
  for (const line of lines) {
    const candidate = isBase64Block(line);
    if (candidate !== base64 && buffer.length > 0) flush();
    base64 = candidate;
    buffer.push(line);
  }
  flush();
  return segments;
}
