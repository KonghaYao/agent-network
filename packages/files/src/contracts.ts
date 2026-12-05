export type FileSpacePurpose = 'library' | 'workspace';
export type FileSpaceStatus = 'provisioning' | 'ready' | 'error';
export type FileEntryKind = 'folder' | 'file';

export interface FileSpaceView {
  readonly id: string;
  readonly projectId: string | null;
  readonly organizationId: string;
  readonly purpose: FileSpacePurpose;
  readonly status: FileSpaceStatus;
  readonly template: readonly string[];
  readonly readyAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FileSpacesView {
  readonly spaces: readonly FileSpaceView[];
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

export interface FileSourceInput {
  readonly projectId?: string;
  readonly fileId: string;
  readonly versionId: string;
}

export interface FileWriteInput {
  readonly projectId: string;
  readonly requestId: string;
  readonly path?: string;
  readonly fileId?: string;
  readonly baseVersion?: string;
  readonly dataBase64?: string;
  /** UTF-8 text alternative to data_base64; exactly one payload is allowed. */
  readonly text?: string;
  readonly source?: FileSourceInput;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface FileWriteResult {
  readonly space: FileSpaceView;
  readonly entry: FileEntryView;
  readonly fileRefId: string;
  readonly created: boolean;
}

export interface FileMoveInput {
  readonly projectId: string;
  readonly fileId: string;
  readonly expectedRevision: number;
  readonly path: string;
}

export interface FileMoveResult {
  readonly space: FileSpaceView;
  readonly entry: FileEntryView;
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

export interface FileListInput {
  readonly projectId?: string;
  readonly path?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface FileSearchInput {
  readonly projectId: string;
  readonly query?: string;
  readonly pathPrefix?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface FileReadInput {
  readonly projectId: string;
  /** Exactly one of fileId or fileRefId identifies the file. */
  readonly fileId?: string;
  readonly versionId?: string;
  readonly fileRefId?: string;
}

export interface FileRefReadInput {
  readonly projectId: string;
  readonly fileRefId: string;
}

/** Immutable delivery reference metadata; no content is read or decrypted. */
export interface FileRefView {
  readonly fileRefId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly versionSeq: number;
  readonly path: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly hash: string;
  readonly authorUserId: string;
  readonly authorActorId: string;
  readonly authorName: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface FileHistoryInput {
  readonly projectId: string;
  readonly fileId: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface FileShareInput {
  readonly projectId: string;
  readonly fileId: string;
  readonly versionId?: string;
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

export interface FileShareRevokeInput {
  readonly shareId: string;
}

export interface FileDownload {
  readonly body: ReadableStream<Uint8Array> | null;
  readonly contentType: string;
  readonly contentLength: string | null;
  readonly etag: string | null;
  readonly contentDisposition: string | null;
}
