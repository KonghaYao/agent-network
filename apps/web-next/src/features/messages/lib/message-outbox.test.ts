import { describe, expect, it } from 'vitest';
import type { OutgoingMessage } from './composer-draft';
import {
  OUTBOX_MAX_ENTRIES,
  OUTBOX_SENT_KEEP_MS,
  OUTBOX_TTL_MS,
  clearOutbox,
  entryFromOutgoing,
  outboxStorageKey,
  outgoingFromEntry,
  patchOutbox,
  readOutbox,
  removeOutbox,
  upsertOutbox,
  visibleOutbox,
  writeOutbox,
  type OutboxEntry,
  type OutboxStorage,
} from './message-outbox';

function memoryStorage(): OutboxStorage & { readonly values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function outgoing(overrides: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    identity: {
      key: 'key-1',
      requestId: 'req-1',
      clientMessageId: 'client-1',
    },
    body: 'hello',
    bodyFormat: 'markdown',
    replyToMessageId: null,
    targets: [
      {
        userId: 'agent-1',
        displayName: 'Worker',
        kind: 'agent',
        mention: true,
        invoke: true,
      },
    ],
    attachments: [{ fileId: 'file-1', versionId: 'version-1' }],
    ...overrides,
  };
}

describe('message outbox', () => {
  it('round-trips an intent with targets and attachments', () => {
    const storage = memoryStorage();
    const entry = entryFromOutgoing('room-1', outgoing(), 1000);
    upsertOutbox('user-1', entry, storage);

    const restored = readOutbox('user-1', 2000, storage);
    expect(restored).toHaveLength(1);
    expect(restored[0]?.state).toBe('pending');
    expect(restored[0]?.targets).toEqual(entry.targets);
    expect(outgoingFromEntry(restored[0]!)).toEqual(outgoing());
  });

  it('scopes entries per user and room', () => {
    const storage = memoryStorage();
    upsertOutbox('user-1', entryFromOutgoing('room-1', outgoing()), storage);
    expect(readOutbox('user-2', Date.now(), storage)).toEqual([]);
    expect(visibleOutbox('user-1', 'room-2', Date.now(), storage)).toEqual([]);
    expect(visibleOutbox('user-1', 'room-1', Date.now(), storage)).toHaveLength(1);
  });

  it('patches state without losing the payload and removes on dismiss', () => {
    const storage = memoryStorage();
    upsertOutbox('user-1', entryFromOutgoing('room-1', outgoing()), storage);
    patchOutbox(
      'user-1',
      'client-1',
      { state: 'failed', error: 'down', retryable: true },
      storage,
      3000,
    );
    const failed = readOutbox('user-1', 3000, storage)[0]!;
    expect(failed.state).toBe('failed');
    expect(failed.error).toBe('down');
    expect(failed.body).toBe('hello');

    expect(removeOutbox('user-1', 'client-1', storage)).toEqual([]);
    expect(storage.values.get(outboxStorageKey('user-1'))).toBeUndefined();
  });

  it('clears only the signing-out user store', () => {
    const storage = memoryStorage();
    upsertOutbox('user-1', entryFromOutgoing('room-1', outgoing()), storage);
    upsertOutbox('user-2', entryFromOutgoing('room-1', outgoing()), storage);
    clearOutbox('user-1', storage);
    expect(readOutbox('user-1', Date.now(), storage)).toEqual([]);
    expect(readOutbox('user-2', Date.now(), storage)).toHaveLength(1);
  });

  it('prunes expired intents, old sent hints, corrupt JSON and unknown users', () => {
    const storage = memoryStorage();
    const now = 10_000_000;
    const old = {
      ...entryFromOutgoing('room-1', outgoing(), now - OUTBOX_TTL_MS - 1),
      id: 'old',
      identity: { key: 'old', requestId: 'old', clientMessageId: 'old' },
    };
    const sent = {
      ...entryFromOutgoing('room-1', outgoing(), now - OUTBOX_SENT_KEEP_MS - 1),
      id: 'sent',
      identity: { key: 'sent', requestId: 'sent', clientMessageId: 'sent' },
      state: 'sent' as const,
    };
    const fresh = entryFromOutgoing('room-1', outgoing(), now);
    writeOutbox('user-1', [old, sent, fresh], storage);
    expect(readOutbox('user-1', now, storage).map((entry) => entry.id)).toEqual(['client-1']);
    expect(visibleOutbox('user-1', 'room-1', now, storage).map((entry) => entry.id)).toEqual([
      'client-1',
    ]);

    storage.setItem(outboxStorageKey('user-1'), '{not json');
    expect(readOutbox('user-1', now, storage)).toEqual([]);
    expect(readOutbox('unknown', now, storage)).toEqual([]);
  });

  it('caps the store at the newest entries', () => {
    const storage = memoryStorage();
    const entries: OutboxEntry[] = [];
    for (let index = 0; index < OUTBOX_MAX_ENTRIES + 5; index += 1) {
      const id = `client-${String(index)}`;
      entries.push({
        ...entryFromOutgoing('room-1', outgoing(), index),
        id,
        identity: { key: id, requestId: `req-${String(index)}`, clientMessageId: id },
      });
    }
    writeOutbox('user-1', entries, storage);
    const restored = readOutbox('user-1', OUTBOX_MAX_ENTRIES + 10, storage);
    expect(restored).toHaveLength(OUTBOX_MAX_ENTRIES);
    expect(restored[0]?.id).toBe('client-5');
  });
});
