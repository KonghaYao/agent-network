import { AppError, type ActorPrincipal } from '@webots/contracts';
import { createHash } from 'node:crypto';
import type { AcdEntry, AcdFile, AcdSearchHit, AcdVersion } from './acd-port.ts';
import { AcdError } from './acd-port.ts';
import type { FileSpaceAccess } from './access.ts';
import { spaceView } from './access.ts';
import type {
  FileEntryView,
  FileReadResult,
  FileRefView,
  FileSearchHitView,
  FileVersionView,
} from './contracts.ts';
import {
  acdActorForUser,
  dateString,
  requiredDateString,
  userIdFromAcdActor,
} from './helpers.ts';
import { FILE_LIMITS } from './limits.ts';
import type { FileRefRow } from './repository.ts';

export function acdSpaceId(access: FileSpaceAccess): string {
  if (access.space.acd_space_id === null) {
    throw new AppError('UNAVAILABLE', 'Project library has no ACD space id');
  }
  return access.space.acd_space_id;
}

export function entryView(entry: AcdEntry, names: Map<string, string>): FileEntryView {
  const author = entry.file?.author ?? null;
  const authorUserId = author === null ? null : userIdFromAcdActor(author);
  return {
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    path: entry.path,
    revision: entry.revision,
    createdAt: requiredDateString(entry.createdAt),
    fileId: entry.kind === 'file' ? entry.id : null,
    versionId: entry.file?.versionId ?? null,
    versionSeq: entry.file?.seq ?? null,
    hash: entry.file?.hash ?? null,
    sizeBytes: entry.file?.size ?? null,
    mediaType: entry.file?.mediaType ?? null,
    authorUserId,
    authorActorId: author,
    authorName: authorUserId === null ? null : (names.get(authorUserId) ?? null),
    expiresAt: dateString(entry.file?.expiresAt ?? null),
  };
}

export function entryViewForVersion(
  file: AcdFile,
  version: AcdVersion,
  names: Map<string, string> | null,
): FileEntryView {
  const authorUserId = userIdFromAcdActor(version.author);
  return {
    id: file.id,
    kind: 'file',
    name: file.name,
    path: file.path,
    revision: file.revision,
    createdAt: requiredDateString(file.createdAt),
    fileId: file.id,
    versionId: version.id,
    versionSeq: version.seq,
    hash: version.hash,
    sizeBytes: version.size,
    mediaType: version.mediaType,
    authorUserId,
    authorActorId: version.author,
    authorName:
      names === null || authorUserId === null ? null : (names.get(authorUserId) ?? null),
    expiresAt: dateString(file.expiresAt),
  };
}

export function searchHitView(
  hit: AcdSearchHit,
  names: Map<string, string>,
): FileSearchHitView {
  const authorUserId = userIdFromAcdActor(hit.author);
  return {
    fileId: hit.fileId,
    versionId: hit.versionId,
    name: hit.name,
    path: hit.path,
    versionSeq: hit.seq,
    hash: hit.hash,
    sizeBytes: hit.size,
    mediaType: hit.mediaType,
    authorUserId,
    authorActorId: hit.author,
    authorName: authorUserId === null ? null : (names.get(authorUserId) ?? null),
    metadata: hit.metadata,
    createdAt: requiredDateString(hit.createdAt),
    indexed: hit.indexed,
  };
}

export function versionView(
  version: AcdVersion,
  names: Map<string, string>,
): FileVersionView {
  const authorUserId = userIdFromAcdActor(version.author);
  return {
    versionId: version.id,
    versionSeq: version.seq,
    hash: version.hash,
    sizeBytes: version.size,
    mediaType: version.mediaType,
    authorUserId,
    authorActorId: version.author,
    authorName: authorUserId === null ? null : (names.get(authorUserId) ?? null),
    createdAt: requiredDateString(version.createdAt),
  };
}

/**
 * Maps the immutable ref row without reading bytes. The sha, size, path and
 * name are the snapshot a Task accepted, not the file's current head.
 */
export function fileRefView(
  ref: FileRefRow,
  names: ReadonlyMap<string, string>,
): FileRefView {
  return {
    fileRefId: ref.id,
    fileId: ref.acd_file_id,
    versionId: ref.acd_version_id,
    versionSeq: Number(ref.version_seq),
    path: ref.path,
    name: ref.name,
    mediaType: ref.mime_type,
    sizeBytes: Number(ref.size_bytes),
    hash: ref.sha256,
    authorUserId: ref.author_user_id,
    authorActorId: acdActorForUser(ref.author_user_id),
    authorName: names.get(ref.author_user_id) ?? null,
    metadata: ref.metadata,
    createdAt: requiredDateString(ref.created_at),
  };
}

export function fileRefReadResult(
  access: FileSpaceAccess,
  ref: FileRefRow,
  file: AcdFile,
  version: AcdVersion,
  names: ReadonlyMap<string, string>,
): FileReadResult {
  return {
    ...fileRefView(ref, names),
    space: spaceView(access.space),
    revision: file.revision,
    createdAt: requiredDateString(version.createdAt),
    encoding: 'ticket',
    contentText: null,
    download: null,
  };
}

export function canInlineText(
  mediaType: string,
  name: string,
  data: Uint8Array,
): boolean {
  if (data.byteLength > FILE_LIMITS.inlineTextMaxBytes) return false;
  if (!isTextual(mediaType, name)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

function isTextual(mediaType: string, name: string): boolean {
  if (mediaType.startsWith('text/')) return true;
  if (
    [
      'application/json',
      'application/xml',
      'application/yaml',
      'application/x-yaml',
      'application/javascript',
      'application/typescript',
      'application/sql',
    ].includes(mediaType)
  ) {
    return true;
  }
  return /\.(md|markdown|txt|json|ya?ml|csv|ts|tsx|js|jsx|go|rs|py|sql|html|css|sh|toml|ini|log)$/i.test(
    name,
  );
}

export function normalizePath(value: string): string {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'path must be a string');
  }
  const path = value.trim() === '' ? '/' : value;
  if (!path.startsWith('/')) {
    throw new AppError('INVALID_ARGUMENT', 'path must be absolute');
  }
  if (path.length > FILE_LIMITS.pathMaxBytes) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `path must be at most ${FILE_LIMITS.pathMaxBytes} bytes`,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(path)) {
    throw new AppError('INVALID_ARGUMENT', 'path contains control characters');
  }
  return path;
}

export function normalizeQuery(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'query must be a string');
  }
  const query = value.trim();
  if (query === '') return undefined;
  if (query.length > FILE_LIMITS.queryMaxLength) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `query must be at most ${FILE_LIMITS.queryMaxLength} characters`,
    );
  }
  return query;
}

export function normalizeMetadata(
  value: Readonly<Record<string, string | number | boolean | null>> | undefined,
): Readonly<Record<string, string | number | boolean | null>> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'metadata must be an object');
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return undefined;
  if (entries.length > 16) {
    throw new AppError('INVALID_ARGUMENT', 'metadata may contain at most 16 filters');
  }
  const result: Record<string, string | number | boolean | null> = {};
  for (const [key, item] of entries) {
    if (key.length === 0 || key.length > 128) {
      throw new AppError('INVALID_ARGUMENT', 'metadata keys/values are invalid');
    }
    if (typeof item === 'string') {
      if (item.length > 512) {
        throw new AppError('INVALID_ARGUMENT', 'metadata keys/values are invalid');
      }
      result[key] = item;
      continue;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) {
        throw new AppError('INVALID_ARGUMENT', 'metadata keys/values are invalid');
      }
      result[key] = item;
      continue;
    }
    if (typeof item === 'boolean' || item === null) {
      result[key] = item;
      continue;
    }
    throw new AppError('INVALID_ARGUMENT', 'metadata filters must be scalar values');
  }
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > FILE_LIMITS.metadataMaxBytes) {
    throw new AppError('INVALID_ARGUMENT', 'metadata is too large');
  }
  return result;
}

export function normalizeMetadataObject(
  value: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'metadata must be an object');
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > FILE_LIMITS.metadataMaxBytes) {
    throw new AppError('INVALID_ARGUMENT', 'metadata is too large');
  }
  return value;
}

export function normalizeRequestId(value: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'request_id is required');
  }
  if ([...value].length > FILE_LIMITS.requestIdMaxLength) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `request_id must be at most ${FILE_LIMITS.requestIdMaxLength} characters`,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', 'request_id contains control characters');
  }
  return value;
}

export function requireId(value: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw new AppError('INVALID_ARGUMENT', `${field} is invalid`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} is invalid`);
  }
  return value;
}

export function decodeBase64(value: string): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  ) {
    throw new AppError('INVALID_ARGUMENT', 'data_base64 is not valid base64');
  }
  const data = Buffer.from(value, 'base64');
  if (data.byteLength > FILE_LIMITS.uploadMaxBytes) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `content exceeds ${FILE_LIMITS.uploadMaxBytes} bytes`,
      { httpStatus: 413 },
    );
  }
  return new Uint8Array(data);
}

export function encodeText(value: string): Uint8Array {
  const data = new TextEncoder().encode(value);
  if (data.byteLength > FILE_LIMITS.uploadMaxBytes) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `content exceeds ${FILE_LIMITS.uploadMaxBytes} bytes`,
      { httpStatus: 413 },
    );
  }
  return data;
}

export function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function requireScope(principal: ActorPrincipal, scope: string): void {
  if (!principal.scopes.includes(scope)) {
    throw new AppError('FORBIDDEN', `The ${scope} scope is required`);
  }
}

export function mapAcdError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (!(error instanceof AcdError)) {
    return new AppError('UNAVAILABLE', 'File service is unavailable');
  }
  if (error.status === 404) return new AppError('NOT_FOUND', 'File resource not found');
  if (error.status === 403) return new AppError('FORBIDDEN', 'File access is not allowed');
  if (error.status === 400) return new AppError('INVALID_ARGUMENT', error.message);
  if (error.status === 413) {
    return new AppError('INVALID_ARGUMENT', error.message, { httpStatus: 413 });
  }
  if (error.status === 409) {
    if (error.code === 'version_conflict') {
      return new AppError('STALE_REVISION', 'The file revision changed; re-read and retry');
    }
    return new AppError('CONFLICT', 'The file operation conflicts with current state');
  }
  return new AppError('UNAVAILABLE', 'File service is unavailable');
}

export function isTimeout(error: unknown): boolean {
  return error instanceof AcdError && error.kind === 'timeout';
}

export function isNotFound(error: unknown): boolean {
  return error instanceof AcdError && error.status === 404;
}
