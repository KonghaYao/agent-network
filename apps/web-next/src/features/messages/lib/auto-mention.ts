import type { RoomMember, ChatMessage } from '../api/types';
import { MESSAGE_BODY_MAX } from './composer-draft';
import { bodyHasMention } from './reply-target';

const NAME_ASCII_WORD = /[A-Za-z0-9_]/u;
const MAINTAINER_NAME = 'WeBots 维护员';

function uniqueBodyMemberMention(
  body: string,
  members: readonly RoomMember[],
  currentUserId: string,
): string | null | undefined {
  const byName = new Map<string, RoomMember[]>();
  for (const member of members) {
    if (member.displayName.length === 0) continue;
    const sameName = byName.get(member.displayName) ?? [];
    sameName.push(member);
    byName.set(member.displayName, sameName);
  }
  const hits: { start: number; end: number; members: RoomMember[] }[] = [];
  for (const [name, namedMembers] of byName) {
    let from = 0;
    while (from <= body.length - name.length) {
      const start = body.indexOf(name, from);
      if (start < 0) break;
      const before = start > 0 ? body[start - 1] ?? '' : '';
      const after = body[start + name.length] ?? '';
      if ((!before || !NAME_ASCII_WORD.test(before)) && (!after || !NAME_ASCII_WORD.test(after))) {
        hits.push({ start, end: start + name.length, members: namedMembers });
      }
      from = start + 1;
    }
  }
  hits.sort((left, right) => right.end - right.start - (left.end - left.start) || left.start - right.start);
  const claimed: { start: number; end: number }[] = [];
  const targetIds = new Set<string>();
  let ambiguous = false;
  for (const hit of hits) {
    if (claimed.some((range) => hit.start < range.end && range.start < hit.end)) continue;
    claimed.push({ start: hit.start, end: hit.end });
    if (hit.members.length !== 1) ambiguous = true;
    for (const member of hit.members) {
      if (member.userId !== currentUserId) targetIds.add(member.userId);
    }
  }
  if (ambiguous || targetIds.size > 1) return '';
  const id = targetIds.values().next().value;
  return id === undefined
    ? null
    : members.find((member) => member.userId === id)?.displayName ?? null;
}

export function appendLegacyGroupAutoMention(input: {
  readonly body: string;
  readonly members: readonly RoomMember[];
  readonly messages: readonly ChatMessage[];
  readonly currentUserId: string;
  readonly hasAttachments: boolean;
}): string {
  const { body, members, messages, currentUserId, hasAttachments } = input;
  if (members.some((member) => bodyHasMention(body, member.displayName))) return body;
  const name = uniqueBodyMemberMention(body, members, currentUserId);
  let targetName: string | null = name ?? null;
  if (targetName === null) {
    const latest = [...messages].sort((left, right) => {
      const a = BigInt(left.roomSeq);
      const b = BigInt(right.roomSeq);
      return a === b ? 0 : a > b ? -1 : 1;
    })[0];
    if (latest !== undefined && latest.senderUserId !== currentUserId) {
      const member = members.find((candidate) => candidate.userId === latest.senderUserId);
      if (member !== undefined && members.filter((candidate) => candidate.displayName === member.displayName).length === 1) {
        targetName = member.displayName;
      }
    }
  }
  if (targetName === null && hasAttachments) {
    const maintainers = members.filter(
      (member) => member.kind === 'agent' && member.displayName === MAINTAINER_NAME && member.userId !== currentUserId,
    );
    if (maintainers.length === 1) targetName = MAINTAINER_NAME;
  }
  if (targetName === null || targetName === '' || bodyHasMention(body, targetName)) return body;
  const addition = `\n@${targetName} `;
  const result = `${body}${addition}`;
  return new TextEncoder().encode(result).byteLength <= MESSAGE_BODY_MAX ? result : body;
}
