import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';
import { listMessages, listPins, listSentDeliveries } from './messages';

export const TIMELINE_PAGE_SIZE = 30;
export const TIMELINE_HISTORY_PAGE_SIZE = 50;
export const TIMELINE_MAX_OLDER_PAGES = 50;
export const DELIVERIES_ACTIVE_POLL_MS = 5_000;
export const DELIVERIES_IDLE_POLL_MS = 30_000;

/**
 * pages[0] is the newest page. `fetchNextPage` only walks towards older
 * history; newer messages are merged into pages[0] by `useRoomSync`.
 */
export function roomTimelineQueryOptions(roomId: string) {
  return infiniteQueryOptions({
    queryKey: queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE),
    queryFn: ({ pageParam, signal }) =>
      listMessages(
        roomId,
        pageParam === null
          ? { limit: TIMELINE_PAGE_SIZE, signal }
          : { beforeSeq: pageParam, limit: TIMELINE_HISTORY_PAGE_SIZE, signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor !== null ? lastPage.nextCursor : undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function roomPinsQueryOptions(roomId: string) {
  return queryOptions({
    queryKey: queryKeys.messages.pins(roomId),
    queryFn: () => listPins(roomId),
    staleTime: 20_000,
    refetchInterval: 30_000,
  });
}

/**
 * Only messages sent by the current user come back. Active delivery states get
 * a faster poll so claim/report/complete is visible without a manual refresh.
 */
export function roomDeliveriesQueryOptions(roomId: string) {
  return queryOptions({
    queryKey: queryKeys.messages.deliveries(roomId),
    queryFn: () => listSentDeliveries(roomId),
    staleTime: DELIVERIES_ACTIVE_POLL_MS,
    refetchInterval: (query) => {
      const deliveries = query.state.data;
      const active = deliveries?.some(
        (delivery) => delivery.status === 'pending' || delivery.status === 'claimed',
      );
      return active === true ? DELIVERIES_ACTIVE_POLL_MS : DELIVERIES_IDLE_POLL_MS;
    },
  });
}
