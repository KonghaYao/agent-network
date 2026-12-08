import type { MessageSearchMode, MessageSearchRange } from '../api/types';

const MAX_RANGES = 20;
const SYNONYM_PAIRS: readonly (readonly [string, string])[] = [
  ['拉不动', '拖拽失效'],
  ['拖拽失效', '拉不动'],
  ['卡住', '卡死'],
  ['卡死', '卡住'],
  ['发不出', '发送失败'],
  ['发送失败', '发不出'],
  ['打不开', '无法打开'],
  ['无法打开', '打不开'],
  ['没反应', '无响应'],
  ['无响应', '没反应'],
];

function foldAscii(value: string): string {
  let folded = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    folded += code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 0x20) : value[index];
  }
  return folded;
}

function exactRanges(body: string, query: string): readonly MessageSearchRange[] {
  const haystack = foldAscii(body);
  const needle = foldAscii(query);
  if (needle.length === 0) return [];
  const ranges: MessageSearchRange[] = [];
  let from = 0;
  while (ranges.length < MAX_RANGES) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) break;
    ranges.push({ start: index, end: index + needle.length });
    from = index + Math.max(needle.length, 1);
  }
  return ranges;
}

interface FuzzyText {
  readonly normalized: string;
  readonly map: readonly number[];
}

const ignorableCache = new Map<number, boolean>();

function foldFullWidth(codePoint: number): number {
  if (codePoint >= 0xff01 && codePoint <= 0xff5e) return codePoint - 0xfee0;
  if (codePoint === 0x3000) return 0x20;
  return codePoint;
}

function isIgnorable(codePoint: number): boolean {
  const cached = ignorableCache.get(codePoint);
  if (cached !== undefined) return cached;
  const char = String.fromCodePoint(codePoint);
  const result = /\s/u.test(char) || /\p{P}/u.test(char);
  ignorableCache.set(codePoint, result);
  return result;
}

function fuzzyText(value: string): FuzzyText {
  let normalized = '';
  const map: number[] = [];
  for (let index = 0; index < value.length;) {
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) break;
    const width = codePoint > 0xffff ? 2 : 1;
    const folded = foldFullWidth(codePoint);
    if (!isIgnorable(folded)) {
      const char = String.fromCodePoint(folded).toLowerCase();
      for (let offset = 0; offset < char.length; offset += 1) {
        normalized += char[offset] ?? '';
        map.push(index);
      }
    }
    index += width;
  }
  return { normalized, map };
}

function sourceWidthAt(value: string, index: number): number {
  const codePoint = value.codePointAt(index);
  return codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
}

function mergeIndices(body: string, indices: readonly number[]): readonly MessageSearchRange[] {
  const ranges: MessageSearchRange[] = [];
  for (const index of indices) {
    const end = index + sourceWidthAt(body, index);
    const previous = ranges[ranges.length - 1];
    if (previous !== undefined && previous.end === index) {
      ranges[ranges.length - 1] = { start: previous.start, end };
    } else {
      ranges.push({ start: index, end });
    }
    if (ranges.length >= MAX_RANGES) break;
  }
  return ranges;
}

function fuzzyVariants(query: string): readonly string[] {
  const variants = new Set<string>([query]);
  for (const [from, to] of SYNONYM_PAIRS) {
    const normalizedFrom = fuzzyText(from).normalized;
    const index = query.indexOf(normalizedFrom);
    if (normalizedFrom.length === 0 || index < 0) continue;
    const normalizedTo = fuzzyText(to).normalized;
    if (normalizedTo.length === 0) continue;
    variants.add(
      `${query.slice(0, index)}${normalizedTo}${query.slice(index + normalizedFrom.length)}`,
    );
    if (variants.size >= 8) break;
  }
  return [...variants];
}

function fuzzyRanges(body: string, query: string): readonly MessageSearchRange[] {
  const needle = fuzzyText(query).normalized;
  if (needle.length === 0) return [];
  const haystack = fuzzyText(body);
  if (haystack.normalized.length === 0) return [];
  const variants = fuzzyVariants(needle);
  for (const variant of variants) {
    const index = haystack.normalized.indexOf(variant);
    if (index >= 0) {
      const start = haystack.map[index];
      const last = haystack.map[index + variant.length - 1];
      if (start !== undefined && last !== undefined) {
        return [{ start, end: last + sourceWidthAt(body, last) }];
      }
    }
  }
  for (const variant of variants) {
    const indices: number[] = [];
    let cursor = 0;
    let matched = true;
    for (let index = 0; index < variant.length; index += 1) {
      const char = variant[index];
      if (char === undefined) {
        matched = false;
        break;
      }
      const found = haystack.normalized.indexOf(char, cursor);
      if (found < 0) {
        matched = false;
        break;
      }
      indices.push(found);
      cursor = found + 1;
    }
    if (matched) {
      return mergeIndices(
        body,
        indices.map((index) => haystack.map[index]).filter((index) => index !== undefined),
      );
    }
  }
  return [];
}

export function findMessageSearchRanges(
  body: string,
  query: string,
  mode: MessageSearchMode,
): readonly MessageSearchRange[] {
  return mode === 'fuzzy' ? fuzzyRanges(body, query) : exactRanges(body, query);
}

export function buildMessageSearchSnippet(
  body: string,
  ranges: readonly MessageSearchRange[],
  maxLength = 160,
): { readonly snippet: string; readonly ranges: readonly MessageSearchRange[] } {
  const first = ranges[0];
  if (first === undefined) return { snippet: body.slice(0, maxLength), ranges: [] };
  const length = Math.max(1, maxLength);
  let start = Math.max(0, first.start - Math.floor(length / 4));
  let end = Math.min(body.length, start + length);
  if (end < first.end) {
    end = Math.min(body.length, first.end);
    start = Math.max(0, end - length);
  }
  if (end - start > length) end = start + length;
  const prefix = start > 0 ? '…' : '';
  const suffix = end < body.length ? '…' : '';
  const shift = prefix.length - start;
  const snippet = `${prefix}${body.slice(start, end)}${suffix}`;
  const shifted: MessageSearchRange[] = [];
  for (const range of ranges) {
    if (range.end <= start || range.start >= end) continue;
    const rangeStart = Math.max(range.start, start) + shift;
    const rangeEnd = Math.min(range.end, end) + shift;
    if (rangeStart >= 0 && rangeEnd <= snippet.length && rangeEnd > rangeStart) {
      shifted.push({ start: rangeStart, end: rangeEnd });
    }
  }
  return { snippet, ranges: shifted };
}
