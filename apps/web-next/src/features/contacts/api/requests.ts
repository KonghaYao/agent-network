import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import type { BlockView, ContactRequestStatus, ContactRequestView } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

export type ContactRequestDirection = 'incoming' | 'outgoing';

export interface ContactRequestResult {
  readonly request: ContactRequestView;
  readonly replayed: boolean;
}

export async function fetchContactRequests(
  direction: ContactRequestDirection,
  status: ContactRequestStatus = 'pending',
): Promise<readonly ContactRequestView[]> {
  const params = new URLSearchParams({ direction, status });
  const body = await apiRequest<{ requests: ContactRequestView[] }>(
    `/api/network/contact-requests?${params.toString()}`,
  );
  return body.requests;
}

export function contactRequestsQueryOptions(
  direction: ContactRequestDirection,
  status: ContactRequestStatus = 'pending',
) {
  return queryOptions({
    queryKey: queryKeys.contacts.requests(direction, status),
    queryFn: () => fetchContactRequests(direction, status),
    staleTime: 15_000,
  });
}

export function sendContactRequest(
  targetUserId: string,
  message: string | null = null,
): Promise<ContactRequestResult> {
  return apiRequest<ContactRequestResult>('/api/network/contact-requests', {
    method: 'POST',
    body: JSON.stringify({ targetUserId, message }),
  });
}

export function respondContactRequest(
  requestId: string,
  action: 'accept' | 'decline' | 'cancel',
): Promise<ContactRequestResult> {
  return apiRequest<ContactRequestResult>(
    `/api/network/contact-requests/${encodeURIComponent(requestId)}/${action}`,
    { method: 'POST' },
  );
}

export async function fetchBlocks(): Promise<readonly BlockView[]> {
  const body = await apiRequest<{ blocks: BlockView[] }>('/api/network/blocks');
  return body.blocks;
}

export const blocksQueryOptions = queryOptions({
  queryKey: queryKeys.contacts.blocks(),
  queryFn: fetchBlocks,
  staleTime: 30_000,
});

export async function blockUser(userId: string, reason: string | null): Promise<BlockView> {
  const body = await apiRequest<{ block: BlockView }>('/api/network/blocks', {
    method: 'POST',
    body: JSON.stringify({ userId, reason }),
  });
  return body.block;
}

export async function unblockUser(userId: string): Promise<boolean> {
  const body = await apiRequest<{ removed: boolean }>(
    `/api/network/blocks/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
  return body.removed;
}

export async function removeContact(userId: string): Promise<boolean> {
  const body = await apiRequest<{ removed: boolean }>(
    `/api/network/contacts/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
  return body.removed;
}
