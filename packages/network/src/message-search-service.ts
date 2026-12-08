import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import { loadRoomAccess } from './access.ts';
import type {
  MessageSearchMode,
  MessageSearchRange,
  MessageSearchScope,
  NetworkPrincipal,
  RoomKind,
  RoomMessageSearchHit,
  RoomMessageSearchInput,
  RoomMessageSearchPage,
} from './contracts.ts';
import {
  decodeSearchCursor,
  encodeSearchCursor,
  type MessageSearchSnapshotCursor,
} from './message-search-cursor.ts';
import {
  buildSearchSnippet,
  findExactMatchRanges,
  findFuzzyMatchRanges,
} from './message-search-match.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { normalizePageLimit, optionalString, parseUuid, requiredDateString } from './sql.ts';

interface SearchRow {
  readonly id: string;
  readonly room_id: string;
  readonly room_seq: string | number | bigint;
  readonly body: string;
  readonly created_at: Date | string;
  /** Microsecond-precision UTC text; JS Date would truncate cursor ordering. */
  readonly created_at_cursor: string;
  readonly sender_user_id: string;
  readonly sender_display_name: string;
  readonly sender_kind: 'human' | 'agent';
  readonly room_kind: RoomKind;
  readonly room_title: string | null;
}

interface RowBoundary {
  readonly roomSeq: string;
  readonly createdAt: string;
  readonly messageId: string;
}

interface SearchRun {
  readonly principal: NetworkPrincipal;
  readonly roomId: string;
  readonly query: string;
  readonly mode: MessageSearchMode;
  readonly scope: MessageSearchScope;
  readonly limit: number;
  readonly snapshotAt: string;
  readonly headSeq: bigint;
  readonly readableFrom: bigint;
}

interface Boundary {
  readonly beforeSeq: string | null;
  readonly beforeCreatedAt: string | null;
  readonly beforeMessageId: string | null;
}

function normalizeMode(value: unknown): MessageSearchMode {
  if (value === undefined || value === null) return 'exact';
  if (value !== 'exact' && value !== 'fuzzy') {
    throw new AppError('INVALID_ARGUMENT', 'mode must be exact or fuzzy');
  }
  return value;
}

function normalizeScope(value: unknown): MessageSearchScope {
  if (value === undefined || value === null) return 'room';
  if (value !== 'room' && value !== 'all') {
    throw new AppError('INVALID_ARGUMENT', 'scope must be room or all');
  }
  return value;
}

function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, '\\$&')}%`;
}

function boundaryOf(row: SearchRow): RowBoundary {
  return {
    roomSeq: String(row.room_seq),
    createdAt: row.created_at_cursor,
    messageId: row.id,
  };
}

function toHit(
  row: SearchRow,
  snippet: string,
  matchRanges: readonly MessageSearchRange[],
): RoomMessageSearchHit {
  return {
    messageId: row.id,
    roomId: row.room_id,
    roomKind: row.room_kind,
    roomTitle: row.room_title === null || row.room_title === '' ? null : row.room_title,
    roomSeq: String(row.room_seq),
    senderUserId: row.sender_user_id,
    senderDisplayName: row.sender_display_name,
    senderKind: row.sender_kind,
    createdAt: requiredDateString(row.created_at),
    snippet,
    matchRanges,
  };
}

function boundaryParam(scope: MessageSearchScope, boundary: RowBoundary | null): Boundary {
  if (boundary === null) {
    return { beforeSeq: null, beforeCreatedAt: null, beforeMessageId: null };
  }
  return scope === 'room'
    ? {
        beforeSeq: boundary.roomSeq,
        beforeCreatedAt: null,
        beforeMessageId: null,
      }
    : {
        beforeSeq: null,
        beforeCreatedAt: boundary.createdAt,
        beforeMessageId: boundary.messageId,
      };
}

/**
 * Server-side room/all message search. It reuses the same membership and
 * `readable_from_seq` boundary as the message timeline, skips tombstones, and
 * returns only a bounded snippet plus UTF-16 match ranges.
 */
export class MessageSearchService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async search(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: RoomMessageSearchInput,
  ): Promise<RoomMessageSearchPage> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const rawQuery = optionalString(input.query, 'query', NETWORK_LIMITS.searchQueryMax);
    const query = rawQuery?.trim() ?? '';
    if (query.length === 0) {
      throw new AppError('INVALID_ARGUMENT', 'query must not be blank');
    }
    const mode = normalizeMode(input.mode);
    const scope = normalizeScope(input.scope);
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.messageSearchPageDefault,
      NETWORK_LIMITS.messageSearchPageMax,
    );
    const binding = { query, mode, scope, roomId };
    const cursor =
      input.cursor === undefined || input.cursor === null || input.cursor === ''
        ? null
        : decodeSearchCursor(input.cursor, binding);

    return this.#db.begin(async (tx) => {
      // Even `scope=all` is anchored by the path room so a caller cannot use an
      // arbitrary room id as an oracle for rooms they cannot open.
      const access = await loadRoomAccess(tx, principal, roomId);
      const snapshotAt = cursor === null ? await this.#now(tx) : cursor.snapshotAt;
      const headSeq = cursor === null ? BigInt(access.room.head_seq) : BigInt(cursor.headSeq);
      const run: SearchRun = {
        principal,
        roomId,
        query,
        mode,
        scope,
        limit,
        snapshotAt,
        headSeq,
        readableFrom: BigInt(access.membership.readable_from_seq),
      };
      const result = await this.#run(tx, run, cursor);

      const page: RoomMessageSearchPage = {
        hits: result.hits,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
        scanned: result.scanned,
        scanLimited: result.scanLimited,
        mode,
        scope,
        snapshot: {
          headSeq: headSeq.toString(),
          snapshotAt,
        },
      };
      return page;
    });
  }

  async #now(tx: DbExecutor): Promise<string> {
    const rows = (await tx`
      select to_char(
        now() at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      ) as now
    `) as unknown as { now: string }[];
    return rows[0]?.now ?? new Date().toISOString();
  }

  async #run(
    tx: DbExecutor,
    run: SearchRun,
    cursor: MessageSearchSnapshotCursor | null,
  ): Promise<{
    readonly hits: readonly RoomMessageSearchHit[];
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
    readonly scanned: number;
    readonly scanLimited: boolean;
  }> {
    const exact = run.mode === 'exact';
    const scanMax = exact
      ? NETWORK_LIMITS.messageSearchScanMax
      : NETWORK_LIMITS.messageSearchFuzzyScanMax;
    const byteMax = exact ? Number.POSITIVE_INFINITY : NETWORK_LIMITS.messageSearchFuzzyScanBytes;
    const pattern = exact ? likePattern(run.query) : null;

    let before =
      cursor === null
        ? boundaryParam(run.scope, null)
        : {
            beforeSeq: cursor.beforeSeq,
            beforeCreatedAt: cursor.beforeCreatedAt,
            beforeMessageId: cursor.beforeMessageId,
          };
    let scanned = 0;
    let bytes = 0;
    let reachedEnd = false;
    let scanLimited = false;
    let lastExamined: RowBoundary | null = null;
    let lastReturned: RowBoundary | null = null;
    const hits: RoomMessageSearchHit[] = [];

    while (!reachedEnd && scanned < scanMax && bytes < byteMax) {
      const fetchLimit = Math.min(100, scanMax - scanned);
      if (fetchLimit < 1) break;
      const rows = exact
        ? await this.#fetch(tx, run, before, fetchLimit, pattern)
        : await this.#fetch(tx, run, before, fetchLimit, null);
      if (rows.length === 0) {
        reachedEnd = true;
        break;
      }

      let budgetHit = false;
      for (const row of rows) {
        scanned += 1;
        bytes += Buffer.byteLength(row.body, 'utf8');
        const matchRanges = exact
          ? findExactMatchRanges(row.body, run.query)
          : findFuzzyMatchRanges(row.body, run.query);
        if (matchRanges.length > 0) {
          const snippet = buildSearchSnippet(
            row.body,
            matchRanges,
            NETWORK_LIMITS.messageSearchSnippetMax,
          );
          if (hits.length < run.limit) lastReturned = boundaryOf(row);
          hits.push(toHit(row, snippet.snippet, snippet.ranges));
          if (hits.length > run.limit) break;
        }
        lastExamined = boundaryOf(row);
        if (bytes >= byteMax) {
          budgetHit = true;
          break;
        }
      }

      if (hits.length > run.limit) break;
      if (budgetHit) {
        scanLimited = true;
        break;
      }
      if (rows.length < fetchLimit) {
        reachedEnd = true;
        break;
      }
      const lastRow = rows[rows.length - 1];
      if (lastRow !== undefined) {
        lastExamined = boundaryOf(lastRow);
        before = boundaryParam(run.scope, lastExamined);
      }
      if (scanned >= scanMax) {
        scanLimited = true;
        break;
      }
    }

    const hasMore = hits.length > run.limit || !reachedEnd;
    if (hits.length <= run.limit && !reachedEnd) scanLimited = true;
    const nextBoundary = hits.length > run.limit ? lastReturned : lastExamined;
    const nextCursor =
      hasMore && nextBoundary !== null
        ? encodeSearchCursor(
            { query: run.query, mode: run.mode, scope: run.scope, roomId: run.roomId },
            {
              snapshotAt: run.snapshotAt,
              headSeq: run.headSeq.toString(),
              beforeSeq: run.scope === 'room' ? nextBoundary.roomSeq : null,
              beforeCreatedAt: run.scope === 'all' ? nextBoundary.createdAt : null,
              beforeMessageId: run.scope === 'all' ? nextBoundary.messageId : null,
            },
          )
        : null;

    return {
      hits: hits.slice(0, run.limit),
      nextCursor,
      hasMore: hasMore && nextCursor !== null,
      scanned,
      scanLimited,
    };
  }

  async #fetch(
    tx: DbExecutor,
    run: SearchRun,
    boundary: Boundary,
    limit: number,
    pattern: string | null,
  ): Promise<SearchRow[]> {
    if (run.scope === 'room') {
      return this.#fetchRoom(tx, run, boundary, limit, pattern);
    }
    return this.#fetchAll(tx, run, boundary, limit, pattern);
  }

  async #fetchRoom(
    tx: DbExecutor,
    run: SearchRun,
    boundary: Boundary,
    limit: number,
    pattern: string | null,
  ): Promise<SearchRow[]> {
    if (pattern !== null) {
      return (await tx`
        select
          m.id, m.room_id, m.room_seq, m.body, m.created_at,
          to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at_cursor,
          m.sender_user_id, u.display_name as sender_display_name,
          u.kind as sender_kind, r.kind as room_kind, r.title as room_title
        from messages m
        join users u on u.id = m.sender_user_id
        join rooms r on r.id = m.room_id
        where m.room_id = ${run.roomId}
          and m.room_seq <= ${run.headSeq.toString()}
          and m.room_seq >= ${run.readableFrom.toString()}
          and m.tombstone = false
          and m.body <> ''
          and m.body ilike ${pattern} escape '\\'
          and (${boundary.beforeSeq}::bigint is null or m.room_seq < ${boundary.beforeSeq}::bigint)
        order by m.room_seq desc
        limit ${limit}
      `) as unknown as SearchRow[];
    }
    return (await tx`
      select
        m.id, m.room_id, m.room_seq, m.body, m.created_at,
          to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at_cursor,
        m.sender_user_id, u.display_name as sender_display_name,
        u.kind as sender_kind, r.kind as room_kind, r.title as room_title
      from messages m
      join users u on u.id = m.sender_user_id
      join rooms r on r.id = m.room_id
      where m.room_id = ${run.roomId}
        and m.room_seq <= ${run.headSeq.toString()}
        and m.room_seq >= ${run.readableFrom.toString()}
        and m.tombstone = false
        and m.body <> ''
        and (${boundary.beforeSeq}::bigint is null or m.room_seq < ${boundary.beforeSeq}::bigint)
      order by m.room_seq desc
      limit ${limit}
    `) as unknown as SearchRow[];
  }

  async #fetchAll(
    tx: DbExecutor,
    run: SearchRun,
    boundary: Boundary,
    limit: number,
    pattern: string | null,
  ): Promise<SearchRow[]> {
    const representative = run.principal.representative ?? null;
    const viewerUserId = representative?.requestingUserId ?? run.principal.userId;
    const projectId = representative?.projectId ?? null;
    const directRoomId = representative?.directRoomId ?? null;
    if (pattern !== null) {
      return (await tx`
        select
          m.id, m.room_id, m.room_seq, m.body, m.created_at,
          to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at_cursor,
          m.sender_user_id, u.display_name as sender_display_name,
          u.kind as sender_kind, r.kind as room_kind,
          coalesce(r.title, peer.display_name) as room_title
        from messages m
        join rooms r on r.id = m.room_id
        join users u on u.id = m.sender_user_id
        join room_memberships rm
          on rm.room_id = m.room_id
         and rm.user_id = ${run.principal.userId}
         and rm.left_at is null
        join room_memberships req
          on req.room_id = m.room_id
         and req.user_id = ${viewerUserId}
         and req.left_at is null
        left join lateral (
          select pu.display_name
          from room_memberships pm
          join users pu on pu.id = pm.user_id
          where pm.room_id = r.id
            and pm.left_at is null
            and pm.user_id <> ${viewerUserId}
          order by pm.joined_at, pm.user_id
          limit 1
        ) peer on r.kind = 'direct'
        where r.organization_id = ${run.principal.organizationId}
          and r.status = 'active'
          and m.room_seq >= greatest(rm.readable_from_seq, req.readable_from_seq)
          and m.created_at <= ${run.snapshotAt}::timestamptz
          and m.tombstone = false
          and m.body <> ''
          and (
            ${projectId}::uuid is null
            or (
              r.kind = 'group'
              and exists (
                select 1 from project_rooms pr
                where pr.room_id = r.id and pr.project_id = ${projectId}::uuid
              )
            )
            or (r.kind = 'direct' and r.id = ${directRoomId}::uuid)
          )
          and m.body ilike ${pattern} escape '\\'
          and (
            ${boundary.beforeCreatedAt}::timestamptz is null
            or (m.created_at, m.id) < (
              ${boundary.beforeCreatedAt}::timestamptz,
              ${boundary.beforeMessageId}::uuid
            )
          )
        order by m.created_at desc, m.id desc
        limit ${limit}
      `) as unknown as SearchRow[];
    }
    return (await tx`
      select
        m.id, m.room_id, m.room_seq, m.body, m.created_at,
          to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at_cursor,
        m.sender_user_id, u.display_name as sender_display_name,
        u.kind as sender_kind, r.kind as room_kind,
        coalesce(r.title, peer.display_name) as room_title
      from messages m
      join rooms r on r.id = m.room_id
      join users u on u.id = m.sender_user_id
      join room_memberships rm
        on rm.room_id = m.room_id
       and rm.user_id = ${run.principal.userId}
       and rm.left_at is null
      join room_memberships req
        on req.room_id = m.room_id
       and req.user_id = ${viewerUserId}
       and req.left_at is null
      left join lateral (
        select pu.display_name
        from room_memberships pm
        join users pu on pu.id = pm.user_id
        where pm.room_id = r.id
          and pm.left_at is null
          and pm.user_id <> ${viewerUserId}
        order by pm.joined_at, pm.user_id
        limit 1
      ) peer on r.kind = 'direct'
      where r.organization_id = ${run.principal.organizationId}
        and r.status = 'active'
        and m.room_seq >= greatest(rm.readable_from_seq, req.readable_from_seq)
        and m.created_at <= ${run.snapshotAt}::timestamptz
        and m.tombstone = false
        and m.body <> ''
        and (
          ${projectId}::uuid is null
          or (
            r.kind = 'group'
            and exists (
              select 1 from project_rooms pr
              where pr.room_id = r.id and pr.project_id = ${projectId}::uuid
            )
          )
          or (r.kind = 'direct' and r.id = ${directRoomId}::uuid)
        )
        and (
          ${boundary.beforeCreatedAt}::timestamptz is null
          or (m.created_at, m.id) < (
            ${boundary.beforeCreatedAt}::timestamptz,
            ${boundary.beforeMessageId}::uuid
          )
        )
      order by m.created_at desc, m.id desc
      limit ${limit}
    `) as unknown as SearchRow[];
  }
}
