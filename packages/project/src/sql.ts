import { AppError } from '@webots/contracts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

export function parseUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a UUID`);
  }
  return value.toLowerCase();
}

export function optionalUuid(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return parseUuid(value, field);
}

export function parseRequestId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !REQUEST_ID_PATTERN.test(value)) {
    throw new AppError(
      'INVALID_ARGUMENT',
      'requestId must be 8-64 characters of letters, digits, dot, underscore or dash',
    );
  }
  return value;
}

export function requiredString(
  value: unknown,
  field: string,
  maxLength: number,
  minLength = 1,
): string {
  if (typeof value !== 'string' || value.length < minLength || value.length > maxLength) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `${field} must be between ${minLength} and ${maxLength} characters`,
    );
  }
  return value;
}

export function optionalString(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a string`);
  }
  if (value.length > maxLength) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be at most ${maxLength} characters`);
  }
  return value;
}

export function trimmedOrNull(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function parseRevision(value: unknown, field = 'revision'): bigint {
  const raw =
    typeof value === 'bigint'
      ? value
      : typeof value === 'number' && Number.isSafeInteger(value)
        ? BigInt(value)
        : typeof value === 'string' && /^\d{1,19}$/.test(value)
          ? BigInt(value)
          : null;
  if (raw === null || raw < 1n) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a positive integer`);
  }
  return raw;
}

export function parseUint(value: unknown, field: string, fallback: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be between 1 and ${max}`);
  }
  return value;
}

export function parseSortKey(value: unknown, field = 'sortKey'): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be 1-20 digits`);
  }
  // Text ordering is used for display; pad so "2" and "10" sort numerically.
  return value.padStart(20, '0');
}

export function dateString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

export function requiredDateString(value: unknown): string {
  const result = dateString(value);
  if (result === null) throw new Error('expected a timestamp');
  return result;
}

export function seqString(value: unknown): string {
  return typeof value === 'bigint' ? value.toString() : String(value);
}

export function projectNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Project not found');
}

export function taskNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Task not found');
}

export function todoNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Todo not found');
}

export function staleRevision(field = 'revision'): AppError {
  return new AppError('STALE_REVISION', 'The record changed; reload before retrying', {
    details: [{ field, reason: 'stale_revision' }],
  });
}

export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; constraint_name?: unknown };
  if (candidate.code !== '23505') return false;
  return constraint === undefined || candidate.constraint_name === constraint;
}

export function isConstraintViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; constraint_name?: unknown };
  return candidate.code === '23514' && candidate.constraint_name === constraint;
}
