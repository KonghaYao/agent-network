import { describe, expect, it } from 'vitest';
import { cn } from '@/lib/utils/cn';
import { getInitials } from '@/lib/utils/initials';

describe('cn', () => {
  it('merges conflicting Tailwind utilities', () => {
    expect(cn('px-2 text-sm', 'px-4', undefined)).toBe('text-sm px-4');
  });
});

describe('getInitials', () => {
  it('uses the first letters of Latin words', () => {
    expect(getInitials('Grok Build')).toBe('GB');
  });

  it('keeps two CJK characters', () => {
    expect(getInitials('林可')).toBe('林可');
  });

  it('falls back for empty names', () => {
    expect(getInitials('   ')).toBe('?');
  });
});
