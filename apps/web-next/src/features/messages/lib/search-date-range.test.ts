import { describe, expect, it } from 'vitest';
import {
  describeSearchRange,
  isInvertedSearchRange,
  searchDayEndExclusive,
  searchDayStart,
  toSearchDay,
} from './search-date-range';

describe('search date range', () => {
  it('turns a picked local day into an inclusive instant and exclusive next day', () => {
    expect(searchDayStart('2026-03-01')).toBe(new Date(2026, 2, 1, 0, 0, 0, 0).toISOString());
    expect(searchDayEndExclusive('2026-03-03')).toBe(
      new Date(2026, 2, 4, 0, 0, 0, 0).toISOString(),
    );
    // A single day covers exactly that local day.
    expect(Date.parse(searchDayStart('2026-03-03') ?? '')).toBeLessThan(
      Date.parse(searchDayEndExclusive('2026-03-03') ?? ''),
    );
  });

  it('rejects impossible days instead of rolling them over', () => {
    expect(searchDayStart('2026-02-30')).toBeNull();
    expect(searchDayEndExclusive('2026-13-01')).toBeNull();
    expect(searchDayStart('')).toBeNull();
    expect(searchDayStart('2026-3-1')).toBeNull();
    expect(isInvertedSearchRange('2026-02-30', '2026-03-01')).toBe(false);
  });

  it('flags an inverted or empty range', () => {
    expect(isInvertedSearchRange('2026-03-05', '2026-03-01')).toBe(true);
    expect(isInvertedSearchRange('2026-03-04', '2026-03-03')).toBe(true);
    expect(isInvertedSearchRange('2026-03-01', '2026-03-01')).toBe(false);
    expect(isInvertedSearchRange('', '2026-03-01')).toBe(false);
    expect(isInvertedSearchRange('2026-03-01', '')).toBe(false);
  });

  it('describes the applied range using local days', () => {
    expect(describeSearchRange(null, null)).toBeNull();
    expect(
      describeSearchRange(new Date(2026, 2, 1).toISOString(), new Date(2026, 2, 4).toISOString()),
    ).toBe('2026-03-01 ~ 2026-03-03');
    expect(
      describeSearchRange(new Date(2026, 2, 1).toISOString(), new Date(2026, 2, 2).toISOString()),
    ).toBe('2026-03-01');
    expect(describeSearchRange(new Date(2026, 2, 1).toISOString(), null)).toBe('2026-03-01 起');
    expect(describeSearchRange(null, new Date(2026, 2, 4).toISOString())).toBe('截至 2026-03-03');
  });

  it('formats instants back to the date input value', () => {
    expect(toSearchDay(new Date(2026, 2, 1, 12, 30).toISOString())).toBe('2026-03-01');
    expect(toSearchDay('not-a-date')).toBe('');
  });
});
