import { describe, expect, test } from 'bun:test';
import { ApiError } from './api.ts';
import type { CoordinatorBinding, CoordinatorRun } from './coordinator-api.ts';
import {
  bindingBanner,
  canCancelRun,
  canRetryRun,
  canWriteCoordinator,
  describeCoordinatorError,
  findActiveRun,
  formatDuration,
  formatRunTime,
  isActiveRunStatus,
  isTerminalRunStatus,
  resultIds,
  resultRefsCount,
  runElapsedMs,
  runErrorText,
  shortId,
  shortToolName,
  sourceLabel,
  toolSummary,
} from './coordinator-rules.ts';

function run(overrides: Partial<CoordinatorRun> = {}): CoordinatorRun {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    bindingId: '22222222-2222-4222-8222-222222222222',
    requestKey: 'web:test',
    requestHash: 'hash',
    sourceKind: 'direct',
    sourceRoomId: null,
    sourceMessageId: null,
    sourceDeliveryId: null,
    triggerDeliveryAttempt: null,
    triggerDeliveryClaimId: null,
    retryOfRunId: null,
    status: 'running',
    swarmLogicalId: null,
    swarmTurnId: null,
    swarmInputId: null,
    swarmSessionGeneration: 1,
    lastItemSeq: '0',
    lastEventAt: null,
    lastConfirmedEvent: null,
    cancelRequestedAt: null,
    cancelReason: null,
    cancelAttempts: 0,
    result: {},
    recovery: {},
    errorCode: null,
    errorClass: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:10.000Z',
    startedAt: '2026-12-05T10:00:01.000Z',
    completedAt: null,
    cancelledAt: null,
    ...overrides,
  };
}

function binding(overrides: Partial<CoordinatorBinding> = {}): CoordinatorBinding {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    organizationId: 'org',
    projectId: '44444444-4444-4444-8444-444444444444',
    requestingUserId: '55555555-5555-4555-8555-555555555555',
    coordinatorUserId: '66666666-6666-4666-8666-666666666666',
    status: 'active',
    directRoomId: '77777777-7777-4777-8777-777777777777',
    swarmLogicalId: 'coordinator-33333333-3333-4333-8333-333333333333',
    swarmRootSessionId: null,
    swarmModel: 'deepseek-v4-flash',
    swarmSessionStatus: 'pending',
    swarmSessionGeneration: 1,
    swarmLastItemSeq: '0',
    swarmLastSeenAt: null,
    instructionsVersion: 'm4-02-v1',
    pausedAt: null,
    pausedReason: null,
    revokedAt: null,
    revokedReason: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
    ...overrides,
  };
}

describe('coordinator run state rules', () => {
  test('separates active and terminal runs', () => {
    expect(isActiveRunStatus('waiting')).toBe(true);
    expect(isActiveRunStatus('unknown')).toBe(true);
    expect(isTerminalRunStatus('succeeded')).toBe(true);
    expect(isTerminalRunStatus('cancelled')).toBe(true);
    expect(isTerminalRunStatus('running')).toBe(false);
    expect(
      findActiveRun([
        run({ id: 'a', status: 'succeeded' }),
        run({ id: 'b', status: 'running' }),
      ])?.id,
    ).toBe('b');
  });

  test('cancel is only for active runs and retry only for failed/cancelled without another active run', () => {
    expect(canCancelRun(run({ status: 'running' }))).toBe(true);
    expect(canCancelRun(run({ status: 'succeeded' }))).toBe(false);
    expect(canRetryRun(run({ status: 'failed' }), false)).toBe(true);
    expect(canRetryRun(run({ status: 'cancelled' }), false)).toBe(true);
    expect(canRetryRun(run({ status: 'cancelled' }), true)).toBe(false);
    expect(canRetryRun(run({ status: 'running' }), false)).toBe(false);
  });

  test('read-only roles and missing scopes cannot write', () => {
    const scopes = ['network:read', 'network:write'];
    expect(canWriteCoordinator('owner', scopes)).toBe(true);
    expect(canWriteCoordinator('viewer', scopes)).toBe(false);
    expect(canWriteCoordinator('member', ['network:read'])).toBe(false);
  });

  test('elapsed time freezes at terminal timestamps', () => {
    const active = run({ startedAt: '2026-12-05T10:00:00.000Z' });
    expect(runElapsedMs(active, Date.parse('2026-12-05T10:00:05.000Z'))).toBe(5_000);
    const done = run({
      status: 'succeeded',
      startedAt: '2026-12-05T10:00:00.000Z',
      completedAt: '2026-12-05T10:00:42.000Z',
    });
    expect(runElapsedMs(done, Date.parse('2026-12-06T00:00:00.000Z'))).toBe(42_000);
    expect(formatDuration(42_000)).toBe('42 秒');
    expect(formatDuration(125_000)).toBe('2 分 5 秒');
    expect(formatRunTime(null)).toBe('—');
  });

  test('tool summaries strip the MCP prefix and keep failures', () => {
    const summary = toolSummary({
      tool_calls: {
        count: 3,
        failed: 1,
        names: [
          'mcp__webots_coordinator__task_create',
          'mcp__webots_coordinator__network_send',
          'ToolSearch',
        ],
      },
    });
    expect(summary).toEqual({
      count: 3,
      failed: 1,
      names: ['task_create', 'network_send', 'ToolSearch'],
    });
    expect(shortToolName('mcp__webots_coordinator__network_me')).toBe('network_me');
    expect(toolSummary({})).toBeNull();
  });

  test('result references are deduplicated and typed', () => {
    const result = {
      task_ids: ['task-a', 'task-a', 7],
      message_ids: ['message-a'],
      file_refs: [],
    };
    expect(resultIds(result, 'task_ids')).toEqual(['task-a']);
    expect(resultRefsCount(result)).toBe(2);
  });

  test('error and binding messages stay explicit', () => {
    expect(describeCoordinatorError(new ApiError(409, 'CONFLICT', 'busy'))).toContain(
      '已有运行中的请求',
    );
    expect(describeCoordinatorError(new ApiError(403, 'FORBIDDEN', 'no'))).toContain(
      '没有权限',
    );
    expect(bindingBanner(binding({ status: 'paused', pausedReason: '项目暂停' }))).toContain(
      '项目暂停',
    );
    expect(bindingBanner(binding({ status: 'revoked' }))).toContain('重新启用');
    expect(bindingBanner(binding())).toBeNull();
  });

  test('labels and error text are stable', () => {
    expect(sourceLabel('retry')).toBe('重试');
    expect(shortId('1234567890abcdef')).toBe('12345678');
    expect(runErrorText(run({ errorCode: 'UNAVAILABLE', errorClass: 'SwarmError' }))).toBe(
      'UNAVAILABLE · SwarmError',
    );
    expect(runErrorText(run())).toBeNull();
  });
});
