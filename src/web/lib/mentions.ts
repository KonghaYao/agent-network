import { LIMITS } from '../../contracts/limits';
import type {
  InvitableAgent,
  MentionSelection,
  MentionSuggestion,
  MentionTarget,
  RoomMember,
} from './chat';

export interface MentionQuery {
  /** `@` 的绝对位置。 */
  start: number;
  /** 光标位置（不含空白查询的结束位置）。 */
  end: number;
  query: string;
}

const MENTION_QUERY = /@([^\s@]*)$/u;
export const MENTION_LIMIT = 20;

/**
 * 从光标前的正文解析 `@查询`。
 *
 * 只处理光标前最后一个 `@`；群聊之外是否启用由调用方决定。正文其余
 * 部分保持原样，插入后仍带一个尾随空格，交给 `buildSendPlan` 判断目标
 * 是否还在正文里。
 */
export function findMentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, Math.max(0, caret));
  const match = MENTION_QUERY.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  return {
    start: caret - query.length - 1,
    end: caret,
    query,
  };
}

/** 成员候选：排除自己，按名称包含过滤，保持房间成员顺序。 */
export function mentionCandidates(
  members: Map<string, RoomMember>,
  selfId: string,
  query: string,
  limit = MENTION_LIMIT,
  excluded?: ReadonlySet<string>,
): RoomMember[] {
  const lower = query.toLowerCase();
  const items: RoomMember[] = [];
  for (const member of members.values()) {
    if (member.actor_id === selfId) continue;
    if (excluded?.has(member.actor_id)) continue;
    if (lower && !member.name.toLowerCase().includes(lower)) continue;
    items.push(member);
    if (items.length >= limit) break;
  }
  return items;
}

/** 可拉入 Agent 候选：排除已在成员/常 @ 分区的重复项，按名称过滤。 */
export function invitableCandidates(
  agents: readonly InvitableAgent[],
  query: string,
  limit = MENTION_LIMIT,
  excluded?: ReadonlySet<string>,
): InvitableAgent[] {
  const lower = query.toLowerCase();
  const items: InvitableAgent[] = [];
  for (const agent of agents) {
    if (excluded?.has(agent.actor_id)) continue;
    if (lower && !agent.name.toLowerCase().includes(lower)) continue;
    items.push(agent);
    if (items.length >= limit) break;
  }
  return items;
}

export interface FrequentMention {
  member: RoomMember;
  mentionCount: number;
  /** 毫秒时间戳字符串；服务端保证存在。 */
  lastMentionedAt: string;
}

/**
 * “常 @ 的人”分区：把服务端建议投影到当前成员列表。
 *
 * 成员被移除/归档后不再出现在 `members`，建议同步跳过；排除自己，
 * 保持次数降序、同次数取最近，最多 `LIMITS.mentionSuggestionsMax` 条。
 * 查询词只过滤显示，不改变历史统计。
 */
export function mentionSuggestionMembers(
  members: Map<string, RoomMember>,
  suggestions: readonly MentionSuggestion[] | undefined,
  selfId: string,
  query: string,
  limit = LIMITS.mentionSuggestionsMax,
): FrequentMention[] {
  if (!suggestions || suggestions.length === 0) return [];
  const lower = query.toLowerCase();
  const items: FrequentMention[] = [];
  const seen = new Set<string>();
  const ordered = [...suggestions].sort((left, right) => {
    if (left.mention_count !== right.mention_count) {
      return right.mention_count - left.mention_count;
    }
    const leftAt = Number(left.last_mentioned_at) || 0;
    const rightAt = Number(right.last_mentioned_at) || 0;
    return rightAt - leftAt;
  });
  for (const suggestion of ordered) {
    if (suggestion.actor_id === selfId) continue;
    if (seen.has(suggestion.actor_id)) continue;
    const member = members.get(suggestion.actor_id);
    if (!member) continue;
    if (lower && !member.name.toLowerCase().includes(lower)) continue;
    seen.add(member.actor_id);
    items.push({
      member,
      mentionCount: suggestion.mention_count,
      lastMentionedAt: suggestion.last_mentioned_at,
    });
    if (items.length >= limit) break;
  }
  return items;
}

export interface MentionInsertion {
  text: string;
  caret: number;
  selection: MentionSelection;
}

/** 用 `@name ` 替换触发查询，并返回新的选择映射。 */
export function insertMention(
  text: string,
  query: MentionQuery,
  target: MentionTarget,
): MentionInsertion {
  const next = `${text.slice(0, query.start)}@${target.name} ${text.slice(query.end)}`;
  return {
    text: next,
    caret: query.start + target.name.length + 2,
    selection: { actor_id: target.actor_id, name: target.name, kind: target.kind },
  };
}

/** 同名选择以 actor_id 去重，后选的成员覆盖旧条目。 */
export function upsertSelection(
  selections: MentionSelection[],
  selection: MentionSelection,
): MentionSelection[] {
  const next = selections.filter((item) => item.actor_id !== selection.actor_id);
  next.push(selection);
  return next;
}

/** 正文变化后丢弃已经不存在的选择，避免把旧目标带进 invoke。 */
export function pruneSelections(
  selections: MentionSelection[],
  text: string,
  members: Map<string, RoomMember>,
  invitable?: ReadonlyMap<string, MentionTarget>,
): MentionSelection[] {
  return selections.filter((selection) => {
    const target = members.get(selection.actor_id) ?? invitable?.get(selection.actor_id);
    return Boolean(target && text.includes(`@${target.name}`));
  });
}
