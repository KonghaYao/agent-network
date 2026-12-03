/** 秘书工具共用的作业授权与租约续期。 */
import { BusinessError } from '../contracts/errors';
import { LIMITS } from '../contracts/limits';
import type { FocusBindingRow, FocusJobRow } from '../domain/focus/types';
import { nowMs } from '../storage/db';

/** queued 尚未获得远端会话与租约。 */
export const SECRETARY_JOB_STATUSES = ['submitted', 'running', 'waiting'] as const;

interface JobContext {
  job: FocusJobRow;
  binding: FocusBindingRow;
  ownerName: string;
}

/** 作业、绑定、启用代次、活跃状态与租约任一失效均不暴露历史存在性。 */
export async function requireJobContext(
  db: D1Database,
  attemptRef: string,
  options: { renewLease: boolean },
): Promise<JobContext> {
  const row = await db
    .prepare(
      `SELECT j.*, b.provisioning_key, b.session_id, b.root_session_id,
              b.status AS binding_status, b.generation AS binding_generation,
              b.event_from_seq AS binding_event_from_seq, b.enabled_at AS binding_enabled_at,
              b.paused_at AS binding_paused_at, b.created_at AS binding_created_at,
              b.updated_at AS binding_updated_at, b.owner_actor_id AS binding_owner,
              a.name AS owner_name
         FROM focus_jobs j
         JOIN focus_bindings b ON b.owner_actor_id = j.owner_actor_id
         LEFT JOIN actors a ON a.actor_id = j.owner_actor_id
        WHERE j.attempt_ref = ?`,
    )
    .bind(attemptRef)
    .first<
      FocusJobRow & {
        binding_status: FocusBindingRow['status'];
        binding_generation: number;
        binding_owner: string;
        provisioning_key: string;
        session_id: string | null;
        root_session_id: string | null;
        binding_event_from_seq: number;
        binding_enabled_at: number;
        binding_paused_at: number | null;
        binding_created_at: number;
        binding_updated_at: number;
        owner_name: string | null;
      }
    >();
  if (!row) throw new BusinessError('STALE_ATTEMPT', '作业尝试已失效');
  const job: FocusJobRow = {
    job_id: row.job_id,
    owner_actor_id: row.owner_actor_id,
    secretary_actor_id: row.secretary_actor_id,
    attempt_ref: row.attempt_ref,
    submission_key: row.submission_key,
    status: row.status,
    generation: row.generation,
    event_from_seq: row.event_from_seq,
    event_to_seq: row.event_to_seq,
    turn_id: row.turn_id,
    input_id: row.input_id,
    lease_until: row.lease_until,
    attempt_count: row.attempt_count,
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  const binding: FocusBindingRow = {
    owner_actor_id: row.binding_owner,
    secretary_actor_id: row.secretary_actor_id,
    provisioning_key: row.provisioning_key,
    session_id: row.session_id,
    root_session_id: row.root_session_id,
    status: row.binding_status,
    generation: row.binding_generation,
    event_from_seq: row.binding_event_from_seq,
    enabled_at: row.binding_enabled_at,
    paused_at: row.binding_paused_at,
    created_at: row.binding_created_at,
    updated_at: row.binding_updated_at,
  };
  if (
    binding.status !== 'active' ||
    binding.generation !== job.generation ||
    binding.secretary_actor_id !== job.secretary_actor_id
  ) {
    throw new BusinessError('STALE_ATTEMPT', '作业尝试已失效');
  }
  if (!(SECRETARY_JOB_STATUSES as readonly string[]).includes(job.status)) {
    throw new BusinessError('STALE_ATTEMPT', '作业尝试已失效');
  }
  const now = nowMs();
  if (job.lease_until === null || job.lease_until <= now) {
    throw new BusinessError('STALE_ATTEMPT', '作业租约已过期');
  }
  if (options.renewLease) {
    const renewed = await db
      .prepare(
        `UPDATE focus_jobs SET lease_until = ?, updated_at = ?
          WHERE job_id = ? AND attempt_ref = ? AND status = ?
            AND lease_until IS NOT NULL AND lease_until > ?`,
      )
      .bind(
        now + LIMITS.focusJobLeaseMs,
        now,
        job.job_id,
        job.attempt_ref,
        job.status,
        now,
      )
      .run();
    if ((renewed.meta.changes ?? 0) === 0) {
      throw new BusinessError('STALE_ATTEMPT', '作业租约已过期');
    }
    job.lease_until = now + LIMITS.focusJobLeaseMs;
  }
  return { job, binding, ownerName: row.owner_name ?? '' };
}
