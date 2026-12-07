interface MdNode {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly MdNode[];
  readonly data?: { readonly hProperties?: Readonly<Record<string, string>> };
}

interface MutableMdNode {
  type: string;
  value?: string;
  children?: MutableMdNode[];
  data?: { hProperties?: Record<string, string> };
}

export interface MentionSegment {
  readonly text: string;
  readonly mention: boolean;
}

const SKIP_TYPES = new Set(['code', 'inlineCode', 'html', 'link']);
const MENTION_CLASS = 'font-semibold underline decoration-dotted underline-offset-2';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionPattern(names: readonly string[]): RegExp | null {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))].sort(
    (left, right) => right.length - left.length,
  );
  if (unique.length === 0) return null;
  const alternation = unique.map(escapeRegExp).join('|');
  return new RegExp(
    `(^|[\\s（(，,。.；;：:！!？?])@(${alternation})(?=$|[\\s，。,.!?！？；;：:)）])`,
    'g',
  );
}

export function splitMentionSegments(
  text: string,
  names: readonly string[],
): readonly MentionSegment[] {
  const pattern = mentionPattern(names);
  if (pattern === null) return [{ text, mention: false }];

  const segments: MentionSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    const prefix = match[1] ?? '';
    const mention = match[2] ?? '';
    const start = index + prefix.length;
    if (start > cursor) segments.push({ text: text.slice(cursor, start), mention: false });
    segments.push({ text: `@${mention}`, mention: true });
    cursor = start + mention.length + 1;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), mention: false });
  return segments.length === 0 ? [{ text, mention: false }] : segments;
}

function transformChildren(children: readonly MdNode[], pattern: RegExp): MutableMdNode[] {
  const result: MutableMdNode[] = [];

  for (const child of children) {
    if (child.type === 'text' && child.value !== undefined) {
      let cursor = 0;
      const value = child.value;
      for (const match of value.matchAll(pattern)) {
        const index = match.index ?? 0;
        const prefix = match[1] ?? '';
        const mention = match[2] ?? '';
        const start = index + prefix.length;
        if (start > cursor) result.push({ type: 'text', value: value.slice(cursor, start) });
        result.push({
          type: 'strong',
          data: { hProperties: { className: MENTION_CLASS } },
          children: [{ type: 'text', value: `@${mention}` }],
        });
        cursor = start + mention.length + 1;
      }
      if (cursor < value.length) result.push({ type: 'text', value: value.slice(cursor) });
      continue;
    }

    if (SKIP_TYPES.has(child.type)) {
      result.push(child as MutableMdNode);
      continue;
    }

    if (child.children !== undefined) {
      result.push({
        ...(child as MutableMdNode),
        children: transformChildren(child.children, pattern),
      });
      continue;
    }

    result.push(child as MutableMdNode);
  }

  return result;
}

/**
 * Highlight `@DisplayName` only for names the sender explicitly selected as
 * mentions. No free-form regex scanning of arbitrary text.
 *
 * This is a remark *attacher*: unified calls the returned function with the
 * processor and expects a tree transformer back.
 */
export function remarkMentionHighlight(names: readonly string[]) {
  const pattern = mentionPattern(names);
  return () =>
    (tree: MdNode): void => {
      if (pattern === null) return;
      if (tree.children === undefined) return;
      const mutable = tree as MutableMdNode;
      mutable.children = transformChildren(tree.children, pattern);
    };
}
