import type { Db, DbExecutor } from '@webots/db';
import type { Logger } from '@webots/kernel';
import { AcdError, type AcdFile, type AcdPort } from './acd-port.ts';
import type { AttachmentUploadRow } from './attachment-uploads.ts';
import { FILE_LIMITS } from './limits.ts';
import { isNotFound } from './views.ts';

export interface AttachmentCleanupOptions {
  readonly logger?: Logger;
}

export interface AttachmentCleanupSweepInput {
  /** Fixed clock for tests; production uses `new Date()`. */
  readonly now?: Date;
  readonly ttlMs?: number;
  readonly limit?: number;
  readonly maxAttempts?: number;
}

export interface AttachmentCleanupSweepResult {
  readonly scanned: number;
  readonly deleted: number;
  readonly skipped: number;
  readonly failed: number;
}

/**
 * Removes ACD versions that were uploaded by the composer but never claimed by
 * a message. ACD has no per-version deletion, so an orphan file (one upload
 * path, one version) is soft-deleted as a whole after proving that no
 * `file_refs` row pins the file and that the uploaded version is still head.
 *
 * The database lease (`deleting`) is the concurrency boundary. A send claims
 * the row in its message transaction; whichever transaction runs first wins.
 * All ACD calls happen outside the claim transaction; the ledger is the audit.
 */
export class AttachmentCleanupService {
  readonly #db: Db;
  readonly #acd: AcdPort;
  readonly #logger: Logger | undefined;

  constructor(db: Db, acd: AcdPort, options: AttachmentCleanupOptions = {}) {
    this.#db = db;
    this.#acd = acd;
    this.#logger = options.logger;
  }

  async sweep(input: AttachmentCleanupSweepInput = {}): Promise<AttachmentCleanupSweepResult> {
    const now = input.now ?? new Date();
    const ttlMs = input.ttlMs ?? FILE_LIMITS.attachmentOrphanTtlMs;
    const limit = input.limit ?? FILE_LIMITS.attachmentCleanupBatchSize;
    const maxAttempts = input.maxAttempts ?? FILE_LIMITS.attachmentCleanupMaxAttempts;
    const cutoff = new Date(now.getTime() - ttlMs);
    const staleLease = new Date(now.getTime() - FILE_LIMITS.attachmentCleanupLeaseMs);

    const candidates = await this.#claimBatch(now, cutoff, staleLease, limit);
    let deleted = 0;
    let skipped = 0;
    let failed = 0;

    for (const row of candidates) {
      const outcome = await this.#cleanupOne(row, now, maxAttempts);
      if (outcome === 'deleted') deleted += 1;
      else if (outcome === 'skipped') skipped += 1;
      else failed += 1;
    }

    if (candidates.length > 0) {
      this.#logger?.info('attachment_orphan_sweep', {
        scanned: candidates.length,
        deleted,
        skipped,
        failed,
      });
    }
    return { scanned: candidates.length, deleted, skipped, failed };
  }

  async #claimBatch(
    now: Date,
    cutoff: Date,
    staleLease: Date,
    limit: number,
  ): Promise<AttachmentUploadRow[]> {
    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        update attachment_uploads u
        set status = 'deleting',
            cleanup_attempts = u.cleanup_attempts + 1,
            updated_at = clock_timestamp()
        from (
          select id from attachment_uploads
          where (
            status = 'uploaded'
            and created_at < ${cutoff}
            and (next_attempt_at is null or next_attempt_at <= ${now})
          ) or (
            status = 'deleting'
            and updated_at < ${staleLease}
          )
          order by created_at
          limit ${limit}
          for update skip locked
        ) candidates
        where u.id = candidates.id
        returning u.*,
          (select fs.acd_space_id from file_spaces fs where fs.id = u.space_id) as acd_space_id
      `) as unknown as AttachmentUploadRow[];
      return rows;
    });
  }

  async #cleanupOne(
    row: AttachmentUploadRow,
    now: Date,
    maxAttempts: number,
  ): Promise<'deleted' | 'skipped' | 'failed'> {
    if (row.acd_space_id === null || row.acd_space_id === undefined) {
      await this.#finishSkipped(row, 'workspace_missing');
      return 'skipped';
    }

    // Re-check after the lease. A message that prepared before the lease but
    // committed after it would have lost the claim update and rolled back, so
    // an existing ref here means a pre-ledger message owns the file. The query
    // is global: a library copy or another space's ref also blocks deletion.
    const referenced = (await this.#db`
      select 1 from file_refs
      where acd_file_id = ${row.acd_file_id}
      limit 1
    `) as unknown as { '?column?': number }[];
    if (referenced.length > 0) {
      await this.#finishSkipped(row, 'referenced');
      return 'skipped';
    }

    let file: AcdFile;
    try {
      file = await this.#acd.getFileForMaintenance(row.acd_space_id, row.acd_file_id);
    } catch (error) {
      if (isNotFound(error)) {
        await this.#finishDeleted(row, 'already_missing');
        return 'deleted';
      }
      await this.#finishFailed(row, now, maxAttempts, error);
      return 'failed';
    }

    if (
      file.spaceId !== row.acd_space_id ||
      file.metadata.kind !== 'chat_attachment' ||
      file.metadata.room_id !== row.room_id ||
      file.head.id !== row.acd_version_id
    ) {
      await this.#finishSkipped(row, 'file_changed_or_not_owned');
      return 'skipped';
    }

    try {
      await this.#acd.deleteFile(row.acd_space_id, row.acd_file_id, file.revision);
    } catch (error) {
      if (isNotFound(error)) {
        await this.#finishDeleted(row, 'already_missing');
        return 'deleted';
      }
      if (error instanceof AcdError && error.status === 409) {
        // Another writer changed the file after the head check. Never delete a
        // file whose head is no longer the orphaned version.
        await this.#finishSkipped(row, 'revision_conflict');
        return 'skipped';
      }
      await this.#finishFailed(row, now, maxAttempts, error);
      return 'failed';
    }

    await this.#finishDeleted(row, null);
    return 'deleted';
  }

  async #finishDeleted(row: AttachmentUploadRow, reason: string | null): Promise<void> {
    await this.#db.begin(async (tx) => {
      await tx`
        update attachment_uploads
        set status = 'deleted',
            deleted_at = clock_timestamp(),
            next_attempt_at = null,
            last_error = ${reason},
            updated_at = clock_timestamp()
        where id = ${row.id}
      `;
      await this.#audit(tx, row, 'success', {
        reason,
        attempts: row.cleanup_attempts,
        sizeBytes: Number(row.size_bytes),
      });
    });
    this.#logger?.info('attachment_orphan_deleted', {
      room_id: row.room_id,
      file_id: row.acd_file_id,
      version_id: row.acd_version_id,
      attempts: row.cleanup_attempts,
    });
  }

  async #finishSkipped(row: AttachmentUploadRow, reason: string): Promise<void> {
    await this.#db`
      update attachment_uploads
      set status = 'skipped',
          next_attempt_at = null,
          last_error = ${reason},
          updated_at = clock_timestamp()
      where id = ${row.id}
    `;
    this.#logger?.info('attachment_orphan_skipped', {
      room_id: row.room_id,
      file_id: row.acd_file_id,
      reason,
    });
  }

  async #finishFailed(
    row: AttachmentUploadRow,
    now: Date,
    maxAttempts: number,
    error: unknown,
  ): Promise<void> {
    const code =
      error instanceof AcdError
        ? (error.code ?? `http_${String(error.status ?? 'unknown')}`)
        : error instanceof Error
          ? error.name
          : 'unknown';
    const summary = truncate(`cleanup_failed:${code}`, 500);
    if (row.cleanup_attempts >= maxAttempts) {
      await this.#db.begin(async (tx) => {
        await tx`
          update attachment_uploads
          set status = 'skipped',
              next_attempt_at = null,
              last_error = ${truncate(`${summary}:attempts_exhausted`, 500)},
              updated_at = clock_timestamp()
          where id = ${row.id}
        `;
        await this.#audit(tx, row, 'failed', {
          reason: 'attempts_exhausted',
          attempts: row.cleanup_attempts,
          error: code,
        });
      });
      this.#logger?.warn('attachment_orphan_cleanup_exhausted', {
        room_id: row.room_id,
        file_id: row.acd_file_id,
        attempts: row.cleanup_attempts,
        error: code,
      });
      return;
    }

    const delay = Math.min(
      FILE_LIMITS.attachmentCleanupRetryBaseMs * 2 ** Math.max(0, row.cleanup_attempts - 1),
      FILE_LIMITS.attachmentCleanupRetryMaxMs,
    );
    await this.#db.begin(async (tx) => {
      await tx`
        update attachment_uploads
        set status = 'uploaded',
            next_attempt_at = ${new Date(now.getTime() + delay)},
            last_error = ${summary},
            updated_at = clock_timestamp()
        where id = ${row.id}
      `;
      await this.#audit(tx, row, 'failed', {
        reason: 'retry_scheduled',
        attempts: row.cleanup_attempts,
        error: code,
      });
    });
    this.#logger?.warn('attachment_orphan_cleanup_retry', {
      room_id: row.room_id,
      file_id: row.acd_file_id,
      attempts: row.cleanup_attempts,
      error: code,
    });
  }

  async #audit(
    tx: DbExecutor,
    row: AttachmentUploadRow,
    result: 'success' | 'failed',
    metadata: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await tx`
      insert into audit_log (
        organization_id, actor_user_id, action, object_type, object_id, result, metadata
      ) values (
        null, null, 'attachment.orphan_cleanup', 'acd_file', ${row.acd_file_id},
        ${result}, ${tx.json(metadata as never)}
      )
    `;
  }
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}
