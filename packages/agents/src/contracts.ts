export type AgentStatus = 'active' | 'disabled' | 'archived';
export type AgentManagementRole = 'owner' | 'manager';
export type AgentMyRole = AgentManagementRole | 'self';
export type AgentClaimStatus = 'claimed' | 'pending' | 'unclaimed';
export type AgentListScope = 'all' | 'owner' | 'manager';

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

export interface AgentAuditEntry {
  readonly id: string;
  readonly action: string;
  readonly actorUserId: string;
  readonly actorDisplayName: string | null;
  readonly result: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export const EMPTY_REVOCATION: AgentRevocationSummary = {
  identityBindings: 0,
  devices: 0,
  deviceBindings: 0,
  connections: 0,
  claimCodes: 0,
};
