import { AppError } from '@webots/contracts';

export interface MentionMember {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
}

export interface ResolvedTextTarget {
  readonly userId: string;
  readonly mention: boolean;
  readonly invoke: boolean;
}

export interface GroupTextResolution {
  readonly targets: readonly ResolvedTextTarget[];
  readonly mentionAll: boolean;
}

/** `@` 前一个字符若是邮箱本地部分或单词字符，就不是独立提及。 */
const MENTION_PREV_BLOCKED = /[\p{L}\p{N}_.%+\-]/u;
/** 名字后紧跟字母、数字或下划线时仍属于同一个词，不是完整提及。 */
const MENTION_WORD_CHAR = /[\p{L}\p{N}_]/u;

export function mentionStartsAt(text: string, at: number): boolean {
  return at === 0 || !MENTION_PREV_BLOCKED.test(text[at - 1] ?? '');
}

export function mentionEndsAt(text: string, end: number): boolean {
  return end >= text.length || !MENTION_WORD_CHAR.test(text[end] ?? '');
}

/**
 * Strips content that is display-only before matching names: fenced code,
 * inline code, quote lines and URLs. An unclosed fence runs to the end, so a
 * pasted snippet cannot dispatch an Agent.
 */
export function instructionText(body: string): string {
  const lines = body.split('\n');
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const match = line.match(/^\s{0,3}(`{3,}|~{3,})/u);
    if (fence !== null) {
      if (match !== null && match[1]!.startsWith(fence[0]!)) fence = null;
      kept.push('');
      continue;
    }
    if (match !== null) {
      fence = match[1]!;
      kept.push('');
      continue;
    }
    if (/^\s{0,3}>/u.test(line)) {
      kept.push('');
      continue;
    }
    kept.push(line);
  }
  return kept
    .join('\n')
    .replace(/(`+)([\s\S]*?)\1/gu, ' ')
    .replace(/https?:\/\/[^\s<>()]+/gu, ' ');
}

/**
 * V1-compatible group text mention parser. Names match exactly and
 * case-sensitively, longest first. A duplicated display name is ambiguous and
 * must be resolved with the picker or explicit target ids, never guessed.
 *
 * Agent matches become mention + invoke; human matches are mention-only.
 * The sender is skipped, and `@所有人` is recognised as a control token rather
 * than a member name (mention-all reminders are handled separately).
 */
export function resolveGroupTextTargets(
  body: string,
  senderUserId: string,
  members: readonly MentionMember[],
): GroupTextResolution {
  const text = instructionText(body);
  if (!text.includes('@')) return { targets: [], mentionAll: false };

  const byName = new Map<string, MentionMember[]>();
  for (const member of members) {
    if (member.displayName.length === 0) continue;
    const list = byName.get(member.displayName);
    if (list === undefined) byName.set(member.displayName, [member]);
    else list.push(member);
  }
  const names = [...byName.keys()].sort((left, right) => {
    if (left.length !== right.length) return right.length - left.length;
    return left < right ? -1 : left > right ? 1 : 0;
  });

  const targets = new Map<string, ResolvedTextTarget>();
  let mentionAll = false;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '@') continue;
    if (!mentionStartsAt(text, index)) continue;
    const start = index + 1;
    const longerAllMember = names.some(
      (name) =>
        name.length > '所有人'.length &&
        name.startsWith('所有人') &&
        text.startsWith(name, start) &&
        mentionEndsAt(text, start + name.length),
    );
    if (
      !longerAllMember &&
      text.startsWith('所有人', start) &&
      mentionEndsAt(text, start + '所有人'.length)
    ) {
      mentionAll = true;
      index = start + '所有人'.length - 1;
      continue;
    }

    const matched = names.find(
      (name) => text.startsWith(name, start) && mentionEndsAt(text, start + name.length),
    );
    if (matched === undefined) continue;
    const candidates = byName.get(matched) ?? [];
    if (candidates.length > 1) {
      throw new AppError(
        'INVALID_ARGUMENT',
        'Group has multiple members with that name; choose the member explicitly',
      );
    }
    const member = candidates[0];
    if (member !== undefined && member.userId !== senderUserId) {
      const existing = targets.get(member.userId);
      const invoke = member.kind === 'agent';
      targets.set(member.userId, {
        userId: member.userId,
        mention: true,
        invoke: existing?.invoke === true || invoke,
      });
    }
    index = start + matched.length - 1;
  }

  return { targets: [...targets.values()], mentionAll };
}
