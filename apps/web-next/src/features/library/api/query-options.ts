import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';
import {
  fetchProjectFileHistory,
  listProjectEntries,
  readProjectFile,
  searchProjectFiles,
  LIBRARY_HISTORY_LIMIT,
  LIBRARY_PAGE_LIMIT,
} from './library';

export const LIBRARY_PREVIEW_LIMIT = 8;

export interface LibrarySearchCriteria {
  readonly query?: string;
  readonly pathPrefix?: string;
}

export function fetchProjectEntries(projectId: string, path = '/', limit = LIBRARY_PREVIEW_LIMIT) {
  return listProjectEntries(projectId, { path, limit });
}

/** Shared by the project right panel; mutations invalidate `library.all`. */
export function projectEntriesQueryOptions(
  projectId: string,
  path = '/',
  limit = LIBRARY_PREVIEW_LIMIT,
) {
  return queryOptions({
    queryKey: queryKeys.library.entries(projectId, path, limit),
    queryFn: () => fetchProjectEntries(projectId, path, limit),
    staleTime: 30_000,
  });
}

export function libraryListQueryOptions(
  projectId: string,
  path: string,
  limit = LIBRARY_PAGE_LIMIT,
) {
  return infiniteQueryOptions({
    queryKey: queryKeys.library.list(projectId, path, limit),
    queryFn: ({ pageParam }) =>
      listProjectEntries(projectId, {
        path,
        limit,
        ...(pageParam === null ? {} : { cursor: pageParam }),
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => (lastPage.eof ? undefined : (lastPage.nextCursor ?? undefined)),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}

export function librarySearchQueryOptions(
  projectId: string,
  criteria: LibrarySearchCriteria,
  limit = LIBRARY_PAGE_LIMIT,
) {
  const criteriaKey = JSON.stringify([criteria.query ?? null, criteria.pathPrefix ?? null]);
  return infiniteQueryOptions({
    queryKey: queryKeys.library.search(projectId, criteriaKey, limit),
    queryFn: ({ pageParam }) =>
      searchProjectFiles(projectId, {
        ...criteria,
        limit,
        ...(pageParam === null ? {} : { cursor: pageParam }),
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => (lastPage.eof ? undefined : (lastPage.nextCursor ?? undefined)),
    staleTime: 10_000,
  });
}

export function fileQueryOptions(projectId: string, fileId: string, versionId: string | null) {
  return queryOptions({
    queryKey: queryKeys.library.file(projectId, fileId, versionId),
    queryFn: () => readProjectFile(projectId, fileId, versionId === null ? undefined : versionId),
    staleTime: 10_000,
  });
}

export function fileHistoryQueryOptions(
  projectId: string,
  fileId: string,
  limit = LIBRARY_HISTORY_LIMIT,
) {
  return infiniteQueryOptions({
    queryKey: queryKeys.library.history(projectId, fileId, limit),
    queryFn: ({ pageParam }) =>
      fetchProjectFileHistory(projectId, fileId, {
        limit,
        ...(pageParam === null ? {} : { cursor: pageParam }),
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => (lastPage.eof ? undefined : (lastPage.nextCursor ?? undefined)),
    staleTime: 10_000,
  });
}
