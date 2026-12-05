export interface DeviceBinding {
  readonly id: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly status: 'active' | 'revoked';
  readonly connectionGeneration: string;
  readonly boundAt: string;
  readonly revokedAt: string | null;
}

export interface DeviceConnection {
  readonly id: string;
  readonly bindingId: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly generation: string;
  readonly connectedAt: string;
  readonly lastHeartbeatAt: string;
  readonly closedAt: string | null;
  readonly closedReason: string | null;
}

export interface Device {
  readonly id: string;
  readonly ownerUserId: string;
  readonly name: string;
  readonly platform: string | null;
  readonly status: 'active' | 'revoked';
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly revokedAt: string | null;
  readonly bindings: readonly DeviceBinding[];
  readonly activeConnectionCount: number;
  readonly recentConnections: readonly DeviceConnection[];
}

export interface Pairing {
  readonly id: string;
  readonly code: string;
  readonly deviceName: string;
  readonly expiresAt: string;
}

export interface AgentClaimResult {
  readonly agent: {
    readonly id: string;
    readonly displayName: string;
    readonly organizationId: string;
  };
  readonly claimCode: {
    readonly id: string;
    readonly usedAt: string;
  };
  readonly device: Device;
  readonly binding: DeviceBinding;
  readonly connection: DeviceConnection;
}

export interface StreamEvent {
  readonly id: string;
  readonly streamKey: string;
  readonly seq: string;
  readonly type: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export type EventStreamScope =
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'inbox' };

export interface StreamPage {
  readonly streamKey: string;
  readonly events: readonly StreamEvent[];
  readonly nextCursor: string;
  readonly hasMore: boolean;
  readonly watermark: string;
  readonly membershipGeneration: string;
  readonly resetRequired: false;
}

export type DeliveryStatus =
  | 'pending'
  | 'claimed'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface Delivery {
  readonly id: string;
  readonly recipientUserId: string;
  readonly originKind: 'message' | 'task_assignment';
  readonly originId: string;
  readonly sourceMessageId: string | null;
  readonly roomId: string | null;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly claimId: string | null;
  readonly claimedByUserId: string | null;
  readonly claimedByDeviceId: string | null;
  readonly claimedByConnectionId: string | null;
  readonly claimedAt: string | null;
  readonly leaseExpiresAt: string | null;
  readonly nextAttemptAt: string | null;
  readonly lastError: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'LIMIT'
  | 'UNAVAILABLE'
  | 'NOT_IMPLEMENTED'
  | 'TARGET_INVALID'
  | 'MEMBERSHIP_GENERATION_STALE'
  | 'CLAIM_CONFLICT'
  | 'STALE_ATTEMPT'
  | 'DELIVERY_STATE_INVALID'
  | 'RESET_REQUIRED';

export class NetworkApiError extends Error {
  readonly code: ErrorCode | 'UNKNOWN';
  readonly status: number;
  readonly requestId: string | undefined;

  constructor(
    message: string,
    options: { code?: string; status: number; requestId?: string },
  ) {
    super(message);
    this.name = 'NetworkApiError';
    this.code = (options.code ?? 'UNKNOWN') as ErrorCode | 'UNKNOWN';
    this.status = options.status;
    this.requestId = options.requestId;
  }
}

export class NetworkTransportError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message);
    this.name = 'NetworkTransportError';
    if (options.cause !== undefined) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        configurable: true,
        writable: true,
      });
    }
  }
}

/** The host has no claimed device yet and must redeem an owner-issued code. */
export class DeviceNotClaimedError extends Error {
  constructor() {
    super(
      'Agent device is not claimed; call claimAgent() with an owner-issued claim code',
    );
    this.name = 'DeviceNotClaimedError';
  }
}
