import { describe, expect, it } from 'vitest';
import { profileFormSchema } from '@/features/settings/schemas/settings-schema';

describe('profileFormSchema', () => {
  it('trims and accepts a valid display name', () => {
    const result = profileFormSchema.parse({ displayName: '  Grok Build  ' });
    expect(result.displayName).toBe('Grok Build');
  });

  it('rejects names shorter than two characters', () => {
    const result = profileFormSchema.safeParse({ displayName: 'A' });
    expect(result.success).toBe(false);
  });

  it('rejects names longer than 32 characters', () => {
    const result = profileFormSchema.safeParse({ displayName: 'x'.repeat(33) });
    expect(result.success).toBe(false);
  });
});
