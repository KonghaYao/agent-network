import { AppError } from '@webots/contracts';
import type { Db } from '@webots/db';
import type {
  DissolveRoomResult,
  LeaveRoomResult,
  NetworkPrincipal,
  RoomMemberView,
  TransferRoomOwnershipResult,
} from './contracts.ts';
import {
  loadRoomAccess,
  loadRoomMembers,
  requireRoomRole,
} from './access.ts';
import { appendEvent, inboxStreamKey, roomStreamKey } from './events.ts';
import { RoomService } from './room-service.ts';
import { memberView, type MembershipRow } from './views.ts';
import { recordProjectRoomEvent } from './social.ts';
import { parseUuid, roomNotFound } from './sql.ts';
import {
  bumpRoomGeneration,
  lockActiveMembership,
  requireActiveMemberRow,
} from './room-governance-support.ts';

/**
 * Ownership actions are personal: a representative cannot transfer, leave or
 * dissolve on someone else's behalf. Every path keeps at least one owner or
 * fails before mutating membership.
 */
export class RoomGovernanceService {
  readonly #db: Db;
  readonly #rooms: RoomService;

  constructor(db: Db, rooms: RoomService) {
    this.#db = db;
    this.#rooms = rooms;
  }

  async setMemberRole(
    principal: NetworkPrincipal,
    roomIdInput: string,
    userIdInput: string,
    roleInput: 'admin' | 'member',
  ): Promise<RoomMemberView> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot change room roles');
    }
    if (roleInput !== 'admin' && roleInput !== 'member') {
      throw new AppError('INVALID_ARGUMENT', 'role must be admin or member');
    }
    const roomId = parseUuid(roomIdInput, 'roomId');
    const userId = parseUuid(userIdInput, 'userId');

    const member = await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRoomRole(access.membership, ['owner']);
      if (userId === principal.userId) {
        throw new AppError('INVALID_ARGUMENT', 'Ownership transfer changes the owner role');
      }
      const target = await lockActiveMembership(tx, roomId, userId);
      if (target.role === 'owner') {
        throw new AppError('CONFLICT', 'Transfer ownership instead of changing the owner role');
      }
      if (target.role === roleInput) {
        return memberView(await requireActiveMemberRow(tx, roomId, userId));
      }
      await tx`
        update room_memberships set role = ${roleInput} where id = ${target.id}
      `;
      await bumpRoomGeneration(tx, roomId);
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.membership.role_changed',
        actorUserId: principal.userId,
        entityType: 'room_member',
        entityId: userId,
        payload: { roomId, userId, role: roleInput },
      });
      await appendEvent(tx, {
        streamKey: inboxStreamKey(userId),
        type: 'room.membership.role_changed',
        actorUserId: principal.userId,
        entityType: 'room_member',
        entityId: userId,
        payload: { roomId, role: roleInput },
      });
      return memberView(await requireActiveMemberRow(tx, roomId, userId));
    });
    await this.#rooms.notifyWorkspaceChanged(roomId);
    return member;
  }

  async transferOwnership(
    principal: NetworkPrincipal,
    roomIdInput: string,
    targetUserIdInput: string,
  ): Promise<TransferRoomOwnershipResult> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot transfer ownership');
    }
    const roomId = parseUuid(roomIdInput, 'roomId');
    const targetUserId = parseUuid(targetUserIdInput, 'targetUserId');

    const replayed = await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      if (access.room.kind !== 'group') {
        throw new AppError('INVALID_ARGUMENT', 'Direct rooms cannot be transferred');
      }
      requireRoomRole(access.membership, ['owner']);
      if (targetUserId === principal.userId) return true;

      const target = await lockActiveMembership(tx, roomId, targetUserId);
      if (target.role === 'owner') return true;

      // Demote first: the single-owner partial index is immediate.
      await tx`
        update room_memberships set role = 'admin' where id = ${access.membership.id}
      `;
      await tx`
        update room_memberships set role = 'owner' where id = ${target.id}
      `;
      await bumpRoomGeneration(tx, roomId);
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.owner.transferred',
        actorUserId: principal.userId,
        entityType: 'room_member',
        entityId: targetUserId,
        payload: {
          roomId,
          fromUserId: principal.userId,
          toUserId: targetUserId,
          reason: 'transfer',
        },
      });
      await appendEvent(tx, {
        streamKey: inboxStreamKey(targetUserId),
        type: 'room.owner.transferred',
        actorUserId: principal.userId,
        entityType: 'room_member',
        entityId: targetUserId,
        payload: { roomId, fromUserId: principal.userId, toUserId: targetUserId },
      });
      await recordProjectRoomEvent(tx, {
        roomId,
        type: 'project.room.owner_transferred',
        action: 'project.room.owner_transferred',
        actorUserId: principal.userId,
        ref: { fromUserId: principal.userId, toUserId: targetUserId },
      });
      return false;
    });

    await this.#rooms.notifyWorkspaceChanged(roomId);
    const room = await this.#rooms.getRoom(principal, roomId);
    return {
      room,
      previousOwnerUserId: principal.userId,
      newOwnerUserId: targetUserId,
      replayed,
    };
  }

  async leave(
    principal: NetworkPrincipal,
    roomIdInput: string,
  ): Promise<LeaveRoomResult> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot leave a room');
    }
    const roomId = parseUuid(roomIdInput, 'roomId');
    const previous = (await this.#db`
      select r.status, rm.left_at, rm.left_reason
      from rooms r
      left join lateral (
        select left_at, left_reason from room_memberships
        where room_id = r.id and user_id = ${principal.userId}
        order by joined_at desc, id desc
        limit 1
      ) rm on true
      where r.id = ${roomId} and r.organization_id = ${principal.organizationId}
      limit 1
    `) as unknown as { status: string; left_at: Date | null; left_reason: string | null }[];
    const prior = previous[0];
    if (!prior || prior.status !== 'active') throw roomNotFound();
    if (prior.left_at !== null && prior.left_reason === 'left') {
      return { roomId, left: true, transferredToUserId: null, replayed: true };
    }

    const transferredTo = await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      let successor: string | null = null;
      if (access.room.kind === 'group' && access.membership.role === 'owner') {
        const others = (await tx`
          select id, user_id, role from room_memberships
          where room_id = ${roomId} and left_at is null and user_id <> ${principal.userId}
          order by (role = 'admin') desc, joined_at asc, user_id asc
          limit 1
          for update
        `) as unknown as MembershipRow[];
        const next = others[0];
        if (!next) {
          throw new AppError('CONFLICT', 'Transfer ownership or dissolve before leaving');
        }
        await tx`
          update room_memberships set role = 'admin' where id = ${access.membership.id}
        `;
        await tx`
          update room_memberships set role = 'owner' where id = ${next.id}
        `;
        successor = next.user_id;
        await appendEvent(tx, {
          streamKey: roomStreamKey(roomId),
          type: 'room.owner.transferred',
          actorUserId: principal.userId,
          entityType: 'room_member',
          entityId: next.user_id,
          payload: {
            roomId,
            fromUserId: principal.userId,
            toUserId: next.user_id,
            reason: 'owner_left',
          },
        });
        await appendEvent(tx, {
          streamKey: inboxStreamKey(next.user_id),
          type: 'room.owner.transferred',
          actorUserId: principal.userId,
          entityType: 'room_member',
          entityId: next.user_id,
          payload: {
            roomId,
            fromUserId: principal.userId,
            toUserId: next.user_id,
            reason: 'owner_left',
          },
        });
        await recordProjectRoomEvent(tx, {
          roomId,
          type: 'project.room.owner_transferred',
          action: 'project.room.owner_transferred',
          actorUserId: principal.userId,
          ref: { fromUserId: principal.userId, toUserId: next.user_id, reason: 'owner_left' },
        });
      }

      await this.#rooms.revokeMembershipInTransaction(tx, {
        roomId,
        userId: principal.userId,
        actorUserId: principal.userId,
        reason: 'left',
      });
      await recordProjectRoomEvent(tx, {
        roomId,
        type: 'project.room.member_removed',
        action: 'project.room.member_removed',
        actorUserId: principal.userId,
        ref: { userId: principal.userId, reason: 'left' },
      });
      return successor;
    });

    await this.#rooms.notifyWorkspaceChanged(roomId);
    return {
      roomId,
      left: true,
      transferredToUserId: transferredTo,
      replayed: false,
    };
  }

  async dissolve(
    principal: NetworkPrincipal,
    roomIdInput: string,
  ): Promise<DissolveRoomResult> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot dissolve a room');
    }
    const roomId = parseUuid(roomIdInput, 'roomId');
    const existing = (await this.#db`
      select r.status, rm.role
      from rooms r
      left join lateral (
        select role from room_memberships
        where room_id = r.id and user_id = ${principal.userId}
        order by joined_at desc, id desc
        limit 1
      ) rm on true
      where r.id = ${roomId} and r.organization_id = ${principal.organizationId}
      limit 1
    `) as unknown as { status: string; role: string | null }[];
    const prior = existing[0];
    if (!prior) throw roomNotFound();
    if (prior.status === 'dissolved') {
      if (prior.role !== 'owner') throw roomNotFound();
      return { roomId, dissolved: true, memberUserIds: [], replayed: true };
    }

    const memberUserIds = await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      if (access.room.kind !== 'group') {
        throw new AppError('INVALID_ARGUMENT', 'Direct rooms cannot be dissolved');
      }
      requireRoomRole(access.membership, ['owner']);
      const members = await loadRoomMembers(tx, roomId);
      const ids = members.map((member) => member.user_id);
      for (const userId of [...ids].sort()) {
        await this.#rooms.revokeMembershipInTransaction(tx, {
          roomId,
          userId,
          actorUserId: principal.userId,
          reason: 'room_dissolved',
          deliveryReason: 'room_dissolved',
        });
      }
      await tx`
        update rooms
        set status = 'dissolved',
            dissolved_at = now(),
            membership_generation = membership_generation + 1,
            updated_at = now()
        where id = ${roomId}
      `;
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.dissolved',
        actorUserId: principal.userId,
        entityType: 'room',
        entityId: roomId,
        payload: {
          roomId,
          memberUserIds: ids,
          retainedHistory: true,
          attachmentsAccessRevoked: true,
        },
      });
      for (const userId of ids) {
        await appendEvent(tx, {
          streamKey: inboxStreamKey(userId),
          type: 'room.dissolved',
          actorUserId: principal.userId,
          entityType: 'room',
          entityId: roomId,
          payload: { roomId },
        });
      }
      await recordProjectRoomEvent(tx, {
        roomId,
        type: 'project.room.dissolved',
        action: 'project.room.dissolved',
        actorUserId: principal.userId,
        ref: { memberUserIds: ids },
      });
      return ids;
    });

    await this.#rooms.notifyWorkspaceChanged(roomId);
    return { roomId, dissolved: true, memberUserIds, replayed: false };
  }
}
