import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db } from '@webots/db';
import type { Logger } from '@webots/kernel';
import type {
  AcdFile,
  AcdPort,
  AcdVersion,
  AcdWriteResult,
} from './acd-port.ts';
import { AcdError } from './acd-port.ts';
import {
  requireLibraryWriter,
  spaceView,
  type FileSpaceAccess,
} from './access.ts';
import type {
  FileDownload,
  FileDownloadTicket,
  FileHistoryInput,
  FileHistoryResult,
  FileListInput,
  FileListResult,
  FileMoveInput,
  FileMoveResult,
  FileReadInput,
  FileReadResult,
  FileRefReadInput,
  FileRefView,
  FileSearchInput,
  FileSearchResult,
  FileShareInput,
  FileShareResult,
  FileShareRevokeInput,
  FileSourceInput,
  FileSpacesView,
  FileSpaceView,
  RoomAttachmentCopyInput,
  FileWriteInput,
  FileWriteResult,
} from './contracts.ts';
import {
  acdActorForUser,
  decodeFileCursor,
  encodeFileCursor,
  loadUserNames,
  pageLimit,
  parseUuid,
  requiredDateString,
  userIdFromAcdActor,
} from './helpers.ts';
import { FILE_LIMITS } from './limits.ts';
import {
  findFileRef,
  findFileRefById,
  insertShare,
  loadShareAccess,
  markShareRevoked,
  upsertFileRef,
} from './repository.ts';
import { FileSpaceService, type ProvisioningInput } from './space-service.ts';
import { RoomWorkspaceService, type RoomWorkspaceServiceOptions } from './room-workspace.ts';
import { AttachmentCleanupService } from './attachment-cleanup.ts';
import { copyRoomAttachmentToProject } from './room-copy.ts';
import {
  acdSpaceId,
  canInlineText,
  decodeBase64,
  encodeText,
  entryView,
  entryViewForVersion,
  fileRefReadResult,
  fileRefView,
  isNotFound,
  isTimeout,
  mapAcdError,
  normalizeMetadata,
  normalizeMetadataObject,
  normalizePath,
  normalizeQuery,
  normalizeRequestId,
  requireId,
  requireScope,
  searchHitView,
  sha256,
  versionView,
} from './views.ts';

export interface FileServiceOptions {
  readonly logger?: Logger;
}

interface ResolvedSource {
  readonly spaceId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly hash: string;
  readonly fileRefId: string | null;
}

/**
 * Files use cases. Local project membership decides authorization first; ACD
 * is then called with a short-lived token for exactly that user, so a client
 * cannot assert its own author or ACD space id.
 */
export class FileService {
  readonly #db: Db;
  readonly #spaces: FileSpaceService;
  readonly #rooms: RoomWorkspaceService;
  readonly #cleanup: AttachmentCleanupService;
  readonly #acd: AcdPort;
  readonly #logger: Logger | undefined;

  constructor(
    db: Db,
    spaces: FileSpaceService,
    acd: AcdPort,
    options: FileServiceOptions = {},
  ) {
    this.#db = db;
    this.#spaces = spaces;
    this.#rooms = new RoomWorkspaceService(db, acd, options as RoomWorkspaceServiceOptions);
    this.#cleanup = new AttachmentCleanupService(db, acd, options);
    this.#acd = acd;
    this.#logger = options.logger;
  }

  get spaces(): FileSpaceService { return this.#spaces; }
  get roomWorkspaces(): RoomWorkspaceService { return this.#rooms; }
  get attachmentCleanup(): AttachmentCleanupService { return this.#cleanup; }

  async copyRoomAttachmentToProject(
    principal: ActorPrincipal,
    input: RoomAttachmentCopyInput,
  ): Promise<FileWriteResult> {
    return copyRoomAttachmentToProject(
      {
        db: this.#db,
        spaces: this.#spaces,
        rooms: this.#rooms,
        acd: this.#acd,
        ...(this.#logger === undefined ? {} : { logger: this.#logger }),
      },
      principal,
      input,
    );
  }

  async listSpaces(principal: ActorPrincipal): Promise<FileSpacesView> {
    requireScope(principal, 'file:read');
    return this.#spaces.list(principal);
  }

  async retryProvision(
    principal: ActorPrincipal,
    projectId: string,
  ): Promise<FileSpaceView> {
    requireScope(principal, 'file:write');
    return this.#spaces.retry(principal, projectId);
  }

  async list(principal: ActorPrincipal, input: FileListInput): Promise<FileListResult> {
    requireScope(principal, 'file:read');
    if (input.projectId === undefined) {
      throw new AppError('INVALID_ARGUMENT', 'project_id is required');
    }
    const access = await this.#spaces.ensureReady(principal, input.projectId);
    const path = normalizePath(input.path ?? '/');
    const limit = pageLimit(input.limit, FILE_LIMITS.listPageDefault, FILE_LIMITS.listPageMax);

    let cursor: string | undefined;
    if (input.cursor !== undefined) {
      const decoded = decodeFileCursor(input.cursor);
      if (decoded.t !== 'list' || decoded.s !== access.space.id || decoded.p !== path) {
        throw new AppError('INVALID_ARGUMENT', 'cursor does not belong to this listing');
      }
      cursor = decoded.c;
    }

    let parentId: string | undefined;
    if (path !== '/') {
      const entry = await this.#call(() =>
        this.#acd.resolveEntry(principal.userId, acdSpaceId(access), path),
      );
      if (entry.kind !== 'folder') {
        throw new AppError('INVALID_ARGUMENT', 'path must resolve to a folder');
      }
      parentId = entry.id;
    }

    const page = await this.#call(() =>
      this.#acd.listEntries(principal.userId, acdSpaceId(access), {
        ...(parentId === undefined ? {} : { parentId }),
        ...(cursor === undefined ? {} : { cursor }),
        limit,
      }),
    );
    await this.#assertStillMember(principal, access);
    const names = await this.#userNames(
      page.entries
        .map((entry) => entry.file?.author)
        .filter((author): author is string => author !== undefined),
    );
    return {
      space: spaceView(access.space),
      path,
      entries: page.entries.map((entry) => entryView(entry, names)),
      nextCursor:
        page.nextCursor === null
          ? null
          : encodeFileCursor({ t: 'list', s: access.space.id, p: path, c: page.nextCursor }),
      eof: page.nextCursor === null,
    };
  }

  async search(
    principal: ActorPrincipal,
    input: FileSearchInput,
  ): Promise<FileSearchResult> {
    requireScope(principal, 'file:read');
    const projectId = parseUuid(input.projectId, 'project_id');
    const query = normalizeQuery(input.query);
    const prefix = input.pathPrefix === undefined ? undefined : normalizePath(input.pathPrefix);
    const metadata = normalizeMetadata(input.metadata);
    if (query === undefined && prefix === undefined && metadata === undefined) {
      throw new AppError('INVALID_ARGUMENT', 'query, path_prefix or metadata is required');
    }
    const access = await this.#spaces.ensureReady(principal, projectId);
    const limit = pageLimit(
      input.limit,
      FILE_LIMITS.searchPageDefault,
      FILE_LIMITS.searchPageMax,
    );

    let cursor: string | undefined;
    if (input.cursor !== undefined) {
      const decoded = decodeFileCursor(input.cursor);
      if (decoded.t !== 'search' || decoded.s !== access.space.id) {
        throw new AppError('INVALID_ARGUMENT', 'cursor does not belong to this search');
      }
      cursor = decoded.c;
    }

    const page = await this.#call(() =>
      this.#acd.search(principal.userId, acdSpaceId(access), {
        ...(query === undefined ? {} : { query }),
        ...(prefix === undefined ? {} : { prefix }),
        ...(metadata === undefined ? {} : { metadata }),
        ...(cursor === undefined ? {} : { cursor }),
        limit,
      }),
    );
    // Visibility can change while the ACD call is in flight; never return hits
    // after the caller has lost project membership.
    await this.#assertStillMember(principal, access);
    const names = await this.#userNames(page.hits.map((hit) => hit.author));
    return {
      space: spaceView(access.space),
      hits: page.hits.map((hit) => searchHitView(hit, names)),
      nextCursor:
        page.nextCursor === null
          ? null
          : encodeFileCursor({ t: 'search', s: access.space.id, c: page.nextCursor }),
      eof: page.nextCursor === null,
    };
  }

  async read(principal: ActorPrincipal, input: FileReadInput): Promise<FileReadResult> {
    requireScope(principal, 'file:read');
    const projectId = parseUuid(input.projectId, 'project_id');
    if ((input.fileId === undefined) === (input.fileRefId === undefined)) {
      throw new AppError(
        'INVALID_ARGUMENT',
        'exactly one of file_id or file_ref_id is required',
      );
    }
    if (input.fileRefId !== undefined) {
      if (input.versionId !== undefined) {
        throw new AppError('INVALID_ARGUMENT', 'version_id requires file_id');
      }
      return this.readRef(principal, {
        projectId,
        fileRefId: parseUuid(input.fileRefId, 'file_ref_id'),
      });
    }
    const fileId = requireId(input.fileId as string, 'file_id');
    const requestedVersion =
      input.versionId === undefined ? null : requireId(input.versionId, 'version_id');
    const access = await this.#spaces.ensureReady(principal, projectId);
    const spaceId = acdSpaceId(access);

    const file = await this.#call(() =>
      this.#acd.getFile(principal.userId, spaceId, fileId),
    );
    const version =
      requestedVersion === null
        ? file.head
        : await this.#call(async () => {
            const found = await this.#acd.getVersion(
              principal.userId,
              spaceId,
              requestedVersion,
            );
            if (found.fileId !== fileId) {
              throw new AppError('NOT_FOUND', 'File version not found');
            }
            return found;
          });
    const content = await this.#call(() =>
      this.#acd.readVersion(principal.userId, spaceId, version.id),
    );
    if (
      content.data.byteLength !== version.size ||
      sha256(content.data) !== version.hash
    ) {
      throw new AppError('UNAVAILABLE', 'ACD version content did not match its metadata');
    }
    const authorUserId = userIdFromAcdActor(version.author);
    const fileRefId =
      authorUserId === null
        ? null
        : await this.#ensureRef(access, file, version, authorUserId);

    await this.#assertStillMember(principal, access);
    const names =
      authorUserId === null ? new Map<string, string>() : await this.#userNames([version.author]);
    const base = {
      space: spaceView(access.space),
      fileRefId,
      fileId: file.id,
      versionId: version.id,
      versionSeq: version.seq,
      revision: file.revision,
      path: file.path,
      name: file.name,
      mediaType: version.mediaType,
      sizeBytes: version.size,
      hash: version.hash,
      authorUserId,
      authorActorId: version.author,
      authorName: authorUserId === null ? null : (names.get(authorUserId) ?? null),
      metadata: file.metadata,
      createdAt: requiredDateString(version.createdAt),
    };

    if (canInlineText(version.mediaType, file.name, content.data)) {
      return {
        ...base,
        encoding: 'utf8',
        contentText: new TextDecoder('utf-8', { fatal: false }).decode(content.data),
        download: null,
      };
    }
    if (fileRefId === null) {
      throw new AppError(
        'UNAVAILABLE',
        'A download ticket cannot be issued because the ACD author is not a local user',
      );
    }
    const download = await this.#createDownloadTicket(
      principal,
      access,
      fileRefId,
      file.id,
      version.id,
    );
    return { ...base, encoding: 'ticket', contentText: null, download };
  }

  /**
   * Reads the exact version pinned by a delivery ref. The summary, path, name,
   * author and hash come from the immutable ref row, so later updates or moves
   * of the same ACD file cannot change what the Task delivered.
   */
  async readRef(
    principal: ActorPrincipal,
    input: FileRefReadInput,
  ): Promise<FileReadResult> {
    requireScope(principal, 'file:read');
    const projectId = parseUuid(input.projectId, 'project_id');
    const fileRefId = parseUuid(input.fileRefId, 'file_ref_id');
    const access = await this.#spaces.ensureReady(principal, projectId);
    const ref = await this.#db.begin((tx) =>
      findFileRefById(tx, access.space.id, fileRefId),
    );
    if (ref === null) throw new AppError('NOT_FOUND', 'File reference not found');

    const spaceId = acdSpaceId(access);
    const file = await this.#getFileWithRetry(principal, spaceId, ref.acd_file_id);
    const version = await this.#call(async () => {
      const found = await this.#acd.getVersion(
        principal.userId,
        spaceId,
        ref.acd_version_id,
      );
      if (found.fileId !== ref.acd_file_id) {
        throw new AppError('NOT_FOUND', 'File reference version not found');
      }
      return found;
    });
    const content = await this.#call(() =>
      this.#acd.readVersion(principal.userId, spaceId, version.id),
    );
    if (
      content.data.byteLength !== version.size ||
      sha256(content.data) !== version.hash ||
      version.hash !== ref.sha256 ||
      version.size !== Number(ref.size_bytes)
    ) {
      throw new AppError('UNAVAILABLE', 'File reference content did not match its metadata');
    }

    await this.#assertStillMember(principal, access);
    const names = await this.#db.begin((tx) =>
      loadUserNames(tx, [ref.author_user_id]),
    );
    const base = fileRefReadResult(access, ref, file, version, names);

    if (canInlineText(ref.mime_type, ref.name, content.data)) {
      return {
        ...base,
        encoding: 'utf8',
        contentText: new TextDecoder('utf-8', { fatal: false }).decode(content.data),
      };
    }
    const download = await this.#createDownloadTicket(
      principal,
      access,
      ref.id,
      ref.acd_file_id,
      ref.acd_version_id,
    );
    return { ...base, download };
  }

  /** Metadata-only lookup used by `task_read`; never reads content or ACD. */
  async describeRef(
    principal: ActorPrincipal,
    input: FileRefReadInput,
  ): Promise<FileRefView | null> {
    requireScope(principal, 'file:read');
    const projectId = parseUuid(input.projectId, 'project_id');
    const fileRefId = parseUuid(input.fileRefId, 'file_ref_id');
    const access = await this.#spaces.ensureReady(principal, projectId);
    const ref = await this.#db.begin((tx) =>
      findFileRefById(tx, access.space.id, fileRefId),
    );
    if (ref === null) return null;
    await this.#assertStillMember(principal, access);
    const names = await this.#db.begin((tx) =>
      loadUserNames(tx, [ref.author_user_id]),
    );
    return fileRefView(ref, names);
  }

  async write(principal: ActorPrincipal, input: FileWriteInput): Promise<FileWriteResult> {
    requireScope(principal, 'file:write');
    const projectId = parseUuid(input.projectId, 'project_id');
    const requestId = normalizeRequestId(input.requestId);
    const payloads = [
      input.dataBase64 !== undefined,
      input.text !== undefined,
      input.source !== undefined,
    ].filter(Boolean).length;
    if (payloads !== 1) {
      throw new AppError(
        'INVALID_ARGUMENT',
        'exactly one of data_base64, text or source is required',
      );
    }
    const hasPath = input.path !== undefined;
    const hasFile = input.fileId !== undefined;
    if (hasPath === hasFile) {
      throw new AppError('INVALID_ARGUMENT', 'exactly one of path or file_id is required');
    }
    if (hasPath && input.baseVersion !== undefined) {
      throw new AppError('INVALID_ARGUMENT', 'base_version is only valid for updates');
    }
    if (hasFile && input.baseVersion === undefined) {
      throw new AppError('INVALID_ARGUMENT', 'base_version is required with file_id');
    }
    const path = hasPath ? normalizePath(input.path as string) : undefined;
    const fileId = hasFile ? requireId(input.fileId as string, 'file_id') : undefined;
    const baseVersion = hasFile
      ? requireId(input.baseVersion as string, 'base_version')
      : undefined;
    const metadata = normalizeMetadataObject(input.metadata);
    const access = await this.#spaces.ensureReady(principal, projectId);
    requireLibraryWriter(access);

    let data: Uint8Array | undefined;
    let source: ResolvedSource | null = null;
    let expectedHash: string;
    if (input.dataBase64 !== undefined) {
      data = decodeBase64(input.dataBase64);
      expectedHash = sha256(data);
    } else if (input.text !== undefined) {
      data = encodeText(input.text);
      expectedHash = sha256(data);
    } else {
      source = await this.#resolveSource(
        principal,
        projectId,
        input.source as FileSourceInput,
      );
      expectedHash = source.hash;
    }

    let written: AcdWriteResult;
    try {
      written = await this.#acd.write(principal.userId, acdSpaceId(access), {
        requestId,
        ...(path === undefined ? {} : { path }),
        ...(fileId === undefined ? {} : { fileId }),
        ...(baseVersion === undefined ? {} : { baseVersion }),
        ...(data === undefined ? {} : { data }),
        ...(source === null
          ? {}
          : { source: { spaceId: source.spaceId, versionId: source.versionId } }),
        ...(metadata === undefined ? {} : { metadata }),
      });
    } catch (error) {
      if (isTimeout(error)) {
        written = await this.#reconcileWrite(principal, access, {
          path,
          fileId,
          hash: expectedHash,
        });
      } else {
        throw await this.#mapWriteError(error, principal, access, fileId);
      }
    }

    const file = await this.#getFileWithRetry(principal, acdSpaceId(access), written.fileId);
    const version = await this.#call(() =>
      this.#acd.getVersion(principal.userId, acdSpaceId(access), written.versionId),
    );
    if (version.author !== acdActorForUser(principal.userId) || version.hash !== expectedHash) {
      this.#logger?.error('file_write_author_mismatch', {
        project_id: projectId,
        file_id: written.fileId,
      });
      throw new AppError('UNAVAILABLE', 'ACD write result did not match the authenticated user');
    }
    const ref = await this.#db.begin((tx) =>
      upsertFileRef(tx, {
        spaceId: access.space.id,
        file,
        version,
        authorUserId: principal.userId,
        sourceFileRefId: source?.fileRefId ?? null,
      }),
    );
    const names = await this.#userNames([version.author]);
    return {
      space: spaceView(access.space),
      entry: entryViewForVersion(file, version, names),
      fileRefId: ref.id,
      created: written.seq === 1,
    };
  }

  async move(principal: ActorPrincipal, input: FileMoveInput): Promise<FileMoveResult> {
    requireScope(principal, 'file:write');
    const projectId = parseUuid(input.projectId, 'project_id');
    const fileId = requireId(input.fileId, 'file_id');
    const path = normalizePath(input.path);
    if (path === '/') throw new AppError('INVALID_ARGUMENT', 'path cannot be the root');
    if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new AppError('INVALID_ARGUMENT', 'expected_revision must be a positive integer');
    }
    const access = await this.#spaces.ensureReady(principal, projectId);
    requireLibraryWriter(access);
    const file = await this.#call(() =>
      this.#acd.patchFile(principal.userId, acdSpaceId(access), fileId, {
        revision: input.expectedRevision,
        path,
      }),
    );
    const names = await this.#userNames([file.head.author]);
    return {
      space: spaceView(access.space),
      entry: entryViewForVersion(file, file.head, names),
    };
  }

  async history(
    principal: ActorPrincipal,
    input: FileHistoryInput,
  ): Promise<FileHistoryResult> {
    requireScope(principal, 'file:read');
    const projectId = parseUuid(input.projectId, 'project_id');
    const fileId = requireId(input.fileId, 'file_id');
    const access = await this.#spaces.ensureReady(principal, projectId);
    const limit = pageLimit(
      input.limit,
      FILE_LIMITS.historyPageDefault,
      FILE_LIMITS.historyPageMax,
    );
    let cursor: string | undefined;
    if (input.cursor !== undefined) {
      const decoded = decodeFileCursor(input.cursor);
      if (decoded.t !== 'history' || decoded.s !== access.space.id || decoded.f !== fileId) {
        throw new AppError('INVALID_ARGUMENT', 'cursor does not belong to this file');
      }
      cursor = decoded.c;
    }
    const page = await this.#call(() =>
      this.#acd.listVersions(principal.userId, acdSpaceId(access), fileId, {
        ...(cursor === undefined ? {} : { cursor }),
        limit,
      }),
    );
    // A pinned version never bypasses the current project/space permission.
    await this.#assertStillMember(principal, access);
    const names = await this.#userNames(page.versions.map((version) => version.author));
    return {
      space: spaceView(access.space),
      fileId,
      versions: page.versions.map((version) => versionView(version, names)),
      nextCursor:
        page.nextCursor === null
          ? null
          : encodeFileCursor({
              t: 'history',
              s: access.space.id,
              f: fileId,
              c: page.nextCursor,
            }),
      eof: page.nextCursor === null,
    };
  }

  /**
   * Creates the same short-lived ACD download capability used by large-file
   * reads, but explicitly for a chosen version. It is intentionally not a
   * permanent delivery reference; Board and task links must pin file refs.
   */
  async share(principal: ActorPrincipal, input: FileShareInput): Promise<FileShareResult> {
    requireScope(principal, 'file:write');
    const projectId = parseUuid(input.projectId, 'project_id');
    const fileId = requireId(input.fileId, 'file_id');
    const requestedVersion =
      input.versionId === undefined ? null : requireId(input.versionId, 'version_id');
    const access = await this.#spaces.ensureReady(principal, projectId);
    requireLibraryWriter(access);
    const file = await this.#call(() =>
      this.#acd.getFile(principal.userId, acdSpaceId(access), fileId),
    );
    const version =
      requestedVersion === null
        ? file.head
        : await this.#call(async () => {
            const found = await this.#acd.getVersion(
              principal.userId,
              acdSpaceId(access),
              requestedVersion,
            );
            if (found.fileId !== fileId) {
              throw new AppError('NOT_FOUND', 'File version not found');
            }
            return found;
          });
    const authorUserId = userIdFromAcdActor(version.author);
    if (authorUserId === null) {
      throw new AppError(
        'UNAVAILABLE',
        'A share cannot be issued because the ACD author is not a local user',
      );
    }
    const fileRefId = await this.#ensureRef(access, file, version, authorUserId);
    const ticket = await this.#createDownloadTicket(
      principal,
      access,
      fileRefId,
      file.id,
      version.id,
    );
    return {
      space: spaceView(access.space),
      fileId: file.id,
      versionId: version.id,
      versionSeq: version.seq,
      name: file.name,
      path: file.path,
      shareId: ticket.shareId,
      url: ticket.url,
      expiresAt: ticket.expiresAt,
    };
  }

  async revokeShare(
    principal: ActorPrincipal,
    input: FileShareRevokeInput,
  ): Promise<{ readonly shareId: string; readonly revokedAt: string }> {
    requireScope(principal, 'file:write');
    const shareId = parseUuid(input.shareId, 'share_id');
    const share = await this.#db.begin((tx) =>
      loadShareAccess(tx, principal.userId, principal.organizationId, shareId),
    );
    if (share === null) throw new AppError('NOT_FOUND', 'File share not found');
    if (
      share.created_by !== principal.userId &&
      share.role !== 'owner' &&
      share.role !== 'admin'
    ) {
      throw new AppError('FORBIDDEN', 'Only the creator or a project admin can revoke this share');
    }
    if (share.revoked_at === null) {
      const rows = (await this.#db`
        select acd_space_id from file_spaces where id = ${share.space_id}
      `) as unknown as { acd_space_id: string | null }[];
      const acdSpace = rows[0]?.acd_space_id ?? null;
      if (acdSpace !== null) {
        try {
          await this.#acd.revokeShare(acdSpace, share.acd_share_id);
        } catch (error) {
          if (!isNotFound(error)) throw mapAcdError(error);
        }
      }
      await this.#db.begin((tx) => markShareRevoked(tx, shareId));
    }
    return { shareId, revokedAt: new Date().toISOString() };
  }

  async openDownload(ticket: string): Promise<FileDownload> {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(ticket)) {
      throw new AppError('NOT_FOUND', 'Download ticket not found');
    }
    try {
      return await this.#acd.readShared(ticket);
    } catch (error) {
      if (isNotFound(error)) throw new AppError('NOT_FOUND', 'Download ticket not found');
      throw mapAcdError(error);
    }
  }

  async #resolveSource(
    principal: ActorPrincipal,
    targetProjectId: string,
    input: FileSourceInput,
  ): Promise<ResolvedSource> {
    const sourceProjectId =
      input.projectId === undefined
        ? targetProjectId
        : parseUuid(input.projectId, 'source.project_id');
    const sourceFileId = requireId(input.fileId, 'source.file_id');
    const sourceVersionId = requireId(input.versionId, 'source.version_id');
    const access = await this.#spaces.ensureReady(principal, sourceProjectId);
    const file = await this.#call(() =>
      this.#acd.getFile(principal.userId, acdSpaceId(access), sourceFileId),
    );
    const version = await this.#call(async () => {
      const found = await this.#acd.getVersion(
        principal.userId,
        acdSpaceId(access),
        sourceVersionId,
      );
      if (found.fileId !== sourceFileId) {
        throw new AppError('NOT_FOUND', 'Source version not found');
      }
      return found;
    });
    const authorUserId = userIdFromAcdActor(version.author);
    const ref =
      authorUserId === null
        ? null
        : await this.#db.begin((tx) => findFileRef(tx, access.space.id, file.id, version.id));
    return {
      spaceId: acdSpaceId(access),
      fileId: sourceFileId,
      versionId: sourceVersionId,
      hash: version.hash,
      fileRefId: ref?.id ?? null,
    };
  }

  async #reconcileWrite(
    principal: ActorPrincipal,
    access: FileSpaceAccess,
    input: {
      readonly path: string | undefined;
      readonly fileId: string | undefined;
      readonly hash: string;
    },
  ): Promise<AcdWriteResult> {
    const actor = acdActorForUser(principal.userId);
    try {
      if (input.path !== undefined) {
        const entry = await this.#acd.resolveEntry(
          principal.userId,
          acdSpaceId(access),
          input.path,
        );
        if (
          entry.kind === 'file' &&
          entry.file !== null &&
          entry.file.hash === input.hash &&
          entry.file.author === actor
        ) {
          return {
            spaceId: acdSpaceId(access),
            fileId: entry.id,
            versionId: entry.file.versionId,
            path: entry.path,
            seq: entry.file.seq,
            hash: entry.file.hash,
            size: entry.file.size,
          };
        }
      } else if (input.fileId !== undefined) {
        const file = await this.#acd.getFile(
          principal.userId,
          acdSpaceId(access),
          input.fileId,
        );
        if (file.head.hash === input.hash && file.head.author === actor) {
          return {
            spaceId: acdSpaceId(access),
            fileId: file.id,
            versionId: file.head.id,
            path: file.path,
            seq: file.head.seq,
            hash: file.head.hash,
            size: file.head.size,
          };
        }
      }
    } catch {
      // Fall through to the explicit unknown-result error below.
    }
    this.#logger?.warn('file_write_timeout_unreconciled', {
      project_id: access.space.project_id,
    });
    throw new AppError(
      'UNAVAILABLE',
      'ACD write timed out and could not be reconciled; retry with the same request_id',
    );
  }

  async #mapWriteError(
    error: unknown,
    principal: ActorPrincipal,
    access: FileSpaceAccess,
    fileId: string | undefined,
  ): Promise<AppError> {
    if (error instanceof AcdError && error.code === 'version_conflict' && fileId !== undefined) {
      const current = await this.#acd
        .getFile(principal.userId, acdSpaceId(access), fileId)
        .catch(() => null);
      return new AppError(
        'STALE_REVISION',
        'base_version does not match the current head; re-read the file and merge',
        {
          details: [
            {
              field: 'base_version',
              reason:
                current === null
                  ? 'current_head_unknown'
                  : `current_head:${current.head.id}`,
            },
          ],
        },
      );
    }
    if (error instanceof AcdError && error.code === 'version_conflict') {
      return new AppError('STALE_REVISION', 'base_version does not match the current head');
    }
    if (error instanceof AcdError && error.code === 'request_conflict') {
      return new AppError('CONFLICT', 'request_id was already used with different input');
    }
    return mapAcdError(error);
  }

  async #createDownloadTicket(
    principal: ActorPrincipal,
    access: FileSpaceAccess,
    fileRefId: string,
    fileId: string,
    versionId: string,
  ): Promise<FileDownloadTicket> {
    const created = await this.#call(() =>
      this.#acd.createShare(acdSpaceId(access), {
        fileId,
        versionId,
        ttlSeconds: FILE_LIMITS.downloadTicketTtlSeconds,
      }),
    );
    let stored: { id: string; expiresAt: string };
    try {
      stored = await this.#db.begin((tx) =>
        insertShare(tx, {
          spaceId: access.space.id,
          fileRefId,
          fileId,
          versionId,
          acdShareId: created.id,
          scope: 'download',
          expiresAt: created.expiresAt,
          createdBy: principal.userId,
        }),
      );
    } catch (error) {
      await this.#acd.revokeShare(acdSpaceId(access), created.id).catch(() => undefined);
      throw error;
    }
    return {
      url: `/files/download?ticket=${encodeURIComponent(created.token)}`,
      shareId: stored.id,
      expiresAt: stored.expiresAt,
    };
  }

  async #ensureRef(
    access: FileSpaceAccess,
    file: AcdFile,
    version: AcdVersion,
    authorUserId: string,
  ): Promise<string> {
    const existing = await this.#db.begin((tx) =>
      findFileRef(tx, access.space.id, file.id, version.id),
    );
    if (existing !== null) return existing.id;
    const row = await this.#db.begin((tx) =>
      upsertFileRef(tx, {
        spaceId: access.space.id,
        file,
        version,
        authorUserId,
        sourceFileRefId: null,
      }),
    );
    return row.id;
  }

  async #getFileWithRetry(
    principal: ActorPrincipal,
    spaceId: string,
    fileId: string,
  ): Promise<AcdFile> {
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.#acd.getFile(principal.userId, spaceId, fileId);
      } catch (error) {
        last = error;
      }
    }
    throw mapAcdError(last);
  }

  async #userNames(authors: readonly string[]): Promise<Map<string, string>> {
    const ids = authors
      .map((author) => userIdFromAcdActor(author))
      .filter((id): id is string => id !== null);
    if (ids.length === 0) return new Map();
    return this.#db.begin((tx) => loadUserNames(tx, ids));
  }

  async #assertStillMember(
    principal: ActorPrincipal,
    access: FileSpaceAccess,
  ): Promise<void> {
    if (access.space.project_id === null) return;
    await this.#spaces.assertMember(
      principal.userId,
      principal.organizationId,
      access.space.project_id,
      principal.representative,
    );
  }

  async #call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapAcdError(error);
    }
  }

  /** Structural implementation of the project package's library port. */
  async ensureProvisioning(
    tx: Parameters<FileSpaceService['ensureProvisioning']>[0],
    input: ProvisioningInput,
  ): Promise<void> {
    return this.#spaces.ensureProvisioning(tx, input);
  }

  async provision(projectId: string): Promise<FileSpaceView | null> {
    return this.#spaces.provision(projectId);
  }
}

export function createFileService(
  db: Db,
  acd: AcdPort,
  options: FileServiceOptions = {},
): FileService {
  const spaces = new FileSpaceService(db, acd, options);
  return new FileService(db, spaces, acd, options);
}
