import { ApiError, readCsrfToken, request } from './api.ts';

export type AgentStatus = 'active' | 'disabled' | 'archived';
export type AgentMyRole = 'owner' | 'manager' | 'self';
export type AgentClaimStatus = 'claimed' | 'pending' | 'unclaimed';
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
  readonly suspendedAt: string | null;
  readonly suspendedReason: string | null;
  readonly profile: AgentProfileView;
  readonly owner: AgentOwnerView | null;
  readonly managers: readonly AgentManagerView[];
  readonly deviceCount: number | null;
  readonly claimStatus: AgentClaimStatus;
}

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
  /** Plaintext is returned by this response only. */
  readonly code: string;
}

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

export interface IncomingAgentTransferView {
  readonly transfer: AgentTransferView;
  readonly agentDisplayName: string;
}

export interface OrganizationPersonView {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export interface AgentRevocationSummary {
  readonly identityBindings: number;
  readonly devices: number;
  readonly deviceBindings: number;
  readonly connections: number;
  readonly claimCodes: number;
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

export interface AgentAuditEntry {
  readonly id: string;
  readonly action: string;
  readonly actorUserId: string;
  readonly actorDisplayName: string | null;
  readonly result: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface CreateAgentInput {
  readonly name: string;
  readonly description?: string | null;
  readonly avatarUrl?: string | null;
  readonly runtimeKind?: string;
  readonly runtimeRef?: string | null;
}

export interface ConfigureAgentInput {
  readonly name?: string;
  readonly description?: string | null;
  readonly avatarUrl?: string | null;
  readonly runtimeKind?: string;
  readonly runtimeRef?: string | null;
}

export function newRequestId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`.slice(0, 64);
}

function mutationHeaders(): Record<string, string> {
  const csrf = readCsrfToken();
  if (csrf === null) throw new ApiError(403, 'FORBIDDEN', '缺少 CSRF 令牌，请刷新页面');
  return { 'x-csrf-token': csrf };
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    headers: mutationHeaders(),
    body: JSON.stringify(body),
  });
}

function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'PATCH',
    headers: mutationHeaders(),
    body: JSON.stringify(body),
  });
}

function remove<T>(path: string): Promise<T> {
  return request<T>(path, { method: 'DELETE', headers: mutationHeaders() });
}

export async function listAgents(input: {
  readonly scope?: 'all' | 'owner' | 'manager';
  readonly includeArchived?: boolean;
} = {}): Promise<readonly AgentView[]> {
  const params = new URLSearchParams();
  if (input.scope !== undefined) params.set('scope', input.scope);
  if (input.includeArchived !== undefined) {
    params.set('includeArchived', String(input.includeArchived));
  }
  const query = params.size === 0 ? '' : `?${params.toString()}`;
  const body = await request<{ agents: AgentView[] }>(`/api/agents${query}`);
  return body.agents;
}

export function listOrganizationPeople(): Promise<readonly OrganizationPersonView[]> {
  return request<{ people: OrganizationPersonView[] }>('/api/agents/people').then(
    (body) => body.people,
  );
}

export function listIncomingTransfers(): Promise<readonly IncomingAgentTransferView[]> {
  return request<{ transfers: IncomingAgentTransferView[] }>(
    '/api/agents/transfers/incoming',
  ).then((body) => body.transfers);
}

export function getAgent(agentId: string): Promise<AgentView> {
  return request<{ agent: AgentView }>(
    `/api/agents/${encodeURIComponent(agentId)}`,
  ).then((body) => body.agent);
}

export function createAgent(input: CreateAgentInput): Promise<AgentView> {
  return post<{ agent: AgentView }>('/api/agents', {
    requestId: newRequestId('agent-create'),
    ...input,
  }).then((body) => body.agent);
}

export function configureAgent(
  agentId: string,
  input: ConfigureAgentInput,
): Promise<AgentView> {
  return patch<{ agent: AgentView }>(
    `/api/agents/${encodeURIComponent(agentId)}`,
    { requestId: newRequestId('agent-configure'), ...input },
  ).then((body) => body.agent);
}

export function delegateManager(
  agentId: string,
  managerUserId: string,
): Promise<AgentManagerView> {
  return post<{ manager: AgentManagerView }>(
    `/api/agents/${encodeURIComponent(agentId)}/managers`,
    { requestId: newRequestId('agent-manager'), managerUserId },
  ).then((body) => body.manager);
}

export function removeManager(agentId: string, managerUserId: string): Promise<void> {
  return remove<{ removed: true }>(
    `/api/agents/${encodeURIComponent(agentId)}/managers/${encodeURIComponent(managerUserId)}`,
  ).then(() => undefined);
}

export function listClaimCodes(agentId: string): Promise<readonly ClaimCodeView[]> {
  return request<{ claimCodes: ClaimCodeView[] }>(
    `/api/agents/${encodeURIComponent(agentId)}/claim-codes`,
  ).then((body) => body.claimCodes);
}

export function createClaimCode(agentId: string): Promise<CreateClaimCodeResult> {
  return post<CreateClaimCodeResult>(
    `/api/agents/${encodeURIComponent(agentId)}/claim-codes`,
    { requestId: newRequestId('agent-claim-code') },
  );
}

export function revokeClaimCode(
  agentId: string,
  claimCodeId: string,
): Promise<ClaimCodeView> {
  return remove<{ claimCode: ClaimCodeView }>(
    `/api/agents/${encodeURIComponent(agentId)}/claim-codes/${encodeURIComponent(claimCodeId)}`,
  ).then((body) => body.claimCode);
}

export function listTransferRequests(
  agentId: string,
  status?: AgentTransferStatus,
): Promise<readonly AgentTransferView[]> {
  const query = status === undefined ? '' : `?status=${encodeURIComponent(status)}`;
  return request<{ transfers: AgentTransferView[] }>(
    `/api/agents/${encodeURIComponent(agentId)}/transfer-requests${query}`,
  ).then((body) => body.transfers);
}

export function createTransferRequest(
  agentId: string,
  toOwnerUserId: string,
): Promise<AgentTransferView> {
  return post<{ transfer: AgentTransferView }>(
    `/api/agents/${encodeURIComponent(agentId)}/transfer-requests`,
    { requestId: newRequestId('agent-transfer'), toOwnerUserId },
  ).then((body) => body.transfer);
}

export function acceptTransferRequest(
  agentId: string,
  transferId: string,
): Promise<AgentTransferView> {
  return post<{ transfer: AgentTransferView }>(
    `/api/agents/${encodeURIComponent(agentId)}/transfer-requests/${encodeURIComponent(transferId)}/accept`,
    { requestId: newRequestId('agent-transfer-accept') },
  ).then((body) => body.transfer);
}

export function rejectTransferRequest(
  agentId: string,
  transferId: string,
): Promise<AgentTransferView> {
  return post<{ transfer: AgentTransferView }>(
    `/api/agents/${encodeURIComponent(agentId)}/transfer-requests/${encodeURIComponent(transferId)}/reject`,
    { requestId: newRequestId('agent-transfer-reject') },
  ).then((body) => body.transfer);
}

export function cancelTransferRequest(
  agentId: string,
  transferId: string,
): Promise<AgentTransferView> {
  return post<{ transfer: AgentTransferView }>(
    `/api/agents/${encodeURIComponent(agentId)}/transfer-requests/${encodeURIComponent(transferId)}/cancel`,
    { requestId: newRequestId('agent-transfer-cancel') },
  ).then((body) => body.transfer);
}

export function pauseAgent(agentId: string, reason?: string): Promise<AgentAvailabilityResult> {
  return post<AgentAvailabilityResult>(
    `/api/agents/${encodeURIComponent(agentId)}/pause`,
    reason === undefined || reason.trim() === '' ? {} : { reason },
  );
}

export function resumeAgent(agentId: string): Promise<AgentAvailabilityResult> {
  return post<AgentAvailabilityResult>(
    `/api/agents/${encodeURIComponent(agentId)}/resume`,
    {},
  );
}

export function disableAgent(agentId: string, reason?: string): Promise<AgentStateResult> {
  return post<AgentStateResult>(
    `/api/agents/${encodeURIComponent(agentId)}/disable`,
    reason === undefined || reason.trim() === '' ? {} : { reason },
  );
}

export function restoreAgent(agentId: string): Promise<AgentStateResult> {
  return post<AgentStateResult>(
    `/api/agents/${encodeURIComponent(agentId)}/restore`,
    {},
  );
}

export function archiveAgent(agentId: string, reason?: string): Promise<AgentStateResult> {
  return post<AgentStateResult>(
    `/api/agents/${encodeURIComponent(agentId)}/archive`,
    reason === undefined || reason.trim() === '' ? {} : { reason },
  );
}

export function listAgentAudit(
  agentId: string,
  limit = 20,
): Promise<readonly AgentAuditEntry[]> {
  return request<{ audit: AgentAuditEntry[] }>(
    `/api/agents/${encodeURIComponent(agentId)}/audit?limit=${String(limit)}`,
  ).then((body) => body.audit);
}
