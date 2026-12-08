export type CoordinatorBindingStatus = 'active' | 'paused' | 'revoked';
export type CoordinatorSessionStatus = 'pending' | 'active' | 'unavailable';

export type CoordinatorRunStatus =
  | 'pending'
  | 'dispatching'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export type CoordinatorRunSourceKind =
  | 'direct'
  | 'group_invoke'
  | 'group_mention'
  | 'group_digest'
  | 'task_followup'
  | 'retry'
  | 'manual'
  | 'proactive';

export type CoordinatorWatchMode = 'mentions' | 'digest';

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
  readonly proactiveEnabled: boolean;
  readonly pausedAt: string | null;
  readonly pausedReason: string | null;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CoordinatorRun {
  readonly id: string;
  readonly bindingId: string;
  readonly requestKey: string;
  readonly requestHash: string;
  readonly sourceKind: CoordinatorRunSourceKind;
  readonly sourceRoomId: string | null;
  readonly sourceMessageId: string | null;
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

export interface CoordinatorProactiveStatus {
  readonly enabled: boolean;
  readonly pendingEvents: number;
  readonly lastEventAt: string | null;
  readonly runsLastHour: number;
  readonly lastRunAt: string | null;
  readonly windowSeconds: number;
  readonly runsPerHour: number;
}

export interface CoordinatorPeer {
  readonly userId: string;
  readonly displayName: string | null;
  readonly kind: 'agent';
}

export interface CoordinatorSnapshot {
  readonly binding: CoordinatorBinding | null;
  readonly runs: readonly CoordinatorRun[];
  readonly watches: readonly CoordinatorWatch[];
  readonly proactive: CoordinatorProactiveStatus | null;
  readonly coordinator: CoordinatorPeer | null;
}

export interface CoordinatorMessageResponse {
  readonly binding: CoordinatorBinding;
  readonly run: CoordinatorRun;
  readonly replayed: boolean;
  readonly message_id?: string;
}
