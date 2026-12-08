import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { MessageSearchMode, MessageSearchScope } from './contracts.ts';
import { NETWORK_LIMITS } from './limits.ts';

const CURSOR_VERSION = 1;

export interface MessageSearchSnapshotCursor {
  readonly snapshotAt: string;
  readonly headSeq: string;
  readonly beforeSeq: string | null;
  readonly beforeCreatedAt: string | null;
  readonly beforeMessageId: string | null;
}

interface CursorPayload extends MessageSearchSnapshotCursor {
  readonly v: typeof CURSOR_VERSION;
  readonly q: string;
  readonly mode: MessageSearchMode;
  readonly scope: MessageSearchScope;
  readonly roomId: string;
}

export interface CursorBinding {
  readonly query: string;
  readonly mode: MessageSearchMode;
  readonly scope: MessageSearchScope;
  readonly roomId: string;
}

export function queryFingerprint(query: string): string {
  return createHash('sha256').update(query, 'utf8').digest('hex');
}

function invalidCursor(): AppError {
  return new AppError('INVALID_ARGUMENT', 'cursor is invalid');
}

function isDigits(value: unknown): value is string {
  return typeof value === 'string' && /^\d+$/.test(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

export function encodeSearchCursor(
  binding: CursorBinding,
  snapshot: MessageSearchSnapshotCursor,
): string {
  const payload: CursorPayload = {
    v: CURSOR_VERSION,
    q: queryFingerprint(binding.query),
    mode: binding.mode,
    scope: binding.scope,
    roomId: binding.roomId,
    ...snapshot,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeSearchCursor(
  input: string,
  binding: CursorBinding,
): MessageSearchSnapshotCursor {
  if (input.length === 0 || input.length > NETWORK_LIMITS.messageSearchCursorMax) {
    throw invalidCursor();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(input, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (parsed === null || typeof parsed !== 'object') throw invalidCursor();
  const payload = parsed as Record<string, unknown>;
  if (
    payload.v !== CURSOR_VERSION ||
    payload.q !== queryFingerprint(binding.query) ||
    payload.mode !== binding.mode ||
    payload.scope !== binding.scope ||
    payload.roomId !== binding.roomId ||
    !isTimestamp(payload.snapshotAt) ||
    !isDigits(payload.headSeq)
  ) {
    throw invalidCursor();
  }

  if (binding.scope === 'room') {
    if (
      !isDigits(payload.beforeSeq) ||
      payload.beforeCreatedAt !== null ||
      payload.beforeMessageId !== null
    ) {
      throw invalidCursor();
    }
    return {
      snapshotAt: payload.snapshotAt,
      headSeq: payload.headSeq,
      beforeSeq: payload.beforeSeq,
      beforeCreatedAt: null,
      beforeMessageId: null,
    };
  }

  if (
    payload.beforeSeq !== null ||
    !isTimestamp(payload.beforeCreatedAt) ||
    !isUuid(payload.beforeMessageId)
  ) {
    throw invalidCursor();
  }
  return {
    snapshotAt: payload.snapshotAt,
    headSeq: payload.headSeq,
    beforeSeq: null,
    beforeCreatedAt: payload.beforeCreatedAt,
    beforeMessageId: payload.beforeMessageId,
  };
}
