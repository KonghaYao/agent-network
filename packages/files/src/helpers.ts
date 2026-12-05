import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTOR_PREFIX = 'wb_';

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function parseUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a UUID`);
  }
  return value;
}

export function optionalUuid(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return parseUuid(value, field);
}

/** ACD maps a trusted JWT subject to `wb_<sub>`; only that namespace is ours. */
export function userIdFromAcdActor(actor: string): string | null {
  if (!actor.startsWith(ACTOR_PREFIX)) return null;
  const userId = actor.slice(ACTOR_PREFIX.length);
  return UUID_PATTERN.test(userId) ? userId : null;
}

export function acdActorForUser(userId: string): string {
  return `${ACTOR_PREFIX}${userId}`;
}

export function dateString(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

export function requiredDateString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export function pageLimit(
  value: number | undefined,
  fallback: number,
  max: number,
): number {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new AppError('INVALID_ARGUMENT', `limit must be between 1 and ${max}`);
  }
  return value;
}

export async function loadUserNames(
  tx: DbExecutor,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Map();
  const rows = (await tx`
    select id, display_name from users where id = any(${unique}::uuid[])
  `) as unknown as { id: string; display_name: string }[];
  return new Map(rows.map((row) => [row.id, row.display_name]));
}

/** Deterministic opaque cursor; ACD cursors are never exposed to clients. */
export type FileCursor =
  | {
      readonly t: 'list';
      readonly s: string;
      readonly p: string;
      readonly c: string;
    }
  | { readonly t: 'search'; readonly s: string; readonly c: string }
  | {
      readonly t: 'history';
      readonly s: string;
      readonly f: string;
      readonly c: string;
    };

export function encodeFileCursor(cursor: FileCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeFileCursor(raw: string): FileCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not valid');
  }
  if (typeof parsed !== 'object' || parsed === null || !('t' in parsed)) {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not valid');
  }
  const value = parsed as Record<string, unknown>;
  if (
    (value.t !== 'list' && value.t !== 'search' && value.t !== 'history') ||
    typeof value.s !== 'string' ||
    typeof value.c !== 'string' ||
    value.c.length === 0 ||
    value.c.length > 4096
  ) {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not valid');
  }
  if (value.t === 'list') {
    if (typeof value.p !== 'string' || value.p.length > 1800) {
      throw new AppError('INVALID_ARGUMENT', 'cursor is not valid');
    }
    return { t: 'list', s: value.s, p: value.p, c: value.c };
  }
  if (value.t === 'history') {
    if (typeof value.f !== 'string' || value.f.length === 0 || value.f.length > 200) {
      throw new AppError('INVALID_ARGUMENT', 'cursor is not valid');
    }
    return { t: 'history', s: value.s, f: value.f, c: value.c };
  }
  return { t: 'search', s: value.s, c: value.c };
}
