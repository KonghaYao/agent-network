import type { MessageAttachmentInput, MessageBodyFormat } from '../api/types';
import type { ComposerTarget, OutgoingMessage, SendIdentity } from './composer-draft';

export type OutboxState = 'pending' | 'sent' | 'failed';

/**
 * One durable send intent. The body/targets/attachments are needed to retry
 * after a reload; `clientMessageId` and `requestId` make every retry the same
 * server operation. Only status/error are mutable.
 */
export interface OutboxEntry {
  readonly id: string;
  readonly roomId: string;
  readonly identity: SendIdentity;
  readonly body: string;
  readonly bodyFormat: MessageBodyFormat;
  readonly replyToMessageId: string | null;
  readonly targets: readonly ComposerTarget[];
  readonly attachments: readonly MessageAttachmentInput[];
  readonly state: OutboxState;
  readonly error: string | null;
  readonly retryable: boolean;
  readonly messageId: string | null;
  readonly roomSeq: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const OUTBOX_STORAGE_PREFIX = 'webots:web-next:message-outbox:';
export const OUTBOX_TTL_MS = 24 * 60 * 60 * 1000;
export const OUTBOX_MAX_ENTRIES = 50;
/** Sent entries stay briefly so a second tab can observe the transition. */
export const OUTBOX_SENT_KEEP_MS = 60 * 1000;

export type OutboxStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): OutboxStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function outboxStorageKey(userId: string): string {
  return `${OUTBOX_STORAGE_PREFIX}${userId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEntry(value: unknown): OutboxEntry | null {
  if (!isRecord(value)) return null;
  const identity = value.identity;
  if (!isRecord(identity)) return null;
  if (typeof identity.key !== 'string' || typeof identity.requestId !== 'string') return null;
  if (typeof identity.clientMessageId !== 'string') return null;
  if (typeof value.roomId !== 'string' || value.roomId.length === 0) return null;
  if (typeof value.body !== 'string') return null;
  if (value.bodyFormat !== 'markdown' && value.bodyFormat !== 'text') return null;
  if (value.replyToMessageId !== null && typeof value.replyToMessageId !== 'string') return null;
  if (!Array.isArray(value.targets) || !Array.isArray(value.attachments)) return null;
  if (value.state !== 'pending' && value.state !== 'sent' && value.state !== 'failed') return null;
  if (value.error !== null && typeof value.error !== 'string') return null;
  if (typeof value.retryable !== 'boolean') return null;
  if (typeof value.createdAt !== 'number' || typeof value.updatedAt !== 'number') return null;

  const targets: ComposerTarget[] = [];
  for (const target of value.targets) {
    if (!isRecord(target)) return null;
    if (
      typeof target.userId !== 'string' ||
      typeof target.displayName !== 'string' ||
      (target.kind !== 'human' && target.kind !== 'agent') ||
      typeof target.mention !== 'boolean' ||
      typeof target.invoke !== 'boolean'
    ) {
      return null;
    }
    targets.push({
      userId: target.userId,
      displayName: target.displayName,
      kind: target.kind,
      mention: target.mention,
      invoke: target.invoke,
    });
  }
  const attachments: MessageAttachmentInput[] = [];
  for (const attachment of value.attachments) {
    if (!isRecord(attachment)) return null;
    if (typeof attachment.fileId !== 'string' || typeof attachment.versionId !== 'string') {
      return null;
    }
    attachments.push({ fileId: attachment.fileId, versionId: attachment.versionId });
  }

  return {
    id: identity.clientMessageId,
    roomId: value.roomId,
    identity: {
      key: identity.key,
      requestId: identity.requestId,
      clientMessageId: identity.clientMessageId,
    },
    body: value.body,
    bodyFormat: value.bodyFormat,
    replyToMessageId: value.replyToMessageId,
    targets,
    attachments,
    state: value.state,
    error: value.error,
    retryable: value.retryable,
    messageId: typeof value.messageId === 'string' ? value.messageId : null,
    roomSeq: typeof value.roomSeq === 'string' ? value.roomSeq : null,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

export function readOutbox(
  userId: string,
  now: number = Date.now(),
  storage: OutboxStorage | null = defaultStorage(),
): OutboxEntry[] {
  if (storage === null) return [];
  let raw: string | null;
  try {
    raw = storage.getItem(outboxStorageKey(userId));
  } catch {
    return [];
  }
  if (raw === null || raw === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries: OutboxEntry[] = [];
  for (const value of parsed) {
    const entry = parseEntry(value);
    if (entry === null) continue;
    if (now - entry.updatedAt > OUTBOX_TTL_MS) continue;
    if (entry.state === 'sent' && now - entry.updatedAt > OUTBOX_SENT_KEEP_MS) continue;
    entries.push(entry);
  }
  entries.sort((left, right) => left.updatedAt - right.updatedAt);
  while (entries.length > OUTBOX_MAX_ENTRIES) entries.shift();
  return entries;
}

export function writeOutbox(
  userId: string,
  entries: readonly OutboxEntry[],
  storage: OutboxStorage | null = defaultStorage(),
): void {
  if (storage === null) return;
  try {
    if (entries.length === 0) {
      storage.removeItem(outboxStorageKey(userId));
      return;
    }
    storage.setItem(outboxStorageKey(userId), JSON.stringify(entries));
  } catch {
    // A full/blocked storage must not make the send path fail. The in-memory
    // composer draft is still the fallback for this tab.
  }
}

export function entryFromOutgoing(
  roomId: string,
  outgoing: OutgoingMessage,
  now: number = Date.now(),
): OutboxEntry {
  return {
    id: outgoing.identity.clientMessageId,
    roomId,
    identity: outgoing.identity,
    body: outgoing.body,
    bodyFormat: outgoing.bodyFormat,
    replyToMessageId: outgoing.replyToMessageId,
    targets: outgoing.targets,
    attachments: outgoing.attachments,
    state: 'pending',
    error: null,
    retryable: true,
    messageId: null,
    roomSeq: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function outgoingFromEntry(entry: OutboxEntry): OutgoingMessage {
  return {
    identity: entry.identity,
    body: entry.body,
    bodyFormat: entry.bodyFormat,
    replyToMessageId: entry.replyToMessageId,
    targets: entry.targets,
    attachments: entry.attachments,
  };
}

export function upsertOutbox(
  userId: string,
  entry: OutboxEntry,
  storage: OutboxStorage | null = defaultStorage(),
): OutboxEntry[] {
  const entries = readOutbox(userId, Date.now(), storage);
  const index = entries.findIndex((item) => item.id === entry.id);
  if (index === -1) entries.push(entry);
  else entries[index] = entry;
  entries.sort((left, right) => left.updatedAt - right.updatedAt);
  while (entries.length > OUTBOX_MAX_ENTRIES) entries.shift();
  writeOutbox(userId, entries, storage);
  return entries;
}

export function patchOutbox(
  userId: string,
  clientMessageId: string,
  patch: Partial<Pick<OutboxEntry, 'state' | 'error' | 'retryable' | 'messageId' | 'roomSeq'>>,
  storage: OutboxStorage | null = defaultStorage(),
  now: number = Date.now(),
): OutboxEntry[] {
  const entries = readOutbox(userId, now, storage);
  const next = entries.map((entry) =>
    entry.id === clientMessageId ? { ...entry, ...patch, updatedAt: now } : entry,
  );
  writeOutbox(userId, next, storage);
  return next;
}

export function removeOutbox(
  userId: string,
  clientMessageId: string,
  storage: OutboxStorage | null = defaultStorage(),
): OutboxEntry[] {
  const entries = readOutbox(userId, Date.now(), storage).filter(
    (entry) => entry.id !== clientMessageId,
  );
  writeOutbox(userId, entries, storage);
  return entries;
}

/** Removes the signed-in user's whole outbox (called on logout). */
export function clearOutbox(
  userId: string,
  storage: OutboxStorage | null = defaultStorage(),
): void {
  if (storage === null) return;
  try {
    storage.removeItem(outboxStorageKey(userId));
  } catch {
    // Logout must not be blocked by a storage failure.
  }
}

/** Entries the room should surface; sent rows are kept only for reconciliation. */
export function visibleOutbox(
  userId: string,
  roomId: string,
  now: number = Date.now(),
  storage: OutboxStorage | null = defaultStorage(),
): OutboxEntry[] {
  return readOutbox(userId, now, storage).filter(
    (entry) => entry.roomId === roomId && entry.state !== 'sent',
  );
}
