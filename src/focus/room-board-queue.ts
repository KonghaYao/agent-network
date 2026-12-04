/** 房间消息事务与 worker 共用的持久队列；不读取个人 Focus。 */
import { LIMITS } from '../contracts/limits';
import { newId, randomToken } from '../storage/db';

export const ROOM_BOARD_ACTIVE_SQL = "'queued','submitted','running','waiting'";
export interface RoomBoardJob {
  job_id: string; room_id: string; source_actor_id: string;
  member_generation: number; policy_revision: number;
  status: 'queued' | 'submitted' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
  attempt_count: number; attempt_ref: string; submission_key: string; provisioning_key: string;
  session_id: string | null; root_session_id: string | null;
  turn_id: string | null; input_id: string | null; lease_until: number | null;
  retry_at: number; last_error: string | null; generation: number;
  event_from_seq: number; event_to_seq: number; pending_to_seq: number;
  created_at: number; updated_at: number;
}

/** 单条 INSERT SELECT 的所有权判断与 partial UNIQUE 一起收敛并发；消息 batch 内执行。 */
export function roomBoardEnqueueStatements(db: D1Database, roomId: string, at: number) {
  return [
    db.prepare(`UPDATE room_board_jobs SET
      pending_to_seq = MAX(pending_to_seq, (SELECT COALESCE(MAX(created_seq), 0) FROM messages WHERE room_id = ?)),
      event_to_seq = CASE WHEN status = 'queued' AND attempt_count = 0 AND lease_until IS NULL
        THEN MAX(event_to_seq, (SELECT COALESCE(MAX(created_seq), 0) FROM messages WHERE room_id = ?)) ELSE event_to_seq END,
      updated_at = ? WHERE room_id = ? AND status IN (${ROOM_BOARD_ACTIVE_SQL})`).bind(roomId, roomId, at, roomId),
    db.prepare(`INSERT INTO room_board_jobs(job_id, room_id, source_actor_id, member_generation, policy_revision,
      status, attempt_ref, submission_key, provisioning_key, retry_at,
      event_from_seq, event_to_seq, pending_to_seq, created_at, updated_at)
      SELECT ?, b.room_id, r.owner_id, u.member_generation, r.policy_revision, 'queued', ?, ?, ?, ?,
        COALESCE((SELECT MAX(event_to_seq) FROM room_board_jobs WHERE room_id = b.room_id), 0),
        MAX(m.created_seq), MAX(m.created_seq), ?, ?
      FROM room_boards b JOIN rooms r ON r.room_id = b.room_id
      JOIN room_members u ON u.room_id = r.room_id AND u.actor_id = r.owner_id AND u.status = 'active'
      JOIN messages m ON m.room_id = b.room_id
      WHERE b.room_id = ? AND r.kind = 'group' AND r.dissolved_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM room_board_jobs WHERE room_id = b.room_id AND status IN (${ROOM_BOARD_ACTIVE_SQL}))
      GROUP BY b.room_id HAVING MAX(m.created_seq) > COALESCE(
        (SELECT MAX(event_to_seq) FROM room_board_jobs WHERE room_id = b.room_id), -1)
      ON CONFLICT DO NOTHING`)
      .bind(newId('rbj'), newId('rba'), randomToken(24), randomToken(24), at + LIMITS.roomBoardDebounceMs, at, at, roomId),
  ];
}
