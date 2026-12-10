import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { eligibleAgentsQueryOptions, meetingsQueryOptions } from '../api/query-options';

export function useMeetings(parentRoomId: string, status: 'active' | 'archived') {
  return useInfiniteQuery(meetingsQueryOptions(parentRoomId, status));
}

export function useEligibleAgents(parentRoomId: string) {
  return useQuery(eligibleAgentsQueryOptions(parentRoomId));
}
