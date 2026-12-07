import { describe, expect, it } from 'vitest';
import { computeUnreadBoundary } from './unread';

describe('computeUnreadBoundary', () => {
  it('derives the first unread sequence', () => {
    expect(computeUnreadBoundary('31', 4, '1')).toBe('28');
    expect(computeUnreadBoundary('9007199254740995', 2, '1')).toBe('9007199254740994');
  });

  it('returns null when there is nothing unread', () => {
    expect(computeUnreadBoundary('31', 0, '1')).toBeNull();
  });

  it('clamps to the first readable sequence', () => {
    expect(computeUnreadBoundary('31', 40, '10')).toBe('10');
  });
});
