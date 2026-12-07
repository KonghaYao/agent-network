import { describe, expect, it } from 'vitest';
import { compareSeq, isSeqAfter, maxSeq } from './seq';

describe('seq', () => {
  it('compares decimal strings without losing precision', () => {
    expect(compareSeq('9', '10')).toBe(-1);
    expect(compareSeq('10', '10')).toBe(0);
    expect(compareSeq('9007199254740993', '9007199254740992')).toBe(1);
    expect(compareSeq('9007199254740992', '9007199254740993')).toBe(-1);
    expect(isSeqAfter('100', '99')).toBe(true);
  });

  it('returns the maximum sequence and ignores empty values', () => {
    expect(maxSeq(null, undefined, '')).toBeNull();
    expect(maxSeq('9', '10', '2')).toBe('10');
    expect(maxSeq(null, '42')).toBe('42');
  });
});
