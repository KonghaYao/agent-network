import { AppError } from '@webots/contracts';
import { NETWORK_LIMITS } from './limits.ts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SEQ = 9_223_372_036_854_775_807n;

export function parseUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a UUID`);
  }
  return value.toLowerCase();
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function parseSeq(value: unknown, field: string, min = 0n): bigint {
  const raw =
    typeof value === 'bigint'
      ? value
      : typeof value === 'number' && Number.isSafeInteger(value)
        ? BigInt(value)
        : typeof value === 'string' && /^\d+$/.test(value)
          ? BigInt(value)
          : null;
  if (raw === null || raw < min || raw > MAX_SEQ) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a non-negative sequence`);
  }
  return raw;
}

export function seqString(value: unknown): string {
  return typeof value === 'bigint' ? value.toString() : String(value);
}

export function dateString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

export function requiredDateString(value: unknown): string {
  const result = dateString(value);
  if (result === null) throw new Error('expected a timestamp');
  return result;
}

export function normalizePageLimit(
  value: unknown,
  fallback: number,
  max: number,
  field = 'limit',
): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be between 1 and ${max}`);
  }
  return value;
}

export function normalizeLeaseSeconds(value: unknown): number {
  if (value === undefined || value === null) return NETWORK_LIMITS.leaseSecondsDefault;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < NETWORK_LIMITS.leaseSecondsMin ||
    value > NETWORK_LIMITS.leaseSecondsMax
  ) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `leaseSeconds must be between ${NETWORK_LIMITS.leaseSecondsMin} and ${NETWORK_LIMITS.leaseSecondsMax}`,
    );
  }
  return value;
}

export function normalizePairingTtlSeconds(value: unknown): number {
  if (value === undefined || value === null) {
    return NETWORK_LIMITS.pairingCodeTtlSecondsDefault;
  }
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > NETWORK_LIMITS.pairingCodeTtlSecondsMax
  ) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `ttlSeconds must be between 1 and ${NETWORK_LIMITS.pairingCodeTtlSecondsMax}`,
    );
  }
  return value;
}

export function normalizeWaitMs(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > NETWORK_LIMITS.streamWaitMsMax
  ) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `waitMs must be between 0 and ${NETWORK_LIMITS.streamWaitMsMax}`,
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

export function roomNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Room not found');
}

export function deliveryNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Delivery not found');
}

export function resetRequired(reason: string): AppError {
  return new AppError('RESET_REQUIRED', 'Sync cursor is no longer valid; start a fresh snapshot', {
    details: [{ field: 'cursor', reason }],
  });
}
