import type { MessageAttachmentInput, MessageBodyFormat, MessageTargetInput } from '../api/types';
import type { PersonKind } from '@/lib/api/types';
import { bodyHasMention } from './reply-target';

/** Server limits (`packages/network/src/limits.ts`). */
export const MESSAGE_BODY_MAX = 20_000;
export const INVOKE_TARGETS_MAX = 8;

export interface ComposerTarget {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly mention: boolean;
  readonly invoke: boolean;
}

export interface ReplyMention {
  readonly userId: string;
  readonly displayName: string;
}

export interface ReplyTarget {
  readonly id: string;
  readonly senderDisplayName: string;
  readonly body: string;
  /** V1 parity: replying to an Agent prefills `@name` and dispatches work. */
  readonly mention?: ReplyMention | null;
}

export interface SendIdentity {
  readonly key: string;
  readonly requestId: string;
  readonly clientMessageId: string;
}

export interface ComposerDraft {
  readonly body: string;
  readonly bodyFormat: MessageBodyFormat;
  readonly targets: readonly ComposerTarget[];
  readonly replyTo: ReplyTarget | null;
  readonly identity: SendIdentity | null;
}

export interface OutgoingMessage {
  readonly identity: SendIdentity;
  readonly body: string;
  readonly bodyFormat: MessageBodyFormat;
  readonly replyToMessageId: string | null;
  readonly targets: readonly ComposerTarget[];
  readonly attachments: readonly MessageAttachmentInput[];
}

export function emptyComposerDraft(): ComposerDraft {
  return { body: '', bodyFormat: 'markdown', targets: [], replyTo: null, identity: null };
}

/**
 * Drafts are keyed by actor + room and persisted to localStorage so a reload
 * or a room switch keeps work in progress. The V1 requirement is explicit
 * about refresh survival, so the trade-off (message bodies at rest in the
 * browser) is accepted. Attachments are deliberately not persisted: only the
 * body, format, targets, reply and send identity survive.
 *
 * Safety rules:
 * - 7-day TTL, at most 30 rooms per actor; oldest entries are swept on write.
 * - Malformed/foreign/corrupt envelopes are removed and read as "no draft".
 * - Storage failures (private mode, quota) fall back to an in-memory map.
 */
export const COMPOSER_DRAFT_PREFIX = 'webots:web-next:composer-draft:v1:';
export const COMPOSER_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const COMPOSER_DRAFT_MAX_PER_ACTOR = 30;

export type ComposerDraftStorage = Pick<
  Storage,
  'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'
>;

const memoryDrafts = new Map<string, ComposerDraft>();

function defaultStorage(): ComposerDraftStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function composerDraftStorageKey(actorId: string, roomId: string): string {
  return `${COMPOSER_DRAFT_PREFIX}${actorId}:${roomId}`;
}

function actorPrefix(actorId: string): string {
  return `${COMPOSER_DRAFT_PREFIX}${actorId}:`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTarget(value: unknown): value is ComposerTarget {
  if (!isRecord(value)) return false;
  return (
    typeof value.userId === 'string' &&
    value.userId.length > 0 &&
    typeof value.displayName === 'string' &&
    (value.kind === 'human' || value.kind === 'agent') &&
    typeof value.mention === 'boolean' &&
    typeof value.invoke === 'boolean'
  );
}

function isReplyTarget(value: unknown): value is ReplyTarget {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || value.id.length === 0) return false;
  if (typeof value.senderDisplayName !== 'string') return false;
  if (typeof value.body !== 'string') return false;
  const mention = value.mention;
  if (mention === null || mention === undefined) return true;
  return (
    isRecord(mention) &&
    typeof mention.userId === 'string' &&
    mention.userId.length > 0 &&
    typeof mention.displayName === 'string'
  );
}

function isIdentity(value: unknown): value is SendIdentity {
  if (!isRecord(value)) return false;
  return (
    typeof value.key === 'string' &&
    value.key.length > 0 &&
    typeof value.requestId === 'string' &&
    value.requestId.length > 0 &&
    typeof value.clientMessageId === 'string' &&
    value.clientMessageId.length > 0
  );
}

function parseDraft(
  raw: string,
  actorId: string,
  roomId: string,
  now: number,
): ComposerDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.v !== 1 || parsed.actorId !== actorId || parsed.roomId !== roomId) return null;
  if (typeof parsed.updatedAt !== 'number' || now - parsed.updatedAt > COMPOSER_DRAFT_TTL_MS) {
    return null;
  }
  if (typeof parsed.body !== 'string') return null;
  if (parsed.bodyFormat !== 'markdown' && parsed.bodyFormat !== 'text') return null;
  if (!Array.isArray(parsed.targets) || parsed.targets.length > 64) return null;
  if (!parsed.targets.every(isTarget)) return null;
  if (parsed.replyTo !== null && !isReplyTarget(parsed.replyTo)) return null;
  if (parsed.identity !== null && !isIdentity(parsed.identity)) return null;

  return {
    body: parsed.body,
    bodyFormat: parsed.bodyFormat,
    targets: parsed.targets,
    replyTo: parsed.replyTo,
    identity: parsed.identity,
  };
}

function removeQuietly(storage: ComposerDraftStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore.
  }
}

function sweepActorDrafts(actorId: string, storage: ComposerDraftStorage, now: number): void {
  const prefix = actorPrefix(actorId);
  const entries: { key: string; updatedAt: number }[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null || !key.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      if (raw === null) continue;
      try {
        const parsed = JSON.parse(raw) as { updatedAt?: unknown } | null;
        const updatedAt = parsed?.updatedAt;
        if (typeof updatedAt !== 'number' || now - updatedAt > COMPOSER_DRAFT_TTL_MS) {
          removeQuietly(storage, key);
          continue;
        }
        entries.push({ key, updatedAt });
      } catch {
        removeQuietly(storage, key);
      }
    }
    if (entries.length <= COMPOSER_DRAFT_MAX_PER_ACTOR) return;
    entries.sort((left, right) => left.updatedAt - right.updatedAt);
    for (const entry of entries.slice(0, entries.length - COMPOSER_DRAFT_MAX_PER_ACTOR)) {
      removeQuietly(storage, entry.key);
    }
  } catch {
    // Storage can disappear mid-iteration; drafts are best effort.
  }
}

export function readComposerDraft(
  actorId: string,
  roomId: string,
  options: { readonly storage?: ComposerDraftStorage | null; readonly now?: number } = {},
): ComposerDraft | null {
  if (actorId.length === 0 || roomId.length === 0) return null;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  if (storage === null) return memoryDrafts.get(composerDraftStorageKey(actorId, roomId)) ?? null;
  const key = composerDraftStorageKey(actorId, roomId);
  const now = options.now ?? Date.now();
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return memoryDrafts.get(key) ?? null;
  }
  if (raw === null) return null;
  const draft = parseDraft(raw, actorId, roomId, now);
  if (draft === null) {
    removeQuietly(storage, key);
    memoryDrafts.delete(key);
    return null;
  }
  memoryDrafts.set(key, draft);
  return draft;
}

export function writeComposerDraft(
  actorId: string,
  roomId: string,
  draft: ComposerDraft,
  options: { readonly storage?: ComposerDraftStorage | null; readonly now?: number } = {},
): void {
  if (actorId.length === 0 || roomId.length === 0) return;
  const key = composerDraftStorageKey(actorId, roomId);
  if (draft.body.trim().length === 0 && draft.targets.length === 0 && draft.replyTo === null) {
    clearComposerDraft(actorId, roomId, options);
    return;
  }
  memoryDrafts.set(key, draft);
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  if (storage === null) return;
  const now = options.now ?? Date.now();
  try {
    storage.setItem(
      key,
      JSON.stringify({
        v: 1,
        actorId,
        roomId,
        body: draft.body,
        bodyFormat: draft.bodyFormat,
        targets: draft.targets,
        replyTo: draft.replyTo,
        identity: draft.identity,
        updatedAt: now,
      }),
    );
    sweepActorDrafts(actorId, storage, now);
  } catch {
    // Quota/private mode: the in-memory fallback keeps this tab working.
  }
}

export function clearComposerDraft(
  actorId: string,
  roomId: string,
  options: { readonly storage?: ComposerDraftStorage | null } = {},
): void {
  const key = composerDraftStorageKey(actorId, roomId);
  memoryDrafts.delete(key);
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  if (storage === null) return;
  removeQuietly(storage, key);
}

/** Test isolation / identity boundary cleanup. */
export function resetComposerDrafts(storage: ComposerDraftStorage | null = defaultStorage()): void {
  memoryDrafts.clear();
  if (storage === null) return;
  try {
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key !== null && key.startsWith(COMPOSER_DRAFT_PREFIX)) storage.removeItem(key);
    }
  } catch {
    // Ignore.
  }
}

/** Logout / account switch: drop only this actor's drafts. */
export function clearActorComposerDrafts(
  actorId: string,
  storage: ComposerDraftStorage | null = defaultStorage(),
): void {
  if (actorId.length === 0) return;
  const prefix = actorPrefix(actorId);
  for (const key of [...memoryDrafts.keys()]) {
    if (key.startsWith(prefix)) memoryDrafts.delete(key);
  }
  if (storage === null) return;
  try {
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key !== null && key.startsWith(prefix)) storage.removeItem(key);
    }
  } catch {
    // Ignore.
  }
}

function compareTargets(left: ComposerTarget, right: ComposerTarget): number {
  if (left.userId === right.userId) return 0;
  return left.userId < right.userId ? -1 : 1;
}

function effectiveTargets(targets: readonly ComposerTarget[]): readonly ComposerTarget[] {
  return targets
    .filter((target) => target.mention || target.invoke)
    .slice()
    .sort(compareTargets);
}

/**
 * V1 `pruneSelections`: a target that exists because of an `@name` token stops
 * being sent once the body no longer contains that token. This is what makes
 * deleting the auto-inserted reply mention revoke the dispatch. Invoke-only
 * targets (the explicit "请求处理" picker) never came from body text and stay.
 */
export function pruneBodyTargets(
  targets: readonly ComposerTarget[],
  body: string,
): ComposerTarget[] {
  return targets.filter((target) => !target.mention || bodyHasMention(body, target.displayName));
}

/**
 * Canonical payload used to decide whether a retry is the *same* send. The
 * server hashes body/bodyFormat/reply/targets; keep this key aligned so a
 * content edit gets a fresh id while a network retry keeps the original one.
 */
export function canonicalSendKey(input: {
  readonly body: string;
  readonly bodyFormat: MessageBodyFormat;
  readonly replyToMessageId: string | null;
  readonly targets: readonly ComposerTarget[];
  readonly attachments?: readonly MessageAttachmentInput[];
}): string {
  return JSON.stringify({
    body: input.body,
    bodyFormat: input.bodyFormat,
    replyToMessageId: input.replyToMessageId,
    targets: effectiveTargets(input.targets).map((target) => ({
      userId: target.userId,
      mention: target.mention,
      invoke: target.invoke,
    })),
    attachments: (input.attachments ?? []).map((attachment) => ({
      fileId: attachment.fileId,
      versionId: attachment.versionId,
    })),
  });
}

export function ensureSendIdentity(
  previous: SendIdentity | null,
  key: string,
  createId: () => string = () => crypto.randomUUID(),
): SendIdentity {
  if (previous !== null && previous.key === key) return previous;
  return { key, requestId: createId(), clientMessageId: createId() };
}

export function toMessageTargets(targets: readonly ComposerTarget[]): MessageTargetInput[] {
  return effectiveTargets(targets)
    .filter((target) => target.kind === 'agent' || target.mention)
    .map((target) => ({
      userId: target.userId,
      ...(target.mention ? { mention: true } : {}),
      ...(target.invoke ? { invoke: true } : {}),
    }));
}

export function countInvokeTargets(targets: readonly ComposerTarget[]): number {
  return targets.filter((target) => target.invoke).length;
}

/**
 * V1 parity: a direct chat with an Agent always dispatches work to that Agent,
 * even when the body has no `@`. Explicit targets win; the implicit target is
 * only merged in when it is missing.
 */
export function mergeAutoInvokeTarget(
  targets: readonly ComposerTarget[],
  agent: {
    readonly userId: string;
    readonly displayName: string;
    readonly kind: PersonKind;
  } | null,
): ComposerTarget[] {
  if (agent === null || agent.kind !== 'agent') return targets.slice();
  const existing = targets.find((target) => target.userId === agent.userId);
  if (existing === undefined) {
    return [
      ...targets,
      {
        userId: agent.userId,
        displayName: agent.displayName,
        kind: agent.kind,
        mention: false,
        invoke: true,
      },
    ];
  }
  if (existing.invoke) return targets.slice();
  return targets.map((target) =>
    target.userId === agent.userId ? { ...target, invoke: true } : target,
  );
}

/** Kept as a submit-time guard for restored/legacy drafts. */
export function validateInvokeTargets(targets: readonly ComposerTarget[]): string | null {
  const invalidAgent = targets.find((target) => target.invoke && target.kind !== 'agent');
  if (invalidAgent !== undefined) {
    return `只有 Agent 可以被派活，请移除 ${invalidAgent.displayName}。`;
  }
  if (countInvokeTargets(targets) > INVOKE_TARGETS_MAX) {
    return `一次最多派活给 ${String(INVOKE_TARGETS_MAX)} 个 Agent，请先移除一个目标。`;
  }
  return null;
}

/**
 * Idempotently add an Agent as both mention and invoke. Used when replying to
 * an Agent: the reply prefills `@name` and dispatches work without toggling an
 * existing picker selection off.
 */
export function mergeReplyAgentTarget(
  targets: readonly ComposerTarget[],
  agent: { readonly userId: string; readonly displayName: string; readonly kind: PersonKind },
): ComposerTarget[] {
  if (agent.kind !== 'agent') return targets.slice();
  const existing = targets.find((target) => target.userId === agent.userId);
  if (existing === undefined) {
    return [
      ...targets,
      {
        userId: agent.userId,
        displayName: agent.displayName,
        kind: agent.kind,
        mention: true,
        invoke: true,
      },
    ];
  }
  if (existing.mention && existing.invoke) return targets.slice();
  return targets.map((target) =>
    target.userId === agent.userId ? { ...target, mention: true, invoke: true } : target,
  );
}

export function setTargetMode(
  targets: readonly ComposerTarget[],
  member: { userId: string; displayName: string; kind: PersonKind },
  mode: 'mention' | 'invoke',
): ComposerTarget[] {
  if (mode === 'invoke' && member.kind !== 'agent') return [...targets];

  // V1 parity: `@`-ing an Agent in the picker dispatches work to it. Humans
  // stay mention-only; typing `@` into the body still does nothing.
  const mentionGrantsInvoke = mode === 'mention' && member.kind === 'agent';
  const existing = targets.find((target) => target.userId === member.userId);
  if (existing === undefined) {
    return [
      ...targets,
      {
        userId: member.userId,
        displayName: member.displayName,
        kind: member.kind,
        mention: mode === 'mention',
        invoke: mode === 'invoke' || mentionGrantsInvoke,
      },
    ];
  }

  const next: ComposerTarget = {
    ...existing,
    mention: mode === 'mention' ? !existing.mention : existing.mention,
    invoke: mode === 'invoke' ? !existing.invoke : existing.invoke || mentionGrantsInvoke,
  };
  if (!next.mention && !next.invoke) {
    return targets.filter((target) => target.userId !== member.userId);
  }
  return targets.map((target) => (target.userId === member.userId ? next : target));
}
