import { describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { classifyHttpError, isDatabaseUnavailable } from './infrastructure-error.ts';

function coded(code: string): Error {
  return Object.assign(new Error(`failure ${code}`), { code });
}

describe('isDatabaseUnavailable', () => {
  test('recognizes postgres.js connection codes', () => {
    for (const code of [
      'CONNECTION_DESTROYED',
      'CONNECT_TIMEOUT',
      'CONNECTION_CLOSED',
      'CONNECTION_ENDED',
    ]) {
      expect(isDatabaseUnavailable(coded(code))).toBe(true);
    }
  });

  test('recognizes socket-level failures', () => {
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH']) {
      expect(isDatabaseUnavailable(coded(code))).toBe(true);
    }
  });

  test('recognizes Bun DNS and connection error names', () => {
    const dns = Object.assign(new Error('getaddrinfo EAI_AGAIN db'), {
      name: 'DNSException',
      code: 'EAI_AGAIN',
    });
    expect(isDatabaseUnavailable(dns)).toBe(true);
    const refused = Object.assign(new Error('refused'), { name: 'ConnectionRefused' });
    expect(isDatabaseUnavailable(refused)).toBe(true);
  });

  test('recognizes PostgreSQL availability SQLSTATEs', () => {
    for (const code of ['08000', '08006', '57P01', '57P02', '57P03', '53300']) {
      expect(isDatabaseUnavailable(coded(code))).toBe(true);
    }
    expect(isDatabaseUnavailable(coded('23505'))).toBe(false);
    expect(isDatabaseUnavailable(coded('57014'))).toBe(false);
  });

  test('follows a nested cause but stops at bounded depth', () => {
    const nested = new Error('wrapper', { cause: coded('ECONNREFUSED') });
    expect(isDatabaseUnavailable(nested)).toBe(true);
    expect(isDatabaseUnavailable(new Error('plain'))).toBe(false);
    expect(isDatabaseUnavailable('ECONNREFUSED')).toBe(false);
  });
});

describe('classifyHttpError', () => {
  test('maps database unavailability to a 503 UNAVAILABLE without leaking details', () => {
    const classified = classifyHttpError(coded('ECONNREFUSED'));
    expect(classified.status).toBe(503);
    expect(classified.errorCode).toBe('UNAVAILABLE');
    expect(classified.appError?.code).toBe('UNAVAILABLE');
    expect(classified.appError?.message).toBe('Service temporarily unavailable');
  });

  test('keeps AppError status and code', () => {
    const classified = classifyHttpError(new AppError('CONFLICT', 'stale'));
    expect(classified.status).toBe(409);
    expect(classified.errorCode).toBe('CONFLICT');
    expect(classified.appError?.message).toBe('stale');
  });

  test('keeps unrelated unexpected errors at 500 with no public detail', () => {
    const classified = classifyHttpError(new Error('unexpected'));
    expect(classified.status).toBe(500);
    expect(classified.errorCode).toBeNull();
    expect(classified.appError).toBeNull();
    expect(classified.errorName).toBe('Error');
  });
});
