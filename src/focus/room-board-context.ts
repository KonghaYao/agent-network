/** 房间秘书授权：服务身份由工具入口校验，来源身份只能从内部作业推导。 */
import { BusinessError } from '../contracts/errors';
import { LIMITS } from '../contracts/limits';
import { loadRoomAccess } from '../domain/room-access';
import { nowMs } from '../storage/db';
import type { RoomBoardJob } from './room-board-queue';

export async function requireRoomBoardJob(db: D1Database, roomId: string, attemptRef: string, renew = false) {
  const job = await db.prepare('SELECT * FROM room_board_jobs WHERE attempt_ref = ?').bind(attemptRef).first<RoomBoardJob>();
  if (!job || job.room_id !== roomId) throw new BusinessError('PERMISSION_DENIED', '群不属于当前作业来源范围');
  const at = nowMs();
  if (!['submitted', 'running', 'waiting'].includes(job.status) || !job.lease_until || job.lease_until <= at) {
    throw new BusinessError('STALE_ATTEMPT', '房间作业尝试已失效');
  }
  const access = await loadRoomAccess(db, roomId, job.source_actor_id);
  if (access.room.kind !== 'group' || access.room.dissolved_at !== null || access.room.owner_id !== job.source_actor_id ||
    access.room.policy_revision !== job.policy_revision || access.member.member_generation !== job.member_generation) {
    throw new BusinessError('STALE_ATTEMPT', '房间作业权限已变化');
  }
  if (renew) {
    const result = await db.prepare(`UPDATE room_board_jobs SET lease_until = ?, updated_at = ?
      WHERE job_id = ? AND attempt_ref = ? AND generation = ? AND status = ? AND lease_until > ?`)
      .bind(at + LIMITS.focusJobLeaseMs, at, job.job_id, attemptRef, job.generation, job.status, at).run();
    if (!result.meta.changes) throw new BusinessError('STALE_ATTEMPT', '房间作业尝试已失效');
  }
  return { job, access };
}
