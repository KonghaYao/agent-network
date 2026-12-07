import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';

async function invalidateProjectQueries(
  queryClient: QueryClient,
  _projectId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.projects.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.library.all }),
  ]);
}

/** Role and invitation changes affect membership metadata but not the rooms. */
export async function invalidateProjectMembership(
  queryClient: QueryClient,
  projectId: string,
): Promise<void> {
  await invalidateProjectQueries(queryClient, projectId);
}

/**
 * Removal also revokes project-group membership and task assignments, so the
 * room list and message surfaces must be refreshed as well.
 */
export async function invalidateProjectMemberRemoval(
  queryClient: QueryClient,
  projectId: string,
): Promise<void> {
  await Promise.all([
    invalidateProjectQueries(queryClient, projectId),
    queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all }),
  ]);
}

export async function invalidateAcceptedInvitation(
  queryClient: QueryClient,
  _projectId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.projects.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.library.all }),
  ]);
}
