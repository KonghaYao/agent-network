import { apiRequest } from '@/lib/api/client';
import type {
  FileHistoryResult,
  FileListResult,
  FileMoveResult,
  FileReadResult,
  FileSearchResult,
  FileShareResult,
  FileSpaceView,
  FileWriteResult,
} from '@/lib/api/types';

/** HTTP defaults are 50; the server caps both listing and search at 200. */
export const LIBRARY_PAGE_LIMIT = 50;
export const LIBRARY_PAGE_MAX = 200;
export const LIBRARY_HISTORY_LIMIT = 50;

export interface ListEntriesInput {
  readonly path?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface SearchFilesInput {
  readonly query?: string;
  readonly pathPrefix?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface WriteTextInput {
  readonly requestId: string;
  readonly path?: string;
  readonly fileId?: string;
  readonly baseVersion?: string;
  readonly text: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

function filesBase(projectId: string): string {
  return `/api/files/projects/${encodeURIComponent(projectId)}`;
}

export function listProjectEntries(
  projectId: string,
  input: ListEntriesInput = {},
): Promise<FileListResult> {
  const params = new URLSearchParams();
  if (input.path !== undefined) params.set('path', input.path);
  if (input.cursor !== undefined) params.set('cursor', input.cursor);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  const suffix = params.size === 0 ? '' : `?${params.toString()}`;
  return apiRequest<FileListResult>(`${filesBase(projectId)}/entries${suffix}`);
}

export function searchProjectFiles(
  projectId: string,
  input: SearchFilesInput,
): Promise<FileSearchResult> {
  const params = new URLSearchParams();
  if (input.query !== undefined && input.query !== '') params.set('q', input.query);
  if (input.pathPrefix !== undefined) params.set('path_prefix', input.pathPrefix);
  if (input.metadata !== undefined) params.set('metadata', JSON.stringify(input.metadata));
  if (input.cursor !== undefined) params.set('cursor', input.cursor);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  return apiRequest<FileSearchResult>(`${filesBase(projectId)}/search?${params.toString()}`);
}

export function readProjectFile(
  projectId: string,
  fileId: string,
  versionId?: string,
): Promise<FileReadResult> {
  const params = new URLSearchParams();
  if (versionId !== undefined) params.set('version_id', versionId);
  const suffix = params.size === 0 ? '' : `?${params.toString()}`;
  return apiRequest<FileReadResult>(
    `${filesBase(projectId)}/files/${encodeURIComponent(fileId)}${suffix}`,
  );
}

export function writeProjectText(
  projectId: string,
  input: WriteTextInput,
): Promise<FileWriteResult> {
  return apiRequest<FileWriteResult>(`${filesBase(projectId)}/writes`, {
    method: 'POST',
    body: JSON.stringify({
      request_id: input.requestId,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.fileId === undefined ? {} : { file_id: input.fileId }),
      ...(input.baseVersion === undefined ? {} : { base_version: input.baseVersion }),
      text: input.text,
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    }),
  });
}

export function moveProjectFile(
  projectId: string,
  fileId: string,
  input: { readonly path: string; readonly expectedRevision: number },
): Promise<FileMoveResult> {
  return apiRequest<FileMoveResult>(`${filesBase(projectId)}/files/${encodeURIComponent(fileId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ path: input.path, expected_revision: input.expectedRevision }),
  });
}

export function fetchProjectFileHistory(
  projectId: string,
  fileId: string,
  input: { readonly cursor?: string; readonly limit?: number } = {},
): Promise<FileHistoryResult> {
  const params = new URLSearchParams();
  if (input.cursor !== undefined) params.set('cursor', input.cursor);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  const suffix = params.size === 0 ? '' : `?${params.toString()}`;
  return apiRequest<FileHistoryResult>(
    `${filesBase(projectId)}/files/${encodeURIComponent(fileId)}/versions${suffix}`,
  );
}

export function retryProjectLibrary(projectId: string): Promise<FileSpaceView> {
  return apiRequest<{ space: FileSpaceView }>(`${filesBase(projectId)}/library/retry`, {
    method: 'POST',
    body: JSON.stringify({}),
  }).then((body) => body.space);
}

export function createProjectFileShare(
  projectId: string,
  fileId: string,
  versionId?: string,
): Promise<FileShareResult> {
  return apiRequest<FileShareResult>(
    `${filesBase(projectId)}/files/${encodeURIComponent(fileId)}/shares`,
    {
      method: 'POST',
      body: JSON.stringify(versionId === undefined ? {} : { version_id: versionId }),
    },
  );
}

export function revokeFileShare(shareId: string): Promise<{ shareId: string; revokedAt: string }> {
  return apiRequest<{ shareId: string; revokedAt: string }>(
    `/api/files/shares/${encodeURIComponent(shareId)}`,
    { method: 'DELETE' },
  );
}

/**
 * The room-copy endpoint exists, but the HTTP surface cannot list room
 * attachments. Kept as an adapter for the future message attachment card; the
 * Library itself must not offer a blind copy entry.
 */
export function copyRoomAttachment(
  projectId: string,
  input: {
    readonly roomId: string;
    readonly fileRefId: string;
    readonly requestId: string;
    readonly path?: string;
  },
): Promise<FileWriteResult> {
  return apiRequest<FileWriteResult>(`${filesBase(projectId)}/room-refs`, {
    method: 'POST',
    body: JSON.stringify({
      room_id: input.roomId,
      file_ref_id: input.fileRefId,
      request_id: input.requestId,
      ...(input.path === undefined ? {} : { path: input.path }),
    }),
  });
}

export function absoluteLibraryUrl(url: string): string {
  return new URL(url, window.location.origin).toString();
}
