import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type {
  RoomInvitationStatus,
  RoomInvitationView,
  RoomJoinRequestStatus,
  RoomJoinRequestView,
} from './contracts.ts';
import type { MemberRow, MembershipRow } from './views.ts';
import { requiredDateString } from './sql.ts';

export interface InvitationRow {
  readonly id: string;
  readonly room_id: string;
  readonly room_title: string | null;
  readonly inviter_user_id: string;
  readonly inviter_display_name: string;
  readonly invitee_user_id: string;
  readonly invitee_display_name: string;
  readonly role: 'owner' | 'admin' | 'member';
  readonly status: RoomInvitationStatus;
  readonly created_at: Date | string;
  readonly expires_at: Date | string | null;
  readonly responded_at: Date | string | null;
}

export interface JoinRequestRow {
  readonly id: string;
  readonly room_id: string;
  readonly user_id: string;
  readonly display_name: string;
  readonly message: string | null;
  readonly status: RoomJoinRequestStatus;
  readonly created_at: Date | string;
  readonly responded_at: Date | string | null;
  readonly responded_by: string | null;
}

export const INVITATION_SELECT = `
  select
    i.id, i.room_id, r.title as room_title,
    i.inviter_user_id, inviter.display_name as inviter_display_name,
    i.invitee_user_id, invitee.display_name as invitee_display_name,
    i.role, i.status, i.created_at, i.expires_at, i.responded_at
  from room_invitations i
  join rooms r on r.id = i.room_id
  join users inviter on inviter.id = i.inviter_user_id
  join users invitee on invitee.id = i.invitee_user_id
`;

export function invitationView(row: InvitationRow): RoomInvitationView {
  return {
    id: row.id,
    roomId: row.room_id,
    roomTitle: row.room_title,
    inviterUserId: row.inviter_user_id,
    inviterDisplayName: row.inviter_display_name,
    inviteeUserId: row.invitee_user_id,
    inviteeDisplayName: row.invitee_display_name,
    role: row.role === 'owner' ? 'member' : row.role,
    status: row.status,
    createdAt: requiredDateString(row.created_at),
    expiresAt: row.expires_at === null ? null : requiredDateString(row.expires_at),
    respondedAt: row.responded_at === null ? null : requiredDateString(row.responded_at),
  };
}

export function joinRequestView(row: JoinRequestRow): RoomJoinRequestView {
  return {
    id: row.id,
    roomId: row.room_id,
    userId: row.user_id,
    displayName: row.display_name,
    message: row.message,
    status: row.status,
    createdAt: requiredDateString(row.created_at),
    respondedAt: row.responded_at === null ? null : requiredDateString(row.responded_at),
    respondedByUserId: row.responded_by,
  };
}

export async function activeMemberRow(
  tx: DbExecutor,
  roomId: string,
  userId: string,
): Promise<MemberRow | null> {
  const rows = (await tx`
    select m.*, u.display_name, u.kind
    from room_memberships m
    join users u on u.id = m.user_id
    where m.room_id = ${roomId} and m.user_id = ${userId} and m.left_at is null
    limit 1
  `) as unknown as MemberRow[];
  return rows[0] ?? null;
}

export async function requireActiveMemberRow(
  tx: DbExecutor,
  roomId: string,
  userId: string,
): Promise<MemberRow> {
  const row = await activeMemberRow(tx, roomId, userId);
  if (!row) throw new AppError('NOT_FOUND', 'Room member not found');
  return row;
}

export async function lockActiveMembership(
  tx: DbExecutor,
  roomId: string,
  userId: string,
): Promise<MembershipRow> {
  const rows = (await tx`
    select * from room_memberships
    where room_id = ${roomId} and user_id = ${userId} and left_at is null
    for update
  `) as unknown as MembershipRow[];
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'Room member not found');
  return row;
}

export async function bumpRoomGeneration(
  tx: DbExecutor,
  roomId: string,
): Promise<void> {
  await tx`
    update rooms
    set membership_generation = membership_generation + 1, updated_at = now()
    where id = ${roomId}
  `;
}
