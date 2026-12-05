import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type { FileSpaceRow } from './access.ts';

export type RoomRole = 'owner' | 'admin' | 'member';

export interface RoomRow {
  readonly id: string;
  readonly organization_id: string;
  readonly kind: 'direct' | 'group';
  readonly title: string | null;
  readonly status: 'active' | 'dissolved';
}

export interface RoomWorkspaceAccess {
  readonly space: FileSpaceRow;
  readonly room: RoomRow;
  readonly role: RoomRole;
}

export interface RoomMemberGrantRow {
  readonly user_id: string;
  readonly role: RoomRole;
}

export function roomWorkspaceNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Room workspace not found');
}

/**
 * Membership is authoritative before any ACD call. A removed member or a
 * dissolved room is indistinguishable from a missing workspace, so attachment
 * identifiers cannot be used to confirm that a room ever existed.
 */
export async function assertRoomMember(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  roomId: string,
): Promise<RoomRow & { readonly role: RoomRole }> {
  const rows = (await tx`
    select r.id, r.organization_id, r.kind, r.title, r.status, rm.role
    from rooms r
    join room_memberships rm
      on rm.room_id = r.id and rm.user_id = ${userId} and rm.left_at is null
    where r.id = ${roomId}
      and r.organization_id = ${organizationId}
      and r.status = 'active'
    limit 1
  `) as unknown as (RoomRow & { role: RoomRole })[];
  const row = rows[0];
  if (row === undefined) throw roomWorkspaceNotFound();
  return row;
}

export async function loadRoomWorkspace(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  roomId: string,
  forUpdate = false,
): Promise<RoomWorkspaceAccess> {
  const room = await assertRoomMember(tx, userId, organizationId, roomId);
  const rows = forUpdate
    ? ((await tx`
        select * from file_spaces
        where room_id = ${roomId}
          and organization_id = ${organizationId}
          and purpose = 'room'
        for update
      `) as unknown as FileSpaceRow[])
    : ((await tx`
        select * from file_spaces
        where room_id = ${roomId}
          and organization_id = ${organizationId}
          and purpose = 'room'
      `) as unknown as FileSpaceRow[]);
  const space = rows[0];
  if (space === undefined) throw roomWorkspaceNotFound();
  return { space, room, role: room.role };
}

export async function loadRoomForProvisioning(
  tx: DbExecutor,
  roomId: string,
): Promise<RoomRow | null> {
  const rows = (await tx`
    select id, organization_id, kind, title, status
    from rooms
    where id = ${roomId}
    limit 1
  `) as unknown as RoomRow[];
  return rows[0] ?? null;
}

export async function loadRoomMemberGrants(
  tx: DbExecutor,
  roomId: string,
): Promise<RoomMemberGrantRow[]> {
  return (await tx`
    select user_id, role
    from room_memberships
    where room_id = ${roomId} and left_at is null
    order by joined_at, user_id
  `) as unknown as RoomMemberGrantRow[];
}
