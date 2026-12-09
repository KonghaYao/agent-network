import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type { Logger } from '@webots/kernel';
import {
  AcdError,
  type AcdFile,
  type AcdPort,
  type AcdRole,
  type AcdVersion,
  type AcdWriteResult,
} from './acd-port.ts';
import { spaceView, type FileSpaceRow } from './access.ts';
import type {
  FileSpaceView,
  PreparedRoomAttachment,
  RoomAttachmentContent,
  RoomAttachmentInput,
  RoomAttachmentReadResult,
  RoomAttachmentUploadInput,
  RoomAttachmentUploadResult,
  RoomAttachmentView,
} from './contracts.ts';
import { FILE_LIMITS } from './limits.ts';
import { claimAttachmentUploads, recordAttachmentUpload } from './attachment-uploads.ts';
import {
  acdActorForUser,
  loadUserNames,
  parseUuid,
  userIdFromAcdActor,
} from './helpers.ts';
import {
  assertRoomMember,
  loadRoomForProvisioning,
  loadRoomMemberGrants,
  loadRoomWorkspace,
  roomWorkspaceNotFound,
  type RoomRow,
  type RoomWorkspaceAccess,
} from './room-access.ts';
import { findFileRefById, type FileRefRow } from './repository.ts';
import {
  canInlineText,
  isNotFound,
  isTimeout,
  mapAcdError,
  normalizeRequestId,
  requireId,
  requireScope,
  sha256,
} from './views.ts';

export interface RoomWorkspaceServiceOptions {
  readonly logger?: Logger;
}

export type RoomGrantReconcileStatus = 'skipped' | 'applied' | 'failed';

export interface RoomGrantReconcileResult {
  readonly status: RoomGrantReconcileStatus;
  readonly granted: number;
  readonly updated: number;
  readonly revoked: number;
  readonly reason: string | null;
}

interface GrantSnapshot {
  readonly room: RoomRow;
  readonly space: FileSpaceRow;
  readonly members: readonly { readonly user_id: string }[];
}

/**
 * One ACD space per room. Provisioning is idempotent by `request_key`, `ready`
 * is only written after every active member has a writer grant, and ACD calls
 * never run inside the database transaction that snapshots membership.
 *
 * Room roles are governance roles; every active member is a writer because
 * chat attachments are co-authored content. Releasing a role change still
 * runs the same desired-state diff.
 */
export class RoomWorkspaceService {
  readonly #db: Db;
  readonly #acd: AcdPort;
  readonly #logger: Logger | undefined;
  readonly #locks = new Map<string, Promise<void>>();

  constructor(db: Db, acd: AcdPort, options: RoomWorkspaceServiceOptions = {}) {
    this.#db = db;
    this.#acd = acd;
    this.#logger = options.logger;
  }

  /**
   * Inserts the provisioning row. Called lazily before the first upload, or by
   * a caller that already owns a transaction; the ACD call happens elsewhere.
   */
  async ensureProvisioning(tx: Parameters<typeof assertRoomMember>[0], roomId: string): Promise<void> {
    const room = await loadRoomForProvisioning(tx, roomId);
    if (room === null || room.status !== 'active') throw roomWorkspaceNotFound();
    await tx`
      insert into file_spaces (
        organization_id, project_id, room_id, purpose, template, status, request_key
      ) values (
        ${room.organization_id}, null, ${roomId}, 'room', '{}', 'provisioning',
        ${crypto.randomUUID()}
      )
      on conflict (room_id) where purpose = 'room' do nothing
    `;
  }

  /** Provision or reconcile; safe to call from a post-commit hook. */
  async reconcile(roomIdInput: string): Promise<RoomGrantReconcileResult> {
    let roomId: string;
    try {
      roomId = parseUuid(roomIdInput, 'roomId');
    } catch {
      return skipped('invalid_room');
    }
    try {
      return await this.#withLock(roomId, () => this.#reconcile(roomId));
    } catch (error) {
      this.#logger?.warn('room_workspace_grant_reconcile_failed', {
        room_id: roomId,
        error_name: error instanceof Error ? error.name : typeof error,
      });
      return failed('grant synchronization unavailable');
    }
  }

  async retry(principal: ActorPrincipal, roomIdInput: string): Promise<FileSpaceView> {
    requireScope(principal, 'file:write');
    const roomId = parseUuid(roomIdInput, 'roomId');
    await this.#assertMember(principal, roomId);
    await this.#loadOrCreateRow(principal, roomId);
    await this.provision(roomId);
    const access = await this.#db.begin((tx) =>
      loadRoomWorkspace(tx, principal.userId, principal.organizationId, roomId),
    );
    if (access.space.status !== 'ready') {
      throw new AppError('UNAVAILABLE', 'Room workspace is not ready');
    }
    if (access.space.last_error !== null) {
      await this.#reconcile(roomId);
    }
    const refreshed = await this.#db.begin((tx) =>
      this.#loadRow(tx, roomId),
    );
    if (refreshed === null) throw roomWorkspaceNotFound();
    return spaceView(refreshed);
  }

  async upload(
    principal: ActorPrincipal,
    roomIdInput: string,
    input: RoomAttachmentUploadInput,
  ): Promise<RoomAttachmentUploadResult> {
    requireScope(principal, 'file:write');
    const roomId = parseUuid(roomIdInput, 'roomId');
    const requestId = normalizeRequestId(input.requestId);
    const data = input.data;
    if (!(data instanceof Uint8Array) || data.byteLength > FILE_LIMITS.uploadMaxBytes) {
      throw new AppError(
        'INVALID_ARGUMENT',
        `Attachment exceeds the ${FILE_LIMITS.uploadMaxBytes} byte limit`,
        { httpStatus: 413 },
      );
    }
    const name = normalizeFileName(input.fileName);
    const mimeType = normalizeMimeType(input.mimeType, name);
    const access = await this.ensureReady(principal, roomId);
    const acdSpace = this.#acdSpace(access);

    const path = attachmentPath(requestId, name);
    let written: AcdWriteResult;
    try {
      written = await this.#acd.write(principal.userId, acdSpace, {
        requestId,
        path,
        data,
        metadata: {
          kind: 'chat_attachment',
          room_id: roomId,
          uploader_user_id: principal.userId,
          attachment_name: name,
        },
      });
    } catch (error) {
      if (isTimeout(error)) {
        written = await this.#reconcileUpload(principal, access, path, sha256(data), data.byteLength);
      } else {
        throw this.#mapUploadError(error);
      }
    }

    const file = await this.#getFileWithRetry(principal, access, written.fileId);
    const version = await this.#call(() =>
      this.#acd.getVersion(principal.userId, acdSpace, written.versionId),
    );
    const expectedHash = sha256(data);
    if (
      version.author !== acdActorForUser(principal.userId) ||
      version.hash !== expectedHash ||
      version.size !== data.byteLength
    ) {
      this.#logger?.error('room_attachment_write_mismatch', {
        room_id: roomId,
        file_id: written.fileId,
      });
      throw new AppError('UNAVAILABLE', 'ACD upload result did not match the authenticated user');
    }

    const names = await this.#db.begin((tx) => loadUserNames(tx, [principal.userId]));
    await this.#db.begin((tx) =>
      recordAttachmentUpload(tx, {
        spaceId: access.space.id,
        roomId,
        uploaderUserId: principal.userId,
        fileId: file.id,
        versionId: version.id,
        revision: file.revision,
        path: file.path,
        name: attachmentName(file.metadata, file.name),
        mimeType: version.mediaType || mimeType,
        sizeBytes: version.size,
        versionSeq: version.seq,
        hash: version.hash,
        requestId,
      }),
    );
    return {
      space: spaceView(access.space),
      fileId: file.id,
      versionId: version.id,
      path: file.path,
      name: attachmentName(file.metadata, file.name),
      mimeType: version.mediaType || mimeType,
      sizeBytes: version.size,
      versionSeq: version.seq,
      hash: version.hash,
      authorUserId: principal.userId,
      authorName: names.get(principal.userId) ?? null,
    };
  }

  /**
   * Resolves ACD metadata for message attachments. The message transaction
   * later inserts the immutable refs and attachment rows from this snapshot.
   */
  async prepareMessageAttachments(
    principal: ActorPrincipal,
    roomIdInput: string,
    inputs: readonly RoomAttachmentInput[],
  ): Promise<readonly PreparedRoomAttachment[]> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    if (!Array.isArray(inputs) || inputs.length === 0) return [];
    if (inputs.length > FILE_LIMITS.attachmentMaxCount) {
      throw new AppError(
        'LIMIT',
        `A message can contain at most ${FILE_LIMITS.attachmentMaxCount} attachments`,
      );
    }
    const seen = new Set<string>();
    const parsed = inputs.map((input) => {
      const fileId = requireId(input.fileId, 'attachments.file_id');
      const versionId = requireId(input.versionId, 'attachments.version_id');
      if (seen.has(versionId)) {
        throw new AppError('INVALID_ARGUMENT', 'attachments contain a duplicate version');
      }
      seen.add(versionId);
      return { fileId, versionId };
    });
    const access = await this.ensureReady(principal, roomId);
    const acdSpace = this.#acdSpace(access);
    const prepared: PreparedRoomAttachment[] = [];
    for (const input of parsed) {
      const file = await this.#call(() =>
        this.#acd.getFile(principal.userId, acdSpace, input.fileId),
      );
      if (
        file.metadata.kind !== 'chat_attachment' ||
        file.metadata.room_id !== roomId
      ) {
        throw new AppError(
          'INVALID_ARGUMENT',
          'Only attachments uploaded to this room workspace can be attached',
        );
      }
      const version = await this.#call(async () => {
        const found = await this.#acd.getVersion(principal.userId, acdSpace, input.versionId);
        if (found.fileId !== input.fileId) {
          throw new AppError('NOT_FOUND', 'Attachment version not found');
        }
        return found;
      });
      if (version.size > FILE_LIMITS.uploadMaxBytes) {
        throw new AppError('INVALID_ARGUMENT', 'Attachment exceeds the 16 MiB limit');
      }
      const authorUserId = userIdFromAcdActor(version.author);
      if (authorUserId === null) {
        throw new AppError('UNAVAILABLE', 'Attachment author is not a local user');
      }
      prepared.push({
        spaceId: access.space.id,
        fileId: file.id,
        versionId: version.id,
        path: file.path,
        name: attachmentName(file.metadata, file.name),
        mimeType: version.mediaType,
        sizeBytes: version.size,
        versionSeq: version.seq,
        hash: version.hash,
        authorUserId,
        metadata: file.metadata,
      });
    }
    return prepared;
  }

  /**
   * Claims ledger rows inside the network send transaction. The update is the
   * race barrier against the orphan sweep: if the sweep already leased the row
   * (`deleting`) this throws and the message transaction rolls back.
   */
  async claimMessageAttachments(
    tx: DbExecutor,
    roomIdInput: string,
    messageId: string,
    attachments: readonly PreparedRoomAttachment[],
  ): Promise<void> {
    if (attachments.length === 0) return;
    const roomId = parseUuid(roomIdInput, 'roomId');
    await claimAttachmentUploads(tx, roomId, messageId, attachments);
  }

  /** Metadata + inline text for the attachment panel; never returns a ticket. */
  async read(
    principal: ActorPrincipal,
    roomIdInput: string,
    fileRefIdInput: string,
  ): Promise<RoomAttachmentReadResult> {
    requireScope(principal, 'file:read');
    const roomId = parseUuid(roomIdInput, 'roomId');
    const fileRefId = parseUuid(fileRefIdInput, 'fileRefId');
    const access = await this.ensureReady(principal, roomId);
    const ref = await this.#db.begin((tx) =>
      findFileRefById(tx, access.space.id, fileRefId),
    );
    if (ref === null) throw new AppError('NOT_FOUND', 'Attachment not found');
    const version = await this.#versionForRef(principal, access, ref);
    const textLike = isTextLike(ref.mime_type, ref.name);
    let contentText: string | null = null;
    if (textLike && Number(ref.size_bytes) <= FILE_LIMITS.inlineTextMaxBytes) {
      const content = await this.#readVersion(principal, access, version.id);
      this.#assertVersionMatchesRef(ref, version, content);
      contentText = canInlineText(ref.mime_type, ref.name, content)
        ? new TextDecoder('utf-8', { fatal: false }).decode(content)
        : null;
    }
    const names = await this.#db.begin((tx) => loadUserNames(tx, [ref.author_user_id]));
    const base = `/api/network/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(fileRefId)}`;
    return {
      attachment: attachmentView(ref, names.get(ref.author_user_id) ?? null),
      contentText,
      contentUrl: `${base}/content`,
      downloadUrl: `${base}/content?download=1`,
      previewable: isPreviewable(ref.mime_type, ref.name),
      inlineText: contentText !== null,
    };
  }

  /** Authenticated content read; authorization is re-checked on every call. */
  async content(
    principal: ActorPrincipal,
    roomIdInput: string,
    fileRefIdInput: string,
  ): Promise<RoomAttachmentContent> {
    requireScope(principal, 'file:read');
    const roomId = parseUuid(roomIdInput, 'roomId');
    const fileRefId = parseUuid(fileRefIdInput, 'fileRefId');
    const access = await this.ensureReady(principal, roomId);
    const ref = await this.#db.begin((tx) =>
      findFileRefById(tx, access.space.id, fileRefId),
    );
    if (ref === null) throw new AppError('NOT_FOUND', 'Attachment not found');
    const version = await this.#versionForRef(principal, access, ref);
    const data = await this.#readVersion(principal, access, version.id);
    this.#assertVersionMatchesRef(ref, version, data);
    return {
      data,
      contentType: ref.mime_type,
      fileName: ref.name,
    };
  }

  /** Source metadata for copying one fixed version into a project library. */
  async loadRefForCopy(
    principal: ActorPrincipal,
    roomIdInput: string,
    fileRefIdInput: string,
  ): Promise<{ readonly access: RoomWorkspaceAccess; readonly ref: FileRefRow; readonly version: AcdVersion }> {
    requireScope(principal, 'file:read');
    const roomId = parseUuid(roomIdInput, 'roomId');
    const fileRefId = parseUuid(fileRefIdInput, 'fileRefId');
    const access = await this.ensureReady(principal, roomId);
    const ref = await this.#db.begin((tx) =>
      findFileRefById(tx, access.space.id, fileRefId),
    );
    if (ref === null) throw new AppError('NOT_FOUND', 'Attachment not found');
    const version = await this.#versionForRef(principal, access, ref);
    return { access, ref, version };
  }

  async ensureReady(principal: ActorPrincipal, roomId: string): Promise<RoomWorkspaceAccess> {
    await this.#assertMember(principal, roomId);
    await this.#loadOrCreateRow(principal, roomId);
    let access = await this.#db.begin((tx) =>
      loadRoomWorkspace(tx, principal.userId, principal.organizationId, roomId),
    );
    if (access.space.status !== 'ready') {
      await this.provision(roomId);
      access = await this.#db.begin((tx) =>
        loadRoomWorkspace(tx, principal.userId, principal.organizationId, roomId),
      );
    } else if (access.space.last_error !== null) {
      await this.reconcile(roomId);
    }
    if (access.space.status !== 'ready') {
      throw new AppError(
        'UNAVAILABLE',
        access.space.status === 'error'
          ? 'Room workspace is unavailable; retry provisioning'
          : 'Room workspace is being provisioned',
      );
    }
    return access;
  }

  async provision(roomIdInput: string): Promise<FileSpaceView | null> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    return this.#withLock(roomId, () => this.#provision(roomId));
  }

  async #provision(roomId: string): Promise<FileSpaceView | null> {
    let row: FileSpaceRow | null = null;
    try {
      row = await this.#db.begin((tx) => this.#loadRow(tx, roomId));
      if (row === null) {
        throw new Error('room workspace row disappeared');
      }
      if (row.status === 'ready' && row.acd_space_id !== null) return spaceView(row);

      const room = await this.#db.begin((tx) => loadRoomForProvisioning(tx, roomId));
      if (room === null || room.status !== 'active') {
        await this.#recordFailure(row.id, 'Room is not active');
        return await this.#viewOrNull(roomId);
      }

      let acdSpaceId = row.acd_space_id;
      if (acdSpaceId === null) {
        acdSpaceId = await this.#createOrAdoptSpace(roomId, row.request_key);
        await this.#storeSpaceId(row.id, acdSpaceId);
      }

      const members = await this.#db.begin((tx) => loadRoomMemberGrants(tx, roomId));
      await this.#applyGrants(
        acdSpaceId,
        roomId,
        desiredGrants(members.map((member) => member.user_id)),
      );
      const ready = await this.#markReady(row.id, acdSpaceId);
      await this.#reconcile(roomId);
      return (await this.#viewOrNull(roomId)) ?? ready;
    } catch (error) {
      const message = grantErrorSummary(error);
      if (row !== null) await this.#recordFailure(row.id, message).catch(() => undefined);
      this.#logger?.warn('room_workspace_provision_failed', {
        room_id: roomId,
        error_name: error instanceof Error ? error.name : typeof error,
      });
      return await this.#viewOrNull(roomId).catch(() => null);
    }
  }

  async #reconcile(roomId: string): Promise<RoomGrantReconcileResult> {
    const snapshot = await this.#db.begin(async (tx) => {
      const room = await loadRoomForProvisioning(tx, roomId);
      if (room === null) return null;
      const rows = (await tx`
        select * from file_spaces
        where room_id = ${roomId} and purpose = 'room'
        limit 1
      `) as unknown as FileSpaceRow[];
      const space = rows[0];
      if (space === undefined) return null;
      const members =
        room.status === 'active' ? await loadRoomMemberGrants(tx, roomId) : [];
      return { room, space, members } satisfies GrantSnapshot;
    });
    if (snapshot === null) return skipped('room_not_found');
    const { room, space, members } = snapshot;
    if (space.status !== 'ready' || space.acd_space_id === null) {
      return skipped('workspace_not_ready');
    }
    const acdSpaceId = space.acd_space_id;
    try {
      const diff = await this.#applyGrants(
        acdSpaceId,
        roomId,
        desiredGrants(members.map((member) => member.user_id)),
      );
      // A removed member must not keep a live capability that was issued while
      // they were a member. Dissolution revokes everything for the same reason.
      if (diff.revoked > 0 || room.status !== 'active') {
        await this.#revokeActiveShares(space.id, acdSpaceId);
      }
      await this.#clearGrantFailure(space.id);
      if (diff.granted + diff.updated + diff.revoked > 0) {
        this.#logger?.info('room_workspace_grants_reconciled', {
          room_id: roomId,
          granted: diff.granted,
          updated: diff.updated,
          revoked: diff.revoked,
        });
      }
      return { status: 'applied', ...diff, reason: null };
    } catch (error) {
      return this.#grantFailure(space, roomId, error);
    }
  }

  async #applyGrants(
    acdSpaceId: string,
    roomId: string,
    desired: ReadonlyMap<string, AcdRole>,
  ): Promise<{ granted: number; updated: number; revoked: number }> {
    const actual = await this.#acd.listGrants(acdSpaceId);
    const actualByActor = new Map(actual.map((grant) => [grant.actorId, grant]));
    let granted = 0;
    let updated = 0;
    let revoked = 0;

    for (const grant of actual) {
      const userId = userIdFromAcdActor(grant.actorId);
      if (userId === null) continue;
      const wanted = desired.get(grant.actorId);
      if (wanted === undefined) {
        await this.#acd.revokeGrant(acdSpaceId, userId);
        revoked += 1;
      } else if (grant.role !== wanted) {
        await this.#acd.grantRole(acdSpaceId, userId, wanted);
        updated += 1;
      }
    }
    for (const [actorId, role] of desired) {
      if (actualByActor.has(actorId)) continue;
      const userId = userIdFromAcdActor(actorId);
      if (userId === null) continue;
      await this.#acd.grantRole(acdSpaceId, userId, role);
      granted += 1;
    }
    this.#logger?.debug?.('room_workspace_grant_diff', {
      room_id: roomId,
      granted,
      updated,
      revoked,
    });
    return { granted, updated, revoked };
  }

  async #revokeActiveShares(spaceId: string, acdSpaceId: string): Promise<void> {
    const shares = (await this.#db`
      select id, acd_share_id from file_shares
      where space_id = ${spaceId} and revoked_at is null
    `) as unknown as { id: string; acd_share_id: string }[];
    for (const share of shares) {
      try {
        await this.#acd.revokeShare(acdSpaceId, share.acd_share_id);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      await this.#db`
        update file_shares
        set revoked_at = coalesce(revoked_at, now())
        where id = ${share.id}
      `;
    }
  }

  async #createOrAdoptSpace(roomId: string, requestId: string): Promise<string> {
    const name = roomSpaceName(roomId);
    try {
      const space = await this.#acd.createSpace({ requestId, name, mode: 'free' });
      return space.id;
    } catch (error) {
      if (!isTimeout(error)) throw error;
      const spaces = await this.#acd.listServiceSpaces();
      const matches = spaces.filter((space) => space.name === name && space.mode === 'free');
      if (matches.length === 1 && matches[0] !== undefined) return matches[0].id;
      if (matches.length > 1) throw new Error('multiple ACD spaces match this room');
      throw error;
    }
  }

  async #reconcileUpload(
    principal: ActorPrincipal,
    access: RoomWorkspaceAccess,
    path: string,
    hash: string,
    size: number,
  ): Promise<AcdWriteResult> {
    const actor = acdActorForUser(principal.userId);
    try {
      const entry = await this.#acd.resolveEntry(
        principal.userId,
        this.#acdSpace(access),
        path,
      );
      if (
        entry.kind === 'file' &&
        entry.file !== null &&
        entry.file.hash === hash &&
        entry.file.size === size &&
        entry.file.author === actor
      ) {
        return {
          spaceId: this.#acdSpace(access),
          fileId: entry.id,
          versionId: entry.file.versionId,
          path: entry.path,
          seq: entry.file.seq,
          hash: entry.file.hash,
          size: entry.file.size,
        };
      }
    } catch {
      // Fall through to the explicit unknown-result error.
    }
    throw new AppError(
      'UNAVAILABLE',
      'ACD upload timed out and could not be reconciled; retry with the same request_id',
    );
  }

  #mapUploadError(error: unknown): AppError {
    if (error instanceof AcdError && error.code === 'request_conflict') {
      return new AppError('CONFLICT', 'request_id was already used with different input');
    }
    if (error instanceof AcdError && error.code === 'path_conflict') {
      return new AppError('CONFLICT', 'Attachment path already exists');
    }
    return mapAcdError(error);
  }

  async #versionForRef(
    principal: ActorPrincipal,
    access: RoomWorkspaceAccess,
    ref: FileRefRow,
  ): Promise<AcdVersion> {
    return this.#call(async () => {
      const version = await this.#acd.getVersion(
        principal.userId,
        this.#acdSpace(access),
        ref.acd_version_id,
      );
      if (version.fileId !== ref.acd_file_id) {
        throw new AppError('NOT_FOUND', 'Attachment version not found');
      }
      return version;
    });
  }

  async #readVersion(
    principal: ActorPrincipal,
    access: RoomWorkspaceAccess,
    versionId: string,
  ): Promise<Uint8Array> {
    const content = await this.#call(() =>
      this.#acd.readVersion(principal.userId, this.#acdSpace(access), versionId),
    );
    return content.data;
  }

  #assertVersionMatchesRef(ref: FileRefRow, version: AcdVersion, data: Uint8Array): void {
    if (
      data.byteLength !== version.size ||
      sha256(data) !== version.hash ||
      version.hash !== ref.sha256 ||
      version.size !== Number(ref.size_bytes)
    ) {
      throw new AppError('UNAVAILABLE', 'Attachment content did not match its metadata');
    }
  }

  async #getFileWithRetry(
    principal: ActorPrincipal,
    access: RoomWorkspaceAccess,
    fileId: string,
  ): Promise<AcdFile> {
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.#acd.getFile(principal.userId, this.#acdSpace(access), fileId);
      } catch (error) {
        last = error;
      }
    }
    throw mapAcdError(last);
  }

  async #assertMember(principal: ActorPrincipal, roomId: string): Promise<void> {
    await this.#db.begin((tx) =>
      assertRoomMember(tx, principal.userId, principal.organizationId, roomId),
    );
  }

  async #loadOrCreateRow(
    principal: ActorPrincipal,
    roomId: string,
  ): Promise<FileSpaceRow> {
    const existing = await this.#db.begin((tx) => this.#loadRow(tx, roomId));
    if (existing !== null) {
      // The row can exist while membership was removed after creation; the
      // local check remains the first line of defense.
      await this.#assertMember(principal, roomId);
      return existing;
    }
    await this.#db.begin(async (tx) => {
      const room = await assertRoomMember(
        tx,
        principal.userId,
        principal.organizationId,
        roomId,
      );
      await this.ensureProvisioning(tx, room.id);
    });
    const created = await this.#db.begin((tx) => this.#loadRow(tx, roomId));
    if (created === null) throw roomWorkspaceNotFound();
    return created;
  }

  async #loadRow(
    tx: Parameters<typeof findFileRefById>[0],
    roomId: string,
  ): Promise<FileSpaceRow | null> {
    const rows = (await tx`
      select * from file_spaces
      where room_id = ${roomId} and purpose = 'room'
      limit 1
    `) as unknown as FileSpaceRow[];
    return rows[0] ?? null;
  }

  async #viewOrNull(roomId: string): Promise<FileSpaceView | null> {
    const row = await this.#db.begin((tx) => this.#loadRow(tx, roomId));
    return row === null ? null : spaceView(row);
  }

  async #storeSpaceId(spaceId: string, acdSpaceId: string): Promise<void> {
    await this.#db`
      update file_spaces
      set acd_space_id = ${acdSpaceId}, updated_at = now()
      where id = ${spaceId} and acd_space_id is null
    `;
  }

  async #markReady(spaceId: string, acdSpaceId: string): Promise<FileSpaceView> {
    const rows = (await this.#db`
      update file_spaces
      set status = 'ready', acd_space_id = ${acdSpaceId}, ready_at = now(),
          last_error = null, updated_at = now()
      where id = ${spaceId} and purpose = 'room'
      returning *
    `) as unknown as FileSpaceRow[];
    const row = rows[0];
    if (row === undefined) throw new Error('room workspace update failed');
    return spaceView(row);
  }

  async #recordFailure(spaceId: string, message: string): Promise<void> {
    await this.#db`
      update file_spaces
      set status = 'error', last_error = ${message.slice(0, FILE_LIMITS.lastErrorMaxLength)},
          updated_at = now()
      where id = ${spaceId} and status <> 'ready'
    `;
  }

  async #grantFailure(
    space: FileSpaceRow,
    roomId: string,
    error: unknown,
  ): Promise<RoomGrantReconcileResult> {
    const reason = grantErrorSummary(error);
    try {
      await this.#db`
        update file_spaces
        set last_error = ${reason}, updated_at = now()
        where id = ${space.id} and status = 'ready'
      `;
    } catch {
      // The original failure is still returned; a DB outage has no better sink.
    }
    this.#logger?.warn('room_workspace_grant_reconcile_failed', {
      room_id: roomId,
      error_name: error instanceof Error ? error.name : typeof error,
      ...(error instanceof AcdError
        ? { acd_kind: error.kind, acd_status: error.status, acd_code: error.code }
        : {}),
    });
    return failed(reason);
  }

  async #clearGrantFailure(spaceId: string): Promise<void> {
    await this.#db`
      update file_spaces
      set last_error = null, updated_at = now()
      where id = ${spaceId} and status = 'ready' and last_error is not null
    `;
  }

  async #withLock<T>(roomId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate, () => gate);
    this.#locks.set(roomId, tail);
    await previous.catch(() => undefined);
    try {
      return await work();
    } finally {
      release();
      if (this.#locks.get(roomId) === tail) this.#locks.delete(roomId);
    }
  }

  #acdSpace(access: RoomWorkspaceAccess): string {
    if (access.space.acd_space_id === null) {
      throw new AppError('UNAVAILABLE', 'Room workspace has no ACD space');
    }
    return access.space.acd_space_id;
  }

  async #call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapAcdError(error);
    }
  }
}

export function roomSpaceName(roomId: string): string {
  return `WeBots room ${roomId}`;
}

export function attachmentView(ref: FileRefRow, authorName: string | null): RoomAttachmentView {
  return {
    fileRefId: ref.id,
    fileId: ref.acd_file_id,
    versionId: ref.acd_version_id,
    versionSeq: Number(ref.version_seq),
    name: ref.name,
    mimeType: ref.mime_type,
    sizeBytes: Number(ref.size_bytes),
    hash: ref.sha256,
    authorUserId: ref.author_user_id,
    authorName,
    createdAt:
      ref.created_at instanceof Date ? ref.created_at.toISOString() : ref.created_at,
  };
}

function desiredGrants(userIds: readonly string[]): Map<string, AcdRole> {
  return new Map(userIds.map((userId) => [acdActorForUser(userId), 'writer' as const]));
}

function normalizeFileName(value: string): string {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'file name is required');
  }
  const base = value.split(/[\\/]/).at(-1)?.trim() ?? '';
  if (base.length === 0 || base.length > 512) {
    throw new AppError('INVALID_ARGUMENT', 'file name must be between 1 and 512 characters');
  }
  if (/[\u0000-\u001f\u007f]/.test(base)) {
    throw new AppError('INVALID_ARGUMENT', 'file name contains control characters');
  }
  return base;
}

function normalizeMimeType(value: string, name: string): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const mime = raw.length > 0 && raw.length <= 255 && !/[\u0000-\u001f\u007f]/.test(raw)
    ? raw
    : 'application/octet-stream';
  if (mime === 'application/octet-stream' && /\.(md|txt|json|csv|pdf|png|jpe?g|gif|webp)$/i.test(name)) {
    return mime;
  }
  return mime;
}

function attachmentName(
  metadata: Readonly<Record<string, unknown>>,
  fallback: string,
): string {
  const value = metadata.attachment_name;
  return typeof value === 'string' && value.length > 0 && value.length <= 512
    ? value
    : fallback;
}

function attachmentPath(requestId: string, name: string): string {  const safe = name
    .replace(/[\\/]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 200);
  const path = `/${requestId}-${safe}`;
  if (Buffer.byteLength(path, 'utf8') > FILE_LIMITS.pathMaxBytes) {
    throw new AppError('INVALID_ARGUMENT', 'attachment path is too long');
  }
  return path;
}

function isTextLike(mimeType: string, name: string): boolean {
  if (mimeType.startsWith('text/')) return true;
  if (
    [
      'application/json',
      'application/xml',
      'application/yaml',
      'application/x-yaml',
      'application/javascript',
      'application/typescript',
      'application/sql',
    ].includes(mimeType)
  ) {
    return true;
  }
  return /\.(md|markdown|txt|json|ya?ml|csv|ts|tsx|js|jsx|go|rs|py|sql|html|css|sh|toml|ini|log)$/i.test(
    name,
  );
}

function isPreviewable(mimeType: string, name: string): boolean {
  return (
    mimeType.startsWith('image/') ||
    mimeType === 'application/pdf' ||
    isTextLike(mimeType, name)
  );
}

function skipped(reason: string): RoomGrantReconcileResult {
  return { status: 'skipped', granted: 0, updated: 0, revoked: 0, reason };
}

function failed(reason: string): RoomGrantReconcileResult {
  return { status: 'failed', granted: 0, updated: 0, revoked: 0, reason };
}

function grantErrorSummary(error: unknown): string {
  if (error instanceof AcdError) {
    const detail = error.status === null ? error.kind : `http ${error.status}`;
    return `ACD grant sync failed (${detail})`.slice(0, FILE_LIMITS.lastErrorMaxLength);
  }
  return 'ACD grant sync failed';
}
