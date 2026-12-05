import { AppError } from '@webots/contracts';
import type { Db } from '@webots/db';
import { currentStreamHead, roomStreamKey } from '@webots/network';
import type {
  CoordinatorWatch,
  CoordinatorWatchMode,
} from './contracts.ts';
import { parseSeq, parseUuid, seqString, watchNotFound } from './sql.ts';
import { watchView, type WatchRow } from './views.ts';

const WATCH_MODES: readonly CoordinatorWatchMode[] = ['mentions', 'digest'];
const PENDING_MESSAGE_LIMIT = 200;

/** One enabled watch joined to its active binding. */
export interface ActiveWatchTarget {
  readonly bindingId: string;
  readonly projectId: string;
  readonly requestingUserId: string;
  readonly coordinatorUserId: string;
  readonly roomId: string;
  readonly mode: CoordinatorWatchMode;
  readonly lastEventSeq: string;
}

export interface PendingWatchRange {
  readonly fromSeq: string;
  readonly toSeq: string;
  /** Newest message in the range; the run prompt reads this request. */
  readonly messageId: string;
}

interface ActiveWatchRow extends WatchRow {
  readonly project_id: string;
  readonly requesting_user_id: string;
  readonly coordinator_user_id: string;
}

interface PendingEventRow {
  readonly stream_seq: string | number | bigint;
  readonly entity_id: string;
}

/**
 * Watches only carry a cursor. They never copy messages: the controller reads
 * the room stream at run time, so a paused or revoked binding stops on the
 * binding check rather than on a second queue.
 */
export class WatchRepository {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async ensureWatch(
    bindingIdInput: string,
    roomIdInput: string,
    modeInput: CoordinatorWatchMode = 'mentions',
  ): Promise<CoordinatorWatch> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const roomId = parseUuid(roomIdInput, 'roomId');
    if (!WATCH_MODES.includes(modeInput)) {
      throw new AppError('INVALID_ARGUMENT', 'mode must be mentions or digest');
    }

    return this.#db.begin(async (tx) => {
      const rooms = (await tx`
        select 1 from rooms where id = ${roomId}
      `) as unknown as { '?column?': number }[];
      if (rooms.length === 0) throw new AppError('NOT_FOUND', 'Room not found');
      // The cursor is an event-stream sequence, not rooms.head_seq (which
      // counts messages only); otherwise enabling would replay older events.
      const headSeq = (await currentStreamHead(tx, roomStreamKey(roomId))).toString();

      // Re-enabling a disabled watch starts at the current head; an enabled
      // watch keeps its cursor so repeated ticks cannot skip messages.
      const rows = (await tx`
        insert into coordinator_watches (
          binding_id, room_id, mode, enabled, last_event_seq
        ) values (
          ${bindingId}, ${roomId}, ${modeInput}, true, ${headSeq}
        )
        on conflict (binding_id, room_id) do update
          set mode = excluded.mode,
              enabled = true,
              last_event_seq = case
                when coordinator_watches.enabled then coordinator_watches.last_event_seq
                else excluded.last_event_seq
              end,
              updated_at = now()
        returning *
      `) as unknown as WatchRow[];
      return requireWatchRow(rows);
    });
  }

  async getWatch(bindingIdInput: string, roomIdInput: string): Promise<CoordinatorWatch> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const roomId = parseUuid(roomIdInput, 'roomId');
    const rows = (await this.#db`
      select * from coordinator_watches
      where binding_id = ${bindingId} and room_id = ${roomId}
    `) as unknown as WatchRow[];
    const row = rows[0];
    if (!row) throw watchNotFound();
    return watchView(row);
  }

  async listWatches(bindingIdInput: string): Promise<readonly CoordinatorWatch[]> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const rows = (await this.#db`
      select * from coordinator_watches
      where binding_id = ${bindingId}
      order by created_at, room_id
    `) as unknown as WatchRow[];
    return rows.map(watchView);
  }

  async listEnabledWatches(bindingIdInput: string): Promise<readonly CoordinatorWatch[]> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const rows = (await this.#db`
      select * from coordinator_watches
      where binding_id = ${bindingId} and enabled
      order by created_at, room_id
    `) as unknown as WatchRow[];
    return rows.map(watchView);
  }

  /** All enabled watches whose binding can still run; cheapest tick input. */
  async listActiveWatches(): Promise<readonly ActiveWatchTarget[]> {
    const rows = (await this.#db`
      select w.*, b.project_id, b.requesting_user_id, b.coordinator_user_id
      from coordinator_watches w
      join coordinator_bindings b on b.id = w.binding_id
      where w.enabled and b.status = 'active'
      order by w.updated_at, w.room_id
    `) as unknown as ActiveWatchRow[];
    return rows.map((row) => ({
      bindingId: row.binding_id,
      projectId: row.project_id,
      requestingUserId: row.requesting_user_id,
      coordinatorUserId: row.coordinator_user_id,
      roomId: row.room_id,
      mode: row.mode,
      lastEventSeq: seqString(row.last_event_seq),
    }));
  }

  /**
   * Returns the next unobserved message range. Mentions mode only counts an
   * explicit mention of the Coordinator; digest mode counts every message not
   * authored by the Coordinator, so its own receipts cannot retrigger a run.
   */
  async pendingMessages(target: ActiveWatchTarget): Promise<PendingWatchRange | null> {
    const rows = (await this.#db`
      select e.stream_seq, e.entity_id
      from events e
      where e.stream_key = ${roomStreamKey(target.roomId)}
        and e.type = 'room.message.created'
        and e.stream_seq > ${target.lastEventSeq}::bigint
        and e.actor_user_id is distinct from ${target.coordinatorUserId}::uuid
        and (
          ${target.mode}::text <> 'mentions'
          or exists (
            select 1
            from message_targets mt
            where mt.message_id = e.entity_id
              and mt.user_id = ${target.coordinatorUserId}::uuid
              and mt.mention
          )
        )
      order by e.stream_seq
      limit ${PENDING_MESSAGE_LIMIT}
    `) as unknown as PendingEventRow[];
    const newest = rows[rows.length - 1];
    if (newest === undefined) return null;
    return {
      fromSeq: target.lastEventSeq,
      toSeq: seqString(newest.stream_seq),
      messageId: newest.entity_id,
    };
  }

  /**
   * Pre-checks the DB trigger so the HTTP layer can return a truthful 403/404
   * instead of a constraint error, and rejecting direct rooms stays explicit.
   */
  async assertWatchable(bindingIdInput: string, roomIdInput: string): Promise<void> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const roomId = parseUuid(roomIdInput, 'roomId');
    const rows = (await this.#db`
      select
        r.kind, r.status,
        exists (
          select 1 from project_rooms pr
          where pr.room_id = r.id and pr.project_id = b.project_id
        ) as linked,
        exists (
          select 1 from room_memberships rm
          where rm.room_id = r.id
            and rm.user_id = b.requesting_user_id
            and rm.left_at is null
        ) as requester_member,
        exists (
          select 1 from room_memberships rm
          where rm.room_id = r.id
            and rm.user_id = b.coordinator_user_id
            and rm.left_at is null
        ) as coordinator_member
      from coordinator_bindings b
      join rooms r on r.id = ${roomId}
      where b.id = ${bindingId}
    `) as unknown as {
      kind: string;
      status: string;
      linked: boolean;
      requester_member: boolean;
      coordinator_member: boolean;
    }[];
    const row = rows[0];
    if (row === undefined) throw watchNotFound();
    if (row.status !== 'active') throw new AppError('NOT_FOUND', 'Room not found');
    if (row.kind !== 'group') {
      throw new AppError('FORBIDDEN', 'Direct rooms cannot be watched');
    }
    if (!row.linked) {
      throw new AppError('NOT_FOUND', 'Room is not linked to this project');
    }
    if (!row.requester_member) {
      throw new AppError('FORBIDDEN', 'Requester is not a member of this room');
    }
    if (!row.coordinator_member) {
      throw new AppError('FORBIDDEN', 'Coordinator is not a member of this room');
    }
  }

  async disableWatch(bindingIdInput: string, roomIdInput: string): Promise<CoordinatorWatch> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const roomId = parseUuid(roomIdInput, 'roomId');
    const rows = (await this.#db`
      update coordinator_watches
      set enabled = false, updated_at = now()
      where binding_id = ${bindingId} and room_id = ${roomId}
      returning *
    `) as unknown as WatchRow[];
    const row = rows[0];
    if (!row) throw watchNotFound();
    return watchView(row);
  }

  async observeWatch(
    bindingIdInput: string,
    roomIdInput: string,
    eventSeqInput: string,
  ): Promise<CoordinatorWatch> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const roomId = parseUuid(roomIdInput, 'roomId');
    const eventSeq = parseSeq(eventSeqInput, 'eventSeq');
    const rows = (await this.#db`
      update coordinator_watches
      set last_event_seq = greatest(last_event_seq, ${eventSeq}::bigint),
          last_observed_at = now(),
          updated_at = now()
      where binding_id = ${bindingId} and room_id = ${roomId} and enabled
      returning *
    `) as unknown as WatchRow[];
    const row = rows[0];
    if (!row) throw watchNotFound();
    return watchView(row);
  }
}

function requireWatchRow(rows: readonly WatchRow[]): CoordinatorWatch {
  const row = rows[0];
  if (!row) throw new Error('coordinator watch write returned no row');
  return watchView(row);
}
