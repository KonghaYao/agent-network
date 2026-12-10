import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';
import { fetchEligibleAgents, fetchMeeting, fetchMeetings } from './meetings';

export function meetingsQueryOptions(parentRoomId: string, status: 'active' | 'archived') {
  return infiniteQueryOptions({
    queryKey: queryKeys.meetings.list(parentRoomId, status),
    queryFn: ({ pageParam }) => fetchMeetings(parentRoomId, status, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => (page.hasMore ? page.nextCursor : undefined),
  });
}

export function meetingDetailQueryOptions(meetingId: string) {
  return queryOptions({
    queryKey: queryKeys.meetings.detail(meetingId),
    queryFn: () => fetchMeeting(meetingId),
    staleTime: 10_000,
  });
}

export function eligibleAgentsQueryOptions(parentRoomId: string) {
  return queryOptions({
    queryKey: queryKeys.meetings.eligibleAgents(parentRoomId),
    queryFn: () => fetchEligibleAgents(parentRoomId),
    staleTime: 30_000,
  });
}
