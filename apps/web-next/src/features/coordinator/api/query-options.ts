import { queryOptions } from '@tanstack/react-query';
import { fetchCoordinatorSnapshot } from '@/features/coordinator/api/coordinator';
import { findActiveRun } from '@/features/coordinator/lib/coordinator-rules';
import { queryKeys } from '@/lib/query/keys';

const ACTIVE_POLL_MS = 5_000;
const IDLE_POLL_MS = 30_000;

export function coordinatorSnapshotQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.coordinator.snapshot(projectId),
    queryFn: () => fetchCoordinatorSnapshot(projectId),
    staleTime: 4_000,
    refetchInterval: (query) => {
      const snapshot = query.state.data;
      if (snapshot === undefined) return IDLE_POLL_MS;
      return findActiveRun(snapshot.runs) === null ? IDLE_POLL_MS : ACTIVE_POLL_MS;
    },
  });
}
