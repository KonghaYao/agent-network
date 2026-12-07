import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/types';
import { describeMessageError } from './message-errors';

describe('describeMessageError', () => {
  it('marks network and 5xx errors as retryable', () => {
    const network = describeMessageError(new ApiError(0, 'NETWORK_ERROR', 'offline'));
    expect(network.retryable).toBe(true);
    expect(network.message).toContain('网络');

    const unavailable = describeMessageError(new ApiError(503, 'UNAVAILABLE', 'down'));
    expect(unavailable.retryable).toBe(true);
    expect(unavailable.message).toContain('服务暂时不可用');
  });

  it('does not retry auth or conflict failures', () => {
    const unauthorized = describeMessageError(new ApiError(401, 'UNAUTHORIZED', 'expired'));
    expect(unauthorized.retryable).toBe(false);
    expect(unauthorized.message).toContain('登录已失效');

    const conflict = describeMessageError(new ApiError(409, 'CONFLICT', 'idempotency'));
    expect(conflict.retryable).toBe(false);
    expect(conflict.message).toContain('冲突');
  });

  it('flags stale membership and invalid targets for cache refresh', () => {
    const stale = describeMessageError(new ApiError(409, 'MEMBERSHIP_GENERATION_STALE', 'stale'));
    expect(stale.staleMembership).toBe(true);

    const target = describeMessageError(new ApiError(400, 'TARGET_INVALID', 'gone'));
    expect(target.targetInvalid).toBe(true);
    expect(target.retryable).toBe(true);
  });

  it('maps rate limits and unknown errors to a visible message', () => {
    expect(describeMessageError(new ApiError(429, 'RATE_LIMITED', 'slow'))).toMatchObject({
      retryable: true,
      status: 429,
    });
    expect(describeMessageError(new Error('boom')).message).toBe('boom');
  });
});
