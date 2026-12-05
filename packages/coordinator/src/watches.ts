import { AppError } from '@webots/contracts';
import type { Db } from '@webots/db';
import type {
  CoordinatorWatch,
  CoordinatorWatchMode,
} from './contracts.ts';
import { parseSeq, parseUuid, seqString, watchNotFound } from './sql.ts';
import { watchView, type WatchRow } from './views.ts';

const WATCH_MODES: readonly CoordinatorWatchMode[] = ['mentions', 'digest'];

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
        select head_seq from rooms where id = ${roomId}
      `) as unknown as { head_seq: string | number | bigint }[];
      const room = rooms[0];
      if (!room) throw new AppError('NOT_FOUND', 'Room not found');
      const headSeq = seqString(room.head_seq);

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
