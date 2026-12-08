import type { MessageSearchRange } from './contracts.ts';

/**
 * V1 search has two modes:
 *
 * - `exact`: a contiguous substring with ASCII-only case folding.
 * - `fuzzy`: full-width ASCII folded, lowercased, whitespace/punctuation
 *   removed, then matched either as a contiguous substring or an ordered
 *   subsequence. A small offline synonym table covers the common Chinese
 *   rephrasings used by V1 (for example 拉不动 / 拖拽失效).
 *
 * Ranges are UTF-16 half-open offsets into the original string, so the web
 * client can highlight them with `String.prototype.slice`.
 */
const MAX_RANGES = 20;
const MAX_SYNONYM_VARIANTS = 8;

/** Whole-phrase and short-token synonyms, applied one replacement at a time. */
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

/** All non-overlapping exact occurrences, capped to keep payloads bounded. */
export function findExactMatchRanges(body: string, query: string): readonly MessageSearchRange[] {
  if (body.length === 0 || query.length === 0) return [];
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
  /** For every normalized UTF-16 unit, the source code-unit index. */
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

/** Exported for matcher tests and the cursor/service documentation. */
export function normalizeFuzzyText(value: string): FuzzyText {
  let normalized = '';
  const map: number[] = [];
  for (let index = 0; index < value.length;) {
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) break;
    const width = codePoint > 0xffff ? 2 : 1;
    const folded = foldFullWidth(codePoint);
    if (!isIgnorable(folded)) {
      const foldedChar = String.fromCodePoint(folded).toLowerCase();
      for (let offset = 0; offset < foldedChar.length; offset += 1) {
        normalized += foldedChar[offset] ?? '';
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

function rangesForNormalizedSpan(
  body: string,
  text: FuzzyText,
  start: number,
  length: number,
): readonly MessageSearchRange[] {
  const sourceStart = text.map[start];
  const lastUnit = text.map[start + length - 1];
  if (sourceStart === undefined || lastUnit === undefined) return [];
  return [
    {
      start: sourceStart,
      end: lastUnit + sourceWidthAt(body, lastUnit),
    },
  ];
}

function mergeSourceIndices(
  body: string,
  indices: readonly number[],
): readonly MessageSearchRange[] {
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

function subsequenceIndices(haystack: string, needle: string): readonly number[] | null {
  const indices: number[] = [];
  let cursor = 0;
  for (let index = 0; index < needle.length; index += 1) {
    const char = needle[index];
    if (char === undefined) return null;
    const found = haystack.indexOf(char, cursor);
    if (found < 0) return null;
    indices.push(found);
    cursor = found + 1;
  }
  return indices;
}

function fuzzyVariants(normalizedQuery: string): readonly string[] {
  const variants = new Set<string>([normalizedQuery]);
  if (normalizedQuery.length === 0) return [...variants];
  for (const [from, to] of SYNONYM_PAIRS) {
    const normalizedFrom = normalizeFuzzyText(from).normalized;
    if (normalizedFrom.length === 0) continue;
    const index = normalizedQuery.indexOf(normalizedFrom);
    if (index < 0) continue;
    const normalizedTo = normalizeFuzzyText(to).normalized;
    if (normalizedTo.length === 0) continue;
    variants.add(
      `${normalizedQuery.slice(0, index)}${normalizedTo}${normalizedQuery.slice(
        index + normalizedFrom.length,
      )}`,
    );
    if (variants.size >= MAX_SYNONYM_VARIANTS) break;
  }
  return [...variants];
}

/** First contiguous or ordered-subsequence match, including synonyms. */
export function findFuzzyMatchRanges(body: string, query: string): readonly MessageSearchRange[] {
  const normalizedQuery = normalizeFuzzyText(query).normalized;
  if (normalizedQuery.length === 0) return [];
  const normalizedBody = normalizeFuzzyText(body);
  if (normalizedBody.normalized.length === 0) return [];
  const variants = fuzzyVariants(normalizedQuery);

  // Prefer a contiguous hit (including synonym rewrites) before a loose
  // subsequence so the snippet/highlight is as tight as possible.
  for (const variant of variants) {
    const index = normalizedBody.normalized.indexOf(variant);
    if (index >= 0) {
      return rangesForNormalizedSpan(body, normalizedBody, index, variant.length);
    }
  }
  for (const variant of variants) {
    const indices = subsequenceIndices(normalizedBody.normalized, variant);
    if (indices !== null) return mergeSourceIndices(body, indices);
  }
  return [];
}

export interface SearchSnippet {
  readonly snippet: string;
  readonly ranges: readonly MessageSearchRange[];
}

/**
 * Builds a bounded window around the first match. A leading/trailing ellipsis
 * is added when the body is cropped, and ranges are shifted into the snippet.
 */
export function buildSearchSnippet(
  body: string,
  ranges: readonly MessageSearchRange[],
  maxLength: number,
): SearchSnippet {
  const first = ranges[0];
  if (first === undefined) {
    return { snippet: body.slice(0, maxLength), ranges: [] };
  }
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
    if (shifted.length >= MAX_RANGES) break;
  }
  return { snippet, ranges: shifted };
}
