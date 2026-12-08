import type {
  CoordinatorBinding,
  CoordinatorPeer,
  CoordinatorProactiveStatus,
  CoordinatorRun,
  CoordinatorRunStatus,
  CoordinatorSnapshot,
  CoordinatorWatch,
  CoordinatorWatchMode,
} from '@/features/coordinator/api/types';
import { mockMe } from './fixtures';

const CURRENT_USER_ID = mockMe.user.id;
const now = (): string => new Date().toISOString();

interface MockCoordinatorState {
  binding: CoordinatorBinding | null;
  runs: CoordinatorRun[];
  watches: CoordinatorWatch[];
  proactive: CoordinatorProactiveStatus | null;
  coordinator: CoordinatorPeer | null;
}

const PROACTIVE_STATUS: CoordinatorProactiveStatus = {
  enabled: true,
  pendingEvents: 0,
  lastEventAt: null,
  runsLastHour: 0,
  lastRunAt: null,
  windowSeconds: 20,
  runsPerHour: 6,
};

let state: MockCoordinatorState = {
  binding: null,
  runs: [],
  watches: [],
  proactive: null,
  coordinator: null,
};

export function resetCoordinatorState(): void {
  state = { binding: null, runs: [], watches: [], proactive: null, coordinator: null };
}

export function createMockCoordinatorBinding(
  overrides: Partial<CoordinatorBinding> = {},
): CoordinatorBinding {
  const timestamp = now();
  return {
    id: 'cb_mock',
    organizationId: 'org_peri',
    projectId: 'prj_peri_close',
    requestingUserId: CURRENT_USER_ID,
    coordinatorUserId: 'agent_coordinator_mock',
    status: 'active',
    directRoomId: 'room_coordinator',
    swarmLogicalId: 'swarm_mock',
    swarmRootSessionId: 'session_mock',
    swarmModel: 'deepseek-v4-flash',
    swarmSessionStatus: 'active',
    swarmSessionGeneration: 1,
    swarmLastItemSeq: '0',
    swarmLastSeenAt: timestamp,
    instructionsVersion: 'm6-24-v1',
    proactiveEnabled: true,
    pausedAt: null,
    pausedReason: null,
    revokedAt: null,
    revokedReason: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

export function createMockCoordinatorRun(overrides: Partial<CoordinatorRun> = {}): CoordinatorRun {
  const timestamp = now();
  return {
    id: 'run_mock',
    bindingId: 'cb_mock',
    requestKey: 'request-mock',
    requestHash: 'hash',
    sourceKind: 'direct',
    sourceRoomId: 'room_coordinator',
    sourceMessageId: 'msg_mock',
    sourceDeliveryId: null,
    triggerDeliveryAttempt: null,
    triggerDeliveryClaimId: null,
    retryOfRunId: null,
    status: 'running',
    swarmLogicalId: 'swarm_mock',
    swarmTurnId: null,
    swarmInputId: null,
    swarmSessionGeneration: 1,
    lastItemSeq: '0',
    lastEventAt: timestamp,
    lastConfirmedEvent: null,
    cancelRequestedAt: null,
    cancelReason: null,
    cancelAttempts: 0,
    result: {},
    recovery: {},
    errorCode: null,
    errorClass: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    startedAt: timestamp,
    completedAt: null,
    cancelledAt: null,
    ...overrides,
  };
}

export function createMockCoordinatorWatch(
  roomId: string,
  overrides: Partial<CoordinatorWatch> = {},
): CoordinatorWatch {
  const timestamp = now();
  return {
    bindingId: 'cb_mock',
    roomId,
    mode: 'mentions',
    enabled: true,
    lastEventSeq: '0',
    lastObservedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

export function seedMockCoordinator(input: {
  readonly binding?: CoordinatorBinding | null;
  readonly runs?: readonly CoordinatorRun[];
  readonly watches?: readonly CoordinatorWatch[];
  readonly coordinator?: CoordinatorPeer | null;
}): void {
  state = {
    binding: input.binding ?? null,
    runs: [...(input.runs ?? [])],
    watches: [...(input.watches ?? [])],
    proactive:
      input.binding === null || input.binding === undefined
        ? null
        : {
            ...PROACTIVE_STATUS,
            enabled: input.binding.proactiveEnabled,
          },
    coordinator: input.coordinator ?? null,
  };
}

const EMPTY_SNAPSHOT: CoordinatorSnapshot = {
  binding: null,
  runs: [],
  watches: [],
  proactive: null,
  coordinator: null,
};

export function getMockCoordinatorSnapshot(): CoordinatorSnapshot {
  if (state.binding === null || state.binding.requestingUserId !== CURRENT_USER_ID) {
    return EMPTY_SNAPSHOT;
  }
  return {
    binding: state.binding,
    runs: state.runs,
    watches: state.watches,
    proactive: state.proactive,
    coordinator: state.coordinator,
  };
}

export interface MockCoordinatorError {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

export type MockCoordinatorResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: MockCoordinatorError };

function failure<T>(status: number, code: string, message: string): MockCoordinatorResult<T> {
  return { ok: false, error: { status, code, message } };
}

function isActive(status: CoordinatorRunStatus): boolean {
  return (
    status === 'pending' ||
    status === 'dispatching' ||
    status === 'running' ||
    status === 'waiting' ||
    status === 'unknown'
  );
}

export function enableMockCoordinator(
  projectId: string,
): MockCoordinatorResult<{ binding: CoordinatorBinding; replayed: boolean }> {
  if (
    state.binding !== null &&
    state.binding.requestingUserId === CURRENT_USER_ID &&
    state.binding.status === 'active'
  ) {
    return { ok: true, value: { binding: state.binding, replayed: true } };
  }
  const binding = createMockCoordinatorBinding({ projectId, status: 'active' });
  state = {
    binding,
    runs: [],
    watches: [],
    proactive: { ...PROACTIVE_STATUS, enabled: binding.proactiveEnabled },
    coordinator: {
      userId: binding.coordinatorUserId,
      displayName: `${mockMe.user.displayName} 的 Coordinator`,
      kind: 'agent',
    },
  };
  return { ok: true, value: { binding, replayed: false } };
}

export function setMockCoordinatorProactive(
  projectId: string,
  enabled: boolean,
): MockCoordinatorResult<{
  binding: CoordinatorBinding;
  proactive: CoordinatorProactiveStatus;
}> {
  if (
    state.binding === null ||
    state.binding.projectId !== projectId ||
    state.binding.requestingUserId !== CURRENT_USER_ID
  ) {
    return failure(404, 'NOT_FOUND', 'Coordinator binding not found');
  }
  const binding = { ...state.binding, proactiveEnabled: enabled, updatedAt: now() };
  const current = state.proactive ?? PROACTIVE_STATUS;
  const proactive: CoordinatorProactiveStatus = {
    ...current,
    enabled,
    pendingEvents: enabled ? current.pendingEvents : 0,
  };
  state = { ...state, binding, proactive };
  return { ok: true, value: { binding, proactive } };
}

export function disableMockCoordinator(
  projectId: string,
): MockCoordinatorResult<CoordinatorBinding> {
  if (
    state.binding === null ||
    state.binding.projectId !== projectId ||
    state.binding.requestingUserId !== CURRENT_USER_ID
  ) {
    return failure(404, 'NOT_FOUND', 'Coordinator binding not found');
  }
  if (state.binding.status === 'revoked') {
    return { ok: true, value: state.binding };
  }
  const timestamp = now();
  const binding = {
    ...state.binding,
    status: 'revoked' as const,
    revokedAt: timestamp,
    revokedReason: 'revoked_by_requester',
    updatedAt: timestamp,
  };
  state.binding = binding;
  return { ok: true, value: binding };
}

export function sendMockCoordinatorMessage(
  projectId: string,
  input: { readonly requestKey: string; readonly body: string },
): MockCoordinatorResult<{
  binding: CoordinatorBinding;
  run: CoordinatorRun;
  replayed: boolean;
  message_id: string;
}> {
  const binding = state.binding;
  if (binding === null || binding.projectId !== projectId) {
    return failure(404, 'NOT_FOUND', 'Coordinator binding not found');
  }
  if (binding.status !== 'active') {
    return failure(403, 'FORBIDDEN', 'Coordinator binding is not active');
  }
  if (state.runs.some((run) => isActive(run.status))) {
    return failure(409, 'CONFLICT', 'A coordinator run is already active for this binding');
  }
  const run = createMockCoordinatorRun({
    id: `run_${String(Date.now())}`,
    bindingId: binding.id,
    requestKey: input.requestKey,
    sourceKind: 'direct',
    status: 'running',
    sourceRoomId: binding.directRoomId,
    sourceMessageId: `msg_${String(Date.now())}`,
  });
  state.runs = [run, ...state.runs].slice(0, 20);
  return {
    ok: true,
    value: {
      binding,
      run,
      replayed: false,
      message_id: run.sourceMessageId ?? '',
    },
  };
}

export function cancelMockCoordinatorRun(
  runId: string,
  reason: string | null,
): MockCoordinatorResult<CoordinatorRun> {
  const run = state.runs.find((item) => item.id === runId);
  if (run === undefined) return failure(404, 'NOT_FOUND', 'Coordinator run not found');
  if (run.status === 'succeeded' || run.status === 'failed') {
    return failure(409, 'CONFLICT', 'Coordinator run is already terminal');
  }
  const timestamp = now();
  const cancelled: CoordinatorRun = {
    ...run,
    status: 'cancelled',
    cancelRequestedAt: timestamp,
    cancelReason: reason,
    cancelledAt: timestamp,
    completedAt: timestamp,
    updatedAt: timestamp,
  };
  state.runs = state.runs.map((item) => (item.id === runId ? cancelled : item));
  return { ok: true, value: cancelled };
}

export function retryMockCoordinatorRun(runId: string): MockCoordinatorResult<{
  binding: CoordinatorBinding;
  run: CoordinatorRun;
  replayed: boolean;
}> {
  const binding = state.binding;
  if (binding === null) return failure(404, 'NOT_FOUND', 'Coordinator binding not found');
  const previous = state.runs.find((item) => item.id === runId);
  if (previous === undefined) return failure(404, 'NOT_FOUND', 'Coordinator run not found');
  if (previous.status !== 'failed' && previous.status !== 'cancelled') {
    return failure(409, 'CONFLICT', 'Only a failed or cancelled run can be retried');
  }
  if (state.runs.some((run) => isActive(run.status))) {
    return failure(409, 'CONFLICT', 'A coordinator run is already active for this binding');
  }
  const run = createMockCoordinatorRun({
    id: `run_retry_${String(Date.now())}`,
    bindingId: binding.id,
    requestKey: `retry:${previous.id}:${String(Date.now())}`,
    sourceKind: 'retry',
    status: 'pending',
    retryOfRunId: previous.id,
    sourceRoomId: previous.sourceRoomId,
    sourceMessageId: previous.sourceMessageId,
  });
  state.runs = [run, ...state.runs].slice(0, 20);
  return { ok: true, value: { binding, run, replayed: false } };
}

export function setMockCoordinatorWatch(
  projectId: string,
  roomId: string,
  input: { readonly enabled: boolean; readonly mode?: CoordinatorWatchMode },
): MockCoordinatorResult<readonly CoordinatorWatch[]> {
  const binding = state.binding;
  if (binding === null || binding.projectId !== projectId) {
    return failure(404, 'NOT_FOUND', 'Coordinator binding not found');
  }
  if (binding.status !== 'active') {
    return failure(403, 'FORBIDDEN', 'Coordinator binding is not active');
  }
  const timestamp = now();
  const existing = state.watches.find((watch) => watch.roomId === roomId);
  const next: CoordinatorWatch =
    existing === undefined
      ? createMockCoordinatorWatch(roomId, {
          enabled: input.enabled,
          mode: input.mode ?? 'mentions',
        })
      : {
          ...existing,
          enabled: input.enabled,
          mode: input.mode ?? existing.mode,
          updatedAt: timestamp,
        };
  state.watches =
    existing === undefined
      ? [...state.watches, next]
      : state.watches.map((watch) => (watch.roomId === roomId ? next : watch));
  return { ok: true, value: state.watches };
}
