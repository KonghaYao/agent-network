import type { DbExecutor } from '@webots/db';

export type AgentStatus = 'active' | 'disabled' | 'archived';
export type AgentManagementRole = 'owner' | 'manager';
export type AgentMyRole = AgentManagementRole | 'self';
export type AgentClaimStatus = 'claimed' | 'pending' | 'unclaimed';
export type AgentListScope = 'all' | 'owner' | 'manager';
export type ClaimCodeStatus = 'active' | 'used' | 'revoked' | 'expired';
export type AgentTransferStatus =
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'cancelled'
  | 'expired';

export interface AgentProfileView {
  readonly runtimeKind: string;
  readonly runtimeRef: string | null;
  readonly description: string | null;
  readonly capabilities: Readonly<Record<string, unknown>>;
}

export interface AgentOwnerView {
  readonly userId: string;
  readonly displayName: string;
  readonly status: string;
  readonly since: string;
}

export interface AgentManagerView {
  readonly userId: string;
  readonly displayName: string;
  readonly status: string;
  readonly since: string;
}

/**
 * One Agent as seen by an owner/manager or by the Agent itself. `owner`,
 * `managers` and `deviceCount` are redacted for self reads; no credential,
 * identity subject or token is ever included.
 */
export interface AgentView {
  readonly id: string;
  readonly kind: 'agent';
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly description: string | null;
  readonly status: AgentStatus;
  readonly myRole: AgentMyRole;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly disabledAt: string | null;
  readonly archivedAt: string | null;
  /** Pause is independent from users.status; paused Agents keep identities/devices. */
  readonly suspendedAt: string | null;
  readonly suspendedReason: string | null;
  readonly profile: AgentProfileView;
  readonly owner: AgentOwnerView | null;
  readonly managers: readonly AgentManagerView[];
  readonly deviceCount: number | null;
  readonly claimStatus: AgentClaimStatus;
}

export interface ListAgentsInput {
  readonly scope?: AgentListScope;
  readonly includeArchived?: boolean;
}

export interface CreateAgentInput {
  readonly requestId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly avatarUrl?: string | null;
  readonly runtimeKind?: string;
  readonly runtimeRef?: string | null;
}

export interface ConfigureAgentInput {
  readonly requestId: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly avatarUrl?: string | null;
  readonly runtimeKind?: string;
  readonly runtimeRef?: string | null;
}

export interface DelegateManagerInput {
  readonly requestId: string;
  readonly managerUserId: string;
}

export interface AgentReasonInput {
  readonly reason?: string | null;
}

export interface CreateClaimCodeInput {
  readonly requestId: string;
  readonly ttlSeconds?: number;
}

/**
 * Owner/manager-facing claim code metadata. The plaintext code is returned
 * once from create and never appears in this view.
 */
export interface ClaimCodeView {
  readonly id: string;
  readonly agentId: string;
  readonly createdByUserId: string;
  readonly status: ClaimCodeStatus;
  readonly expiresAt: string;
  readonly usedAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface CreateClaimCodeResult {
  readonly claimCode: ClaimCodeView;
  /** Returned exactly once; only the SHA-256 digest is stored. */
  readonly code: string;
}

export interface ConfirmAgentClaimInput {
  readonly code: string;
  readonly deviceName: string;
  readonly platform?: string | null;
}

/** The verified Logto M2M caller; no local user exists before this claim. */
export interface AgentClaimIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly organizationId: string;
  readonly scopes: readonly string[];
}

export interface ClaimedAgentView {
  readonly id: string;
  readonly displayName: string;
  readonly organizationId: string;
}

export interface ClaimedDeviceView {
  readonly id: string;
  readonly ownerUserId: string;
  readonly name: string;
  readonly platform: string | null;
  readonly status: 'active' | 'revoked';
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly revokedAt: string | null;
}

export interface ClaimedDeviceBindingView {
  readonly id: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly status: 'active' | 'revoked';
  readonly connectionGeneration: string;
  readonly boundAt: string;
  readonly revokedAt: string | null;
}

export interface ClaimedConnectionView {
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

export interface ConfirmAgentClaimResult {
  readonly agent: ClaimedAgentView;
  readonly claimCode: {
    readonly id: string;
    readonly usedAt: string;
  };
  readonly device: ClaimedDeviceView;
  readonly binding: ClaimedDeviceBindingView;
  readonly connection: ClaimedConnectionView;
}

export interface AgentDeviceRevocation {
  readonly devices: number;
  readonly deviceBindings: number;
  readonly connections: number;
}

/**
 * Transaction-scoped device operations implemented by the Network device
 * service. The claim use case owns the surrounding transaction so binding,
 * code consumption, device revocation and provisioning commit atomically.
 */
export interface AgentDevicePort {
  provisionAgentDevice(
    tx: DbExecutor,
    input: {
      readonly agentUserId: string;
      readonly name: string;
      readonly platform: string | null;
    },
  ): Promise<{
    readonly device: ClaimedDeviceView;
    readonly binding: ClaimedDeviceBindingView;
    readonly connection: ClaimedConnectionView;
  }>;
  revokeAgentDevices(
    tx: DbExecutor,
    input: {
      readonly agentUserId: string;
      readonly actorUserId: string;
      readonly reason: string;
    },
  ): Promise<AgentDeviceRevocation>;
}

export interface AgentRevocationSummary {
  readonly identityBindings: number;
  readonly devices: number;
  readonly deviceBindings: number;
  readonly connections: number;
  readonly claimCodes: number;
}

export interface CreateAgentResult {
  readonly agent: AgentView;
  readonly replayed: boolean;
}

export interface ConfigureAgentResult {
  readonly agent: AgentView;
  readonly replayed: boolean;
}

export interface DelegateManagerResult {
  readonly manager: AgentManagerView;
  readonly replayed: boolean;
}

export interface RemoveManagerResult {
  readonly removed: true;
  readonly managerUserId: string;
}

export interface AgentStateResult {
  readonly agent: AgentView;
  readonly changed: boolean;
  readonly revoked: AgentRevocationSummary;
  readonly requiresClaim: boolean;
}

export interface AgentAvailabilityResult {
  readonly agent: AgentView;
  readonly changed: boolean;
}

/**
 * A two-sided ownership transfer. The current owner proposes and is recorded
 * as having confirmed at that moment; the target owner accepts or rejects.
 * Acceptance requires both confirmations, which satisfies the 0008 shape
 * constraint without a separate "from owner confirms" round trip.
 */
export interface AgentTransferView {
  readonly id: string;
  readonly agentId: string;
  readonly fromOwnerUserId: string;
  readonly fromOwnerDisplayName: string;
  readonly toOwnerUserId: string;
  readonly toOwnerDisplayName: string;
  readonly requestedByUserId: string;
  readonly status: AgentTransferStatus;
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly fromConfirmedAt: string | null;
  readonly toConfirmedAt: string | null;
  readonly resolvedAt: string | null;
  readonly resolvedByUserId: string | null;
}

export interface CreateAgentTransferInput {
  readonly requestId: string;
  readonly toOwnerUserId: string;
  readonly ttlSeconds?: number;
}

export interface AgentTransferDecisionInput {
  readonly requestId: string;
}

export interface CreateAgentTransferResult {
  readonly transfer: AgentTransferView;
  readonly replayed: boolean;
}

export interface AgentTransferResult {
  readonly transfer: AgentTransferView;
  readonly replayed: boolean;
}

export interface AgentAuditEntry {
  readonly id: string;
  readonly action: string;
  readonly actorUserId: string;
  readonly actorDisplayName: string | null;
  readonly result: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

/**
 * A pending ownership transfer addressed to the current human. The target is
 * not an owner/manager yet, so it cannot read the Agent detail before
 * accepting; this projection carries the only Agent information it needs.
 */
export interface IncomingAgentTransferView {
  readonly transfer: AgentTransferView;
  readonly agentDisplayName: string;
}

/** Active human organization members usable as manager/transfer targets. */
export interface OrganizationPersonView {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export const EMPTY_REVOCATION: AgentRevocationSummary = {
  identityBindings: 0,
  devices: 0,
  deviceBindings: 0,
  connections: 0,
  claimCodes: 0,
};
