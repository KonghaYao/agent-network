import { AppError } from '@webots/contracts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;
const RUNTIME_KIND_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

export function parseUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a UUID`);
  }
  return value.toLowerCase();
}

export function parseRequestId(value: unknown): string {
  if (typeof value !== 'string' || !REQUEST_ID_PATTERN.test(value)) {
    throw new AppError(
      'INVALID_ARGUMENT',
      'requestId must be 8-64 characters of letters, digits, dot, underscore or dash',
    );
  }
  return value;
}

export function normalizeName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'name is required');
  }
  const name = value.trim();
  if (name.length === 0 || name.length > 200) {
    throw new AppError('INVALID_ARGUMENT', 'name must be between 1 and 200 characters');
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new AppError('INVALID_ARGUMENT', 'name must not contain control characters');
  }
  return name;
}

export function normalizeDescription(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'description must be a string or null');
  }
  const description = value.trim();
  if (description.length === 0) return null;
  if (description.length > 2000) {
    throw new AppError('INVALID_ARGUMENT', 'description must be at most 2000 characters');
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(description)) {
    throw new AppError('INVALID_ARGUMENT', 'description contains control characters');
  }
  return description;
}

export function normalizeAvatarUrl(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'avatarUrl must be a string or null');
  }
  const avatarUrl = value.trim();
  if (avatarUrl.length === 0) return null;
  if (avatarUrl.length > 2000) {
    throw new AppError('INVALID_ARGUMENT', 'avatarUrl must be at most 2000 characters');
  }
  let parsed: URL;
  try {
    parsed = new URL(avatarUrl);
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'avatarUrl must be an absolute URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('INVALID_ARGUMENT', 'avatarUrl must use http or https');
  }
  return avatarUrl;
}

export function normalizeRuntimeKind(value: unknown): string {
  if (typeof value !== 'string' || !RUNTIME_KIND_PATTERN.test(value)) {
    throw new AppError(
      'INVALID_ARGUMENT',
      'runtimeKind must be 1-64 letters, digits, dot, underscore, colon or dash',
    );
  }
  return value;
}

export function normalizeRuntimeRef(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'runtimeRef must be a string or null');
  }
  const runtimeRef = value.trim();
  if (runtimeRef.length === 0) return null;
  if (runtimeRef.length > 200) {
    throw new AppError('INVALID_ARGUMENT', 'runtimeRef must be at most 200 characters');
  }
  if (/[\u0000-\u001f\u007f]/.test(runtimeRef)) {
    throw new AppError('INVALID_ARGUMENT', 'runtimeRef must not contain control characters');
  }
  return runtimeRef;
}

export function normalizeReason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'reason must be a string or null');
  }
  const reason = value.trim();
  if (reason.length === 0) return null;
  if (reason.length > 500) {
    throw new AppError('INVALID_ARGUMENT', 'reason must be at most 500 characters');
  }
  if (/[\u0000-\u001f\u007f]/.test(reason)) {
    throw new AppError('INVALID_ARGUMENT', 'reason must not contain control characters');
  }
  return reason;
}

export function hasField(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function dateString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

export function optionalDateString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return dateString(value);
}

export function agentNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Agent not found');
}
