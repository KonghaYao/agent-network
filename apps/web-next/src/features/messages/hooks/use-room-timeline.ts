import { useCallback, useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { roomTimelineQueryOptions } from '../api';
import { flattenTimeline } from '../lib/timeline-cache';
import { buildTimelineRows, type TimelineRow } from '../lib/timeline-rows';
import type { ChatMessage } from '../api/types';

interface UseRoomTimelineOptions {
  readonly roomId: string;
  readonly currentUserId: string;
  readonly unreadFromSeq: string | null;
  readonly unreadCount: number;
  readonly pending?: readonly ChatMessage[];
}

export function useRoomTimeline({
  roomId,
  currentUserId,
  unreadFromSeq,
  unreadCount,
  pending = [],
}: UseRoomTimelineOptions) {
  const query = useInfiniteQuery(roomTimelineQueryOptions(roomId));

  const messages = useMemo<ChatMessage[]>(
    () => [...flattenTimeline(query.data?.pages ?? []), ...pending],
    [pending, query.data],
  );

  const rows = useMemo<TimelineRow[]>(
    () =>
      buildTimelineRows(messages, {
        currentUserId,
        unreadFromSeq,
        unreadCount,
      }),
    [currentUserId, messages, unreadCount, unreadFromSeq],
  );

  const loadOlder = useCallback(() => {
    if (!query.hasNextPage || query.isFetchingNextPage) return;
    void query.fetchNextPage();
  }, [query]);

  return {
    ...query,
    messages,
    rows,
    loadOlder,
    hasOlder: query.hasNextPage,
    isLoadingOlder: query.isFetchingNextPage,
    olderError: query.isFetchNextPageError ? query.error : null,
  };
}
