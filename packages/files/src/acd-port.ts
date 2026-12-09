/** Transport-neutral ACD v2 contract owned by the files domain. */

export type AcdErrorKind = 'http' | 'timeout' | 'unavailable';

/**
 * ACD boundary failure. `code` is the ACD error name (`version_conflict`,
 * `path_conflict`, ...), never a credential or request body.
 */
export class AcdError extends Error {
  readonly kind: AcdErrorKind;
  readonly status: number | null;
  readonly code: string | null;
  readonly acdRequestId: string | null;

  constructor(
    message: string,
    options: {
      readonly kind: AcdErrorKind;
      readonly status?: number | null;
      readonly code?: string | null;
      readonly acdRequestId?: string | null;
      readonly cause?: unknown;
    },
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AcdError';
    this.kind = options.kind;
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.acdRequestId = options.acdRequestId ?? null;
  }
}

export type AcdRole = 'reader' | 'writer' | 'owner';
export type AcdSpaceMode = 'free' | 'fixed';

export interface AcdSpace {
  readonly id: string;
  readonly name: string;
  readonly mode: AcdSpaceMode;
  readonly folders: readonly string[];
  readonly createdAt: string;
}

export interface AcdGrant {
  /** ACD actor id; trusted-JWT users are `wb_<user_id>`, service actors are not. */
  readonly actorId: string;
  readonly spaceId: string;
  readonly role: AcdRole;
  readonly createdAt: string;
}

export interface AcdVersion {
  readonly id: string;
  readonly spaceId: string;
  readonly fileId: string;
  readonly seq: number;
  readonly hash: string;
  readonly size: number;
  readonly mediaType: string;
  readonly author: string;
  readonly createdAt: string;
}

export interface AcdFileHead {
  readonly versionId: string;
  readonly seq: number;
  readonly hash: string;
  readonly size: number;
  readonly mediaType: string;
  readonly author: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
}

export interface AcdEntry {
  readonly id: string;
  readonly spaceId: string;
  readonly parentId: string | null;
  readonly kind: 'folder' | 'file';
  readonly name: string;
  readonly path: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly file: AcdFileHead | null;
}

export interface AcdEntryPage {
  readonly entries: readonly AcdEntry[];
  readonly nextCursor: string | null;
}

export interface AcdFile {
  readonly id: string;
  readonly spaceId: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly path: string;
  readonly revision: number;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly head: AcdVersion;
  readonly mediaType: string;
  readonly indexed: boolean;
  readonly indexState: string;
}

export interface AcdWriteResult {
  readonly spaceId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly path: string;
  readonly seq: number;
  readonly hash: string;
  readonly size: number;
}

export interface AcdSearchHit {
  readonly fileId: string;
  readonly spaceId: string;
  readonly name: string;
  readonly path: string;
  readonly versionId: string;
  readonly seq: number;
  readonly hash: string;
  readonly size: number;
  readonly mediaType: string;
  readonly author: string;
  readonly createdAt: string;
  readonly indexed: boolean;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AcdSearchPage {
  readonly hits: readonly AcdSearchHit[];
  readonly nextCursor: string | null;
}

export interface AcdVersionPage {
  readonly versions: readonly AcdVersion[];
  readonly nextCursor: string | null;
}

export interface AcdShare {
  readonly id: string;
  readonly spaceId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface AcdShareCreated extends AcdShare {
  /** Plaintext token; returned once by ACD and never persisted. */
  readonly token: string;
}

export interface AcdWriteInput {
  readonly requestId: string;
  readonly path?: string;
  readonly fileId?: string;
  readonly baseVersion?: string;
  readonly data?: Uint8Array;
  readonly source?: {
    readonly spaceId: string;
    readonly versionId: string;
  };
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AcdListEntriesOptions {
  readonly parentId?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface AcdPageOptions {
  readonly cursor?: string;
  readonly limit?: number;
}

export interface AcdSearchOptions extends AcdPageOptions {
  readonly query?: string;
  readonly prefix?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface AcdPatchFileInput {
  readonly revision: number;
  readonly path: string;
}

export interface AcdShareInput {
  readonly fileId: string;
  readonly versionId: string;
  readonly ttlSeconds: number;
}

/**
 * User operations always carry the local user id; the adapter mints a
 * short-lived EdDSA token for exactly that subject. Service operations are
 * limited to space/grant/share administration.
 */
export interface AcdPort {
  ready(): Promise<boolean>;

  createSpace(input: {
    readonly requestId: string;
    readonly name: string;
    readonly mode: AcdSpaceMode;
    readonly folders?: readonly string[];
  }): Promise<AcdSpace>;
  listServiceSpaces(): Promise<readonly AcdSpace[]>;
  /** Service-owner view used to reconcile grants against the local member set. */
  listGrants(spaceId: string): Promise<readonly AcdGrant[]>;
  grantRole(spaceId: string, userId: string, role: AcdRole): Promise<void>;
  revokeGrant(spaceId: string, userId: string): Promise<void>;

  createShare(spaceId: string, input: AcdShareInput): Promise<AcdShareCreated>;
  revokeShare(spaceId: string, shareId: string): Promise<void>;
  readShared(token: string): Promise<{
    readonly body: ReadableStream<Uint8Array> | null;
    readonly contentType: string;
    readonly contentLength: string | null;
    readonly etag: string | null;
    readonly contentDisposition: string | null;
  }>;

  getFile(userId: string, spaceId: string, fileId: string): Promise<AcdFile>;
  /** Space-owner read used only by orphan cleanup; never exposed to a user path. */
  getFileForMaintenance(spaceId: string, fileId: string): Promise<AcdFile>;
  /**
   * Soft-delete one live file with a revision precondition. ACD keeps history
   * rows but stops resolving the file; a repeated delete returns not_found.
   * Used only by orphan cleanup, hence the service token.
   */
  deleteFile(spaceId: string, fileId: string, revision: number): Promise<void>;
  getVersion(userId: string, spaceId: string, versionId: string): Promise<AcdVersion>;
  readVersion(
    userId: string,
    spaceId: string,
    versionId: string,
  ): Promise<{ readonly data: Uint8Array; readonly etag: string | null }>;
  listEntries(
    userId: string,
    spaceId: string,
    options: AcdListEntriesOptions,
  ): Promise<AcdEntryPage>;
  resolveEntry(userId: string, spaceId: string, path: string): Promise<AcdEntry>;
  listVersions(
    userId: string,
    spaceId: string,
    fileId: string,
    options: AcdPageOptions,
  ): Promise<AcdVersionPage>;
  search(
    userId: string,
    spaceId: string,
    options: AcdSearchOptions,
  ): Promise<AcdSearchPage>;
  write(userId: string, spaceId: string, input: AcdWriteInput): Promise<AcdWriteResult>;
  patchFile(
    userId: string,
    spaceId: string,
    fileId: string,
    input: AcdPatchFileInput,
  ): Promise<AcdFile>;
}
