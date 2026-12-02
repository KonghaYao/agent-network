/** 最近关注的权限过滤、候选启发式与临时输入；不持久化消息正文。 */
import { LIMITS } from '../contracts/limits';
import type { FocusDigestListResult } from '../contracts/focus';
import { focusOwner } from '../domain/focus/helpers';
import type { Principal } from '../domain/principal';
import { getFocusDigestRows } from '../storage/queries/focus-digest';

export interface DigestCandidate {
  room_id: string;
  room_name: string;
  new_message_count: number;
  source_from_seq: number;
  source_to_seq: number;
  policy_revision: number;
  member_generation: number;
}

// 所有读取都即时校验 active 成员、群未解散、当前历史边界；撤回后的空正文不参与。
const VISIBLE = `r.kind = 'group' AND r.dissolved_at IS NULL AND rm.status = 'active'
  AND (r.member_history_policy = 'full' OR m.created_seq >= rm.joined_seq)
  AND m.body_bytes > 0`;

export async function digestCandidates(
  db: D1Database, owner: string, start: number, end: number,
): Promise<DigestCandidate[]> {
  // 没有逐次阅读日志：以最近 7 天内已读水位覆盖的消息数 + 自己发送数近似关注度，
  // 同一消息只计一次，避免把群总流量误当成 owner 的关注；最多选 5 个，有几个用几个。
  const result = await db.prepare(`
    WITH ranked AS (
      SELECT r.room_id, SUM(CASE WHEN m.sender_id = ? OR m.created_seq <= rm.last_read_seq THEN 1 ELSE 0 END) AS score
      FROM rooms r JOIN room_members rm ON rm.room_id = r.room_id AND rm.actor_id = ?
      JOIN messages m ON m.room_id = r.room_id
      WHERE ${VISIBLE} AND m.created_at >= ? AND m.created_at < ?
      GROUP BY r.room_id HAVING score > 0 ORDER BY score DESC, r.room_id LIMIT ?
    )
    SELECT r.room_id, r.title AS room_name, COUNT(*) AS new_message_count,
      MIN(m.created_seq) AS source_from_seq, MAX(m.created_seq) AS source_to_seq,
      r.policy_revision, rm.member_generation
    FROM ranked JOIN rooms r ON r.room_id = ranked.room_id
    JOIN room_members rm ON rm.room_id = r.room_id AND rm.actor_id = ?
    JOIN messages m ON m.room_id = r.room_id
    WHERE ${VISIBLE} AND m.created_at >= ? AND m.created_at < ?
    GROUP BY r.room_id ORDER BY ranked.score DESC, r.room_id
  `).bind(owner, owner, end - LIMITS.focusDigestLookbackMs, end,
    LIMITS.focusDigestCandidatesMax, owner, start, end).all<DigestCandidate>();
  return result.results;
}

export async function digestInput(
  db: D1Database, owner: string, rooms: DigestCandidate[], start: number, end: number,
): Promise<string> {
  const inputs = [];
  for (const room of rooms) {
    const messages = await db.prepare(`SELECT m.created_seq, substr(m.body, 1, ?) AS excerpt
      FROM messages m JOIN rooms r ON r.room_id = m.room_id
      JOIN room_members rm ON rm.room_id = r.room_id AND rm.actor_id = ?
      WHERE ${VISIBLE} AND r.room_id = ? AND m.created_at >= ? AND m.created_at < ?
        AND rm.member_generation = ? AND r.policy_revision = ?
      ORDER BY m.created_seq DESC LIMIT ?`)
      .bind(LIMITS.focusEvidenceExcerptChars, owner, room.room_id, start, end,
        room.member_generation, room.policy_revision, LIMITS.focusDigestMessagesMax)
      .all<{ created_seq: number; excerpt: string }>();
    if (!messages.results.length) throw new Error('focus_digest_permission_changed');
    inputs.push({ room_id: room.room_id, new_message_count: room.new_message_count,
      excerpts: messages.results.reverse() });
  }
  return JSON.stringify(inputs);
}

/** 读取/写入时均校验来源版本，历史收紧或重新加入后隐藏旧摘要。 */
export const DIGEST_READABLE = `EXISTS (
  SELECT 1 FROM rooms r JOIN room_members rm ON rm.room_id = r.room_id
  WHERE r.room_id = d.room_id AND rm.actor_id = d.owner_actor_id
    AND r.kind = 'group' AND r.dissolved_at IS NULL AND rm.status = 'active'
    AND rm.member_generation = d.member_generation AND r.policy_revision = d.policy_revision
    AND (r.member_history_policy = 'full' OR d.source_from_seq >= rm.joined_seq)
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.room_id = d.room_id
      AND m.created_seq BETWEEN d.source_from_seq AND d.source_to_seq AND m.body_bytes = 0)
)`;

export async function focusDigestList(db: D1Database, principal: Principal): Promise<FocusDigestListResult> {
  const owner = focusOwner(principal);
  const rows = await getFocusDigestRows<DigestCandidate & {
    digest_id: string; slot_at: number; created_at: number; window_start: number;
    window_end: number; progress: string;
  }>(db, owner);
  const visible = await db.prepare(`SELECT d.digest_id FROM focus_digest d
    WHERE d.owner_actor_id = ? AND ${DIGEST_READABLE}`).bind(owner).all<{ digest_id: string }>();
  const ids = new Set(visible.results.map((row) => row.digest_id));
  return { items: rows.results.filter((row) => ids.has(row.digest_id)).map((row) => ({
    digest_id: row.digest_id, room_id: row.room_id, room_name: row.room_name,
    new_message_count: row.new_message_count, progress: row.progress,
    created_at: String(row.created_at), window_start: String(row.window_start),
    window_end: String(row.window_end), slot_at: String(row.slot_at),
    source_from_seq: row.source_from_seq, source_to_seq: row.source_to_seq,
    policy_revision: row.policy_revision, member_generation: row.member_generation,
  })) };
}
