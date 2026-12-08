import { describe, expect, test } from 'bun:test';
import {
  buildSearchSnippet,
  findExactMatchRanges,
  findFuzzyMatchRanges,
  normalizeFuzzyText,
} from './message-search-match.ts';

describe('message search matcher', () => {
  test('exact matches contiguous substrings with ASCII-only case folding', () => {
    expect(findExactMatchRanges('Hello WORLD', 'hello')).toEqual([{ start: 0, end: 5 }]);
    expect(findExactMatchRanges('今天拉不动了', '拉不动')).toEqual([{ start: 2, end: 5 }]);
    // V1 exact is ASCII case-insensitive, not Unicode case-insensitive.
    expect(findExactMatchRanges('İstanbul', 'i')).toEqual([]);
    expect(findExactMatchRanges('aAaA', 'aa')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  test('fuzzy folds full-width ASCII, lowercases and removes whitespace/punctuation', () => {
    expect(normalizeFuzzyText('ＴＥＳＴ， 测试！').normalized).toBe('test测试');
    expect(findFuzzyMatchRanges('这是一次 TEST 测试', 'ｔｅｓｔ测试')).toEqual([
      { start: 5, end: 12 },
    ]);
  });

  test('fuzzy falls back to an ordered subsequence', () => {
    const ranges = findFuzzyMatchRanges('拖拽功能失效', '拖失');
    expect(ranges).toHaveLength(2);
    expect(ranges[0]).toEqual({ start: 0, end: 1 });
    expect(ranges[1]).toEqual({ start: 4, end: 5 });
  });

  test('fuzzy synonym expansion matches the V1 拉不动/拖拽失效 example', () => {
    expect(findFuzzyMatchRanges('拖拽失效', '拉不动')).toEqual([{ start: 0, end: 4 }]);
    expect(findFuzzyMatchRanges('发送失败了', '发不出')).toEqual([{ start: 0, end: 4 }]);
  });

  test('snippet is bounded and ranges point into the snippet', () => {
    const body = `${'前'.repeat(500)}命中关键词${'后'.repeat(500)}`;
    const ranges = findExactMatchRanges(body, '命中关键词');
    const snippet = buildSearchSnippet(body, ranges, 160);
    expect(snippet.snippet.length).toBeLessThanOrEqual(162);
    expect(snippet.snippet).toContain('命中关键词');
    const range = snippet.ranges[0];
    expect(range).toBeDefined();
    if (range !== undefined) {
      expect(snippet.snippet.slice(range.start, range.end)).toBe('命中关键词');
    }
  });

  test('empty queries never match', () => {
    expect(findExactMatchRanges('body', '')).toEqual([]);
    expect(findFuzzyMatchRanges('body', '， 。')).toEqual([]);
  });
});
