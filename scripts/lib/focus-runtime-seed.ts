/** Focus 运行时验收的隔离数据种子。 */
import type { Database } from 'bun:sqlite';
import type { FocusBindingRow, FocusCandidateRow, FocusJobRow } from '../../src/domain/focus/types';

export function focusRuntimeSeed(db: Database, ids: {
  AT: number; H1: string; H2: string; A1: string; G1: string; G2: string; DM: string;
}) {
  const { AT, H1, H2, A1, G1, G2, DM } = ids;
  const scalar = <T>(sql: string, ...binds: Array<string | number>): T => db.prepare(sql).get(...binds) as T;
  let messageCounter = 0;
  function seedBase(): void {
    db.exec(`
      INSERT INTO actors
        (actor_id, kind, agent_session_id, name, metadata, inbox_head_seq, inbox_min_seq,
         pending_count, created_at, updated_at)
      VALUES
        ('${H1}', 'human', NULL, '林舟', '{}', 0, 0, 0, ${AT}, ${AT}),
        ('${H2}', 'human', NULL, '周敏', '{}', 0, 0, 0, ${AT}, ${AT}),
        ('${A1}', 'agent', 'sess_worker', '回归 Agent', '{}', 0, 0, 0, ${AT}, ${AT});
      INSERT INTO rooms
        (room_id, kind, owner_id, title, head_seq, events_min_seq, member_seq,
         member_history_policy, created_at, updated_at)
      VALUES
        ('${G1}', 'group', '${H1}', '版本发布群', 0, 0, 0, 'full', ${AT}, ${AT}),
        ('${G2}', 'group', '${H1}', '灰度验收群', 0, 0, 0, 'full', ${AT}, ${AT}),
        ('${DM}', 'direct', NULL, '', 0, 0, 0, 'full', ${AT}, ${AT});
      INSERT INTO room_members
        (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at, role_revision, updated_at)
      VALUES
        ('${G1}', '${H1}', 'owner', 'active', 0, 0, ${AT}, 1, ${AT}),
        ('${G1}', '${H2}', 'member', 'active', 0, 0, ${AT}, 1, ${AT}),
        ('${G1}', '${A1}', 'member', 'active', 0, 0, ${AT}, 1, ${AT}),
        ('${G2}', '${H1}', 'owner', 'active', 0, 0, ${AT}, 1, ${AT}),
        ('${G2}', '${A1}', 'member', 'active', 0, 0, ${AT}, 1, ${AT}),
        ('${DM}', '${H1}', 'owner', 'active', 0, 0, ${AT}, 1, ${AT}),
        ('${DM}', '${H2}', 'member', 'active', 0, 0, ${AT}, 1, ${AT});
    `);
  }
  function seedMessage(roomId: string, sender: string, body: string, messageId?: string) {
    messageCounter += 1;
    const id = messageId ?? `msg_focus_rt_${messageCounter}`;
    const eventKey = `message:${id}`;
    db.prepare(`INSERT INTO events (scope_kind, scope_id, event_type, ref_id, metadata, event_key, created_at)
      VALUES ('room', ?, 'message_created', ?, ?, ?, ?)`).run(
      roomId, id, JSON.stringify({ sender_id: sender, sender_name: null, sender_kind: null, deliveries: 0 }),
      eventKey, AT + messageCounter,
    );
    const seq = scalar<{ n: number }>('SELECT event_seq AS n FROM events WHERE event_key = ?', eventKey).n;
    db.prepare(`INSERT INTO messages
      (message_id, room_id, sender_id, client_message_id, created_seq, body, body_bytes, preview, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, roomId, sender, `cm_${id}`, seq, body, new TextEncoder().encode(body).length,
      body.slice(0, 120), AT + messageCounter,
    );
    db.prepare('UPDATE rooms SET head_seq = ? WHERE room_id = ?').run(seq, roomId);
    return { messageId: id, seq };
  }
  function seedDeliveryClaimEvent(roomId: string, message: { messageId: string; seq: number }, recipient: string, claimedBy: string): string {
    const deliveryId = `dlv_focus_rt_${message.messageId}`;
    db.prepare(`INSERT INTO deliveries
      (delivery_id, recipient_id, message_id, room_id, state, attempt, claim_id, claimed_at,
       progress_at, result_message_id, error, created_seq, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'pending', 0, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)`)
      .run(deliveryId, recipient, message.messageId, roomId, message.seq, AT, AT);
    db.prepare(`INSERT INTO events (scope_kind, scope_id, event_type, ref_id, metadata, event_key, created_at)
      VALUES ('room', ?, 'delivery_claimed', ?, ?, ?, ?)`).run(
      roomId, deliveryId, JSON.stringify({ delivery_id: deliveryId, message_id: message.messageId,
        state: 'claimed', actor_id: claimedBy, recipient_id: recipient }),
      `room_delivery:claim:${deliveryId}:req_seed_claim`, AT + 500,
    );
    return deliveryId;
  }
  return {
    seedBase, seedMessage, seedDeliveryClaimEvent,
    bindingOf: (owner: string) => scalar<FocusBindingRow>('SELECT * FROM focus_bindings WHERE owner_actor_id = ?', owner),
    jobOf: (owner: string) => scalar<FocusJobRow>(`SELECT * FROM focus_jobs WHERE owner_actor_id = ?
      ORDER BY created_at DESC, job_id DESC LIMIT 1`, owner),
    candidatesOf: (owner: string) => db.prepare(`SELECT * FROM focus_candidates WHERE owner_actor_id = ?
      ORDER BY event_seq, candidate_id`).all(owner) as FocusCandidateRow[],
    candidateByKey: (owner: string, sourceKey: string) => scalar<FocusCandidateRow>(
      'SELECT * FROM focus_candidates WHERE owner_actor_id = ? AND source_key = ?', owner, sourceKey,
    ),
  };
}
