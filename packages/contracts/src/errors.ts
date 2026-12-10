/**
 * Stable error codes shared by HTTP, MCP, and the web client.
 * Adding a code is a contract change; never rename or reuse one.
 */
export const ERROR_CODES = [
  'INVALID_ARGUMENT',
  'UNAUTHORIZED',
  'NOT_FOUND',
  'FORBIDDEN',
  'CONFLICT',
  'LIMIT',
  'UNAVAILABLE',
  'NOT_IMPLEMENTED',
  'TARGET_INVALID',
  'MEMBERSHIP_GENERATION_STALE',
  'CLAIM_CONFLICT',
  'STALE_ATTEMPT',
  'DELIVERY_STATE_INVALID',
  'RESET_REQUIRED',
  'STALE_REVISION',
  'AGENT_UNAVAILABLE',
  'MEETING_ARCHIVED',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_HTTP_STATUS: Readonly<Record<ErrorCode, number>> = {
  INVALID_ARGUMENT: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  CONFLICT: 409,
  LIMIT: 429,
  UNAVAILABLE: 503,
  NOT_IMPLEMENTED: 501,
  TARGET_INVALID: 422,
  MEMBERSHIP_GENERATION_STALE: 409,
  CLAIM_CONFLICT: 409,
  STALE_ATTEMPT: 409,
  DELIVERY_STATE_INVALID: 409,
  RESET_REQUIRED: 409,
  STALE_REVISION: 409,
  AGENT_UNAVAILABLE: 409,
  MEETING_ARCHIVED: 409,
};

export interface ErrorDetail {
  readonly field?: string;
  readonly reason: string;
}

export interface ErrorBody {
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly request_id?: string;
    readonly details?: readonly ErrorDetail[];
  };
}

export interface AppErrorOptions {
  /** Override the default status only when a transport needs it. */
  readonly httpStatus?: number;
  readonly details?: readonly ErrorDetail[];
  readonly cause?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details: readonly ErrorDetail[] | undefined;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = options.httpStatus ?? ERROR_HTTP_STATUS[code];
    this.details = options.details;
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/**
 * Builds the public error body. Unexpected errors are reduced to a generic
 * message so stacks, SQL, and upstream credentials never reach the client.
 */
export function toErrorBody(error: unknown, requestId?: string): ErrorBody {
  const requestPart = requestId === undefined ? {} : { request_id: requestId };

  if (isAppError(error)) {
    return {
      error: {
        code: error.code,
        message: error.message,
        ...requestPart,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    };
  }

  return {
    error: {
      code: 'UNAVAILABLE',
      message: 'Internal server error',
      ...requestPart,
    },
  };
}
