export type CoordinatorBindingStatus = 'active' | 'paused' | 'revoked';
export type CoordinatorSessionStatus = 'pending' | 'active' | 'unavailable';

/**
 * The model must be a provider model ID, not a settings alias: Peri-Swarm
 * passes agent.model through to the provider unchanged (M4-01).
 */
export const COORDINATOR_SWARM_MODEL = 'deepseek-v4-flash';
export const COORDINATOR_INSTRUCTIONS_VERSION = 'm6-24-v2';
export const COORDINATOR_MCP_PROTOCOL_VERSION = '2026-07-28';

/** Full implemented catalog, in registration order. */
export const COORDINATOR_TOOL_NAMES = [
  'network_me',
  'network_rooms',
  'network_search',
  'network_read',
  'network_send',
  'network_inbox',
  'task_list',
  'task_read',
  'task_create',
  'task_update',
  'task_dependency_update',
  'todo_update',
  'file_list',
  'file_search',
  'file_read',
  'file_write',
  'file_move',
  'file_history',
] as const;

export const COORDINATOR_READ_TOOL_NAMES = [
  'network_me',
  'network_rooms',
  'network_search',
  'network_read',
  'network_inbox',
  'task_list',
  'task_read',
  'file_list',
  'file_search',
  'file_read',
  'file_history',
] as const;

export interface CoordinatorBinding {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly requestingUserId: string;
  readonly coordinatorUserId: string;
  readonly status: CoordinatorBindingStatus;
  readonly directRoomId: string;
  readonly swarmLogicalId: string;
  readonly swarmRootSessionId: string | null;
  readonly swarmModel: string;
  readonly swarmSessionStatus: CoordinatorSessionStatus;
  readonly swarmSessionGeneration: number;
  readonly swarmLastItemSeq: string;
  readonly swarmLastSeenAt: string | null;
  readonly instructionsVersion: string;
  /** Automatic Board triage; default true for every binding. */
  readonly proactiveEnabled: boolean;
  readonly pausedAt: string | null;
  readonly pausedReason: string | null;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EnsureBindingResult {
  readonly binding: CoordinatorBinding;
  readonly replayed: boolean;
}

export const COORDINATOR_RUN_STATUSES = [
  'pending',
  'dispatching',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'cancelled',
  'unknown',
] as const;

export type CoordinatorRunStatus = (typeof COORDINATOR_RUN_STATUSES)[number];

export const COORDINATOR_RUN_SOURCE_KINDS = [
  'direct',
  'group_invoke',
  'group_mention',
  'group_digest',
  'task_followup',
  'retry',
  'manual',
  'proactive',
  'meeting_summary',
] as const;

export type CoordinatorRunSourceKind = (typeof COORDINATOR_RUN_SOURCE_KINDS)[number];

/** Non-terminal runs keep the binding's single active slot. */
export const COORDINATOR_ACTIVE_RUN_STATUSES: readonly CoordinatorRunStatus[] = [
  'pending',
  'dispatching',
  'running',
  'waiting',
  'unknown',
];

export interface CoordinatorRun {
  readonly id: string;
  readonly bindingId: string;
  readonly requestKey: string;
  readonly requestHash: string;
  readonly sourceKind: CoordinatorRunSourceKind;
  readonly sourceRoomId: string | null;
  readonly sourceMessageId: string | null;
  readonly sourceMeetingId: string | null;
  readonly sourceDeliveryId: string | null;
  readonly triggerDeliveryAttempt: number | null;
  readonly triggerDeliveryClaimId: string | null;
  readonly retryOfRunId: string | null;
  readonly status: CoordinatorRunStatus;
  readonly swarmLogicalId: string | null;
  readonly swarmTurnId: string | null;
  readonly swarmInputId: string | null;
  readonly swarmSessionGeneration: number;
  readonly lastItemSeq: string;
  readonly lastEventAt: string | null;
  readonly lastConfirmedEvent: string | null;
  readonly cancelRequestedAt: string | null;
  readonly cancelReason: string | null;
  readonly cancelAttempts: number;
  readonly result: Readonly<Record<string, unknown>>;
  readonly recovery: Readonly<Record<string, unknown>>;
  readonly errorCode: string | null;
  readonly errorClass: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
}

export interface CreateRunInput {
  readonly bindingId: string;
  readonly requestKey: string;
  readonly sourceKind: CoordinatorRunSourceKind;
  readonly sourceRoomId?: string | null;
  readonly sourceMessageId?: string | null;
  readonly sourceMeetingId?: string | null;
  readonly sourceDeliveryId?: string | null;
  readonly triggerDeliveryAttempt?: number | null;
  readonly triggerDeliveryClaimId?: string | null;
  readonly retryOfRunId?: string | null;
  readonly swarmLogicalId?: string | null;
  readonly swarmInputId?: string | null;
  readonly swarmSessionGeneration?: number;
}

export interface CreateRunResult {
  readonly run: CoordinatorRun;
  readonly replayed: boolean;
}

export type CoordinatorWatchMode = 'mentions' | 'digest';

export interface CoordinatorWatch {
  readonly bindingId: string;
  readonly roomId: string;
  readonly mode: CoordinatorWatchMode;
  readonly enabled: boolean;
  readonly lastEventSeq: string;
  readonly lastObservedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}
