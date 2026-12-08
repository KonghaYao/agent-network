import type { ChatMessage, RoomMember } from '../api/types';

/** V1 mention boundaries: do not extend an existing word/name. */
const MENTION_PREV_BLOCKED = /[\p{L}\p{N}_.%+-]/u;
const MENTION_WORD_CHAR = /[\p{L}\p{N}_]/u;

export function bodyHasMention(body: string, name: string): boolean {
  if (name.length === 0 || !body.includes('@')) return false;
  const token = `@${name}`;
  let from = 0;
  while (from <= body.length - token.length) {
    const at = body.indexOf(token, from);
    if (at < 0) return false;
    const start = at + 1;
    const before = at > 0 ? body.charAt(at - 1) : '';
    const after = body.charAt(start + name.length);
    const startOk = before === '' || !MENTION_PREV_BLOCKED.test(before);
    const endOk = after === '' || !MENTION_WORD_CHAR.test(after);
    if (startOk && endOk) return true;
    from = at + 1;
  }
  return false;
}

/**
 * Append `@name ` when the body does not already contain that independent
 * token. V1 parity: replying to an Agent prefills the mention but leaves it
 * editable and removable.
 */
export function appendMention(text: string, name: string): string {
  if (name.length === 0 || bodyHasMention(text, name)) return text;
  const separator = text.length === 0 || /\s$/u.test(text) ? '' : ' ';
  return `${text}${separator}@${name} `;
}

/**
 * V1 `resolveReplyAgentTarget`: prefer the replied message when its sender is
 * an Agent; otherwise walk to the loaded thread root and then up the parent
 * chain, keeping the topmost non-self Agent. Only loaded messages are used.
 */
export function resolveReplyAgentTarget(input: {
  readonly messages: readonly ChatMessage[];
  readonly messageId: string;
  readonly members: readonly RoomMember[];
  readonly currentUserId: string;
}): RoomMember | null {
  const byId = new Map(input.messages.map((message) => [message.id, message]));
  const byUser = new Map(input.members.map((member) => [member.userId, member]));
  const target = byId.get(input.messageId);
  if (target === undefined) return null;

  const agentFor = (message: ChatMessage): RoomMember | null => {
    if (message.senderUserId === input.currentUserId) return null;
    if (message.senderKind !== 'agent') return null;
    return byUser.get(message.senderUserId) ?? null;
  };

  const direct = agentFor(target);
  if (direct !== null) return direct;

  const root =
    target.rootId !== null && target.rootId !== undefined ? byId.get(target.rootId) : undefined;
  const rootAgent = root === undefined ? null : agentFor(root);
  if (rootAgent !== null) return rootAgent;

  let topmost: RoomMember | null = null;
  let parentId = target.replyToMessageId;
  const visited = new Set<string>([target.id]);
  while (parentId !== null && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (parent === undefined) break;
    // Keep the Agent closest to the root; later iterations overwrite the
    // closer-to-target value, matching V1's top-down walk.
    topmost = agentFor(parent) ?? topmost;
    parentId = parent.replyToMessageId;
  }
  return topmost;
}
