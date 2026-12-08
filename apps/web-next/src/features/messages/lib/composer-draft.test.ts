import { describe, expect, it } from 'vitest';
import {
  canonicalSendKey,
  ensureSendIdentity,
  mergeAutoInvokeTarget,
  mergeReplyAgentTarget,
  setTargetMode,
  validateInvokeTargets,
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
