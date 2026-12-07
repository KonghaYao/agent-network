import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';

/** Run and watch state only affects the requester's snapshot. */
export async function invalidateCoordinatorSnapshot(
  queryClient: QueryClient,
  projectId: string,
): Promise<void> {
  await queryClient.invalidateQueries({
    queryKey: queryKeys.coordinator.snapshot(projectId),
  });
}

/**
 * Enable/disable creates or revokes the Coordinator Agent, project membership
 * and direct room, so the project, room list and directory all change.
 */
export async function invalidateCoordinatorBinding(
  queryClient: QueryClient,
  projectId: string,
): Promise<void> {
  await Promise.all([
    invalidateCoordinatorSnapshot(queryClient, projectId),
    queryClient.invalidateQueries({ queryKey: queryKeys.projects.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.directory.candidates() }),
  ]);
}
