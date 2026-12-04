import { LIMITS } from '../contracts/limits';
import { BusinessError } from '../contracts/errors';
import { roomBoardCommitSchema, type RoomBoardCommitInput, type RoomBoardResult } from '../contracts/room-board';
import type { FocusTodo } from '../contracts/focus';
import { requireRoomBoardJob } from '../focus/room-board-context';
import { FOCUS_SERVICE_ACTOR_ID, requireFocusService } from '../focus/service';
import { newId, nowMs, sha256Hex, stableStringify } from '../storage/db';
import { eventStatement, outboxStatement, roomTopic } from '../storage/events';
import { guardSql } from '../storage/guards';
import { operationsStatement, resolveReplay, runIdempotent } from '../storage/transactions/runner';
import { actorId, type Principal } from './principal';
import { loadRoomAccess } from './room-access';
import { focusTodoProgress, mergeFocusTodos } from './focus/progress';

interface ItemRow extends Omit<RoomBoardResult['items'][number], 'todos' | 'people'> { todos_json: string }
interface PersonRow {
  item_id: string; actor_id: string; name: string; kind: 'human' | 'agent';
  message_id: string; preview: string;
}

/** 每次读写都重算来源可见性；不把加入前或已撤回材料的摘要泄露给新成员。 */
function invisibleEvidenceSql(): string {
  return `NOT EXISTS (SELECT 1 FROM messages m
    JOIN rooms r ON r.room_id = m.room_id
    JOIN room_members u ON u.room_id = r.room_id AND u.actor_id = ? AND u.status = 'active'
    WHERE m.message_id = e.message_id AND m.room_id = e.room_id AND m.body_bytes > 0
      AND r.dissolved_at IS NULL
      AND (r.member_history_policy = 'full' OR m.created_seq >= u.joined_seq))`;
}

export async function roomBoardGet(db: D1Database, principal: Principal, roomId: string): Promise<RoomBoardResult> {
  const caller = actorId(principal);
  const access = await loadRoomAccess(db, roomId, caller);
  if (access.room.kind !== 'group') throw new BusinessError('INVALID_ARGUMENT', '群看板只支持 group');
  const board = await db.prepare('SELECT enabled_at, message_count FROM room_boards WHERE room_id = ?')
    .bind(roomId).first<NonNullable<RoomBoardResult['room_board']>>();
  if (!board) return { room_board: null, items: [] };
  const [rows, people] = await Promise.all([
    db.prepare(`SELECT i.* FROM room_board_items i WHERE i.room_id = ?
      AND EXISTS (SELECT 1 FROM room_board_evidence e WHERE e.item_id = i.item_id AND e.room_id = i.room_id)
      AND NOT EXISTS (SELECT 1 FROM room_board_evidence e WHERE e.item_id = i.item_id
        AND e.room_id = i.room_id AND ${invisibleEvidenceSql()})
      ORDER BY i.column_key, i.updated_at DESC, i.item_id`).bind(roomId, caller).all<ItemRow>(),
    // 相关人员只取来源消息发送者：按 (item, actor) 去重并取该人最新一条可见来源，
    // 且只保留当前 active 群成员；消息可见范围与卡片一致。
    db.prepare(`SELECT item_id, actor_id, name, kind, message_id, preview FROM (
      SELECT e.item_id, a.actor_id, a.name, a.kind, m.message_id, m.preview,
        ROW_NUMBER() OVER (PARTITION BY e.item_id, a.actor_id ORDER BY m.created_seq DESC, m.message_id DESC) AS rn
      FROM room_board_evidence e
      JOIN messages m ON m.message_id = e.message_id AND m.room_id = e.room_id
      JOIN actors a ON a.actor_id = m.sender_id
      JOIN rooms r ON r.room_id = e.room_id
      JOIN room_members caller ON caller.room_id = r.room_id AND caller.actor_id = ? AND caller.status = 'active'
      JOIN room_members sender ON sender.room_id = e.room_id AND sender.actor_id = a.actor_id AND sender.status = 'active'
      WHERE e.room_id = ? AND r.dissolved_at IS NULL AND m.body_bytes > 0
        AND (r.member_history_policy = 'full' OR m.created_seq >= caller.joined_seq)
    ) WHERE rn = 1
    ORDER BY item_id, name COLLATE NOCASE, actor_id`)
      .bind(caller, roomId).all<PersonRow>(),
  ]);
  const peopleByItem = new Map<string, RoomBoardResult['items'][number]['people']>();
  for (const person of people.results) {
    const list = peopleByItem.get(person.item_id) ?? [];
    list.push({
      actor_id: person.actor_id, name: person.name, kind: person.kind,
      latest_source: { message_id: person.message_id, preview: person.preview },
    });
    peopleByItem.set(person.item_id, list);
  }
  return { room_board: board, items: rows.results.map(({ todos_json, ...item }) => ({
    ...item, todos: JSON.parse(todos_json) as FocusTodo[], people: peopleByItem.get(item.item_id) ?? [],
  })) };
}

/** 房间级秘书扫描；来源身份、窗口与权限只能从内部 job 推导。 */
export async function roomBoardContext(db: D1Database, principal: Principal, roomId: string, attemptRef: string) {
  requireFocusService(principal);
  const { job, access } = await requireRoomBoardJob(db, roomId, attemptRef, true);
  const owner = await db.prepare('SELECT * FROM actors WHERE actor_id = ?').bind(job.source_actor_id)
    .first<NonNullable<Principal['actor']>>();
  const board = await roomBoardGet(db, { ...principal, actor: owner }, roomId);
  const messages = await db.prepare(`SELECT message_id, body, created_seq FROM messages WHERE room_id = ?
    AND body_bytes > 0 AND created_seq <= ? AND created_seq >= ? ORDER BY created_seq DESC LIMIT ?`)
    .bind(roomId, job.event_to_seq, access.room.member_history_policy === 'full' ? 0 : access.member.joined_seq,
      LIMITS.focusJobCandidatesMax).all<{ message_id: string; body: string; created_seq: number }>();
  return { ...board, messages: messages.results.reverse() };
}

/** 独立房间作业提交，不占用或完成个人 job。 */
export async function roomBoardCommit(db: D1Database, principal: Principal, raw: RoomBoardCommitInput) {
  requireFocusService(principal);
  const input = roomBoardCommitSchema.parse(raw);
  const hash = await sha256Hex(stableStringify({ tool: 'room_board_commit', ...input }));
  const replay = await resolveReplay(db, FOCUS_SERVICE_ACTOR_ID, input.request_id, hash);
  if (replay.found) return replay.result as { items: { item_id: string; version: number }[] };
  const { job, access } = await requireRoomBoardJob(db, input.room_id, input.attempt_ref);
  const board = await db.prepare('SELECT 1 FROM room_boards WHERE room_id = ?').bind(input.room_id).first();
  if (!board) throw new BusinessError('CONFLICT', '群看板尚未开启');
  const at = nowMs();
  const writes: D1PreparedStatement[] = [];
  const items: { item_id: string; version: number }[] = [];
  const touched = new Set<string>();
  for (const item of input.items) {
    const itemId = item.item_id ?? newId('rbi');
    if (touched.has(itemId)) throw new BusinessError('INVALID_ARGUMENT', '同批不能重复更新卡片');
    touched.add(itemId);
    const old = item.item_id ? await db.prepare('SELECT * FROM room_board_items WHERE item_id = ? AND room_id = ?')
      .bind(itemId, input.room_id).first<ItemRow>() : null;
    if (item.item_id && (!old || old.version !== item.expected_version)) {
      throw new BusinessError('VERSION_CONFLICT', '卡片版本已变化');
    }
    if (!item.item_id && item.expected_version !== undefined) throw new BusinessError('INVALID_ARGUMENT', '新卡不能指定版本');
    if (old) writes.push(db.prepare(guardSql('focusStaleAttempt', `EXISTS (
      SELECT 1 FROM room_board_evidence e WHERE e.item_id = ? AND ${invisibleEvidenceSql()})`))
      .bind(itemId, job.source_actor_id));
    const todos = mergeFocusTodos(old ? JSON.parse(old.todos_json) as FocusTodo[] : [], item);
    const version = (old?.version ?? 0) + 1;
    if (old) writes.push(db.prepare(guardSql('versionConflict',
      'NOT EXISTS (SELECT 1 FROM room_board_items WHERE item_id = ? AND room_id = ? AND version = ?)'))
      .bind(itemId, input.room_id, old.version));
    writes.push(db.prepare(`INSERT INTO room_board_items
      (item_id, room_id, title, column_key, todos_json, progress, summary, next_step,
       waiting_on, due_at, due_text, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(item_id) DO UPDATE SET title = excluded.title, column_key = excluded.column_key,
       todos_json = excluded.todos_json, progress = excluded.progress, summary = excluded.summary,
       next_step = excluded.next_step, waiting_on = excluded.waiting_on, due_at = excluded.due_at,
       due_text = excluded.due_text, version = excluded.version, updated_at = excluded.updated_at`)
      .bind(itemId, input.room_id, item.title, item.column_key, JSON.stringify(todos), focusTodoProgress(todos),
        item.summary, item.next_step, item.waiting_on ?? null, item.due_at ?? null, item.due_text ?? null,
        version, old?.created_at ?? at, at));
    for (const messageId of new Set(item.evidence)) {
      writes.push(db.prepare(guardSql('focusStaleAttempt', `NOT EXISTS (
        SELECT 1 FROM messages m JOIN rooms r ON r.room_id = m.room_id
        JOIN room_members u ON u.room_id = r.room_id AND u.actor_id = ? AND u.status = 'active'
        WHERE m.message_id = ? AND m.room_id = ? AND m.body_bytes > 0 AND m.created_seq <= ?
        AND (r.member_history_policy = 'full' OR m.created_seq >= u.joined_seq))`))
        .bind(job.source_actor_id, messageId, input.room_id, job.event_to_seq));
      writes.push(db.prepare(`INSERT INTO room_board_evidence(item_id, room_id, message_id, created_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(item_id, message_id) DO NOTHING`).bind(itemId, input.room_id, messageId, at));
    }
    items.push({ item_id: itemId, version });
  }
  const key = newId('room_board_updated');
  const result = { items };
  return await runIdempotent(db, {
    actorId: FOCUS_SERVICE_ACTOR_ID, requestId: input.request_id, payloadHash: hash, result,
    build: (json) => [
      operationsStatement(db, FOCUS_SERVICE_ACTOR_ID, input.request_id, hash, json, at),
      db.prepare(guardSql('focusStaleAttempt', `NOT EXISTS (
        SELECT 1 FROM room_board_jobs j
        WHERE j.job_id = ? AND j.attempt_ref = ? AND j.status IN ('submitted','running','waiting')
          AND j.lease_until > ? AND j.room_id = ? AND j.generation = ?)`))
        .bind(job.job_id, input.attempt_ref, at, input.room_id, job.generation),
      db.prepare(guardSql('notMember', `NOT EXISTS (SELECT 1 FROM room_members u JOIN rooms r ON r.room_id = u.room_id
        WHERE u.room_id = ? AND u.actor_id = ? AND u.status = 'active' AND r.dissolved_at IS NULL
          AND r.kind = 'group' AND r.owner_id = u.actor_id AND r.policy_revision = ? AND u.member_generation = ?)`))
        .bind(input.room_id, job.source_actor_id, access.room.policy_revision, access.member.member_generation),
      ...writes,
      db.prepare(`UPDATE room_board_jobs SET status = 'completed', lease_until = NULL, last_error = NULL, updated_at = ?
        WHERE job_id = ? AND attempt_ref = ?`).bind(at, job.job_id, input.attempt_ref),
      eventStatement(db, { eventKey: key, scopeKind: 'room', scopeId: input.room_id,
        eventType: 'room_board_updated', refId: input.room_id }, at),
      outboxStatement(db, { topic: roomTopic(input.room_id), eventKey: key }, at),
    ],
  }) as typeof result;
}
