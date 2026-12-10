import { describe, expect, test } from 'bun:test';
import { AppError, ERROR_CODES, ERROR_HTTP_STATUS, toErrorBody } from './errors.ts';

describe('error contract', () => {
  test('exposes the stable code list', () => {
    expect(ERROR_CODES).toEqual([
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
    ]);
  });

  test('maps every code to a stable HTTP status', () => {
    expect(ERROR_HTTP_STATUS).toEqual({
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
    });
  });

  test('uses the code status unless overridden', () => {
    const conflict = new AppError('CONFLICT', 'already exists');
    expect(conflict.httpStatus).toBe(409);

    const overridden = new AppError('UNAVAILABLE', 'failed', { httpStatus: 500 });
    expect(overridden.httpStatus).toBe(500);
  });

  test('serializes AppError without leaking causes', () => {
    const cause = new Error('postgres://user:secret@db/app');
    const error = new AppError('INVALID_ARGUMENT', 'bad cursor', {
      cause,
      details: [{ field: 'cursor', reason: 'malformed' }],
    });

    const body = toErrorBody(error, 'req-1');
    expect(body).toEqual({
      error: {
        code: 'INVALID_ARGUMENT',
        message: 'bad cursor',
        request_id: 'req-1',
        details: [{ field: 'cursor', reason: 'malformed' }],
      },
    });
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  test('reduces unexpected errors to a generic body', () => {
    const body = toErrorBody(new Error('SELECT * FROM users failed'), 'req-2');
    expect(body).toEqual({
      error: {
        code: 'UNAVAILABLE',
        message: 'Internal server error',
        request_id: 'req-2',
      },
    });
    expect(JSON.stringify(body)).not.toContain('SELECT');
  });
});
