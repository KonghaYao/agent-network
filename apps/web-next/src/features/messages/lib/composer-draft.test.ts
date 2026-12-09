import { describe, expect, it } from 'vitest';
import {
  canonicalSendKey,
  clearActorComposerDrafts,
  clearComposerDraft,
  COMPOSER_DRAFT_TTL_MS,
  composerDraftStorageKey,
  emptyComposerDraft,
  ensureSendIdentity,
  mergeAutoInvokeTarget,
  mergeReplyAgentTarget,
  pruneBodyTargets,
  readComposerDraft,
  setTargetMode,
  validateInvokeTargets,
  writeComposerDraft,
  type ComposerDraftStorage,
  type ComposerTarget,
} from './composer-draft';

const PERI: ComposerTarget = {
  userId: 'agent_peri',
  displayName: 'Peri',
  kind: 'agent',
  mention: true,
  invoke: false,
};
const ORION: ComposerTarget = {
  userId: 'agent_orion',
  displayName: 'Orion',
  kind: 'agent',
  mention: false,
  invoke: true,
};
const LIN: ComposerTarget = {
  userId: 'user_lin',
  displayName: '林可',
  kind: 'human',
  mention: true,
  invoke: false,
};

describe('composer send identity', () => {
  it('reuses requestId and clientMessageId while the canonical payload is unchanged', () => {
    const key = canonicalSendKey({
      body: '你好',
      bodyFormat: 'markdown',
      replyToMessageId: null,
      targets: [PERI, ORION],
    });
    const first = ensureSendIdentity(null, key, () => 'id-1');
    const retry = ensureSendIdentity(first, key);
    expect(retry).toBe(first);
    expect(retry.requestId).toBe('id-1');
  });

  it('creates a new identity when content or target flags change', () => {
    const first = ensureSendIdentity(null, 'a', () => 'id-a');
    expect(ensureSendIdentity(first, 'b').clientMessageId).not.toBe(first.clientMessageId);
  });

  it('normalizes target order so the same selection keeps the same key', () => {
    const left = canonicalSendKey({
      body: 'hi',
      bodyFormat: 'text',
      replyToMessageId: 'm1',
      targets: [PERI, ORION],
    });
    const right = canonicalSendKey({
      body: 'hi',
      bodyFormat: 'text',
      replyToMessageId: 'm1',
      targets: [ORION, PERI],
    });
    expect(left).toBe(right);
  });

  it('treats mention and invoke as different payloads for the same member', () => {
    const mentionOnly = canonicalSendKey({
      body: 'hi',
      bodyFormat: 'markdown',
      replyToMessageId: null,
      targets: [PERI],
    });
    const invoked = canonicalSendKey({
      body: 'hi',
      bodyFormat: 'markdown',
      replyToMessageId: null,
      targets: [{ ...PERI, invoke: true }],
    });
    expect(mentionOnly).not.toBe(invoked);
  });

  it('rejects humans as invoke targets and caps invoke at eight', () => {
    expect(validateInvokeTargets([{ ...LIN, invoke: true }])).toContain('只有 Agent');
    const many = Array.from({ length: 9 }, (_, index) => ({
      userId: `agent_${String(index)}`,
      displayName: `Agent ${String(index)}`,
      kind: 'agent' as const,
      mention: false,
      invoke: true,
    }));
    expect(validateInvokeTargets(many)).toContain('最多派活');
    expect(validateInvokeTargets(many.slice(0, 8))).toBeNull();
  });
});

describe('composer agent dispatch defaults', () => {
  it('dispatches work when an Agent is @-mentioned but never for humans', () => {
    const agent = setTargetMode([], PERI, 'mention');
    expect(agent).toEqual([{ ...PERI, mention: true, invoke: true }]);

    const human = setTargetMode([], LIN, 'mention');
    expect(human).toEqual([{ ...LIN, mention: true, invoke: false }]);
  });

  it('keeps the invoke flag when an already dispatched Agent is @-mentioned again', () => {
    const existing: ComposerTarget = { ...ORION, mention: true, invoke: true };
    expect(setTargetMode([existing], PERI, 'mention')[1]).toMatchObject({
      userId: 'agent_peri',
      mention: true,
      invoke: true,
    });
    expect(setTargetMode([existing], ORION, 'mention')[0]).toMatchObject({
      userId: 'agent_orion',
      mention: false,
      invoke: true,
    });
  });

  it('prefills a replied Agent as mention+invoke without toggling it off', () => {
    expect(mergeReplyAgentTarget([], { ...PERI, kind: 'agent' })).toEqual([
      { ...PERI, mention: true, invoke: true },
    ]);
    expect(
      mergeReplyAgentTarget([{ ...PERI, mention: true, invoke: true }], {
        ...PERI,
        kind: 'agent',
      }),
    ).toEqual([{ ...PERI, mention: true, invoke: true }]);
    expect(mergeReplyAgentTarget([LIN], { ...LIN, kind: 'human' })).toEqual([LIN]);
  });

  it('merges the direct-chat peer once and preserves explicit flags', () => {
    expect(mergeAutoInvokeTarget([], null)).toEqual([]);
    expect(mergeAutoInvokeTarget([PERI], { ...PERI, kind: 'agent' })).toEqual([
      { ...PERI, invoke: true },
    ]);
    expect(mergeAutoInvokeTarget([ORION], { ...PERI, kind: 'agent' })).toEqual([
      ORION,
      { ...PERI, mention: false, invoke: true },
    ]);
    expect(
      mergeAutoInvokeTarget([{ ...PERI, invoke: true }], { ...PERI, kind: 'agent' }),
    ).toHaveLength(1);
    expect(mergeAutoInvokeTarget([LIN], { ...LIN, kind: 'human' })).toEqual([LIN]);
  });
});

class MemoryDraftStorage implements ComposerDraftStorage {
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

describe('composer draft persistence', () => {
  it('stores drafts by actor and room and restores the reply and targets', () => {
    const storage = new MemoryDraftStorage();
    writeComposerDraft(
      'user_me',
      'room_a',
      {
        body: '还没发',
        bodyFormat: 'text',
        targets: [PERI],
        replyTo: {
          id: 'msg_parent',
          senderDisplayName: '林可',
          body: '父消息',
          mention: { userId: 'agent_peri', displayName: 'Peri' },
        },
        identity: { key: 'k', requestId: 'r', clientMessageId: 'c' },
      },
      { storage, now: NOW },
    );

    expect(readComposerDraft('user_me', 'room_a', { storage, now: NOW })).toMatchObject({
      body: '还没发',
      bodyFormat: 'text',
      targets: [PERI],
      replyTo: { id: 'msg_parent' },
      identity: { clientMessageId: 'c' },
    });
    expect(readComposerDraft('user_other', 'room_a', { storage, now: NOW })).toBeNull();
    expect(readComposerDraft('user_me', 'room_b', { storage, now: NOW })).toBeNull();
  });

  it('expires old drafts and treats corrupt JSON as no draft', () => {
    const storage = new MemoryDraftStorage();
    writeComposerDraft(
      'user_me',
      'room_a',
      { ...emptyComposerDraft(), body: '旧草稿' },
      { storage, now: NOW },
    );
    expect(
      readComposerDraft('user_me', 'room_a', {
        storage,
        now: NOW + COMPOSER_DRAFT_TTL_MS + 1,
      }),
    ).toBeNull();
    expect(storage.getItem(composerDraftStorageKey('user_me', 'room_a'))).toBeNull();

    storage.setItem(composerDraftStorageKey('user_me', 'room_b'), '{bad json');
    expect(readComposerDraft('user_me', 'room_b', { storage, now: NOW })).toBeNull();
    expect(storage.getItem(composerDraftStorageKey('user_me', 'room_b'))).toBeNull();
  });

  it('removes the key when the draft becomes empty or is cleared', () => {
    const storage = new MemoryDraftStorage();
    writeComposerDraft(
      'user_me',
      'room_a',
      { ...emptyComposerDraft(), body: '内容' },
      { storage, now: NOW },
    );
    expect(storage.getItem(composerDraftStorageKey('user_me', 'room_a'))).not.toBeNull();

    writeComposerDraft('user_me', 'room_a', emptyComposerDraft(), { storage, now: NOW });
    expect(storage.getItem(composerDraftStorageKey('user_me', 'room_a'))).toBeNull();

    writeComposerDraft(
      'user_me',
      'room_a',
      { ...emptyComposerDraft(), body: '内容' },
      { storage, now: NOW },
    );
    clearComposerDraft('user_me', 'room_a', { storage });
    expect(storage.getItem(composerDraftStorageKey('user_me', 'room_a'))).toBeNull();
  });

  it('rejects a draft stored under a different actor or room', () => {
    const storage = new MemoryDraftStorage();
    storage.setItem(
      composerDraftStorageKey('user_me', 'room_a'),
      JSON.stringify({
        v: 1,
        actorId: 'user_other',
        roomId: 'room_a',
        body: '偷来的',
        bodyFormat: 'text',
        targets: [],
        replyTo: null,
        identity: null,
        updatedAt: NOW,
      }),
    );
    expect(readComposerDraft('user_me', 'room_a', { storage, now: NOW })).toBeNull();
  });

  it('clears one actor on logout without touching another actor', () => {
    const storage = new MemoryDraftStorage();
    writeComposerDraft(
      'user_me',
      'room_a',
      { ...emptyComposerDraft(), body: '甲的草稿' },
      { storage, now: NOW },
    );
    writeComposerDraft(
      'user_other',
      'room_a',
      { ...emptyComposerDraft(), body: '乙的草稿' },
      { storage, now: NOW },
    );
    clearActorComposerDrafts('user_me', storage);
    expect(readComposerDraft('user_me', 'room_a', { storage, now: NOW })).toBeNull();
    expect(readComposerDraft('user_other', 'room_a', { storage, now: NOW })?.body).toBe('乙的草稿');
  });

  it('prunes @name targets when the body token is gone', () => {
    expect(pruneBodyTargets([PERI], '正文没有提及')).toEqual([]);
    expect(pruneBodyTargets([PERI], '@Peri 请看')).toEqual([PERI]);
  });
});
