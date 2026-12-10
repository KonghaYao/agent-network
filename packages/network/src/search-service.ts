import { AppError } from '@webots/contracts';
import type { Db } from '@webots/db';
import type {
  ContactSearchHit,
  DirectPeerView,
  MessageSearchHit,
  NetworkPrincipal,
  RoomKind,
  RoomSearchHit,
  SearchInput,
  SearchPage,
  SearchScope,
} from './contracts.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { assertRepresentativeProjectMembership } from './access.ts';
import { normalizePageLimit, optionalString } from './sql.ts';

const ALL_SCOPES: readonly SearchScope[] = ['contacts', 'rooms', 'messages'];

interface ContactRow {
  readonly id: string;
  readonly display_name: string;
  readonly kind: 'human' | 'agent';
}

interface RoomRow {
  readonly id: string;
  readonly kind: RoomKind;
  readonly title: string | null;
  readonly last_message_at: Date | string | null;
  readonly peer_user_id: string | null;
  readonly peer_display_name: string | null;
  readonly peer_kind: 'human' | 'agent' | null;
}

interface MessageRow {
  readonly id: string;
  readonly room_id: string;
  readonly room_seq: string | number | bigint;
  readonly sender_user_id: string;
  readonly sender_display_name: string;
  readonly created_at: Date | string;
  readonly snippet: string;
}

/**
 * Search never widens visibility: contacts come from the caller's own contact
 * list, rooms from active memberships, and messages from rooms where the
 * caller is still a member and the message is at or after the join boundary.
 */
export class SearchService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async search(principal: NetworkPrincipal, input: SearchInput): Promise<SearchPage> {
    const query = optionalString(input.query, 'query', NETWORK_LIMITS.searchQueryMax);
    const trimmed = query?.trim() ?? '';
    if (trimmed.length === 0) {
      throw new AppError('INVALID_ARGUMENT', 'query must not be blank');
    }
    const scopes = normalizeScopes(input.scopes);
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.searchPageDefault,
      NETWORK_LIMITS.searchPageMax,
    );
    const offset = normalizeOffset(input.offset);
    const pattern = likePattern(trimmed);
    await assertRepresentativeProjectMembership(this.#db, principal);

    const contacts = scopes.includes('contacts')
      ? await this.#searchContacts(principal, pattern, limit, offset)
      : { hits: [], hasMore: false };
    const rooms = scopes.includes('rooms')
      ? await this.#searchRooms(principal, pattern, limit, offset)
      : { hits: [], hasMore: false };
    const messages = scopes.includes('messages')
      ? await this.#searchMessages(principal, pattern, limit, offset)
      : { hits: [], hasMore: false };

    return {
      contacts: contacts.hits,
      rooms: rooms.hits,
      messages: messages.hits,
      hasMore: contacts.hasMore || rooms.hasMore || messages.hasMore,
    };
  }

  async #searchContacts(
    principal: NetworkPrincipal,
    pattern: string,
    limit: number,
    offset: number,
  ): Promise<{ hits: ContactSearchHit[]; hasMore: boolean }> {
    const ownerUserId = principal.representative?.requestingUserId ?? principal.userId;
    const rows = (await this.#db`
      select u.id, u.display_name, u.kind
      from contact_links c
      join users u on u.id = c.contact_user_id
      where c.owner_user_id = ${ownerUserId}
        and u.status = 'active'
        and not exists (
          select 1 from contact_blocks b
          where (b.blocker_user_id = ${ownerUserId} and b.blocked_user_id = c.contact_user_id)
             or (b.blocker_user_id = c.contact_user_id and b.blocked_user_id = ${ownerUserId})
        )
        and u.display_name ilike ${pattern} escape '\\'
      order by u.display_name asc, u.id asc
      limit ${limit + 1} offset ${offset}
    `) as unknown as ContactRow[];
    const hasMore = rows.length > limit;
    return {
      hits: rows.slice(0, limit).map((row) => ({
        userId: row.id,
        displayName: row.display_name,
        kind: row.kind,
      })),
      hasMore,
    };
  }

  async #searchRooms(
    principal: NetworkPrincipal,
    pattern: string,
    limit: number,
    offset: number,
  ): Promise<{ hits: RoomSearchHit[]; hasMore: boolean }> {
    const representative = principal.representative ?? null;
    const viewerUserId = representative?.requestingUserId ?? principal.userId;
    const projectId = representative?.projectId ?? null;
    const directRoomId = representative?.directRoomId ?? null;
    const rows = (await this.#db`
      select
        r.id, r.kind, r.title, r.last_message_at,
        peer.user_id as peer_user_id,
        peer.display_name as peer_display_name,
        peer.kind as peer_kind
      from rooms r
      join room_memberships m
        on m.room_id = r.id and m.user_id = ${principal.userId} and m.left_at is null
      join room_memberships req
        on req.room_id = r.id and req.user_id = ${viewerUserId} and req.left_at is null
      left join lateral (
        select u.id as user_id, u.display_name, u.kind
        from room_memberships pm
        join users u on u.id = pm.user_id
        where pm.room_id = r.id
          and pm.left_at is null
          and pm.user_id <> ${viewerUserId}
        limit 1
      ) peer on r.kind = 'direct'
      where r.organization_id = ${principal.organizationId}
        and r.status = 'active'
        and r.kind <> 'meeting'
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
          coalesce(r.title, '') ilike ${pattern} escape '\\'
          or coalesce(peer.display_name, '') ilike ${pattern} escape '\\'
        )
      order by coalesce(r.last_message_at, r.created_at) desc, r.id desc
      limit ${limit + 1} offset ${offset}
    `) as unknown as RoomRow[];
    const hasMore = rows.length > limit;
    return {
      hits: rows.slice(0, limit).map((row) => ({
        roomId: row.id,
        kind: row.kind,
        title: row.title,
        directPeer: directPeer(row),
        lastMessageAt: dateString(row.last_message_at),
      })),
      hasMore,
    };
  }

  async #searchMessages(
    principal: NetworkPrincipal,
    pattern: string,
    limit: number,
    offset: number,
  ): Promise<{ hits: MessageSearchHit[]; hasMore: boolean }> {
    const representative = principal.representative ?? null;
    const viewerUserId = representative?.requestingUserId ?? principal.userId;
    const projectId = representative?.projectId ?? null;
    const directRoomId = representative?.directRoomId ?? null;
    const rows = (await this.#db`
      select
        msg.id, msg.room_id, msg.room_seq, msg.sender_user_id,
        u.display_name as sender_display_name, msg.created_at,
        left(msg.body, 160) as snippet
      from messages msg
      join rooms r on r.id = msg.room_id
      join room_memberships m
        on m.room_id = msg.room_id and m.user_id = ${principal.userId} and m.left_at is null
      join room_memberships req
        on req.room_id = msg.room_id and req.user_id = ${viewerUserId} and req.left_at is null
      join users u on u.id = msg.sender_user_id
      where r.organization_id = ${principal.organizationId}
        and r.status = 'active'
        and r.kind <> 'meeting'
        and msg.room_seq >= greatest(m.readable_from_seq, req.readable_from_seq)
        and msg.tombstone = false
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
        and msg.body ilike ${pattern} escape '\\'
      order by msg.created_at desc, msg.id desc
      limit ${limit + 1} offset ${offset}
    `) as unknown as MessageRow[];
    const hasMore = rows.length > limit;
    return {
      hits: rows.slice(0, limit).map((row) => ({
        messageId: row.id,
        roomId: row.room_id,
        roomSeq: String(row.room_seq),
        senderUserId: row.sender_user_id,
        senderDisplayName: row.sender_display_name,
        createdAt: dateString(row.created_at) ?? new Date(0).toISOString(),
        snippet: row.snippet,
      })),
      hasMore,
    };
  }
}

function normalizeScopes(scopes: readonly SearchScope[] | undefined): readonly SearchScope[] {
  if (scopes === undefined) return ALL_SCOPES;
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'scopes must not be empty');
  }
  const allowed = new Set<SearchScope>(ALL_SCOPES);
  const unique = new Set<SearchScope>();
  for (const scope of scopes) {
    if (!allowed.has(scope)) {
      throw new AppError('INVALID_ARGUMENT', `Unknown search scope: ${String(scope)}`);
    }
    unique.add(scope);
  }
  return [...unique];
}

function normalizeOffset(value: number | undefined): number {
  if (value === undefined) return 0;
  if (!Number.isInteger(value) || value < 0) {
    throw new AppError('INVALID_ARGUMENT', 'offset must be a non-negative integer');
  }
  return value;
}

function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, '\\$&')}%`;
}

function directPeer(row: RoomRow): DirectPeerView | null {
  if (row.kind !== 'direct' || row.peer_user_id === null || row.peer_display_name === null) {
    return null;
  }
  return {
    userId: row.peer_user_id,
    displayName: row.peer_display_name,
    kind: row.peer_kind ?? 'human',
  };
}

function dateString(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
