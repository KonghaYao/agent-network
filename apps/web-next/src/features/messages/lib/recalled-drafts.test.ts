import { describe, expect, it } from 'vitest';
import {
  clearActorRecalledDrafts,
  readRecalledDraft,
  RECALLED_DRAFT_BODY_MAX_BYTES,
  RECALLED_DRAFT_TTL_MS,
  recalledDraftKey,
  rememberRecalledDraft,
  resetRecalledDrafts,
  type RecalledDraftStorage,
} from './recalled-drafts';

class MemoryStorage implements RecalledDraftStorage {
  readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const NOW = Date.parse('2026-11-04T12:00:00.000Z');

describe('recalled draft cache', () => {
  it('stores a sent body per actor and message and reads it back', () => {
    const storage = new MemoryStorage();
    rememberRecalledDraft('user_me', 'msg_1', '原始正文', { storage, now: NOW });
    expect(readRecalledDraft('user_me', 'msg_1', { storage, now: NOW })).toBe('原始正文');
    expect(readRecalledDraft('user_other', 'msg_1', { storage, now: NOW })).toBeNull();
    expect(readRecalledDraft('user_me', 'msg_2', { storage, now: NOW })).toBeNull();
  });

  it('expires after the TTL and drops corrupt JSON', () => {
    const storage = new MemoryStorage();
    rememberRecalledDraft('user_me', 'msg_1', '旧正文', { storage, now: NOW });
    expect(
      readRecalledDraft('user_me', 'msg_1', {
        storage,
        now: NOW + RECALLED_DRAFT_TTL_MS + 1,
      }),
    ).toBeNull();
    expect(storage.getItem(recalledDraftKey('user_me', 'msg_1'))).toBeNull();

    storage.setItem(recalledDraftKey('user_me', 'msg_2'), '{not json');
    expect(readRecalledDraft('user_me', 'msg_2', { storage, now: NOW })).toBeNull();
    expect(storage.getItem(recalledDraftKey('user_me', 'msg_2'))).toBeNull();
  });

  it('ignores empty and oversized bodies without affecting other entries', () => {
    const storage = new MemoryStorage();
    rememberRecalledDraft('user_me', 'msg_empty', '   ', { storage, now: NOW });
    rememberRecalledDraft('user_me', 'msg_huge', 'x'.repeat(RECALLED_DRAFT_BODY_MAX_BYTES + 1), {
      storage,
      now: NOW,
    });
    expect(readRecalledDraft('user_me', 'msg_empty', { storage, now: NOW })).toBeNull();
    expect(readRecalledDraft('user_me', 'msg_huge', { storage, now: NOW })).toBeNull();
    expect(storage.length).toBe(0);
  });

  it('clears one actor without touching another and resets the namespace', () => {
    const storage = new MemoryStorage();
    rememberRecalledDraft('user_me', 'msg_1', '甲', { storage, now: NOW });
    rememberRecalledDraft('user_other', 'msg_1', '乙', { storage, now: NOW });
    clearActorRecalledDrafts('user_me', storage);
    expect(readRecalledDraft('user_me', 'msg_1', { storage, now: NOW })).toBeNull();
    expect(readRecalledDraft('user_other', 'msg_1', { storage, now: NOW })).toBe('乙');

    resetRecalledDrafts(storage);
    expect(storage.length).toBe(0);
  });
});
