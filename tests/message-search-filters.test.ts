import { describe, expect, test } from 'bun:test';

import { BusinessError } from '../src/contracts/errors';
import { LIMITS } from '../src/contracts/limits';
import {
  messageSearchFilterFingerprintInput,
  normalizeMessageSearchFilters,
} from '../src/contracts/message-search-filters';
import {
  describeSearchRange,
  isInvertedSearchRange,
  searchDayEndExclusive,
  searchDayStart,
} from '../src/web/features/search/search-date-range';

function invalidArgument(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch (error) {
    return error instanceof BusinessError && error.code === 'INVALID_ARGUMENT';
  }
}

describe('消息搜索日期过滤', () => {
  test('仅日期按 UTC 零点解析，from 包含、to 排他', () => {
    const filters = normalizeMessageSearchFilters({
      from: '2026-03-02',
      to: '2026-03-03',
    });
    expect(filters.fromIso).toBe('2026-03-02T00:00:00.000Z');
    expect(filters.toIso).toBe('2026-03-03T00:00:00.000Z');
    expect(filters.from).toBe(Date.UTC(2026, 2, 2));
    expect(filters.to).toBe(Date.UTC(2026, 2, 3));
  });

  test('带偏移按偏移换算，省略偏移按 UTC', () => {
    expect(
      normalizeMessageSearchFilters({ from: '2026-03-02T08:00:00+08:00' }).fromIso,
    ).toBe('2026-03-02T00:00:00.000Z');
    expect(
      normalizeMessageSearchFilters({ from: '2026-03-02T00:00:00Z' }).fromIso,
    ).toBe('2026-03-02T00:00:00.000Z');
    expect(
      normalizeMessageSearchFilters({ from: '2026-03-02T00:00:00' }).fromIso,
    ).toBe('2026-03-02T00:00:00.000Z');
    expect(
      normalizeMessageSearchFilters({ from: '2026-03-02 00:00' }).fromIso,
    ).toBe('2026-03-02T00:00:00.000Z');
  });

  test('空串视为未设置', () => {
    const filters = normalizeMessageSearchFilters({ from: '', to: '   ' });
    expect(filters.from).toBeNull();
    expect(filters.to).toBeNull();
    expect(filters.fromIso).toBeNull();
    expect(filters.toIso).toBeNull();
  });

  test('from 等于或晚于 to 被拒绝', () => {
    expect(
      invalidArgument(() =>
        normalizeMessageSearchFilters({ from: '2026-03-03', to: '2026-03-03' }),
      ),
    ).toBe(true);
    expect(
      invalidArgument(() =>
        normalizeMessageSearchFilters({ from: '2026-03-04', to: '2026-03-03' }),
      ),
    ).toBe(true);
  });

  test('非法时间被拒绝', () => {
    expect(
      invalidArgument(() => normalizeMessageSearchFilters({ from: 'not-a-date' })),
    ).toBe(true);
    expect(
      invalidArgument(() => normalizeMessageSearchFilters({ to: '2026-13-40' })),
    ).toBe(true);
  });

  test('发言人去重、去空并排序', () => {
    const filters = normalizeMessageSearchFilters({
      sender_ids: ['actor_b', ' actor_a ', 'actor_b', '  '],
    });
    expect(filters.senderIds).toEqual(['actor_a', 'actor_b']);
    expect(normalizeMessageSearchFilters({}).senderIds).toEqual([]);
  });

  test('发言人数超过上限被拒绝', () => {
    expect(
      invalidArgument(() =>
        normalizeMessageSearchFilters({
          sender_ids: Array.from(
            { length: LIMITS.messageSearchSenderMax + 1 },
            (_, index) => `actor_${String(index)}`,
          ),
        }),
      ),
    ).toBe(true);
  });

  test('指纹随过滤条件变化', () => {
    const empty = normalizeMessageSearchFilters({});
    const dated = normalizeMessageSearchFilters({ from: '2026-03-02' });
    const sender = normalizeMessageSearchFilters({ sender_ids: ['actor_a'] });
    expect(messageSearchFilterFingerprintInput(empty)).not.toBe(
      messageSearchFilterFingerprintInput(dated),
    );
    expect(messageSearchFilterFingerprintInput(empty)).not.toBe(
      messageSearchFilterFingerprintInput(sender),
    );
  });
});

describe('网页搜索日期选择', () => {
  test('自然日转换为本地零点及次日零点', () => {
    expect(searchDayStart('2026-03-02')).toBe(
      new Date(2026, 2, 2, 0, 0, 0, 0).toISOString(),
    );
    expect(searchDayEndExclusive('2026-03-02')).toBe(
      new Date(2026, 2, 3, 0, 0, 0, 0).toISOString(),
    );
  });

  test('同一天允许，倒置区间被识别', () => {
    expect(isInvertedSearchRange('2026-03-02', '2026-03-02')).toBe(false);
    expect(isInvertedSearchRange('2026-03-03', '2026-03-02')).toBe(true);
    expect(isInvertedSearchRange('', '2026-03-02')).toBe(false);
  });

  test('摘要按 to 排他还原最后覆盖日', () => {
    expect(describeSearchRange(null, null)).toBeNull();
    expect(
      describeSearchRange(
        new Date(2026, 2, 2, 0, 0, 0, 0).toISOString(),
        new Date(2026, 2, 3, 0, 0, 0, 0).toISOString(),
      ),
    ).toBe('2026-03-02');
    expect(
      describeSearchRange(
        new Date(2026, 2, 2, 0, 0, 0, 0).toISOString(),
        new Date(2026, 2, 5, 0, 0, 0, 0).toISOString(),
      ),
    ).toBe('2026-03-02 ~ 2026-03-04');
  });
});
