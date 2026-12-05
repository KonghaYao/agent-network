import type { DbExecutor } from '@webots/db';
import type { AcdFile, AcdVersion } from './acd-port.ts';
import { requiredDateString } from './helpers.ts';

export interface FileRefRow {
  readonly id: string;
  readonly space_id: string;
  readonly acd_file_id: string;
  readonly acd_version_id: string;
  readonly path: string;
  readonly name: string;
  readonly mime_type: string;
  readonly size_bytes: string | number | bigint;
  readonly author_user_id: string;
  readonly version_seq: string | number | bigint;
  readonly sha256: string;
  readonly metadata: Record<string, unknown>;
  readonly source_file_ref_id: string | null;
  readonly created_at: Date | string;
}

export interface FileShareRow {
  readonly id: string;
  readonly space_id: string;
  readonly file_ref_id: string;
  readonly acd_file_id: string;
  readonly acd_version_id: string;
  readonly acd_share_id: string;
  readonly scope: string;
  readonly expires_at: Date | string;
  readonly revoked_at: Date | string | null;
  readonly created_by: string;
  readonly created_at: Date | string;
  readonly project_id: string | null;
  readonly organization_id: string;
  readonly role: string;
}

export interface UpsertFileRefInput {
  readonly spaceId: string;
  readonly file: AcdFile;
  readonly version: AcdVersion;
  readonly authorUserId: string;
  readonly sourceFileRefId?: string | null;
}

/**
 * A replay of the same ACD write returns the same version; the reference is
 * immutable, so path/name from the first observation are never rewritten by a
 * later move or replay.
 */
export async function upsertFileRef(
  tx: DbExecutor,
  input: UpsertFileRefInput,
): Promise<FileRefRow> {
  const inserted = (await tx`
    insert into file_refs (
      space_id, acd_file_id, acd_version_id, path, name, mime_type, size_bytes,
      author_user_id, version_seq, sha256, metadata, source_file_ref_id
    ) values (
      ${input.spaceId}, ${input.file.id}, ${input.version.id}, ${input.file.path},
      ${input.file.name}, ${input.file.mediaType}, ${input.version.size},
      ${input.authorUserId}, ${input.version.seq}, ${input.version.hash},
      ${tx.json(input.file.metadata as never)}, ${input.sourceFileRefId ?? null}
    )
    on conflict (space_id, acd_file_id, acd_version_id) do nothing
    returning *
  `) as unknown as FileRefRow[];
  if (inserted[0] !== undefined) return inserted[0];
  const existing = await findFileRef(
    tx,
    input.spaceId,
    input.file.id,
    input.version.id,
  );
  if (existing === null) throw new Error('file ref upsert lost its row');
  return existing;
}

export async function findFileRef(
  tx: DbExecutor,
  spaceId: string,
  fileId: string,
  versionId: string,
): Promise<FileRefRow | null> {
  const rows = (await tx`
    select * from file_refs
    where space_id = ${spaceId}
      and acd_file_id = ${fileId}
      and acd_version_id = ${versionId}
    limit 1
  `) as unknown as FileRefRow[];
  return rows[0] ?? null;
}

/** Fixed delivery refs are read by id inside one project library space. */
export async function findFileRefById(
  tx: DbExecutor,
  spaceId: string,
  fileRefId: string,
): Promise<FileRefRow | null> {
  const rows = (await tx`
    select * from file_refs
    where id = ${fileRefId} and space_id = ${spaceId}
    limit 1
  `) as unknown as FileRefRow[];
  return rows[0] ?? null;
}

export async function insertShare(
  tx: DbExecutor,
  input: {
    readonly spaceId: string;
    readonly fileRefId: string;
    readonly fileId: string;
    readonly versionId: string;
    readonly acdShareId: string;
    readonly scope: string;
    readonly expiresAt: string;
    readonly createdBy: string;
  },
): Promise<{ readonly id: string; readonly expiresAt: string }> {
  const rows = (await tx`
    insert into file_shares (
      space_id, file_ref_id, acd_file_id, acd_version_id, acd_share_id,
      scope, expires_at, created_by
    ) values (
      ${input.spaceId}, ${input.fileRefId}, ${input.fileId}, ${input.versionId},
      ${input.acdShareId}, ${input.scope}, ${input.expiresAt}, ${input.createdBy}
    )
    returning id, expires_at
  `) as unknown as { id: string; expires_at: Date | string }[];
  const row = rows[0];
  if (row === undefined) throw new Error('file share insert failed');
  return { id: row.id, expiresAt: requiredDateString(row.expires_at) };
}

export async function loadShareAccess(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  shareId: string,
): Promise<FileShareRow | null> {
  const rows = (await tx`
    select sh.*, fs.project_id, fs.organization_id, pm.role
    from file_shares sh
    join file_spaces fs on fs.id = sh.space_id
    join projects p
      on p.id = fs.project_id and p.organization_id = fs.organization_id
     and p.status = 'active'
    join project_members pm
      on pm.project_id = fs.project_id and pm.user_id = ${userId}
     and pm.removed_at is null
    where sh.id = ${shareId}
      and fs.organization_id = ${organizationId}
    limit 1
  `) as unknown as FileShareRow[];
  return rows[0] ?? null;
}

export async function markShareRevoked(
  tx: DbExecutor,
  shareId: string,
): Promise<void> {
  await tx`
    update file_shares
    set revoked_at = coalesce(revoked_at, now())
    where id = ${shareId}
  `;
}
