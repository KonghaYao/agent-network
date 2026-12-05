import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type { MessageAttachmentPort, PreparedMessageAttachment } from './attachments.ts';
import type { MessageAttachmentInput, NetworkPrincipal } from './contracts.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { requiredString } from './sql.ts';

export async function prepareMessageAttachments(
  port: MessageAttachmentPort | null,
  principal: NetworkPrincipal,
  roomId: string,
  attachments: readonly MessageAttachmentInput[],
): Promise<readonly PreparedMessageAttachment[]> {
  if (attachments.length === 0) return [];
  if (port === null) {
    throw new AppError('UNAVAILABLE', 'Attachment support is not configured');
  }
  return port.prepareMessageAttachments(principal as ActorPrincipal, roomId, attachments);
}

/**
 * Writes immutable refs and message_attachments in the same transaction as the
 * message. A ref that already exists from an earlier message is reused; a
 * conflicting (space,file,version) row keeps the first observation.
 */
export async function insertMessageAttachments(
  tx: DbExecutor,
  messageId: string,
  prepared: readonly PreparedMessageAttachment[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const [ordinal, attachment] of prepared.entries()) {
    const inserted = (await tx`
      insert into file_refs (
        space_id, acd_file_id, acd_version_id, path, name, mime_type, size_bytes,
        author_user_id, version_seq, sha256, metadata, source_file_ref_id
      ) values (
        ${attachment.spaceId}, ${attachment.fileId}, ${attachment.versionId},
        ${attachment.path}, ${attachment.name}, ${attachment.mimeType},
        ${attachment.sizeBytes}, ${attachment.authorUserId}, ${attachment.versionSeq},
        ${attachment.hash}, ${tx.json(attachment.metadata as never)}, null
      )
      on conflict (space_id, acd_file_id, acd_version_id) do nothing
      returning id
    `) as unknown as { id: string }[];
    let fileRefId = inserted[0]?.id;
    if (fileRefId === undefined) {
      const existing = (await tx`
        select id from file_refs
        where space_id = ${attachment.spaceId}
          and acd_file_id = ${attachment.fileId}
          and acd_version_id = ${attachment.versionId}
        limit 1
      `) as unknown as { id: string }[];
      fileRefId = existing[0]?.id;
      if (fileRefId === undefined) throw new Error('file ref insert lost its row');
    }
    await tx`
      insert into message_attachments (message_id, file_ref_id, ordinal)
      values (${messageId}, ${fileRefId}, ${ordinal})
    `;
    ids.push(fileRefId);
  }
  return ids;
}

export function normalizeAttachments(
  values: readonly MessageAttachmentInput[] | undefined,
): MessageAttachmentInput[] {
  if (values === undefined) return [];
  if (!Array.isArray(values)) {
    throw new AppError('INVALID_ARGUMENT', 'attachments must be an array');
  }
  if (values.length > NETWORK_LIMITS.attachmentsMax) {
    throw new AppError(
      'LIMIT',
      `attachments can contain at most ${NETWORK_LIMITS.attachmentsMax} entries`,
    );
  }
  const seen = new Set<string>();
  return values.map((value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new AppError('INVALID_ARGUMENT', 'Each attachment must be an object');
    }
    const fileId = requiredString(value.fileId, 'attachments.file_id', 200);
    const versionId = requiredString(value.versionId, 'attachments.version_id', 200);
    if (seen.has(versionId)) {
      throw new AppError('INVALID_ARGUMENT', 'attachments contain a duplicate version');
    }
    seen.add(versionId);
    return { fileId, versionId };
  });
}
