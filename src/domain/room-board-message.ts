import { LIMITS } from '../contracts/limits';
import { roomBoardEnqueueStatements } from '../focus/room-board-queue';

/** 与消息同事务开启/计数；累计消息包含已撤回消息，重放不会重复计数。 */
export function roomBoardMessageStatements(db: D1Database, roomId: string, messageId: string, at: number) {
  return [db.prepare(`INSERT INTO room_boards(room_id, enabled_at, message_count, created_at, updated_at)
    SELECT r.room_id, ?, COUNT(*), ?, ? FROM rooms r
    JOIN messages m ON m.room_id = r.room_id
    WHERE r.room_id = ? AND r.kind = 'group'
    GROUP BY r.room_id HAVING COUNT(*) >= ?
    ON CONFLICT(room_id) DO UPDATE SET message_count = excluded.message_count,
      updated_at = excluded.updated_at`)
    .bind(at, at, at, roomId, LIMITS.roomBoardEnableMessages),
    ...roomBoardEnqueueStatements(db, roomId, at),
    db.prepare(`UPDATE events SET metadata = json_set(metadata, '$.room_board', json('true'))
      WHERE scope_kind='room' AND scope_id=? AND event_type='message_created' AND ref_id=?
        AND EXISTS (SELECT 1 FROM room_boards WHERE room_id=?)`).bind(roomId, messageId, roomId),
  ];
}
