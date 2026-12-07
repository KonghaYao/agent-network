import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';

/**
 * Task writes affect the shared project task list (Board + right panel), the
 * detail cache, My Tasks, project activity and the project's `updatedAt`.
 * Library is untouched.
 */
export async function invalidateTaskSurfaces(
  queryClient: QueryClient,
  projectId: string | null,
): Promise<void> {
  const invalidations = [
    queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.projects.all, exact: false }),
  ];
  if (projectId !== null) {
    invalidations.push(
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(projectId) }),
    );
  }
  await Promise.all(invalidations);
}

/** Hide/unhide only needs task lists and the single task cache. */
export async function invalidateTaskLists(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
}
