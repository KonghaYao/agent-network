import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  NetworkPrincipal,
  RequestRoomJoinInput,
  RoomJoinRequestResult,
  RoomJoinRequestStatus,
  RoomJoinRequestView,
  RoomMemberView,
} from './contracts.ts';
import {
  ensureActiveOrganizationUsers,
  loadRoomAccess,
  loadRoomMembers,
  requireRepresentativeWriter,
  requireRoomRole,
} from './access.ts';
import { appendEvent, inboxStreamKey, roomStreamKey } from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { RoomService } from './room-service.ts';
import { memberView } from './views.ts';
import {
  assertNotBlocked,
  assertRoomProjectMember,
  recordProjectRoomEvent,
} from './social.ts';
import { optionalString, parseUuid, roomNotFound } from './sql.ts';
import {
  activeMemberRow,
  joinRequestView,
  type JoinRequestRow,
} from './room-governance-support.ts';

/**
 * Join requests never grant membership by themselves. Approval runs the same
 * project/block/limit checks as an invitation, then writes membership and the
 * request outcome in one transaction.
 */
export class RoomJoinRequestService {
  readonly #db: Db;
  readonly #rooms: RoomService;

  constructor(db: Db, rooms: RoomService) {
    this.#db = db;
    this.#rooms = rooms;
  }

  async request(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: RequestRoomJoinInput = {},
  ): Promise<RoomJoinRequestResult> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot request to join');
    }
    const roomId = parseUuid(roomIdInput, 'roomId');
    const message = normalizeJoinMessage(input.message);

    return this.#db.begin(async (tx) => {
      const rooms = (await tx`
        select id, kind, status from rooms
        where id = ${roomId}
          and organization_id = ${principal.organizationId}
        limit 1
      `) as unknown as { id: string; kind: string; status: string }[];
      const room = rooms[0];
      if (!room || room.status !== 'active' || room.kind !== 'group') throw roomNotFound();

      await ensureActiveOrganizationUsers(
        tx,
        principal.organizationId,
        [principal.userId],
        'FORBIDDEN',
      );
      const active = await activeMemberRow(tx, roomId, principal.userId);
      if (active) throw new AppError('CONFLICT', 'The user is already a room member');
      await assertRoomProjectMember(tx, roomId, principal.userId);

      const blocked = (await tx`
        select 1
        from room_memberships rm
        join contact_blocks b
          on (b.blocker_user_id = rm.user_id and b.blocked_user_id = ${principal.userId})
          or (b.blocker_user_id = ${principal.userId} and b.blocked_user_id = rm.user_id)
        where rm.room_id = ${roomId}
          and rm.left_at is null
          and rm.role in ('owner', 'admin')
        limit 1
      `) as unknown as { '?column?': number }[];
      if (blocked.length > 0) {
        throw new AppError('FORBIDDEN', 'This room cannot be joined');
      }

      const pending = (await tx`
        select id from room_join_requests
        where room_id = ${roomId} and user_id = ${principal.userId} and status = 'pending'
        limit 1
      `) as unknown as { id: string }[];
      if (pending[0]) {
        return {
          request: await joinRequestViewFor(tx, pending[0].id),
          replayed: true,
        };
      }
      const inserted = (await tx`
        insert into room_join_requests (room_id, user_id, message)
        values (${roomId}, ${principal.userId}, ${message})
        on conflict (room_id, user_id) where status = 'pending'
        do nothing
        returning id
      `) as unknown as { id: string }[];
      const requestId = inserted[0]?.id;
      if (requestId === undefined) {
        const replay = (await tx`
          select id from room_join_requests
          where room_id = ${roomId} and user_id = ${principal.userId} and status = 'pending'
          limit 1
        `) as unknown as { id: string }[];
        if (!replay[0]) throw new AppError('CONFLICT', 'Join request could not be created');
        return {
          request: await joinRequestViewFor(tx, replay[0].id),
          replayed: true,
        };
      }

      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.join_request.created',
        actorUserId: principal.userId,
        entityType: 'room_join_request',
        entityId: requestId,
        payload: { roomId, requestId, userId: principal.userId },
      });
      await this.#notifyApprovers(tx, roomId, principal.userId, {
        type: 'room.join_request.created',
        requestId,
      });
      return { request: await joinRequestViewFor(tx, requestId), replayed: false };
    });
  }

  async list(
    principal: NetworkPrincipal,
    roomIdInput: string,
    status: RoomJoinRequestStatus = 'pending',
  ): Promise<readonly RoomJoinRequestView[]> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      requireRoomRole(access.membership, ['owner', 'admin']);
      const rows = (await tx`
        select
          j.id, j.room_id, j.user_id, u.display_name, j.message, j.status,
          j.created_at, j.responded_at, j.responded_by
        from room_join_requests j
        join users u on u.id = j.user_id
        where j.room_id = ${roomId} and j.status = ${status}
        order by j.created_at desc, j.id desc
        limit ${NETWORK_LIMITS.joinRequestPageMax}
      `) as unknown as JoinRequestRow[];
      return rows.map(joinRequestView);
    });
  }

  async approve(
    principal: NetworkPrincipal,
    roomIdInput: string,
    requestIdInput: string,
  ): Promise<RoomMemberView> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const requestId = parseUuid(requestIdInput, 'requestId');
    const member = await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      requireRoomRole(access.membership, ['owner', 'admin']);
      const request = await lockJoinRequest(tx, roomId, requestId);

      const active = await activeMemberRow(tx, roomId, request.user_id);
      if (request.status === 'approved') {
        if (!active) throw new AppError('CONFLICT', 'Approved membership is gone');
        return memberView(active);
      }
      if (request.status !== 'pending') {
        throw new AppError('CONFLICT', 'Join request is no longer pending');
      }
      if (active) {
        await resolveJoinRequest(tx, requestId, 'approved', principal.userId);
        return memberView(active);
      }

      await ensureActiveOrganizationUsers(
        tx,
        principal.organizationId,
        [request.user_id],
        'TARGET_INVALID',
      );
      await assertNotBlocked(
        tx,
        principal.userId,
        request.user_id,
        'This join request cannot be approved',
      );
      await assertRoomProjectMember(tx, roomId, request.user_id);
      const members = await loadRoomMembers(tx, roomId);
      if (members.length >= NETWORK_LIMITS.groupMembersMax) {
        throw new AppError('LIMIT', 'The room is full');
      }

      const member = await this.#rooms.addMemberInTransaction(tx, {
        roomId,
        userId: request.user_id,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        role: 'member',
        via: 'join_request',
      });
      await resolveJoinRequest(tx, requestId, 'approved', principal.userId);
      await appendEvent(tx, {
        streamKey: inboxStreamKey(request.user_id),
        type: 'room.join_request.approved',
        actorUserId: principal.userId,
        entityType: 'room_join_request',
        entityId: requestId,
        payload: { roomId, requestId },
      });
      await recordProjectRoomEvent(tx, {
        roomId,
        type: 'project.room.member_added',
        action: 'project.room.member_added',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        ref: { userId: request.user_id, via: 'join_request' },
      });
      return member;
    });
    await this.#rooms.notifyWorkspaceChanged(roomId);
    return member;
  }

  async reject(
    principal: NetworkPrincipal,
    roomIdInput: string,
    requestIdInput: string,
  ): Promise<RoomJoinRequestView> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const requestId = parseUuid(requestIdInput, 'requestId');
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      requireRoomRole(access.membership, ['owner', 'admin']);
      const request = await lockJoinRequest(tx, roomId, requestId);
      if (request.status === 'rejected') {
        return joinRequestViewFor(tx, requestId);
      }
      if (request.status !== 'pending') {
        throw new AppError('CONFLICT', 'Join request is no longer pending');
      }
      await resolveJoinRequest(tx, requestId, 'rejected', principal.userId);
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.join_request.rejected',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'room_join_request',
        entityId: requestId,
        payload: { roomId, requestId, userId: request.user_id },
      });
      await appendEvent(tx, {
        streamKey: inboxStreamKey(request.user_id),
        type: 'room.join_request.rejected',
        actorUserId: principal.userId,
        entityType: 'room_join_request',
        entityId: requestId,
        payload: { roomId, requestId },
      });
      return joinRequestViewFor(tx, requestId);
    });
  }

  async cancel(
    principal: NetworkPrincipal,
    roomIdInput: string,
    requestIdInput: string,
  ): Promise<RoomJoinRequestView> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot cancel join requests');
    }
    const roomId = parseUuid(roomIdInput, 'roomId');
    const requestId = parseUuid(requestIdInput, 'requestId');
    return this.#db.begin(async (tx) => {
      const request = await lockJoinRequest(tx, roomId, requestId);
      if (request.user_id !== principal.userId) {
        throw new AppError('NOT_FOUND', 'Join request not found');
      }
      if (request.status === 'cancelled') {
        return joinRequestViewFor(tx, requestId);
      }
      if (request.status !== 'pending') {
        throw new AppError('CONFLICT', 'Join request is no longer pending');
      }
      await resolveJoinRequest(tx, requestId, 'cancelled', principal.userId);
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.join_request.cancelled',
        actorUserId: principal.userId,
        entityType: 'room_join_request',
        entityId: requestId,
        payload: { roomId, requestId, userId: principal.userId },
      });
      return joinRequestViewFor(tx, requestId);
    });
  }

  async #notifyApprovers(
    tx: DbExecutor,
    roomId: string,
    requesterUserId: string,
    event: { readonly type: string; readonly requestId: string },
  ): Promise<void> {
    const approvers = (await tx`
      select user_id from room_memberships
      where room_id = ${roomId} and left_at is null and role in ('owner', 'admin')
      order by user_id
    `) as unknown as { user_id: string }[];
    for (const approver of approvers) {
      await appendEvent(tx, {
        streamKey: inboxStreamKey(approver.user_id),
        type: event.type,
        actorUserId: requesterUserId,
        entityType: 'room_join_request',
        entityId: event.requestId,
        payload: { roomId, requestId: event.requestId, userId: requesterUserId },
      });
    }
  }
}

async function lockJoinRequest(
  tx: DbExecutor,
  roomId: string,
  requestId: string,
): Promise<{ id: string; user_id: string; status: RoomJoinRequestStatus }> {
  const rows = (await tx`
    select id, user_id, status from room_join_requests
    where id = ${requestId} and room_id = ${roomId}
    for update
  `) as unknown as { id: string; user_id: string; status: RoomJoinRequestStatus }[];
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'Join request not found');
  return row;
}

async function resolveJoinRequest(
  tx: DbExecutor,
  requestId: string,
  status: 'approved' | 'rejected' | 'cancelled',
  respondedBy: string,
): Promise<void> {
  await tx`
    update room_join_requests
    set status = ${status}, responded_at = now(), responded_by = ${respondedBy}
    where id = ${requestId} and status = 'pending'
  `;
}

async function joinRequestViewFor(
  tx: DbExecutor,
  requestId: string,
): Promise<RoomJoinRequestView> {
  const rows = (await tx`
    select
      j.id, j.room_id, j.user_id, u.display_name, j.message, j.status,
      j.created_at, j.responded_at, j.responded_by
    from room_join_requests j
    join users u on u.id = j.user_id
    where j.id = ${requestId}
    limit 1
  `) as unknown as JoinRequestRow[];
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'Join request not found');
  return joinRequestView(row);
}

function normalizeJoinMessage(value: string | null | undefined): string | null {
  const message = optionalString(
    value,
    'message',
    NETWORK_LIMITS.joinRequestMessageMax,
  );
  if (message === null || message.trim() === '') return null;
  return message.trim();
}
