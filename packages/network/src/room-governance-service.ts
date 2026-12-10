import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  DissolveRoomResult,
  LeaveRoomResult,
  NetworkPrincipal,
  RoomMemberView,
  RoomPolicies,
  SetRoomAnnouncementInput,
  SetRoomAnnouncementResult,
  SetRoomPolicyInput,
  SetRoomPolicyResult,
  TransferRoomOwnershipResult,
} from './contracts.ts';
import {
  loadRoomAccess,
  loadMeetingWriteState,
  loadRoomMembers,
  requireRepresentativeWriter,
  requireRoomRole,
} from './access.ts';
import { appendEvent, inboxStreamKey, roomStreamKey } from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { RoomService } from './room-service.ts';
import { memberView, roomPoliciesFromRow, type MembershipRow } from './views.ts';
import { recordProjectRoomEvent } from './social.ts';
import { parseSeq, parseUuid, roomNotFound, seqString } from './sql.ts';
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
    expectedRoleRevision?: string,
  ): Promise<RoomMemberView> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot change room roles');
    }
    if (roleInput !== 'admin' && roleInput !== 'member') {
      throw new AppError('INVALID_ARGUMENT', 'role must be admin or member');
    }
    const roomId = parseUuid(roomIdInput, 'roomId');
    const userId = parseUuid(userIdInput, 'userId');
    const expected = expectedRoleRevision === undefined
      ? null
      : parseSeq(expectedRoleRevision, 'expectedRoleRevision', 1n);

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
      // V1 parity: the revision guard runs before the no-op check, so a stale
      // writer cannot silently "succeed" by repeating the current role.
      if (expected !== null && BigInt(target.role_revision) !== expected) {
        throw new AppError('STALE_REVISION', 'Member role changed; reload the room first', {
          details: [
            {
              field: 'expectedRoleRevision',
              reason: `expected:${expected.toString()}:actual:${seqString(target.role_revision)}`,
            },
          ],
        });
      }
      if (target.role === roleInput) {
        return memberView(await requireActiveMemberRow(tx, roomId, userId));
      }
      await tx`
        update room_memberships
        set role = ${roleInput}, role_revision = role_revision + 1
        where id = ${target.id}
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

  /**
   * Owner-only group policy update guarded by `policy_revision`.
   *
   * A history-policy switch is applied to every active membership in the same
   * transaction: `full` opens the whole archive (`readable_from_seq = 0`) and
   * `from_join` restores the boundary derived from `joined_seq`. No policy
   * change creates messages, deliveries or unread state.
   */
  async setPolicy(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: SetRoomPolicyInput,
  ): Promise<SetRoomPolicyResult> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot change room policies');
    }
    const requested = [
      input.memberMessage,
      input.memberInvite,
      input.memberHistory,
      input.memberJoin,
      input.memberProfile,
      input.memberMentionAll,
    ];
    if (requested.every((value) => value === undefined)) {
      throw new AppError('INVALID_ARGUMENT', 'At least one group policy must change');
    }
    const expected = parseSeq(input.expectedPolicyRevision, 'expectedPolicyRevision', 1n);
    const roomId = parseUuid(roomIdInput, 'roomId');

    const outcome = await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      if (access.room.kind !== 'group') {
        throw new AppError('INVALID_ARGUMENT', 'Direct rooms have no group policies');
      }
      requireRoomRole(access.membership, ['owner']);
      requireRevision(access.room.policy_revision, expected, 'policyRevision', 'Group policies');

      const previous = roomPoliciesFromRow(access.room);
      const next: RoomPolicies = {
        memberMessage: input.memberMessage ?? previous.memberMessage,
        memberInvite: input.memberInvite ?? previous.memberInvite,
        memberHistory: input.memberHistory ?? previous.memberHistory,
        memberJoin: input.memberJoin ?? previous.memberJoin,
        memberProfile: input.memberProfile ?? previous.memberProfile,
        memberMentionAll: input.memberMentionAll ?? previous.memberMentionAll,
      };
      const historyChanged = previous.memberHistory !== next.memberHistory;
      if (samePolicies(previous, next)) {
        return { changed: false, affectedMemberCount: 0 };
      }
      const revision = BigInt(access.room.policy_revision) + 1n;
      let affectedMemberCount = 0;
      if (historyChanged) {
        affectedMemberCount = await applyHistoryBoundary(tx, roomId, next.memberHistory);
      }
      await tx`
        update rooms
        set member_message_policy = ${next.memberMessage},
            member_invite_policy = ${next.memberInvite},
            member_history_policy = ${next.memberHistory},
            member_join_policy = ${next.memberJoin},
            member_profile_policy = ${next.memberProfile},
            member_mention_all_policy = ${next.memberMentionAll},
            policy_revision = policy_revision + 1,
            updated_at = now()
        where id = ${roomId}
      `;
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.policy.updated',
        actorUserId: principal.userId,
        entityType: 'room',
        entityId: roomId,
        payload: {
          roomId,
          policyRevision: revision.toString(),
          policies: {
            memberMessage: next.memberMessage,
            memberInvite: next.memberInvite,
            memberHistory: next.memberHistory,
            memberJoin: next.memberJoin,
            memberProfile: next.memberProfile,
            memberMentionAll: next.memberMentionAll,
          },
          affectedMemberCount,
        },
      });
      return { changed: true, affectedMemberCount };
    });

    if (outcome.changed) await this.#rooms.notifyWorkspaceChanged(roomId);
    return {
      room: await this.#rooms.getRoom(principal, roomId),
      affectedMemberCount: outcome.affectedMemberCount,
    };
  }

  /** Owner/admin announcement write; empty string clears it. Never a message. */
  async setAnnouncement(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: SetRoomAnnouncementInput,
  ): Promise<SetRoomAnnouncementResult> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot change the announcement');
    }
    if (typeof input.body !== 'string') {
      throw new AppError('INVALID_ARGUMENT', 'announcement must be a string');
    }
    if (input.body.length > NETWORK_LIMITS.announcementMax) {
      throw new AppError(
        'LIMIT',
        `The announcement can contain at most ${NETWORK_LIMITS.announcementMax} characters`,
      );
    }
    const expected = parseSeq(
      input.expectedAnnouncementRevision,
      'expectedAnnouncementRevision',
      1n,
    );
    const roomId = parseUuid(roomIdInput, 'roomId');

    await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      if (access.room.kind !== 'group') {
        throw new AppError('INVALID_ARGUMENT', 'Direct rooms have no announcement');
      }
      requireRoomRole(access.membership, ['owner', 'admin']);
      requireRevision(
        access.room.announcement_revision,
        expected,
        'announcementRevision',
        'Group announcement',
      );
      const revision = BigInt(access.room.announcement_revision) + 1n;
      const bytes = new TextEncoder().encode(input.body).byteLength;
      await tx`
        update rooms
        set announcement = ${input.body},
            announcement_revision = announcement_revision + 1,
            announcement_updated_at = now(),
            announcement_updated_by = ${principal.userId},
            updated_at = now()
        where id = ${roomId}
      `;
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.announcement.updated',
        actorUserId: principal.userId,
        entityType: 'room',
        entityId: roomId,
        payload: {
          roomId,
          announcementRevision: revision.toString(),
          changedByUserId: principal.userId,
          bytes,
          cleared: input.body.length === 0,
        },
      });
    });

    return {
      room: await this.#rooms.getRoom(principal, roomId),
      cleared: input.body.length === 0,
    };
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
      if (access.room.kind === 'meeting') {
        await loadMeetingWriteState(tx, roomId);
        if (principal.kind !== 'human') throw new AppError('FORBIDDEN', 'Agent 不能主动退出会议');
        if (access.membership.role === 'owner') {
          throw new AppError('INVALID_ARGUMENT', '请结束会议而不是退出');
        }
      }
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

function requireRevision(
  actual: string | number | bigint,
  expected: bigint,
  field: string,
  label: string,
): void {
  if (BigInt(actual) !== expected) {
    throw new AppError('STALE_REVISION', `${label} changed; reload the room first`, {
      details: [
        { field, reason: `expected:${expected.toString()}:actual:${seqString(actual)}` },
      ],
    });
  }
}

function samePolicies(left: RoomPolicies, right: RoomPolicies): boolean {
  return (
    left.memberMessage === right.memberMessage &&
    left.memberInvite === right.memberInvite &&
    left.memberHistory === right.memberHistory &&
    left.memberJoin === right.memberJoin &&
    left.memberProfile === right.memberProfile &&
    left.memberMentionAll === right.memberMentionAll
  );
}

/**
 * Re-materializes every active membership boundary. V1 derives the boundary
 * from the current policy on each read; V2 stores it on the membership, so a
 * policy switch must rewrite it consistently for history, search and files.
 */
async function applyHistoryBoundary(
  tx: DbExecutor,
  roomId: string,
  policy: RoomPolicies['memberHistory'],
): Promise<number> {
  const rows = policy === 'full'
    ? ((await tx`
        update room_memberships
        set readable_from_seq = 0
        where room_id = ${roomId} and left_at is null
        returning id
      `) as unknown as { id: string }[])
    : ((await tx`
        update room_memberships
        set readable_from_seq = case when joined_seq = 0 then 0 else joined_seq + 1 end
        where room_id = ${roomId} and left_at is null
        returning id
      `) as unknown as { id: string }[]);
  return rows.length;
}
