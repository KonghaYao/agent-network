import { describe, expect, it } from 'vitest';
import { buildLoginUrl, safeReturnTo } from '@/features/auth/lib/login';

describe('safeReturnTo', () => {
  it('accepts same-origin paths', () => {
    expect(safeReturnTo('/projects?tab=tasks')).toBe('/projects?tab=tasks');
  });

  it('rejects protocol-relative and auth paths', () => {
    expect(safeReturnTo('//evil.example')).toBe('/projects');
    expect(safeReturnTo('https://evil.example')).toBe('/projects');
    expect(safeReturnTo('/auth/callback')).toBe('/projects');
  });
});

describe('buildLoginUrl', () => {
  it('encodes the return path for the BFF login route', () => {
    expect(buildLoginUrl('/messages/room 1')).toBe('/auth/login?return_to=%2Fmessages%2Froom%201');
  });
});
