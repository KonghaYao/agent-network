import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db } from '@webots/db';
import type { Logger } from '@webots/kernel';
import { AcdError, type AcdFile, type AcdPort, type AcdWriteResult } from './acd-port.ts';
import {
  requireLibraryWriter,
  spaceView,
  type FileSpaceAccess,
} from './access.ts';
import type { FileWriteResult, RoomAttachmentCopyInput } from './contracts.ts';
import { acdActorForUser, loadUserNames, parseUuid, userIdFromAcdActor } from './helpers.ts';
import { upsertFileRef } from './repository.ts';
import type { RoomWorkspaceService } from './room-workspace.ts';
import type { FileSpaceService } from './space-service.ts';
import {
  acdSpaceId,
  entryViewForVersion,
  isTimeout,
  mapAcdError,
  normalizePath,
  normalizeRequestId,
  requireScope,
} from './views.ts';

export interface RoomCopyDependencies {
  readonly db: Db;
  readonly spaces: FileSpaceService;
  readonly rooms: RoomWorkspaceService;
  readonly acd: AcdPort;
  readonly logger?: Logger;
}

/**
 * Copies one pinned room version into a project library. The room source is
 * read with the caller's ACD identity, then a new library ref records
 * `source_file_ref_id`; later room updates cannot change the delivery.
 */
export async function copyRoomAttachmentToProject(
  deps: RoomCopyDependencies,
  principal: ActorPrincipal,
  input: RoomAttachmentCopyInput,
): Promise<FileWriteResult> {
  requireScope(principal, 'file:write');
  const projectId = parseUuid(input.projectId, 'project_id');
  const requestId = normalizeRequestId(input.requestId);
  const access = await deps.spaces.ensureReady(principal, projectId);
  requireLibraryWriter(access);
  const source = await deps.rooms.loadRefForCopy(
    principal,
    input.roomId,
    input.fileRefId,
  );
  const path =
    input.path === undefined
      ? libraryDeliveryPath(source.ref.name, requestId)
      : normalizePath(input.path);
  const sourceSpaceId = source.access.space.acd_space_id;
  if (sourceSpaceId === null) {
    throw new AppError('UNAVAILABLE', 'Room workspace has no ACD space');
  }

  let written: AcdWriteResult;
  try {
    written = await deps.acd.write(principal.userId, acdSpaceId(access), {
      requestId,
      path,
      source: {
        spaceId: sourceSpaceId,
        versionId: source.ref.acd_version_id,
      },
      metadata: {
        kind: 'library_delivery',
        source_room_id: input.roomId,
        source_file_ref_id: source.ref.id,
      },
    });
  } catch (error) {
    if (isTimeout(error)) {
      written = await reconcileCopy(deps, principal, access, path, source.ref.sha256);
    } else {
      throw mapCopyError(error);
    }
  }

  const file = await getFileWithRetry(deps, principal, access, written.fileId);
  const version = await callAcd(deps, () =>
    deps.acd.getVersion(principal.userId, acdSpaceId(access), written.versionId),
  );
  if (
    version.author !== acdActorForUser(principal.userId) ||
    version.hash !== source.ref.sha256 ||
    version.size !== Number(source.ref.size_bytes)
  ) {
    throw new AppError('UNAVAILABLE', 'ACD copy result did not match the fixed attachment');
  }
  const ref = await deps.db.begin((tx) =>
    upsertFileRef(tx, {
      spaceId: access.space.id,
      file,
      version,
      authorUserId: principal.userId,
      sourceFileRefId: source.ref.id,
    }),
  );
  const names = await deps.db.begin((tx) =>
    loadUserNames(
      tx,
      [userIdFromAcdActor(version.author)].filter((id): id is string => id !== null),
    ),
  );
  return {
    space: spaceView(access.space),
    entry: entryViewForVersion(file, version, names),
    fileRefId: ref.id,
    created: written.seq === 1,
  };
}

async function reconcileCopy(
  deps: RoomCopyDependencies,
  principal: ActorPrincipal,
  access: FileSpaceAccess,
  path: string,
  hash: string,
): Promise<AcdWriteResult> {
  const actor = acdActorForUser(principal.userId);
  try {
    const entry = await deps.acd.resolveEntry(
      principal.userId,
      acdSpaceId(access),
      path,
    );
    if (
      entry.kind === 'file' &&
      entry.file !== null &&
      entry.file.hash === hash &&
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
  } catch {
    // Fall through to the explicit unknown-result error.
  }
  throw new AppError(
    'UNAVAILABLE',
    'ACD copy timed out and could not be reconciled; retry with the same request_id',
  );
}

async function getFileWithRetry(
  deps: RoomCopyDependencies,
  principal: ActorPrincipal,
  access: FileSpaceAccess,
  fileId: string,
): Promise<AcdFile> {
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await deps.acd.getFile(principal.userId, acdSpaceId(access), fileId);
    } catch (error) {
      last = error;
    }
  }
  throw mapAcdError(last);
}

async function callAcd<T>(deps: RoomCopyDependencies, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AppError) throw error;
    deps.logger?.debug?.('room_copy_acd_failed', {
      error_name: error instanceof Error ? error.name : typeof error,
    });
    throw mapAcdError(error);
  }
}

function mapCopyError(error: unknown): AppError {
  if (error instanceof AcdError && error.code === 'request_conflict') {
    return new AppError('CONFLICT', 'request_id was already used with different input');
  }
  if (error instanceof AcdError && error.code === 'path_conflict') {
    return new AppError('CONFLICT', 'Library path already exists');
  }
  return mapAcdError(error);
}

function libraryDeliveryPath(name: string, requestId: string): string {
  const safe = name
    .replace(/[\\/]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 200);
  return normalizePath(`/Deliverables/${requestId}-${safe}`);
}
