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
 * Drafts live in memory for the lifetime of the tab. They are keyed by room so
 * switching conversations keeps work in progress; a successful send (or
 * emptying the draft) removes the entry. Nothing is written to storage:
 * attachments/targets can become invalid and message bodies are sensitive.
 */
const drafts = new Map<string, ComposerDraft>();

export function readComposerDraft(roomId: string): ComposerDraft | null {
  return drafts.get(roomId) ?? null;
}

export function writeComposerDraft(roomId: string, draft: ComposerDraft): void {
  if (draft.body.trim().length === 0 && draft.targets.length === 0 && draft.replyTo === null) {
    drafts.delete(roomId);
    return;
  }
  drafts.set(roomId, draft);
}

export function clearComposerDraft(roomId: string): void {
  drafts.delete(roomId);
}

/** Test isolation only; production drafts expire with the tab. */
export function resetComposerDrafts(): void {
  drafts.clear();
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
