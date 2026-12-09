/**
 * Local copies of messages this actor sent, so a recalled message can be put
 * back into the composer. The server clears the body on recall; the only
 * honest source is a copy kept on this device before the recall.
 *
 * Scope: localStorage, actor + message keyed, 16KB per message, at most 30
 * messages and 128KB per actor, 7-day TTL. Storage failures degrade silently:
 * the re-edit action simply does not appear.
 */

const PREFIX = 'webots:web-next:recalled-draft:v1:';

export const RECALLED_DRAFT_BODY_MAX_BYTES = 16 * 1024;
export const RECALLED_DRAFT_MAX_ITEMS = 30;
export const RECALLED_DRAFT_TOTAL_MAX_BYTES = 128 * 1024;
export const RECALLED_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type RecalledDraftStorage = Pick<
  Storage,
  'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'
>;

interface RecalledDraftRecord {
  readonly messageId: string;
  readonly body: string;
  readonly savedAt: number;
}

interface Envelope {
  readonly v: 1;
  readonly actorId: string;
  readonly items: readonly RecalledDraftRecord[];
}

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

function defaultStorage(): RecalledDraftStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function recalledDraftKey(actorId: string, messageId: string): string {
  return `${PREFIX}${actorId}:${messageId}`;
}

function actorPrefix(actorId: string): string {
  return `${PREFIX}${actorId}:`;
}

function readEnvelope(actorId: string, storage: RecalledDraftStorage): Envelope | null {
  const key = actorPrefix(actorId);
  const items: RecalledDraftRecord[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const storageKey = storage.key(index);
    if (storageKey === null || !storageKey.startsWith(key)) continue;
    try {
      const raw = storage.getItem(storageKey);
      if (raw === null) continue;
      const parsed = JSON.parse(raw) as Partial<RecalledDraftRecord> | null;
      if (
        parsed === null ||
        typeof parsed.messageId !== 'string' ||
        typeof parsed.body !== 'string' ||
        parsed.body.trim().length === 0 ||
        typeof parsed.savedAt !== 'number'
      ) {
        storage.removeItem(storageKey);
        continue;
      }
      items.push({
        messageId: parsed.messageId,
        body: parsed.body,
        savedAt: parsed.savedAt,
      });
    } catch {
      storage.removeItem(storageKey);
    }
  }
  if (items.length === 0) return null;
  return { v: 1, actorId, items };
}

function writeRecord(
  actorId: string,
  record: RecalledDraftRecord,
  storage: RecalledDraftStorage,
): void {
  const key = recalledDraftKey(actorId, record.messageId);
  try {
    storage.setItem(key, JSON.stringify(record));
  } catch {
    // Quota or private mode: re-edit is best effort.
  }
}

function enforceLimits(actorId: string, storage: RecalledDraftStorage, now: number): void {
  const envelope = readEnvelope(actorId, storage);
  if (envelope === null) return;

  const sorted = [...envelope.items].sort((left, right) => right.savedAt - left.savedAt);
  let total = 0;
  let kept = 0;
  for (const item of sorted) {
    const bytes = byteLength(item.body);
    const expired = now - item.savedAt > RECALLED_DRAFT_TTL_MS;
    const overCount = kept >= RECALLED_DRAFT_MAX_ITEMS;
    const overBytes = total + bytes > RECALLED_DRAFT_TOTAL_MAX_BYTES;
    if (expired || overCount || overBytes) {
      try {
        storage.removeItem(recalledDraftKey(actorId, item.messageId));
      } catch {
        // Ignore; readEnvelope filters malformed values next time.
      }
      continue;
    }
    total += bytes;
    kept += 1;
  }
}

/** Cache a successful send. Empty or oversized bodies are ignored. */
export function rememberRecalledDraft(
  actorId: string | null,
  messageId: string | null,
  body: string,
  options: { readonly now?: number; readonly storage?: RecalledDraftStorage | null } = {},
): void {
  if (actorId === null || actorId.length === 0) return;
  if (messageId === null || messageId.length === 0) return;
  if (body.trim().length === 0) return;
  if (byteLength(body) > RECALLED_DRAFT_BODY_MAX_BYTES) return;

  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  if (storage === null) return;
  const now = options.now ?? Date.now();
  writeRecord(actorId, { messageId, body, savedAt: now }, storage);
  enforceLimits(actorId, storage, now);
}

export function readRecalledDraft(
  actorId: string | null,
  messageId: string,
  options: { readonly now?: number; readonly storage?: RecalledDraftStorage | null } = {},
): string | null {
  if (actorId === null || actorId.length === 0) return null;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  if (storage === null) return null;
  const now = options.now ?? Date.now();
  try {
    const raw = storage.getItem(recalledDraftKey(actorId, messageId));
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<RecalledDraftRecord> | null;
    if (
      parsed === null ||
      typeof parsed.messageId !== 'string' ||
      typeof parsed.body !== 'string' ||
      typeof parsed.savedAt !== 'number' ||
      now - parsed.savedAt > RECALLED_DRAFT_TTL_MS ||
      parsed.body.trim().length === 0
    ) {
      storage.removeItem(recalledDraftKey(actorId, messageId));
      return null;
    }
    return parsed.body;
  } catch {
    try {
      storage.removeItem(recalledDraftKey(actorId, messageId));
    } catch {
      // Ignore.
    }
    return null;
  }
}

export function clearActorRecalledDrafts(
  actorId: string | null,
  storage: RecalledDraftStorage | null = defaultStorage(),
): void {
  if (actorId === null || actorId.length === 0 || storage === null) return;
  const prefix = actorPrefix(actorId);
  try {
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key !== null && key.startsWith(prefix)) storage.removeItem(key);
    }
  } catch {
    // Ignore storage failures.
  }
}

export function resetRecalledDrafts(storage: RecalledDraftStorage | null = defaultStorage()): void {
  if (storage === null) return;
  try {
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key !== null && key.startsWith(PREFIX)) storage.removeItem(key);
    }
  } catch {
    // Ignore.
  }
}
