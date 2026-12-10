import type {
  CoordinatorBinding,
  CoordinatorBindingStatus,
  CoordinatorRun,
  CoordinatorRunSourceKind,
  CoordinatorRunStatus,
  CoordinatorSessionStatus,
  CoordinatorWatch,
  CoordinatorWatchMode,
} from './contracts.ts';
import { dateString, requiredDateString } from '@webots/project';
import { seqString } from './sql.ts';

export interface BindingRow {
  readonly id: string;
  readonly organization_id: string;
  readonly project_id: string;
  readonly requesting_user_id: string;
  readonly coordinator_user_id: string;
  readonly status: CoordinatorBindingStatus;
  readonly direct_room_id: string;
  readonly swarm_logical_id: string;
  readonly swarm_root_session_id: string | null;
  readonly swarm_model: string;
  readonly swarm_session_status: CoordinatorSessionStatus;
  readonly swarm_session_generation: number;
  readonly swarm_last_item_seq: string | number | bigint;
  readonly swarm_last_seen_at: Date | string | null;
  readonly instructions_version: string;
  readonly proactive_enabled: boolean;
  readonly paused_at: Date | string | null;
  readonly paused_reason: string | null;
  readonly revoked_at: Date | string | null;
  readonly revoked_reason: string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

export interface RunRow {
  readonly id: string;
  readonly binding_id: string;
  readonly request_key: string;
  readonly request_hash: string;
  readonly source_kind: CoordinatorRunSourceKind;
  readonly source_room_id: string | null;
  readonly source_message_id: string | null;
  readonly source_meeting_id: string | null;
  readonly source_delivery_id: string | null;
  readonly trigger_delivery_attempt: number | null;
  readonly trigger_delivery_claim_id: string | null;
  readonly retry_of_run_id: string | null;
  readonly status: CoordinatorRunStatus;
  readonly swarm_logical_id: string | null;
  readonly swarm_turn_id: string | null;
  readonly swarm_input_id: string | null;
  readonly swarm_session_generation: number;
  readonly last_item_seq: string | number | bigint;
  readonly last_event_at: Date | string | null;
  readonly last_confirmed_event: string | null;
  readonly cancel_requested_at: Date | string | null;
  readonly cancel_reason: string | null;
  readonly cancel_attempts: number;
  readonly result: Readonly<Record<string, unknown>>;
  readonly recovery: Readonly<Record<string, unknown>>;
  readonly error_code: string | null;
  readonly error_class: string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
  readonly started_at: Date | string | null;
  readonly completed_at: Date | string | null;
  readonly cancelled_at: Date | string | null;
}

export interface WatchRow {
  readonly binding_id: string;
  readonly room_id: string;
  readonly mode: CoordinatorWatchMode;
  readonly enabled: boolean;
  readonly last_event_seq: string | number | bigint;
  readonly last_observed_at: Date | string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

export function bindingView(row: BindingRow): CoordinatorBinding {
  return {
    id: row.id,
    organizationId: row.organization_id,
    projectId: row.project_id,
    requestingUserId: row.requesting_user_id,
    coordinatorUserId: row.coordinator_user_id,
    status: row.status,
    directRoomId: row.direct_room_id,
    swarmLogicalId: row.swarm_logical_id,
    swarmRootSessionId: row.swarm_root_session_id,
    swarmModel: row.swarm_model,
    swarmSessionStatus: row.swarm_session_status,
    swarmSessionGeneration: row.swarm_session_generation,
    swarmLastItemSeq: seqString(row.swarm_last_item_seq),
    swarmLastSeenAt: dateString(row.swarm_last_seen_at),
    instructionsVersion: row.instructions_version,
    proactiveEnabled: row.proactive_enabled,
    pausedAt: dateString(row.paused_at),
    pausedReason: row.paused_reason,
    revokedAt: dateString(row.revoked_at),
    revokedReason: row.revoked_reason,
    createdAt: requiredDateString(row.created_at),
    updatedAt: requiredDateString(row.updated_at),
  };
}

export function runView(row: RunRow): CoordinatorRun {
  return {
    id: row.id,
    bindingId: row.binding_id,
    requestKey: row.request_key,
    requestHash: row.request_hash,
    sourceKind: row.source_kind,
    sourceRoomId: row.source_room_id,
    sourceMessageId: row.source_message_id,
    sourceMeetingId: row.source_meeting_id,
    sourceDeliveryId: row.source_delivery_id,
    triggerDeliveryAttempt: row.trigger_delivery_attempt,
    triggerDeliveryClaimId: row.trigger_delivery_claim_id,
    retryOfRunId: row.retry_of_run_id,
    status: row.status,
    swarmLogicalId: row.swarm_logical_id,
    swarmTurnId: row.swarm_turn_id,
    swarmInputId: row.swarm_input_id,
    swarmSessionGeneration: row.swarm_session_generation,
    lastItemSeq: seqString(row.last_item_seq),
    lastEventAt: dateString(row.last_event_at),
    lastConfirmedEvent: row.last_confirmed_event,
    cancelRequestedAt: dateString(row.cancel_requested_at),
    cancelReason: row.cancel_reason,
    cancelAttempts: row.cancel_attempts,
    result: row.result,
    recovery: row.recovery,
    errorCode: row.error_code,
    errorClass: row.error_class,
    createdAt: requiredDateString(row.created_at),
    updatedAt: requiredDateString(row.updated_at),
    startedAt: dateString(row.started_at),
    completedAt: dateString(row.completed_at),
    cancelledAt: dateString(row.cancelled_at),
  };
}

export function watchView(row: WatchRow): CoordinatorWatch {
  return {
    bindingId: row.binding_id,
    roomId: row.room_id,
    mode: row.mode,
    enabled: row.enabled,
    lastEventSeq: seqString(row.last_event_seq),
    lastObservedAt: dateString(row.last_observed_at),
    createdAt: requiredDateString(row.created_at),
    updatedAt: requiredDateString(row.updated_at),
  };
}
