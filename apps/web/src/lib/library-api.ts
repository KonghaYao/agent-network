import { ApiError, readCsrfToken, request } from './api.ts';

export type FileEntryKind = 'folder' | 'file';
export type FileSpaceStatus = 'provisioning' | 'ready' | 'error';

export interface FileSpaceView {
  readonly id: string;
  readonly projectId: string | null;
  readonly roomId: string | null;
  readonly organizationId: string;
  readonly purpose: 'library' | 'workspace';
  readonly status: FileSpaceStatus;
  readonly template: readonly string[];
  readonly readyAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FileEntryView {
  readonly id: string;
  readonly kind: FileEntryKind;
  readonly name: string;
  readonly path: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly fileId: string | null;
  readonly versionId: string | null;
  readonly versionSeq: number | null;
  readonly hash: string | null;
  readonly sizeBytes: number | null;
  readonly mediaType: string | null;
  readonly authorUserId: string | null;
  readonly authorActorId: string | null;
  readonly authorName: string | null;
  readonly expiresAt: string | null;
}

export interface FileListResult {
  readonly space: FileSpaceView;
  readonly path: string;
  readonly entries: readonly FileEntryView[];
  readonly nextCursor: string | null;
  readonly eof: boolean;
}

export interface FileSearchHitView {
  readonly fileId: string;
  readonly versionId: string;
  readonly name: string;
  readonly path: string;
  readonly versionSeq: number;
  readonly hash: string;
  readonly sizeBytes: number;
  readonly mediaType: string;
  readonly authorUserId: string | null;
  readonly authorActorId: string;
  readonly authorName: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly indexed: boolean;
}

export interface FileSearchResult {
  readonly space: FileSpaceView;
  readonly hits: readonly FileSearchHitView[];
  readonly nextCursor: string | null;
  readonly eof: boolean;
}

export interface FileDownloadTicket {
  readonly url: string;
  readonly shareId: string;
  readonly expiresAt: string;
}

export interface FileReadResult {
  readonly space: FileSpaceView;
  readonly fileRefId: string | null;
  readonly fileId: string;
  readonly versionId: string;
  readonly versionSeq: number;
  readonly revision: number;
  readonly path: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly hash: string;
  readonly authorUserId: string | null;
  readonly authorActorId: string;
  readonly authorName: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly encoding: 'utf8' | 'ticket';
  readonly contentText: string | null;
  readonly download: FileDownloadTicket | null;
}

export interface FileWriteResult {
  readonly space: FileSpaceView;
  readonly entry: FileEntryView;
  readonly fileRefId: string;
  readonly created: boolean;
}

export interface FileVersionView {
  readonly versionId: string;
  readonly versionSeq: number;
  readonly hash: string;
  readonly sizeBytes: number;
  readonly mediaType: string;
  readonly authorUserId: string | null;
  readonly authorActorId: string;
  readonly authorName: string | null;
  readonly createdAt: string;
}

export interface FileHistoryResult {
  readonly space: FileSpaceView;
  readonly fileId: string;
  readonly versions: readonly FileVersionView[];
  readonly nextCursor: string | null;
  readonly eof: boolean;
}

export interface FileMoveResult {
  readonly space: FileSpaceView;
  readonly entry: FileEntryView;
}

export interface FileShareResult {
  readonly space: FileSpaceView;
  readonly fileId: string;
  readonly versionId: string;
  readonly versionSeq: number;
  readonly name: string;
  readonly path: string;
  readonly shareId: string;
  readonly url: string;
  readonly expiresAt: string;
}

export interface LibraryMutationInput {
  readonly projectId: string;
  readonly requestId: string;
  readonly path?: string;
  readonly fileId?: string;
  readonly baseVersion?: string;
  readonly dataBase64?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** Mirrors the server's ACD raw-content cap so oversized uploads fail locally. */
export const LIBRARY_UPLOAD_MAX_BYTES = 16 * 1024 * 1024;

function mutationHeaders(): Record<string, string> {
  const csrf = readCsrfToken();
  if (csrf === null) throw new ApiError(403, 'FORBIDDEN', '缺少 CSRF 令牌，请刷新页面');
  return { 'x-csrf-token': csrf };
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    headers: mutationHeaders(),
    body: JSON.stringify(body),
  });
}

function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'PATCH',
    headers: mutationHeaders(),
    body: JSON.stringify(body),
  });
}

function remove<T>(path: string): Promise<T> {
  return request<T>(path, {
    method: 'DELETE',
    headers: mutationHeaders(),
  });
}

export function listEntries(
  projectId: string,
  input: { readonly path: string; readonly cursor?: string; readonly limit?: number },
): Promise<FileListResult> {
  const params = new URLSearchParams({ path: input.path });
  if (input.cursor !== undefined) params.set('cursor', input.cursor);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  return request<FileListResult>(
    `/api/files/projects/${encodeURIComponent(projectId)}/entries?${params.toString()}`,
  );
}

export function searchFiles(
  projectId: string,
  input: {
    readonly query?: string;
    readonly pathPrefix?: string;
    readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
    readonly cursor?: string;
    readonly limit?: number;
  },
): Promise<FileSearchResult> {
  const params = new URLSearchParams();
  if (input.query !== undefined) params.set('q', input.query);
  if (input.pathPrefix !== undefined) params.set('path_prefix', input.pathPrefix);
  if (input.metadata !== undefined) params.set('metadata', JSON.stringify(input.metadata));
  if (input.cursor !== undefined) params.set('cursor', input.cursor);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  return request<FileSearchResult>(
    `/api/files/projects/${encodeURIComponent(projectId)}/search?${params.toString()}`,
  );
}

export function readFile(
  projectId: string,
  fileId: string,
  versionId?: string,
): Promise<FileReadResult> {
  const params = new URLSearchParams();
  if (versionId !== undefined) params.set('version_id', versionId);
  const suffix = params.size === 0 ? '' : `?${params.toString()}`;
  return request<FileReadResult>(
    `/api/files/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(
      fileId,
    )}${suffix}`,
  );
}

/** Resolve a fixed delivery reference back to its file/version coordinates. */
export function readFileRef(
  projectId: string,
  fileRefId: string,
): Promise<FileReadResult> {
  return request<FileReadResult>(
    `/api/files/projects/${encodeURIComponent(projectId)}/refs/${encodeURIComponent(
      fileRefId,
    )}`,
  );
}

export function writeFile(
  projectId: string,
  input: Omit<LibraryMutationInput, 'projectId'>,
): Promise<FileWriteResult> {
  return post<FileWriteResult>(
    `/api/files/projects/${encodeURIComponent(projectId)}/writes`,
    {
      request_id: input.requestId,
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.fileId === undefined ? {} : { file_id: input.fileId }),
      ...(input.baseVersion === undefined ? {} : { base_version: input.baseVersion }),
      ...(input.dataBase64 === undefined ? {} : { data_base64: input.dataBase64 }),
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    },
  );
}

export function moveFile(
  projectId: string,
  fileId: string,
  input: { readonly path: string; readonly expectedRevision: number },
): Promise<FileMoveResult> {
  return patch<FileMoveResult>(
    `/api/files/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`,
    { path: input.path, expected_revision: input.expectedRevision },
  );
}

export function listFileHistory(
  projectId: string,
  fileId: string,
  input: { readonly cursor?: string; readonly limit?: number } = {},
): Promise<FileHistoryResult> {
  const params = new URLSearchParams();
  if (input.cursor !== undefined) params.set('cursor', input.cursor);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  const suffix = params.size === 0 ? '' : `?${params.toString()}`;
  return request<FileHistoryResult>(
    `/api/files/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(
      fileId,
    )}/versions${suffix}`,
  );
}

export function retryLibrary(projectId: string): Promise<FileSpaceView> {
  return post<{ space: FileSpaceView }>(
    `/api/files/projects/${encodeURIComponent(projectId)}/library/retry`,
    {},
  ).then((body) => body.space);
}

export function createShare(
  projectId: string,
  fileId: string,
  versionId?: string,
): Promise<FileShareResult> {
  return post<FileShareResult>(
    `/api/files/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(
      fileId,
    )}/shares`,
    versionId === undefined ? {} : { version_id: versionId },
  );
}

export function revokeShare(shareId: string): Promise<{ shareId: string; revokedAt: string }> {
  return remove<{ shareId: string; revokedAt: string }>(
    `/api/files/shares/${encodeURIComponent(shareId)}`,
  );
}

/** UTF-8 text to base64 without overflowing String.fromCharCode's arg limit. */
export function encodeTextBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function readBrowserFileAsBase64(file: File): Promise<string> {
  if (file.size > LIBRARY_UPLOAD_MAX_BYTES) {
    return Promise.reject(
      new ApiError(
        413,
        'INVALID_ARGUMENT',
        `文件超过 ${String(LIBRARY_UPLOAD_MAX_BYTES / (1024 * 1024))} MiB 上限`,
      ),
    );
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取所选文件'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('无法读取所选文件'));
        return;
      }
      const comma = result.indexOf(',');
      resolve(comma === -1 ? result : result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

export function absoluteDownloadUrl(url: string): string {
  return new URL(url, window.location.origin).toString();
}
