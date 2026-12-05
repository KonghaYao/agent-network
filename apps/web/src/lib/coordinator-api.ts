import { ApiError, readCsrfToken, request } from './api.ts';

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
  | 'manual';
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

export interface CoordinatorPeer {
  readonly userId: string;
  readonly displayName: string | null;
  readonly kind: 'agent';
}

export interface CoordinatorSnapshot {
  readonly binding: CoordinatorBinding | null;
  readonly runs: readonly CoordinatorRun[];
  readonly watches: readonly CoordinatorWatch[];
  readonly coordinator: CoordinatorPeer | null;
}

export interface CoordinatorMessageResponse {
  readonly binding: CoordinatorBinding;
  readonly run: CoordinatorRun;
  readonly replayed: boolean;
  readonly message_id?: string;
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

function base(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/coordinator`;
}

export function getCoordinator(projectId: string): Promise<CoordinatorSnapshot> {
  return request<CoordinatorSnapshot>(base(projectId));
}

export async function enableCoordinator(
  projectId: string,
): Promise<{ binding: CoordinatorBinding; replayed: boolean }> {
  return post<{ binding: CoordinatorBinding; replayed: boolean }>(base(projectId), {});
}

export function sendCoordinatorMessage(
  projectId: string,
  input: { readonly requestKey: string; readonly body: string },
): Promise<CoordinatorMessageResponse> {
  return post<CoordinatorMessageResponse>(`${base(projectId)}/messages`, {
    request_key: input.requestKey,
    body: input.body,
  });
}

export async function getCoordinatorRun(
  projectId: string,
  runId: string,
): Promise<CoordinatorRun> {
  const body = await request<{ run: CoordinatorRun }>(
    `${base(projectId)}/runs/${encodeURIComponent(runId)}`,
  );
  return body.run;
}

export async function cancelCoordinatorRun(
  projectId: string,
  runId: string,
  reason?: string | null,
): Promise<CoordinatorRun> {
  const body = await post<{ run: CoordinatorRun }>(
    `${base(projectId)}/runs/${encodeURIComponent(runId)}/cancel`,
    reason === undefined || reason === null ? {} : { cancel_reason: reason },
  );
  return body.run;
}

export async function retryCoordinatorRun(
  projectId: string,
  runId: string,
): Promise<CoordinatorMessageResponse> {
  return post<CoordinatorMessageResponse>(
    `${base(projectId)}/runs/${encodeURIComponent(runId)}/retry`,
    {},
  );
}

export async function setCoordinatorWatch(
  projectId: string,
  roomId: string,
  input: { readonly enabled: boolean; readonly mode?: CoordinatorWatchMode },
): Promise<readonly CoordinatorWatch[]> {
  const body = await request<{ watch: CoordinatorWatch; watches: CoordinatorWatch[] }>(
    `${base(projectId)}/watches/${encodeURIComponent(roomId)}`,
    {
      method: 'PUT',
      headers: mutationHeaders(),
      body: JSON.stringify(input.mode === undefined ? input : { ...input, mode: input.mode }),
    },
  );
  return body.watches;
}
