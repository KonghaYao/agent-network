import { apiRequest } from '@/lib/api/client';
import type {
  CoordinatorBinding,
  CoordinatorMessageResponse,
  CoordinatorProactiveStatus,
  CoordinatorRun,
  CoordinatorSnapshot,
  CoordinatorWatch,
  CoordinatorWatchMode,
} from './types';

function base(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/coordinator`;
}

export function fetchCoordinatorSnapshot(projectId: string): Promise<CoordinatorSnapshot> {
  return apiRequest<CoordinatorSnapshot>(base(projectId));
}

export function enableCoordinator(
  projectId: string,
): Promise<{ readonly binding: CoordinatorBinding; readonly replayed: boolean }> {
  return apiRequest<{ binding: CoordinatorBinding; replayed: boolean }>(base(projectId), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function disableCoordinator(projectId: string): Promise<CoordinatorBinding> {
  return apiRequest<{ binding: CoordinatorBinding }>(base(projectId), {
    method: 'DELETE',
  }).then((body) => body.binding);
}

export function sendCoordinatorMessage(
  projectId: string,
  input: { readonly requestKey: string; readonly body: string },
): Promise<CoordinatorMessageResponse> {
  return apiRequest<CoordinatorMessageResponse>(`${base(projectId)}/messages`, {
    method: 'POST',
    body: JSON.stringify({ request_key: input.requestKey, body: input.body }),
  });
}

export function cancelCoordinatorRun(
  projectId: string,
  runId: string,
  reason?: string | null,
): Promise<CoordinatorRun> {
  return apiRequest<{ run: CoordinatorRun }>(
    `${base(projectId)}/runs/${encodeURIComponent(runId)}/cancel`,
    {
      method: 'POST',
      body: JSON.stringify(
        reason === undefined || reason === null ? {} : { cancel_reason: reason },
      ),
    },
  ).then((body) => body.run);
}

export function retryCoordinatorRun(
  projectId: string,
  runId: string,
): Promise<CoordinatorMessageResponse> {
  return apiRequest<CoordinatorMessageResponse>(
    `${base(projectId)}/runs/${encodeURIComponent(runId)}/retry`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export function setCoordinatorProactive(
  projectId: string,
  enabled: boolean,
): Promise<{
  readonly binding: CoordinatorBinding;
  readonly proactive: CoordinatorProactiveStatus;
}> {
  return apiRequest<{
    binding: CoordinatorBinding;
    proactive: CoordinatorProactiveStatus;
  }>(`${base(projectId)}/proactive`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  });
}

export function setCoordinatorWatch(
  projectId: string,
  roomId: string,
  input: { readonly enabled: boolean; readonly mode?: CoordinatorWatchMode },
): Promise<readonly CoordinatorWatch[]> {
  return apiRequest<{ watch: CoordinatorWatch; watches: readonly CoordinatorWatch[] }>(
    `${base(projectId)}/watches/${encodeURIComponent(roomId)}`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  ).then((body) => body.watches);
}
