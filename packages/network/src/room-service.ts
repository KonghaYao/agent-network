import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  CreateDirectRoomInput,
  CreateGroupRoomInput,
  ListRoomsInput,
  ListRoomsPageInput,
  NetworkPrincipal,
  RoomDetail,
  RoomMemberView,
  RoomPage,
  RoomSummary,
} from './contracts.ts';
import {
  assertRepresentativeProjectMembership,
  ensureActiveOrganizationUsers,
  loadRoomAccess,
  loadMeetingWriteState,
  loadRoomMembers,
  requireRepresentativeWriter,
  requireRoomRole,
  type RoomAccess,
} from './access.ts';
import {
  adjustInboxPendingCount,
  appendDeliveryStateEvent,
  appendEvent,
  currentStreamHead,
  roomStreamKey,
} from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import {
  assertNotBlocked,
  assertRoomProjectMember,
  recordProjectRoomEvent,
} from './social.ts';
import {
  normalizePageLimit,
  optionalString,
  parseUuid,
  roomNotFound,
  seqString,
} from './sql.ts';
import {
  memberView,
  roomAnnouncementFromRow,
  roomCapabilitiesFromRow,
  roomPoliciesFromRow,
  roomSummaryFromRow,
  roomMeetingRef,
  type MemberRow,
  type MembershipRow,
  type RoomListRow,
} from './views.ts';
import { orderPair } from './ordering.ts';
import type { RoomWorkspacePort } from './workspace.ts';

const ROOM_LIST_DEFAULT = 50;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

interface RoomPageRow extends RoomListRow {
  readonly sort_micros: string | number | bigint;
}

export class RoomService {
  readonly #db: Db;
  readonly #workspace: RoomWorkspacePort | null;

  constructor(db: Db, options: { readonly workspace?: RoomWorkspacePort | null } = {}) {
    this.#db = db;
    this.#workspace = options.workspace ?? null;
  }

  /** Post-commit, best-effort ACD grant reconciliation for a room workspace. */
  async notifyWorkspaceChanged(roomId: string): Promise<void> {
    if (this.#workspace === null) return;
    try {
      await this.#workspace.reconcileRoom(roomId);
    } catch {
      // The files implementation persists ACD failures on file_spaces.last_error.
    }
  }

  async createDirect(
    principal: NetworkPrincipal,
    input: CreateDirectRoomInput,
  ): Promise<RoomDetail> {
    const peerUserId = parseUuid(input.peerUserId, 'peerUserId');
    return this.#db.begin(async (tx) => {
      const roomId = await this.#insertDirectRoom(tx, principal, peerUserId);
      const access = await loadRoomAccess(tx, principal, roomId);
      return this.#detail(tx, principal, access);
    });
  }

  /**
   * Same direct-room rules inside a caller-owned transaction. Coordinator uses
   * this to create its Agent room and binding atomically.
   */
  async createDirectInTransaction(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    input: CreateDirectRoomInput,
  ): Promise<RoomDetail> {
    const peerUserId = parseUuid(input.peerUserId, 'peerUserId');
    const roomId = await this.#insertDirectRoom(tx, principal, peerUserId);
    const access = await loadRoomAccess(tx, principal, roomId);
    return this.#detail(tx, principal, access);
  }

  async #insertDirectRoom(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    peerUserId: string,
  ): Promise<string> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot create rooms');
    }
    if (peerUserId === principal.userId) {
      throw new AppError('INVALID_ARGUMENT', 'A direct room needs two different users');
    }
    const [low, high] = orderPair(principal.userId, peerUserId);

    await ensureActiveOrganizationUsers(
      tx,
      principal.organizationId,
      [principal.userId],
      'FORBIDDEN',
    );
    await ensureActiveOrganizationUsers(
      tx,
      principal.organizationId,
      [peerUserId],
      'TARGET_INVALID',
    );
    await assertNotBlocked(
      tx,
      principal.userId,
      peerUserId,
      'A direct room cannot be created with this user',
    );

    const inserted = (await tx`
      insert into rooms (
        organization_id, kind, created_by, status, head_seq,
        membership_generation, direct_user_low, direct_user_high
      ) values (
        ${principal.organizationId}, 'direct', ${principal.userId}, 'active', 0,
        1, ${low}, ${high}
      )
      on conflict (organization_id, direct_user_low, direct_user_high)
        where kind = 'direct'
      do nothing
      returning id
    `) as unknown as { id: string }[];

    let roomId = inserted[0]?.id;
    if (roomId !== undefined) {
      await this.#insertMembership(tx, roomId, principal.userId, 1, 'member', 0);
      await this.#insertMembership(tx, roomId, peerUserId, 1, 'member', 0);
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.created',
        actorUserId: principal.userId,
        entityType: 'room',
        entityId: roomId,
        payload: {
          roomId,
          kind: 'direct',
          memberUserIds: [principal.userId, peerUserId].sort(),
          membershipGeneration: '1',
        },
      });
    } else {
      const existing = (await tx`
        select id from rooms
        where organization_id = ${principal.organizationId}
          and kind = 'direct'
          and direct_user_low = ${low}
          and direct_user_high = ${high}
        limit 1
      `) as unknown as { id: string }[];
      roomId = existing[0]?.id;
    }

    if (roomId === undefined) throw roomNotFound();
    return roomId;
  }

  async createGroup(
    principal: NetworkPrincipal,
    input: CreateGroupRoomInput,
  ): Promise<RoomDetail> {
    const normalized = normalizeGroupInput(principal.userId, input);

    return this.#db.begin(async (tx) => {
      const roomId = await this.#insertGroupRoom(tx, principal, normalized);
      const access = await loadRoomAccess(tx, principal, roomId);
      return this.#detail(tx, principal, access);
    });
  }

  /**
   * Same group creation rules inside a caller-owned transaction. Project uses
   * this to create the project room and its project_rooms link atomically.
   */
  async createGroupInTransaction(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    input: CreateGroupRoomInput,
  ): Promise<RoomDetail> {
    const normalized = normalizeGroupInput(principal.userId, input);
    const roomId = await this.#insertGroupRoom(tx, principal, normalized);
    const access = await loadRoomAccess(tx, principal, roomId);
    return this.#detail(tx, principal, access);
  }

  async #insertGroupRoom(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    normalized: NormalizedGroupInput,
  ): Promise<string> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot create rooms');
    }
    await ensureActiveOrganizationUsers(
      tx,
      principal.organizationId,
      normalized.sortedMembers,
      'TARGET_INVALID',
    );

    const rooms = (await tx`
      insert into rooms (
        organization_id, kind, title, created_by, status, head_seq,
        membership_generation
      ) values (
        ${principal.organizationId}, 'group', ${normalized.title}, ${principal.userId},
        'active', 0, 1
      )
      returning id
    `) as unknown as { id: string }[];
    const roomId = rooms[0]?.id;
    if (roomId === undefined) throw new Error('room insert failed');

    for (const userId of normalized.sortedMembers) {
      await this.#insertMembership(
        tx,
        roomId,
        userId,
        1,
        userId === principal.userId ? 'owner' : 'member',
        0,
      );
    }
    await appendEvent(tx, {
      streamKey: roomStreamKey(roomId),
      type: 'room.created',
      actorUserId: principal.userId,
      entityType: 'room',
      entityId: roomId,
      payload: {
        roomId,
        kind: 'group',
        title: normalized.title,
        memberUserIds: normalized.sortedMembers,
        membershipGeneration: '1',
      },
    });
    return roomId;
  }

  async createMeetingRoomInTransaction(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    input: { readonly title: string; readonly participantUserIds: readonly string[] },
  ): Promise<string> {
    if (principal.kind !== 'human' || principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', '只有人类可以创建会议');
    }
    const normalized = normalizeGroupInput(principal.userId, {
      title: input.title, memberUserIds: input.participantUserIds,
    }, { allowSolo: true });
    await ensureActiveOrganizationUsers(tx, principal.organizationId, normalized.sortedMembers, 'TARGET_INVALID');
    const rows = (await tx`
      insert into rooms (organization_id, kind, title, created_by, member_history_policy)
      values (${principal.organizationId}, 'meeting', ${normalized.title}, ${principal.userId}, 'full')
      returning id
    `) as unknown as { id: string }[];
    const roomId = rows[0]?.id;
    if (!roomId) throw new Error('meeting room insert failed');
    for (const userId of normalized.sortedMembers) {
      await this.#insertMembership(tx, roomId, userId, 1, userId === principal.userId ? 'owner' : 'member', 0);
    }
    await appendEvent(tx, {
      streamKey: roomStreamKey(roomId), type: 'room.created', actorUserId: principal.userId,
      entityType: 'room', entityId: roomId,
      payload: { roomId, kind: 'meeting', title: normalized.title,
        memberUserIds: normalized.sortedMembers, membershipGeneration: '1' },
    });
    return roomId;
  }

  async listRooms(
    principal: NetworkPrincipal,
    input: ListRoomsInput = {},
  ): Promise<readonly RoomSummary[]> {
    const limit = normalizePageLimit(
      input.limit,
      ROOM_LIST_DEFAULT,
      NETWORK_LIMITS.roomListMax,
    );
    const representative = principal.representative ?? null;
    const viewerUserId = representative?.requestingUserId ?? principal.userId;
    const projectId = representative?.projectId ?? null;
    const directRoomId = representative?.directRoomId ?? null;
    await assertRepresentativeProjectMembership(this.#db, principal);
    const rows = (await this.#db`
      select
        r.*,
        rp.last_read_seq,
        coalesce(rm.readable_from_seq, m.readable_from_seq) as readable_from_seq,
        (
          select count(*) from room_memberships mm
          where mm.room_id = r.id and mm.left_at is null
        ) as member_count,
        peer.user_id as peer_user_id,
        peer.display_name as peer_display_name,
        peer.kind as peer_kind,
        last_msg.last_message_preview,
        last_msg.last_message_sender_name
      from rooms r
      join room_memberships m
        on m.room_id = r.id and m.user_id = ${principal.userId} and m.left_at is null
      left join room_memberships rm
        on rm.room_id = r.id and rm.user_id = ${viewerUserId} and rm.left_at is null
      left join read_positions rp
        on rp.room_id = r.id and rp.user_id = ${viewerUserId}
      left join lateral (
        select u.id as user_id, u.display_name, u.kind
        from room_memberships pm
        join users u on u.id = pm.user_id
        where pm.room_id = r.id
          and pm.left_at is null
          and pm.user_id <> ${viewerUserId}
        limit 1
      ) peer on r.kind = 'direct'
      left join lateral (
        select
          left(msg.body, ${NETWORK_LIMITS.roomPreviewMax}) as last_message_preview,
          sender.display_name as last_message_sender_name
        from messages msg
        join users sender on sender.id = msg.sender_user_id
        where msg.room_id = r.id
          and msg.room_seq >= greatest(
            m.readable_from_seq,
            coalesce(rm.readable_from_seq, m.readable_from_seq)
          )
          and msg.tombstone = false
        order by msg.room_seq desc
        limit 1
      ) last_msg on true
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
      order by r.last_message_at desc nulls last, r.created_at desc, r.id
      limit ${limit}
    `) as unknown as RoomListRow[];
    return rows.map(roomSummaryFromRow);
  }

  /**
   * Keyset pagination for agent-facing room lists. Ordering includes the
   * room id so rooms that share a timestamp cannot repeat or vanish between
   * pages. The cursor is decoded and validated by the MCP layer.
   */
  async listRoomsPage(
    principal: NetworkPrincipal,
    input: ListRoomsPageInput = {},
  ): Promise<RoomPage> {
    const limit = normalizePageLimit(
      input.limit,
      ROOM_LIST_DEFAULT,
      NETWORK_LIMITS.roomListMax,
    );
    let cursorMicros = '0';
    let cursorId = ZERO_UUID;
    if (input.cursor !== undefined && input.cursor !== null) {
      if (!/^\d{1,19}$/.test(input.cursor.sortMicros)) {
        throw new AppError('INVALID_ARGUMENT', 'cursor.sortMicros is invalid');
      }
      cursorMicros = input.cursor.sortMicros;
      cursorId = parseUuid(input.cursor.id, 'cursor.id');
    }

    const representative = principal.representative ?? null;
    const viewerUserId = representative?.requestingUserId ?? principal.userId;
    const projectId = representative?.projectId ?? null;
    const directRoomId = representative?.directRoomId ?? null;

    await assertRepresentativeProjectMembership(this.#db, principal);
    const rows = (await this.#db`
      with visible as (
        select
          r.*,
          rp.last_read_seq,
          coalesce(rm.readable_from_seq, m.readable_from_seq) as readable_from_seq,
          (
            select count(*) from room_memberships mm
            where mm.room_id = r.id and mm.left_at is null
          ) as member_count,
          peer.user_id as peer_user_id,
          peer.display_name as peer_display_name,
          peer.kind as peer_kind,
          last_msg.last_message_preview,
          last_msg.last_message_sender_name,
          floor(
            extract(epoch from coalesce(r.last_message_at, r.created_at)) * 1000000
          )::bigint as sort_micros
        from rooms r
        join room_memberships m
          on m.room_id = r.id and m.user_id = ${principal.userId} and m.left_at is null
        left join room_memberships rm
          on rm.room_id = r.id and rm.user_id = ${viewerUserId} and rm.left_at is null
        left join read_positions rp
          on rp.room_id = r.id and rp.user_id = ${viewerUserId}
        left join lateral (
          select u.id as user_id, u.display_name, u.kind
          from room_memberships pm
          join users u on u.id = pm.user_id
          where pm.room_id = r.id
            and pm.left_at is null
            and pm.user_id <> ${viewerUserId}
          limit 1
        ) peer on r.kind = 'direct'
        left join lateral (
          select
            left(msg.body, ${NETWORK_LIMITS.roomPreviewMax}) as last_message_preview,
            sender.display_name as last_message_sender_name
          from messages msg
          join users sender on sender.id = msg.sender_user_id
          where msg.room_id = r.id
            and msg.room_seq >= greatest(
              m.readable_from_seq,
              coalesce(rm.readable_from_seq, m.readable_from_seq)
            )
            and msg.tombstone = false
          order by msg.room_seq desc
          limit 1
        ) last_msg on true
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
      )
      select * from visible
      where ${cursorMicros}::bigint = 0
        or (sort_micros, id) < (${cursorMicros}::bigint, ${cursorId}::uuid)
      order by sort_micros desc, id desc
      limit ${limit + 1}
    `) as unknown as RoomPageRow[];

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      rooms: page.map(roomSummaryFromRow),
      nextCursor: hasMore && last !== undefined
        ? { sortMicros: String(last.sort_micros), id: last.id }
        : null,
      hasMore,
    };
  }

  async getRoom(principal: NetworkPrincipal, roomIdInput: string): Promise<RoomDetail> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      return this.#detail(tx, principal, access);
    });
  }

  async addMember(
    principal: NetworkPrincipal,
    roomIdInput: string,
    userIdInput: string,
  ): Promise<RoomMemberView> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const userId = parseUuid(userIdInput, 'userId');

    const member = await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      requireRoomRole(access.membership, ['owner', 'admin']);
      if (access.room.kind !== 'group') {
        throw new AppError('INVALID_ARGUMENT', 'Direct rooms have a fixed member pair');
      }
      if (userId === principal.userId) {
        throw new AppError('INVALID_ARGUMENT', 'The user is already a room member');
      }
      await ensureActiveOrganizationUsers(
        tx,
        principal.organizationId,
        [userId],
        'TARGET_INVALID',
      );
      await assertNotBlocked(
        tx,
        principal.userId,
        userId,
        'This user cannot be added to the room',
      );
      await assertRoomProjectMember(tx, roomId, userId);

      const added = await this.addMemberInTransaction(tx, {
        roomId,
        userId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        role: 'member',
        via: 'direct_add',
        invitedByUserId: principal.userId,
      });
      await recordProjectRoomEvent(tx, {
        roomId,
        type: 'project.room.member_added',
        action: 'project.room.member_added',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        ref: { userId, via: 'direct_add' },
      });
      return added;
    });
    await this.notifyWorkspaceChanged(roomId);
    return member;
  }

  /**
   * Adds an active membership inside a caller-owned transaction. Callers must
   * already hold the room lock and enforce their own authorization. Invitation
   * and join-request approval use this so membership and history boundaries
   * are written exactly once.
   */
  /**
   * 会议中 @ 到主群成员时，在发送事务内自动入会。只允许主群 active 成员，
   * 调用方持有会议房间锁；已入会成员跳过，重复发送保持幂等。
   */
  async ensureMeetingMembersInTransaction(
    tx: DbExecutor,
    input: { readonly roomId: string; readonly userIds: readonly string[]; readonly actorUserId: string },
  ): Promise<readonly string[]> {
    const rows = (await tx`
      select id, parent_room_id, status from meetings where room_id = ${input.roomId} limit 1
    `) as unknown as { id: string; parent_room_id: string; status: 'active' | 'archived' }[];
    const meeting = rows[0];
    if (meeting === undefined) return [];
    if (meeting.status !== 'active') {
      throw new AppError('MEETING_ARCHIVED', '会议已结束，不能继续发送或修改内容。');
    }
    const active = new Set(
      ((await tx`
        select user_id from room_memberships where room_id = ${input.roomId} and left_at is null
      `) as unknown as { user_id: string }[]).map((row) => row.user_id),
    );
    const added: string[] = [];
    for (const userId of input.userIds) {
      if (userId === input.actorUserId || active.has(userId)) continue;
      const parentMember = (await tx`
        select 1 from room_memberships
        where room_id = ${meeting.parent_room_id} and user_id = ${userId} and left_at is null
        limit 1
      `) as unknown as unknown[];
      if (parentMember.length === 0) {
        throw new AppError('TARGET_INVALID', '只能 @ 主群成员，目标用户不在主群');
      }
      await this.addMemberInTransaction(tx, {
        roomId: input.roomId,
        userId,
        actorUserId: input.actorUserId,
        role: 'member',
        via: 'meeting_mention',
        invitedByUserId: input.actorUserId,
      });
      active.add(userId);
      added.push(userId);
    }
    return added;
  }

  async addMemberInTransaction(
    tx: DbExecutor,
    input: {
      readonly roomId: string;
      readonly userId: string;
      readonly actorUserId: string;
      readonly onBehalfOfUserId?: string | null;
      readonly role: 'owner' | 'admin' | 'member';
      readonly via: string;
      readonly invitedByUserId?: string | null;
    },
  ): Promise<RoomMemberView> {
    const existing = (await tx`
      select id from room_memberships
      where room_id = ${input.roomId} and user_id = ${input.userId} and left_at is null
      limit 1
    `) as unknown as { id: string }[];
    if (existing.length > 0) {
      throw new AppError('CONFLICT', 'The user is already an active room member');
    }

    const generations = (await tx`
      update rooms
      set membership_generation = membership_generation + 1, updated_at = now()
      where id = ${input.roomId}
      returning membership_generation, head_seq
    `) as unknown as {
      membership_generation: string | number | bigint;
      head_seq: string | number | bigint;
    }[];
    const generation = BigInt(generations[0]?.membership_generation ?? 0);
    const joinedSeq = BigInt(generations[0]?.head_seq ?? 0);
    await this.#insertMembership(
      tx,
      input.roomId,
      input.userId,
      generation,
      input.role,
      joinedSeq,
      input.invitedByUserId ?? null,
    );

    await appendEvent(tx, {
      streamKey: roomStreamKey(input.roomId),
      type: 'room.membership.added',
      actorUserId: input.actorUserId,
      onBehalfOfUserId: input.onBehalfOfUserId ?? null,
      entityType: 'room',
      entityId: input.roomId,
      payload: {
        roomId: input.roomId,
        userId: input.userId,
        membershipGeneration: generation.toString(),
        via: input.via,
      },
    });

    const members = await loadRoomMembers(tx, input.roomId);
    const member = members.find((row) => row.user_id === input.userId);
    if (!member) throw new Error('membership insert failed');
    return memberView(member);
  }

  async removeMember(
    principal: NetworkPrincipal,
    roomIdInput: string,
    userIdInput: string,
  ): Promise<void> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const userId = parseUuid(userIdInput, 'userId');

    await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      if (access.room.kind === 'meeting') {
        await loadMeetingWriteState(tx, roomId);
        throw new AppError('INVALID_ARGUMENT', '请通过会议参与者接口管理成员');
      }
      const rows = (await tx`
        select * from room_memberships
        where room_id = ${roomId} and user_id = ${userId} and left_at is null
        for update
      `) as unknown as MembershipRow[];
      const target = rows[0];
      if (!target) {
        // A retried removal after a committed leave/removal is the same intent.
        const prior = (await tx`
          select left_at, left_reason from room_memberships
          where room_id = ${roomId} and user_id = ${userId} and left_at is not null
          order by left_at desc
          limit 1
        `) as unknown as { left_at: Date | null; left_reason: string | null }[];
        if (prior[0]) return;
        throw new AppError('NOT_FOUND', 'Room member not found');
      }
      const isSelf = userId === principal.userId;
      if (access.room.kind === 'direct' && !isSelf) {
        throw new AppError('FORBIDDEN', 'Only the member can leave a direct room');
      }
      if (target.role === 'owner') {
        throw new AppError('FORBIDDEN', 'Ownership transfer is required before removal');
      }
      if (!isSelf) requireRoomRole(access.membership, ['owner', 'admin']);

      await this.revokeMembershipInTransaction(tx, {
        roomId,
        userId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        reason: isSelf ? 'left' : 'removed',
      });
      await recordProjectRoomEvent(tx, {
        roomId,
        type: 'project.room.member_removed',
        action: 'project.room.member_removed',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        ref: { userId, reason: isSelf ? 'left' : 'removed' },
      });
    });
    await this.notifyWorkspaceChanged(roomId);
  }

  /**
   * Revokes one active room membership without permission checks. Project uses
   * it to retract project-room access when a project member is removed, so the
   * delivery and event rules stay in one place.
   */
  async revokeMembershipInTransaction(
    tx: DbExecutor,
    input: {
      readonly roomId: string;
      readonly userId: string;
      readonly actorUserId: string;
      readonly onBehalfOfUserId?: string | null;
      readonly reason: string;
      readonly deliveryReason?: string;
    },
  ): Promise<{ generation: string; cancelledDeliveryIds: readonly string[] }> {
    const deliveryReason = input.deliveryReason ?? 'room_membership_removed';
    const rows = (await tx`
      select * from room_memberships
      where room_id = ${input.roomId} and user_id = ${input.userId} and left_at is null
      for update
    `) as unknown as MembershipRow[];
    const target = rows[0];
    if (!target) throw new AppError('NOT_FOUND', 'Room member not found');

    await tx`
      update room_memberships
      set left_at = now(), left_reason = ${input.reason}
      where id = ${target.id}
    `;
    // A rejoin starts a new readable window; the old read watermark must not
    // leak into it. Keeping it would make pre-join history count as unread.
    await tx`
      delete from read_positions
      where room_id = ${input.roomId} and user_id = ${input.userId}
    `;
    const generations = (await tx`
      update rooms
      set membership_generation = membership_generation + 1, updated_at = now()
      where id = ${input.roomId}
      returning membership_generation
    `) as unknown as { membership_generation: string | number | bigint }[];
    const generation = BigInt(generations[0]?.membership_generation ?? 0);

    const open = (await tx`
      select id, status, source_message_id, attempt
      from deliveries
      where room_id = ${input.roomId}
        and recipient_user_id = ${input.userId}
        and status in ('pending', 'claimed')
      for update
    `) as unknown as {
      id: string;
      status: 'pending' | 'claimed';
      source_message_id: string | null;
      attempt: number;
    }[];

    for (const delivery of open) {
      await tx`
        update deliveries
        set status = 'cancelled',
            cancelled_at = clock_timestamp(),
            updated_at = clock_timestamp(),
            last_error = ${deliveryReason}
        where id = ${delivery.id}
      `;
      if (delivery.status === 'pending') {
        await adjustInboxPendingCount(tx, input.userId, -1);
      } else if (delivery.attempt > 0) {
        await tx`
          update delivery_attempts
          set outcome = 'cancelled',
              finished_at = clock_timestamp(),
              report = ${deliveryReason}
          where delivery_id = ${delivery.id}
            and attempt = ${delivery.attempt}
            and outcome is null
        `;
      }
    }

    await appendEvent(tx, {
      streamKey: roomStreamKey(input.roomId),
      type: 'room.membership.removed',
      actorUserId: input.actorUserId,
      onBehalfOfUserId: input.onBehalfOfUserId ?? null,
      entityType: 'room',
      entityId: input.roomId,
      payload: {
        roomId: input.roomId,
        userId: input.userId,
        membershipGeneration: generation.toString(),
        cancelledDeliveryIds: open.map((delivery) => delivery.id),
      },
    });

    for (const delivery of open) {
      await appendDeliveryStateEvent(tx, {
        actorUserId: input.actorUserId,
        onBehalfOfUserId: input.onBehalfOfUserId ?? null,
        deliveryId: delivery.id,
        recipientUserId: input.userId,
        roomId: input.roomId,
        messageId: delivery.source_message_id,
        eventType: 'cancelled',
        status: 'cancelled',
        previousStatus: delivery.status,
        attempt: delivery.status === 'claimed' ? delivery.attempt : null,
        reason: deliveryReason,
      });
    }

    return {
      generation: generation.toString(),
      cancelledDeliveryIds: open.map((delivery) => delivery.id),
    };
  }

  async #insertMembership(
    tx: DbExecutor,
    roomId: string,
    userId: string,
    generation: bigint | number,
    role: 'owner' | 'admin' | 'member',
    joinedSeq: bigint | number,
    invitedBy: string | null = null,
  ): Promise<void> {
    // Callers hold the room lock, so the event head cannot advance between the
    // boundary read and the membership.insert. A new member starts at the next
    // room event and never catches up on pre-join history, unless the group's
    // history policy is full (V1 default for groups).
    const eventHead = await currentStreamHead(tx, roomStreamKey(roomId));
    const policies = (await tx`
      select kind, member_history_policy from rooms where id = ${roomId} limit 1
    `) as unknown as { kind: 'direct' | 'group' | 'meeting'; member_history_policy: 'from_join' | 'full' }[];
    const policy = policies[0];
    // V1 parity: the founder (joined_seq 0) keeps the whole room readable;
    // later joins start at the next sequence after their join point.
    const readableFrom =
      policy === undefined || policy.kind === 'direct' || policy.member_history_policy === 'full'
        ? 0n
        : BigInt(joinedSeq) === 0n
          ? 0n
          : BigInt(joinedSeq) + 1n;
    // Defensive: older leaves may predate the cleanup in revokeMembership.
    await tx`
      delete from read_positions where room_id = ${roomId} and user_id = ${userId}
    `;
    await tx`
      insert into room_memberships (
        room_id, user_id, generation, role, readable_from_seq,
        readable_from_event_seq, joined_seq, invited_by
      ) values (
        ${roomId}, ${userId}, ${generation.toString()}, ${role},
        ${String(readableFrom)}, ${(eventHead + 1n).toString()},
        ${String(joinedSeq)}, ${invitedBy}
      )
    `;
  }

  async #detail(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    access: RoomAccess,
  ): Promise<RoomDetail> {
    const members = await loadRoomMembers(tx, access.room.id);
    const reads = (await tx`
      select last_read_seq from read_positions
      where user_id = ${principal.userId} and room_id = ${access.room.id}
      limit 1
    `) as unknown as { last_read_seq: string | number | bigint }[];
    const peer =
      access.room.kind === 'direct'
        ? members.find((member) => member.user_id !== principal.userId) ?? null
        : null;
    const lastMessage = (await tx`
      select
        left(msg.body, ${NETWORK_LIMITS.roomPreviewMax}) as preview,
        sender.display_name as sender_name
      from messages msg
      join users sender on sender.id = msg.sender_user_id
      where msg.room_id = ${access.room.id}
        and msg.room_seq >= ${String(access.membership.readable_from_seq)}
        and msg.tombstone = false
      order by msg.room_seq desc
      limit 1
    `) as unknown as { preview: string; sender_name: string }[];
    const projectRows = (await tx`
      select project_id from project_rooms where room_id = ${access.room.id} limit 1
    `) as unknown as { project_id: string }[];

    const readableFrom = BigInt(access.membership.readable_from_seq);
    const lastRead = BigInt(reads[0]?.last_read_seq ?? 0);
    // Only history before the boundary is treated as read. The first readable
    // message stays unread until the member actually marks it.
    const readableFloor = readableFrom > 0n ? readableFrom - 1n : 0n;
    const effectiveRead = lastRead > readableFloor ? lastRead : readableFloor;
    const unreadFromSeq =
      BigInt(access.room.head_seq) > effectiveRead
        ? (effectiveRead + 1n).toString()
        : null;

    const summaryRow: RoomListRow = {
      ...access.room,
      last_read_seq: reads[0]?.last_read_seq ?? 0,
      readable_from_seq: readableFrom,
      member_count: String(members.length),
      peer_user_id: peer?.user_id ?? null,
      peer_display_name: peer?.display_name ?? null,
      peer_kind: peer?.kind ?? null,
      last_message_preview: lastMessage[0]?.preview ?? null,
      last_message_sender_name: lastMessage[0]?.sender_name ?? null,
    };
    return {
      ...roomSummaryFromRow(summaryRow),
      members: members.map((member: MemberRow) => memberView(member)),
      readableFromSeq: seqString(access.membership.readable_from_seq),
      unreadFromSeq,
      projectId: projectRows[0]?.project_id ?? null,
      meeting: access.room.kind === 'meeting' ? await roomMeetingRef(tx, access.room.id) : null,
      policies: roomPoliciesFromRow(access.room),
      policyRevision: seqString(access.room.policy_revision),
      myRoleRevision: seqString(access.membership.role_revision),
      announcement: roomAnnouncementFromRow(access.room),
      capabilities: roomCapabilitiesFromRow(access.room, access.membership.role),
    };
  }
}

interface NormalizedGroupInput {
  readonly title: string | null;
  readonly sortedMembers: readonly string[];
}

function normalizeGroupInput(
  principalUserId: string,
  input: CreateGroupRoomInput,
  options: { readonly allowSolo?: boolean } = {},
): NormalizedGroupInput {
  if (!Array.isArray(input.memberUserIds)) {
    throw new AppError('INVALID_ARGUMENT', 'memberUserIds must be an array');
  }
  const memberIds = new Set<string>();
  for (const value of input.memberUserIds) {
    memberIds.add(parseUuid(value, 'memberUserIds'));
  }
  memberIds.delete(principalUserId);
  if (memberIds.size === 0 && options.allowSolo !== true) {
    throw new AppError('INVALID_ARGUMENT', 'A group needs at least one other member');
  }
  if (memberIds.size + 1 > NETWORK_LIMITS.groupMembersMax) {
    throw new AppError(
      'LIMIT',
      `A group can have at most ${NETWORK_LIMITS.groupMembersMax} members`,
    );
  }

  const rawTitle = optionalString(input.title, 'title', NETWORK_LIMITS.titleMax);
  const title = rawTitle === null || rawTitle.trim() === '' ? null : rawTitle.trim();
  const members = [principalUserId, ...memberIds];
  return { title, sortedMembers: members.sort() };
}
