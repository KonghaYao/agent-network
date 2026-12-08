import type { Db } from '@webots/db';
import { loadRoomAccess } from './access.ts';
import type { MentionSuggestionView, NetworkPrincipal } from './contracts.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { normalizePageLimit, parseUuid, requiredDateString } from './sql.ts';

interface SuggestionRow {
  readonly user_id: string;
  readonly display_name: string;
  readonly kind: 'human' | 'agent';
  readonly mention_count: number;
  readonly last_mentioned_at: Date | string;
}

/**
 * "@ picker" frequent mentions for one room and one viewer.
 *
 * The aggregate intentionally starts from the viewer's own messages in the
 * room and joins `message_targets`, so existing indexes bound the scan:
 * `messages_room_seq_key` for the room and the `(message_id, user_id)` primary
 * key for targets. No additional migration is required.
 */
export class MentionSuggestionService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async listForRoom(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: { readonly limit?: number } = {},
  ): Promise<readonly MentionSuggestionView[]> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.mentionSuggestionDefault,
      NETWORK_LIMITS.mentionSuggestionMax,
    );

    return this.#db.begin(async (tx) => {
      // Membership is the authorization boundary. Non-members get the same
      // NOT_FOUND as an unknown room and never see aggregated names.
      const access = await loadRoomAccess(tx, principal, roomId);
      const rows = (await tx`
        select
          u.id as user_id,
          u.display_name,
          u.kind,
          count(*)::int as mention_count,
          max(m.created_at) as last_mentioned_at
        from messages m
        join message_targets t
          on t.message_id = m.id
         and t.mention = true
        join users u on u.id = t.user_id
        join room_memberships rm
          on rm.room_id = m.room_id
         and rm.user_id = u.id
         and rm.left_at is null
        where m.room_id = ${roomId}
          and m.sender_user_id = ${principal.userId}
          and m.room_seq >= ${String(access.membership.readable_from_seq)}
          and m.tombstone = false
          and t.user_id <> ${principal.userId}
          and u.status = 'active'
        group by u.id, u.display_name, u.kind
        order by count(*) desc, max(m.created_at) desc, u.id
        limit ${limit}
      `) as unknown as SuggestionRow[];

      return rows.map((row) => ({
        userId: row.user_id,
        displayName: row.display_name,
        kind: row.kind,
        count: row.mention_count,
        lastMentionedAt: requiredDateString(row.last_mentioned_at),
      }));
    });
  }
}
