import { AppError } from '@webots/contracts';

/**
 * PostgreSQL SQLSTATE classes that mean "the database is not usable right now"
 * rather than "this statement is wrong". Class 08 is connection_exception;
 * 57P0x is shutdown/crash/cannot-connect; 53300 is too_many_connections.
 */
const POSTGRES_UNAVAILABLE_SQLSTATE = /^(08|57P0[123]|53300)/;

/** postgres.js connection errors carry these stable codes. */
const POSTGRES_CONNECTION_CODES = new Set([
  'CONNECTION_DESTROYED',
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
]);

/** Socket-level failures from the driver or the runtime fetch. */
const SOCKET_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EAI_FAIL',
  'EAI_NONAME',
]);

const AVAILABILITY_ERROR_NAMES = new Set([
  'DNSException',
  'ConnectionRefused',
  'ConnectionClosed',
  'ConnectionTimeout',
]);

export interface ClassifiedHttpError {
  /** Stable public error, or null when the error is an unexpected 500. */
  readonly appError: AppError | null;
  readonly status: number;
  /** Safe log label; never contains SQL, credentials or message bodies. */
  readonly errorCode: string | null;
  readonly errorName: string;
}

/**
 * Maps infrastructure availability failures (primarily a stopped/unreachable
 * PostgreSQL) to the public 503 `UNAVAILABLE` contract. Application errors keep
 * their own code and all other unexpected errors remain 500 so bugs are not
 * disguised as transient dependency outages.
 */
export function classifyHttpError(error: unknown): ClassifiedHttpError {
  if (error instanceof AppError) {
    return {
      appError: error,
      status: error.httpStatus,
      errorCode: error.code,
      errorName: error.name,
    };
  }

  const errorName = error instanceof Error ? error.name : 'UnknownError';
  if (isDatabaseUnavailable(error)) {
    return {
      appError: new AppError('UNAVAILABLE', 'Service temporarily unavailable', {
        cause: error,
      }),
      status: 503,
      errorCode: 'UNAVAILABLE',
      errorName,
    };
  }

  return { appError: null, status: 500, errorCode: null, errorName };
}

export function isDatabaseUnavailable(error: unknown, depth = 0): boolean {
  if (depth > 3 || typeof error !== 'object' || error === null) return false;
  const record = error as Record<string, unknown>;
  const name = typeof record.name === 'string' ? record.name : null;
  if (name !== null && AVAILABILITY_ERROR_NAMES.has(name)) return true;
  const code = typeof record.code === 'string' ? record.code : null;

  if (code !== null) {
    if (POSTGRES_CONNECTION_CODES.has(code) || SOCKET_CODES.has(code)) return true;
    if (POSTGRES_UNAVAILABLE_SQLSTATE.test(code)) return true;
  }

  // postgres.js and Bun may expose the useful code only on the cause.
  return isDatabaseUnavailable(record.cause, depth + 1);
}
