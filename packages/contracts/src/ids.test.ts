import { describe, expect, test } from 'bun:test';
import { AppError } from './errors.ts';
import { createId, ID_PREFIXES, isId, parseId, type IdKind } from './ids.ts';

const KINDS = Object.keys(ID_PREFIXES) as IdKind[];

describe('id contract', () => {
  test('creates prefixed ids for every kind', () => {
    for (const kind of KINDS) {
      const id = createId(kind);
      expect(id.startsWith(`${ID_PREFIXES[kind]}_`)).toBe(true);
      expect(id).toMatch(new RegExp(`^${ID_PREFIXES[kind]}_[0-9a-f]{32}$`));
      expect(isId(kind, id)).toBe(true);
    }
  });

  test('round-trips a parsed id', () => {
    const id = createId('room');
    expect(parseId('room', id)).toBe(id);
  });

  test('rejects a wrong prefix', () => {
    const user = createId('user');
    expect(isId('project', user)).toBe(false);
    expect(() => parseId('project', user)).toThrow(AppError);

    try {
      parseId('project', user);
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('INVALID_ARGUMENT');
      expect((error as AppError).message).not.toContain(user);
    }
  });

  test('rejects malformed bodies', () => {
    expect(isId('user', 'usr_')).toBe(false);
    expect(isId('user', 'usr_ABCDEF')).toBe(false);
    expect(isId('user', 'usr_1234567890abcdef1234567890abcdeZ')).toBe(false);
    expect(isId('user', 42)).toBe(false);
    expect(() => parseId('user', 'not-an-id')).toThrow('Invalid user id');
  });
});
