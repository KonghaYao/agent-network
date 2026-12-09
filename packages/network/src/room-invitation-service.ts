import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  InviteRoomMemberInput,
  NetworkPrincipal,
  RoomDetail,
  RoomInvitationResult,
  RoomInvitationStatus,
  RoomInvitationView,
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
import {
  assertNotBlocked,
  assertRoomProjectMember,
  recordProjectRoomEvent,
} from './social.ts';
import { parseUuid, roomNotFound } from './sql.ts';
import {
  INVITATION_SELECT,
  activeMemberRow,
  invitationView,
  type InvitationRow,
} from './room-governance-support.ts';

/**
 * Invitations are the only way a non-admin adds a member. Acceptance re-checks
 * block, project-membership and room state inside the same transaction as the
 * membership insert, so a stale invite can never widen access.
 */
export class RoomInvitationService {
  readonly #db: Db;
  readonly #rooms: RoomService;

  constructor(db: Db, rooms: RoomService) {
    this.#db = db;
    this.#rooms = rooms;
  }

  async invite(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: InviteRoomMemberInput,
  ): Promise<RoomInvitationResult> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const inviteeUserId = parseUuid(input.inviteeUserId, 'inviteeUserId');
    const role = input.role ?? 'member';
    if (role !== 'member' && role !== 'admin') {
      throw new AppError('INVALID_ARGUMENT', 'role must be admin or member');
    }
    const expiresAt = new Date(
      Date.now() + NETWORK_LIMITS.roomInvitationTtlSeconds * 1000,
    );

    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      if (access.room.kind !== 'group') {
        throw new AppError('INVALID_ARGUMENT', 'Direct rooms cannot be invited to');
      }
      // Policy: `owner_admin` keeps invites with managers, `members` also lets
      // an ordinary member send one. The default preserves the old behaviour.
      if (
        access.membership.role === 'member' &&
        access.room.member_invite_policy === 'owner_admin'
      ) {
        throw new AppError('FORBIDDEN', 'Room policy restricts invitations to owners and admins', {
          details: [{ field: 'memberInvite', reason: 'owner_admin' }],
        });
      }
      requireRoomRole(access.membership, ['owner', 'admin', 'member']);
      if (inviteeUserId === principal.userId) {
        throw new AppError('INVALID_ARGUMENT', 'The user is already a room member');
      }
      await ensureActiveOrganizationUsers(
        tx,
        principal.organizationId,
        [inviteeUserId],
        'TARGET_INVALID',
      );
      await assertNotBlocked(
        tx,
        principal.userId,
        inviteeUserId,
        'This user cannot be invited',
      );
      await assertRoomProjectMember(tx, roomId, inviteeUserId);

      const members = await loadRoomMembers(tx, roomId);
      if (members.some((member) => member.user_id === inviteeUserId)) {
        const accepted = (await tx`
          select id from room_invitations
          where room_id = ${roomId} and invitee_user_id = ${inviteeUserId}
            and status = 'accepted'
          order by responded_at desc nulls last, created_at desc
          limit 1
        `) as unknown as { id: string }[];
        if (accepted[0]) {
          return {
            invitation: await invitationViewFor(tx, accepted[0].id),
            replayed: true,
          };
        }
        throw new AppError('CONFLICT', 'The user is already an active room member');
      }
      if (members.length >= NETWORK_LIMITS.groupMembersMax) {
        throw new AppError(
          'LIMIT',
          `A group can have at most ${NETWORK_LIMITS.groupMembersMax} members`,
        );
      }

      await tx`
        update room_invitations
        set status = 'expired', responded_at = now()
        where room_id = ${roomId}
          and invitee_user_id = ${inviteeUserId}
          and status = 'pending'
          and expires_at is not null
          and expires_at <= now()
      `;
      const pending = (await tx`
        select id from room_invitations
        where room_id = ${roomId} and invitee_user_id = ${inviteeUserId} and status = 'pending'
        limit 1
      `) as unknown as { id: string }[];
      if (pending[0]) {
        return {
          invitation: await invitationViewFor(tx, pending[0].id),
          replayed: true,
        };
      }

      const inserted = (await tx`
        insert into room_invitations (
          room_id, inviter_user_id, invitee_user_id, role, expires_at
        ) values (
          ${roomId}, ${principal.userId}, ${inviteeUserId}, ${role}, ${expiresAt}
        )
        on conflict (room_id, invitee_user_id) where status = 'pending'
        do nothing
        returning id
      `) as unknown as { id: string }[];
      const invitationId = inserted[0]?.id;
      if (invitationId === undefined) {
        const replay = (await tx`
          select id from room_invitations
          where room_id = ${roomId} and invitee_user_id = ${inviteeUserId} and status = 'pending'
          limit 1
        `) as unknown as { id: string }[];
        if (!replay[0]) throw new AppError('CONFLICT', 'Invitation could not be created');
        return {
          invitation: await invitationViewFor(tx, replay[0].id),
          replayed: true,
        };
      }

      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.invitation.created',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'room_invitation',
        entityId: invitationId,
        payload: { roomId, invitationId, inviteeUserId, role },
      });
      await appendEvent(tx, {
        streamKey: inboxStreamKey(inviteeUserId),
        type: 'room.invitation.created',
        actorUserId: principal.userId,
        entityType: 'room_invitation',
        entityId: invitationId,
        payload: { roomId, invitationId, inviterUserId: principal.userId, role },
      });

      return {
        invitation: await invitationViewFor(tx, invitationId),
        replayed: false,
      };
    });
  }

  async accept(
    principal: NetworkPrincipal,
    invitationIdInput: string,
  ): Promise<RoomDetail> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot accept invitations');
    }
    const invitationId = parseUuid(invitationIdInput, 'invitationId');

    const outcome = await this.#db.begin(async (tx) => {
      const invitation = await lockInvitation(tx, invitationId);
      if (invitation.invitee_user_id !== principal.userId) {
        throw new AppError('NOT_FOUND', 'Invitation not found');
      }
      if (invitation.status === 'accepted') {
        const active = await activeMemberRow(tx, invitation.room_id, principal.userId);
        if (active) return { expired: false as const, roomId: invitation.room_id };
        throw new AppError('CONFLICT', 'Invitation was accepted but membership is gone');
      }
      if (invitation.status !== 'pending') {
        throw new AppError('CONFLICT', 'Invitation is no longer pending');
      }
      if (invitation.expires_at !== null && new Date(invitation.expires_at) <= new Date()) {
        await tx`
          update room_invitations
          set status = 'expired', responded_at = now()
          where id = ${invitationId} and status = 'pending'
        `;
        return { expired: true as const };
      }

      const rooms = (await tx`
        select id, status from rooms
        where id = ${invitation.room_id}
          and organization_id = ${principal.organizationId}
        limit 1
      `) as unknown as { id: string; status: string }[];
      if (!rooms[0] || rooms[0].status !== 'active') throw roomNotFound();

      await assertNotBlocked(
        tx,
        principal.userId,
        invitation.inviter_user_id,
        'This invitation cannot be accepted',
      );
      await assertRoomProjectMember(tx, invitation.room_id, principal.userId);
      const members = await loadRoomMembers(tx, invitation.room_id);
      if (members.length >= NETWORK_LIMITS.groupMembersMax) {
        throw new AppError('LIMIT', 'The room is full');
      }

      const role = invitation.role === 'owner' ? 'member' : invitation.role;
      await this.#rooms.addMemberInTransaction(tx, {
        roomId: invitation.room_id,
        userId: principal.userId,
        actorUserId: principal.userId,
        role,
        via: 'invitation',
        invitedByUserId: invitation.inviter_user_id,
      });
      await tx`
        update room_invitations
        set status = 'accepted', responded_at = now()
        where id = ${invitationId} and status = 'pending'
      `;
      await appendEvent(tx, {
        streamKey: inboxStreamKey(invitation.inviter_user_id),
        type: 'room.invitation.accepted',
        actorUserId: principal.userId,
        entityType: 'room_invitation',
        entityId: invitationId,
        payload: { roomId: invitation.room_id, invitationId, inviteeUserId: principal.userId },
      });
      await recordProjectRoomEvent(tx, {
        roomId: invitation.room_id,
        type: 'project.room.member_added',
        action: 'project.room.member_added',
        actorUserId: principal.userId,
        ref: { userId: principal.userId, via: 'invitation' },
      });
      return { expired: false as const, roomId: invitation.room_id };
    });

    if (outcome.expired) {
      throw new AppError('CONFLICT', 'Invitation has expired');
    }
    await this.#rooms.notifyWorkspaceChanged(outcome.roomId);
    return this.#rooms.getRoom(principal, outcome.roomId);
  }

  async decline(
    principal: NetworkPrincipal,
    invitationIdInput: string,
  ): Promise<RoomInvitationView> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot decline invitations');
    }
    const invitationId = parseUuid(invitationIdInput, 'invitationId');
    return this.#db.begin(async (tx) => {
      const invitation = await lockInvitation(tx, invitationId);
      if (invitation.invitee_user_id !== principal.userId) {
        throw new AppError('NOT_FOUND', 'Invitation not found');
      }
      if (invitation.status === 'declined') {
        return invitationViewFor(tx, invitationId);
      }
      if (invitation.status !== 'pending') {
        throw new AppError('CONFLICT', 'Invitation is no longer pending');
      }
      await tx`
        update room_invitations
        set status = 'declined', responded_at = now()
        where id = ${invitationId} and status = 'pending'
      `;
      await appendEvent(tx, {
        streamKey: roomStreamKey(invitation.room_id),
        type: 'room.invitation.declined',
        actorUserId: principal.userId,
        entityType: 'room_invitation',
        entityId: invitationId,
        payload: { roomId: invitation.room_id, invitationId },
      });
      await appendEvent(tx, {
        streamKey: inboxStreamKey(invitation.inviter_user_id),
        type: 'room.invitation.declined',
        actorUserId: principal.userId,
        entityType: 'room_invitation',
        entityId: invitationId,
        payload: { roomId: invitation.room_id, invitationId },
      });
      return invitationViewFor(tx, invitationId);
    });
  }

  async cancel(
    principal: NetworkPrincipal,
    invitationIdInput: string,
  ): Promise<RoomInvitationView> {
    const invitationId = parseUuid(invitationIdInput, 'invitationId');
    return this.#db.begin(async (tx) => {
      const invitation = await lockInvitation(tx, invitationId);
      if (invitation.inviter_user_id !== principal.userId) {
        const access = await loadRoomAccess(tx, principal, invitation.room_id);
        requireRepresentativeWriter(access);
        requireRoomRole(access.membership, ['owner', 'admin']);
      }
      if (invitation.status === 'cancelled') {
        return invitationViewFor(tx, invitationId);
      }
      if (invitation.status !== 'pending') {
        throw new AppError('CONFLICT', 'Invitation is no longer pending');
      }
      await tx`
        update room_invitations
        set status = 'cancelled', responded_at = now()
        where id = ${invitationId} and status = 'pending'
      `;
      await appendEvent(tx, {
        streamKey: roomStreamKey(invitation.room_id),
        type: 'room.invitation.cancelled',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'room_invitation',
        entityId: invitationId,
        payload: { roomId: invitation.room_id, invitationId },
      });
      await appendEvent(tx, {
        streamKey: inboxStreamKey(invitation.invitee_user_id),
        type: 'room.invitation.cancelled',
        actorUserId: principal.userId,
        entityType: 'room_invitation',
        entityId: invitationId,
        payload: { roomId: invitation.room_id, invitationId },
      });
      return invitationViewFor(tx, invitationId);
    });
  }

  async listForRoom(
    principal: NetworkPrincipal,
    roomIdInput: string,
    status: RoomInvitationStatus = 'pending',
  ): Promise<readonly RoomInvitationView[]> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      requireRoomRole(access.membership, ['owner', 'admin']);
      const rows = (await tx.unsafe(
        `${INVITATION_SELECT}
         where i.room_id = $1 and i.status = $2
         order by i.created_at desc, i.id desc
         limit $3`,
        [roomId, status, NETWORK_LIMITS.roomInvitationPageMax],
      )) as unknown as InvitationRow[];
      return rows.map(invitationView);
    });
  }

  async listMine(
    principal: NetworkPrincipal,
    status: RoomInvitationStatus = 'pending',
  ): Promise<readonly RoomInvitationView[]> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot list invitations');
    }
    const rows = (await this.#db.unsafe(
      `${INVITATION_SELECT}
       where i.invitee_user_id = $1 and i.status = $2 and r.status = 'active'
       order by i.created_at desc, i.id desc
       limit $3`,
      [principal.userId, status, NETWORK_LIMITS.roomInvitationPageMax],
    )) as unknown as InvitationRow[];
    return rows.map(invitationView);
  }
}

export async function lockInvitation(tx: DbExecutor, invitationId: string): Promise<{
  id: string;
  room_id: string;
  inviter_user_id: string;
  invitee_user_id: string;
  role: 'owner' | 'admin' | 'member';
  status: RoomInvitationStatus;
  expires_at: Date | string | null;
}> {
  const rows = (await tx`
    select id, room_id, inviter_user_id, invitee_user_id, role, status, expires_at
    from room_invitations
    where id = ${invitationId}
    for update
  `) as unknown as {
    id: string;
    room_id: string;
    inviter_user_id: string;
    invitee_user_id: string;
    role: 'owner' | 'admin' | 'member';
    status: RoomInvitationStatus;
    expires_at: Date | string | null;
  }[];
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'Invitation not found');
  return row;
}

async function invitationViewFor(
  tx: DbExecutor,
  invitationId: string,
): Promise<RoomInvitationView> {
  const rows = (await tx.unsafe(`${INVITATION_SELECT} where i.id = $1 limit 1`, [
    invitationId,
  ])) as unknown as InvitationRow[];
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'Invitation not found');
  return invitationView(row);
}
