import { describe, expect, test } from 'bun:test';
import { ApiError } from './api.ts';
import type { AgentView } from './agent-api.ts';
import {
  agentRuntimeState,
  auditActionLabel,
  canConfigure,
  canOwnerAct,
  claimStatusMeta,
  describeAgentError,
  formatDateTime,
  shortId,
  transferStatusLabel,
} from './agent-rules.ts';

function agent(overrides: Partial<AgentView> = {}): AgentView {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'agent',
    displayName: 'Worker A',
    avatarUrl: null,
    description: null,
    status: 'active',
    myRole: 'owner',
    createdAt: '2026-11-04T10:00:00.000Z',
    updatedAt: '2026-11-04T10:00:00.000Z',
    disabledAt: null,
    archivedAt: null,
    suspendedAt: null,
    suspendedReason: null,
    profile: {
      runtimeKind: 'logto_m2m',
      runtimeRef: null,
      description: null,
      capabilities: {},
    },
    owner: {
      userId: '22222222-2222-4222-8222-222222222222',
      displayName: 'Owner',
      status: 'active',
      since: '2026-11-04T10:00:00.000Z',
    },
    managers: [],
    deviceCount: 0,
    claimStatus: 'unclaimed',
    ...overrides,
  };
}

describe('agentRuntimeState', () => {
  test('uses timestamps even when status lags', () => {
    expect(agentRuntimeState(agent({ suspendedAt: '2026-11-04T11:00:00.000Z' }))).toBe(
      'paused',
    );
    expect(
      agentRuntimeState(agent({ status: 'disabled', disabledAt: '2026-11-04T11:00:00.000Z' })),
    ).toBe('disabled');
    expect(
      agentRuntimeState(agent({ status: 'archived', archivedAt: '2026-11-04T11:00:00.000Z' })),
    ).toBe('archived');
  });
});

describe('permissions', () => {
  test('managers and owners configure active agents', () => {
    expect(canConfigure(agent())).toBe(true);
    expect(canConfigure(agent({ myRole: 'manager' }))).toBe(true);
    expect(canConfigure(agent({ myRole: 'self' }))).toBe(false);
  });

  test('archived agents are read-only even for owners', () => {
    const archived = agent({
      status: 'archived',
      archivedAt: '2026-11-04T11:00:00.000Z',
    });
    expect(canConfigure(archived)).toBe(false);
    expect(canOwnerAct(archived)).toBe(false);
  });

  test('only owners can perform ownership actions', () => {
    expect(canOwnerAct(agent())).toBe(true);
    expect(canOwnerAct(agent({ myRole: 'manager' }))).toBe(false);
  });
});

describe('labels', () => {
  test('claim and transfer labels are stable', () => {
    expect(claimStatusMeta('pending').label).toBe('待认领');
    expect(transferStatusLabel('pending')).toBe('等待对方确认');
    expect(auditActionLabel('agent.claim_code_create')).toBe('生成认领码');
    expect(auditActionLabel('custom.action')).toBe('custom.action');
  });

  test('dates and ids are bounded', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
    expect(shortId('1234567890')).toBe('12345678');
  });
});

describe('describeAgentError', () => {
  test('403 and 409 are explicit', () => {
    expect(describeAgentError(new ApiError(403, 'FORBIDDEN', 'no')).message).toContain('403');
    const conflict = describeAgentError(new ApiError(409, 'CONFLICT', 'already archived'));
    expect(conflict.status).toBe(409);
    expect(conflict.message).toContain('already archived');
  });

  test('unknown errors use the fallback', () => {
    expect(describeAgentError(new Error('boom'), '稍后再试').message).toBe('稍后再试');
  });
});
