import { useEffect, useMemo } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  INBOX_MAX_EVENTS,
  INBOX_MAX_PAGES,
  inboxPendingCountQueryOptions,
  inboxQueryOptions,
} from '../api/inbox';
import type { InboxCategory, InboxEvent } from '../api/types';

function flattenInbox(
  pages: readonly { readonly events: readonly InboxEvent[] }[],
): readonly InboxEvent[] {
  const seen = new Set<string>();
  const merged: InboxEvent[] = [];
  for (const page of pages) {
    for (const event of page.events) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      merged.push(event);
    }
  }
  // Events arrive oldest-first; the panel shows newest-first.
  return merged.reverse().slice(0, INBOX_MAX_EVENTS);
}

/**
 * The inbox endpoint only supports `afterSeq`, so reaching the newest events
 * means walking towards the head. The walk is bounded to ten pages (2,000
 * events); the footer tells the reader when the cap was hit.
 */
export function useInbox(category: InboxCategory, enabled = true) {
  const query = useInfiniteQuery(inboxQueryOptions(category, enabled));
  const pageCount = query.data?.pages.length ?? 0;
  const fetchNextPage = query.fetchNextPage;
  const hasNextPage = query.hasNextPage;
  const isFetchingNextPage = query.isFetchingNextPage;
  const isFetchNextPageError = query.isFetchNextPageError;

  useEffect(() => {
    if (!enabled || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (pageCount >= INBOX_MAX_PAGES) return;
    void fetchNextPage();
  }, [enabled, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError, pageCount]);

  const events = useMemo(() => flattenInbox(query.data?.pages ?? []), [query.data]);
  const pendingCount = query.data?.pages[0]?.pendingCount ?? 0;
  const capped = hasNextPage && pageCount >= INBOX_MAX_PAGES;

  return { ...query, events, pendingCount, capped };
}

export function useInboxPendingCount(enabled = true) {
  return useQuery({ ...inboxPendingCountQueryOptions(), enabled });
}
