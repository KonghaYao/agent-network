import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';

/**
 * One row per composer upload. The message transaction claims the exact ACD
 * version; the cleanup sweep only touches rows that are still `uploaded` after
 * the TTL. `space_id` is the local room space, never the ACD space id.
 */
export interface RecordAttachmentUploadInput {
  readonly spaceId: string;
  readonly roomId: string;
  readonly uploaderUserId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly revision: number;
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly versionSeq: number;
  readonly hash: string;
  readonly requestId: string;
}

export interface ClaimableAttachment {
  readonly spaceId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly versionSeq: number;
  readonly hash: string;
  readonly authorUserId: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AttachmentUploadRow {
  readonly id: string;
  readonly space_id: string;
  readonly acd_space_id: string | null;
  readonly room_id: string;
  readonly uploader_user_id: string;
  readonly acd_file_id: string;
  readonly acd_version_id: string;
  readonly acd_revision: string | number | bigint | null;
  readonly path: string;
  readonly attachment_name: string;
  readonly mime_type: string;
  readonly size_bytes: string | number | bigint;
  readonly version_seq: string | number | bigint;
  readonly sha256: string;
  readonly request_id: string;
  readonly status: 'uploaded' | 'claimed' | 'deleting' | 'deleted' | 'skipped';
  readonly message_id: string | null;
  readonly cleanup_attempts: number;
  readonly next_attempt_at: Date | string | null;
  readonly last_error: string | null;
  readonly deleted_at: Date | string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

export async function recordAttachmentUpload(
  tx: DbExecutor,
  input: RecordAttachmentUploadInput,
): Promise<void> {
  await tx`
    insert into attachment_uploads (
      space_id, room_id, uploader_user_id, acd_file_id, acd_version_id,
      acd_revision, path, attachment_name, mime_type, size_bytes, version_seq,
      sha256, request_id
    ) values (
      ${input.spaceId}, ${input.roomId}, ${input.uploaderUserId}, ${input.fileId},
      ${input.versionId}, ${input.revision}, ${input.path}, ${input.name},
      ${input.mimeType}, ${input.sizeBytes}, ${input.versionSeq}, ${input.hash},
      ${input.requestId}
    )
    on conflict (space_id, acd_file_id, acd_version_id) do nothing
  `;
}

/**
 * Runs inside the send transaction, before the message row is written. The
 * update is the race barrier: a concurrent sweep either claimed the row first
 * (status `deleting`, send fails cleanly) or this transaction claims it and the
 * sweep skips it.
 *
 * Legacy uploads predating 0017 have no ledger row; they are inserted as
 * `claimed` from the prepared metadata so they are never swept.
 */
export async function claimAttachmentUploads(
  tx: DbExecutor,
  roomId: string,
  messageId: string,
  attachments: readonly ClaimableAttachment[],
): Promise<void> {
  for (const attachment of attachments) {
    const claimed = (await tx`
      update attachment_uploads
      set status = 'claimed',
          message_id = ${messageId},
          updated_at = clock_timestamp()
      where space_id = ${attachment.spaceId}
        and acd_file_id = ${attachment.fileId}
        and acd_version_id = ${attachment.versionId}
        and status in ('uploaded', 'skipped')
      returning id
    `) as unknown as { id: string }[];
    if (claimed.length > 0) continue;

    const existing = (await tx`
      select status from attachment_uploads
      where space_id = ${attachment.spaceId}
        and acd_file_id = ${attachment.fileId}
        and acd_version_id = ${attachment.versionId}
      for update
    `) as unknown as { status: AttachmentUploadRow['status'] }[];
    const status = existing[0]?.status;
    if (status === 'claimed') continue;
    if (status === 'deleting' || status === 'deleted') {
      throw new AppError(
        'CONFLICT',
        'Attachment is no longer available; upload it again',
        { details: [{ field: 'attachments', reason: 'attachment_cleaned_up' }] },
      );
    }
    if (status !== undefined) continue;

    await tx`
      insert into attachment_uploads (
        space_id, room_id, uploader_user_id, acd_file_id, acd_version_id,
        acd_revision, path, attachment_name, mime_type, size_bytes, version_seq,
        sha256, request_id, status, message_id
      ) values (
        ${attachment.spaceId}, ${roomId}, ${attachment.authorUserId},
        ${attachment.fileId}, ${attachment.versionId}, null, ${attachment.path},
        ${attachment.name}, ${attachment.mimeType}, ${attachment.sizeBytes},
        ${attachment.versionSeq}, ${attachment.hash}, ${`legacy:${messageId}`},
        'claimed', ${messageId}
      )
      on conflict (space_id, acd_file_id, acd_version_id) do nothing
    `;
  }
}
