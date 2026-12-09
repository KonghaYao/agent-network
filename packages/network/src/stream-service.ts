import { createHash } from 'node:crypto';
import type { Db, DbExecutor } from '@webots/db';
import type {
  EventStreamScope,
  NetworkPrincipal,
  StreamEventView,
  StreamPage,
  StreamSyncInput,
  WebStreamRead,
  WebStreamReadInput,
  WebStreamReset,
} from './contracts.ts';
import { loadRoomAccess, requireDeviceConnection } from './access.ts';
import {
  currentStreamHead,
  inboxStreamKey,
  roomStreamKey,
} from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import {
  normalizePageLimit,
  normalizeWaitMs,
  parseSeq,
  parseUuid,
  resetRequired,
  seqString,
} from './sql.ts';
import type { EventRow, MembershipRow, MessageRow } from './views.ts';
import { loadMessageViews } from './views.ts';

interface CursorEnvelope {
  readonly v: 1;
  readonly k: string;
  readonly b: string;
  readonly u: string;
  readonly h: string;
  readonly q: string;
}

interface CursorRow {
  readonly device_binding_id: string;
  readonly stream_key: string;
  readonly last_seq: string | number | bigint;
  readonly context_hash: string;
  readonly membership_generation: string | number | bigint;
}

interface StreamContext {
  readonly streamKey: string;
  readonly head: bigint;
  readonly readableFrom: bigint;
  readonly membershipGeneration: string;
  readonly contextHash: string;
}

const CURSOR_VERSION = 1;

/**
 * Sync reads are cursor-paged over the authoritative event log. The cursor is
 * opaque and carries the device binding, stream and membership context, so a
 * cursor from another device or an older membership can never be replayed.
 */
export class StreamService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async sync(
    principal: NetworkPrincipal,
    scope: EventStreamScope,
    input: StreamSyncInput,
  ): Promise<StreamPage> {
    const deviceId = parseUuid(input.deviceId, 'deviceId');
    const connectionId = parseUuid(input.connectionId, 'connectionId');
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.streamPageDefault,
      NETWORK_LIMITS.streamPageMax,
    );
    const waitMs = normalizeWaitMs(input.waitMs);
    const deadline = Date.now() + waitMs;

    let page = await this.#readPage(principal, scope, {
      deviceId,
      connectionId,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      limit,
    });
    while (page.events.length === 0 && Date.now() < deadline) {
      await sleep(Math.min(NETWORK_LIMITS.streamPollIntervalMs, deadline - Date.now()));
      page = await this.#readPage(principal, scope, {
        deviceId,
        connectionId,
        cursor: page.nextCursor,
        limit,
      });
    }

    await this.#db.begin(async (tx) => {
      await requireDeviceConnection(tx, principal, deviceId, connectionId);
      await tx`
        update connections
        set last_heartbeat_at = clock_timestamp()
        where id = ${connectionId} and closed_at is null
      `;
      await tx`
        update devices
        set last_seen_at = clock_timestamp()
        where id = ${deviceId} and owner_user_id = ${principal.userId}
      `;
    });

    return page;
  }

  /**
   * Browser stream read for a human BFF session. Unlike `sync`, this does not
   * bind a device connection; every call re-checks room membership/active
   * state so a revoked member cannot keep reading. The SSE route owns polling
   * and connection cleanup.
   */
  async readWebStream(
    principal: NetworkPrincipal,
    scope: EventStreamScope,
    input: WebStreamReadInput = {},
  ): Promise<WebStreamRead> {
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.webStreamBatchDefault,
      NETWORK_LIMITS.webStreamBatchMax,
    );

    return this.#db.begin(async (tx) => {
      const context = await this.#context(tx, principal, scope);
      const rawAfter = input.afterSeq;
      let cursor = context.head;
      let reset: WebStreamReset | null = null;

      if (rawAfter !== undefined && rawAfter !== null && rawAfter !== '') {
        let parsed: bigint | null = null;
        try {
          parsed = parseSeq(rawAfter, 'afterSeq');
        } catch {
          parsed = null;
        }
        if (parsed === null) {
          reset = { reason: 'cursor_malformed' };
        } else if (parsed > context.head) {
          reset = { reason: 'cursor_ahead_of_watermark' };
        } else if (parsed < context.readableFrom - 1n) {
          reset = { reason: 'cursor_before_readable_boundary' };
        } else {
          cursor = parsed;
        }
      }

      const rows = reset
        ? []
        : ((await tx`
            select * from events
            where stream_key = ${context.streamKey}
              and stream_seq > ${cursor.toString()}
              and stream_seq >= ${context.readableFrom.toString()}
            order by stream_seq asc
            limit ${limit + 1}
          `) as unknown as EventRow[]);
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      const roomId = scope.kind === 'room' ? scope.roomId : null;
      const messageIds =
        roomId === null
          ? []
          : page
              .filter((row) => row.type === 'room.message.created' && row.entity_id !== null)
              .map((row) => row.entity_id as string);
      const messages =
        messageIds.length === 0 || roomId === null
          ? []
          : await loadMessageViews(
              tx,
              (await tx`
                select
                  m.*, u.display_name as sender_display_name, u.kind as sender_kind,
                  exists (
                    select 1 from room_pins p
                    where p.room_id = m.room_id and p.message_id = m.id
                  ) as pinned
                from messages m
                join users u on u.id = m.sender_user_id
                where m.room_id = ${roomId}
                  and m.id = any(${messageIds}::uuid[])
              `) as unknown as MessageRow[],
              principal.userId,
              context.readableFrom,
            );

      return {
        streamKey: context.streamKey,
        headSeq: context.head.toString(),
        readableFromSeq: context.readableFrom.toString(),
        membershipGeneration: context.membershipGeneration,
        events: page.map(eventView),
        messages,
        hasMore,
        reset,
      };
    });
  }

  async #readPage(
    principal: NetworkPrincipal,
    scope: EventStreamScope,
    input: {
      readonly deviceId: string;
      readonly connectionId: string;
      readonly cursor?: string | null;
      readonly limit: number;
    },
  ): Promise<StreamPage> {
    return this.#db.begin(async (tx) => {
      const { binding } = await requireDeviceConnection(
        tx,
        principal,
        input.deviceId,
        input.connectionId,
      );
      const context = await this.#context(tx, principal, scope);

      const cursorToken =
        input.cursor === undefined || input.cursor === null || input.cursor === ''
          ? null
          : input.cursor;
      let after = context.readableFrom > 0n ? context.readableFrom - 1n : 0n;

      if (cursorToken !== null) {
        const envelope = decodeCursor(cursorToken);
        if (
          envelope.k !== context.streamKey ||
          envelope.b !== binding.id ||
          envelope.u !== principal.userId ||
          envelope.h !== context.contextHash
        ) {
          throw resetRequired('cursor_context_mismatch');
        }
        let q: bigint;
        try {
          q = parseSeq(envelope.q, 'cursor');
        } catch {
          throw resetRequired('cursor_malformed');
        }
        if (q > context.head) throw resetRequired('cursor_ahead_of_watermark');
        if (q < context.readableFrom - 1n) throw resetRequired('cursor_before_readable_boundary');

        const rows = (await tx`
          select * from cursors
          where device_binding_id = ${binding.id} and stream_key = ${context.streamKey}
          limit 1
        `) as unknown as CursorRow[];
        const stored = rows[0];
        if (stored && stored.context_hash !== context.contextHash) {
          throw resetRequired('stored_context_changed');
        }
        after = q;
      }

      const rows = (await tx`
        select * from events
        where stream_key = ${context.streamKey}
          and stream_seq > ${after.toString()}
          and stream_seq >= ${context.readableFrom.toString()}
        order by stream_seq asc
        limit ${input.limit + 1}
      `) as unknown as EventRow[];
      const hasMore = rows.length > input.limit;
      const page = rows.slice(0, input.limit);
      const lastSeq = page.length > 0 ? BigInt(page[page.length - 1]!.stream_seq) : after;
      const nextCursor = encodeCursor({
        v: CURSOR_VERSION,
        k: context.streamKey,
        b: binding.id,
        u: principal.userId,
        h: context.contextHash,
        q: lastSeq.toString(),
      });

      await tx`
        insert into cursors (
          device_binding_id, stream_key, last_seq, context_hash, membership_generation
        ) values (
          ${binding.id}, ${context.streamKey}, ${lastSeq.toString()},
          ${context.contextHash}, ${context.membershipGeneration}
        )
        on conflict (device_binding_id, stream_key) do update
          set last_seq = greatest(cursors.last_seq, excluded.last_seq),
              context_hash = excluded.context_hash,
              membership_generation = excluded.membership_generation,
              updated_at = clock_timestamp()
      `;

      return {
        streamKey: context.streamKey,
        events: page.map(eventView),
        nextCursor,
        hasMore,
        watermark: context.head.toString(),
        membershipGeneration: context.membershipGeneration,
        resetRequired: false as const,
      };
    });
  }

  async #context(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    scope: EventStreamScope,
  ): Promise<StreamContext> {
    if (scope.kind === 'inbox') {
      const streamKey = inboxStreamKey(principal.userId);
      return {
        streamKey,
        head: await currentStreamHead(tx, streamKey),
        readableFrom: 1n,
        membershipGeneration: '0',
        contextHash: hashContext({
          v: CURSOR_VERSION,
          kind: 'inbox',
          organizationId: principal.organizationId,
          userId: principal.userId,
        }),
      };
    }

    const roomId = parseUuid(scope.roomId, 'roomId');
    const access = await loadRoomAccess(tx, principal, roomId);
    return this.#roomContext(tx, principal, roomId, access.membership);
  }

  async #roomContext(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    roomId: string,
    membership: MembershipRow,
  ): Promise<StreamContext> {
    const streamKey = roomStreamKey(roomId);
    const readableFrom =
      BigInt(membership.readable_from_event_seq) > 0n
        ? BigInt(membership.readable_from_event_seq)
        : 1n;
    return {
      streamKey,
      head: await currentStreamHead(tx, streamKey),
      readableFrom,
      membershipGeneration: seqString(membership.generation),
      contextHash: hashContext({
        v: CURSOR_VERSION,
        kind: 'room',
        organizationId: principal.organizationId,
        roomId,
        userId: principal.userId,
        membershipGeneration: seqString(membership.generation),
        readableFromEventSeq: readableFrom.toString(),
      }),
    };
  }
}

function eventView(row: EventRow): StreamEventView {
  return {
    id: row.id,
    streamKey: row.stream_key,
    seq: String(row.stream_seq),
    type: row.type,
    entityType: row.entity_type,
    entityId: row.entity_id,
    payload: row.payload ?? {},
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function encodeCursor(envelope: CursorEnvelope): string {
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
}

function decodeCursor(value: string): CursorEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw resetRequired('cursor_malformed');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw resetRequired('cursor_malformed');
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.v !== CURSOR_VERSION ||
    typeof record.k !== 'string' ||
    typeof record.b !== 'string' ||
    typeof record.u !== 'string' ||
    typeof record.h !== 'string' ||
    typeof record.q !== 'string' ||
    !/^\d+$/.test(record.q)
  ) {
    throw resetRequired('cursor_malformed');
  }
  return record as unknown as CursorEnvelope;
}

function hashContext(value: Readonly<Record<string, unknown>>): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}
