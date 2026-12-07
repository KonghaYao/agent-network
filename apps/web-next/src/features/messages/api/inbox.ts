import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import { queryKeys } from '@/lib/query/keys';
import type { InboxCategory, InboxPage, InboxPageInput } from './types';

export const INBOX_PAGE_SIZE = 200;
/** The inbox is a read-only mirror; keep the auto-page walk bounded. */
export const INBOX_MAX_PAGES = 10;
export const INBOX_MAX_EVENTS = INBOX_PAGE_SIZE * INBOX_MAX_PAGES;

/**
 * `/api/network/inbox` returns events in ascending `stream_seq` order and only
 * supports `afterSeq`; there is no `beforeSeq`. Newest events therefore live in
 * the later pages, and the panel reverses the merged list for display.
 */
export function listInbox(input: InboxPageInput = {}): Promise<InboxPage> {
  const params = new URLSearchParams();
  if (input.category !== undefined) params.set('category', input.category);
  if (input.afterSeq !== undefined) params.set('afterSeq', input.afterSeq);
  params.set('limit', String(input.limit ?? INBOX_PAGE_SIZE));
  return apiRequest<InboxPage>(`/api/network/inbox?${params.toString()}`, {
    signal: input.signal,
  });
}

export function inboxQueryOptions(category: InboxCategory, enabled = true) {
  return infiniteQueryOptions({
    queryKey: queryKeys.inbox.category(category),
    queryFn: ({ pageParam, signal }) =>
      listInbox({
        category,
        ...(pageParam === null ? {} : { afterSeq: pageParam }),
        limit: INBOX_PAGE_SIZE,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor !== null ? lastPage.nextCursor : undefined,
    staleTime: 10_000,
    refetchInterval: 20_000,
    enabled,
  });
}

/**
 * Header badge. Fetching one pending event is enough because the server returns
 * `pendingCount` with every inbox page.
 */
export function inboxPendingCountQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.inbox.pendingCount(),
    queryFn: () => listInbox({ category: 'pending', limit: 1 }),
    select: (page: InboxPage) => page.pendingCount,
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
}
