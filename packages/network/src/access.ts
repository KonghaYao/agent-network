import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type { NetworkPrincipal } from './contracts.ts';
import { deliveryNotFound, roomNotFound, seqString } from './sql.ts';
import type { DeliveryRow, MemberRow, MembershipRow, RoomRow } from './views.ts';

export interface RoomAccess {
  readonly room: RoomRow;
  readonly membership: MembershipRow;
}

export async function loadRoomAccess(
  tx: DbExecutor,
  principal: NetworkPrincipal,
  roomId: string,
  forUpdate = false,
): Promise<RoomAccess> {
  const rooms = forUpdate
    ? ((await tx`
        select * from rooms
        where id = ${roomId} and organization_id = ${principal.organizationId}
        for update
      `) as unknown as RoomRow[])
    : ((await tx`
        select * from rooms
        where id = ${roomId} and organization_id = ${principal.organizationId}
      `) as unknown as RoomRow[]);

  const room = rooms[0];
  if (!room || room.status !== 'active') throw roomNotFound();

  const memberships = (await tx`
    select * from room_memberships
    where room_id = ${roomId} and user_id = ${principal.userId} and left_at is null
    limit 1
  `) as unknown as MembershipRow[];
  const membership = memberships[0];
  if (!membership) throw roomNotFound();

  return { room, membership };
}

export async function loadRoomMembers(
  tx: DbExecutor,
  roomId: string,
): Promise<MemberRow[]> {
  return (await tx`
    select m.*, u.display_name, u.kind
    from room_memberships m
    join users u on u.id = m.user_id
    where m.room_id = ${roomId} and m.left_at is null
    order by m.joined_at, m.user_id
  `) as unknown as MemberRow[];
}

export function requireMembershipGeneration(
  membership: MembershipRow,
  expected: string | number | undefined,
): void {
  if (expected === undefined) return;
  if (seqString(membership.generation) !== String(expected)) {
    throw new AppError(
      'MEMBERSHIP_GENERATION_STALE',
      'Membership generation is stale; reload the room before retrying',
    );
  }
}

export function requireRoomRole(
  membership: MembershipRow,
  roles: readonly ('owner' | 'admin' | 'member')[],
): void {
  if (!roles.includes(membership.role)) {
    throw new AppError('FORBIDDEN', 'Room role does not allow this action');
  }
}

interface OrganizationUserRow {
  readonly id: string;
  readonly kind: 'human' | 'agent';
  readonly display_name: string;
  readonly user_status: string;
  readonly organization_status: string;
  readonly membership_status: string | null;
}

/**
 * Room creation and membership changes require active users in the same
 * organization. Organization membership alone never grants room access.
 */
export async function ensureActiveOrganizationUsers(
  tx: DbExecutor,
  organizationId: string,
  userIds: readonly string[],
  failure: 'FORBIDDEN' | 'TARGET_INVALID',
): Promise<Map<string, OrganizationUserRow>> {
  const rows = (await tx`
    select
      u.id, u.kind, u.display_name, u.status as user_status,
      o.status as organization_status, om.status as membership_status
    from users u
    join organizations o on o.id = ${organizationId}
    left join organization_members om
      on om.user_id = u.id and om.organization_id = o.id
    where u.id = any(${userIds}::uuid[])
  `) as unknown as OrganizationUserRow[];

  const byId = new Map(rows.map((row) => [row.id, row]));
  const invalid = userIds.filter((userId) => {
    const row = byId.get(userId);
    return (
      !row ||
      row.user_status !== 'active' ||
      row.organization_status !== 'active' ||
      row.membership_status !== 'active'
    );
  });
  if (invalid.length > 0) {
    throw new AppError(
      failure,
      failure === 'FORBIDDEN'
        ? 'User is not an active member of this organization'
        : 'Some targets are not active members of this room',
      { details: invalid.map((userId) => ({ field: 'userId', reason: `inactive:${userId}` })) },
    );
  }
  return byId;
}

export async function loadTargetMemberships(
  tx: DbExecutor,
  roomId: string,
  userIds: readonly string[],
): Promise<Map<string, MembershipRow>> {
  if (userIds.length === 0) return new Map();
  const rows = (await tx`
    select * from room_memberships
    where room_id = ${roomId}
      and left_at is null
      and user_id = any(${userIds}::uuid[])
  `) as unknown as MembershipRow[];
  return new Map(rows.map((row) => [row.user_id, row]));
}

export async function requireDeviceBinding(
  tx: DbExecutor,
  userId: string,
  deviceId: string,
): Promise<void> {
  const rows = (await tx`
    select d.id
    from devices d
    join device_bindings b
      on b.device_id = d.id and b.user_id = ${userId} and b.status = 'active'
    where d.id = ${deviceId}
      and d.owner_user_id = ${userId}
      and d.status = 'active'
    limit 1
  `) as unknown as { id: string }[];
  if (rows.length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'Device is not active for this user');
  }
}

export async function lockDelivery(
  tx: DbExecutor,
  principal: NetworkPrincipal,
  deliveryId: string,
  forUpdate = true,
): Promise<DeliveryRow> {
  const rows = forUpdate
    ? ((await tx`select * from deliveries where id = ${deliveryId} for update`) as unknown as DeliveryRow[])
    : ((await tx`select * from deliveries where id = ${deliveryId}`) as unknown as DeliveryRow[]);
  const delivery = rows[0];
  // Other recipients get the same answer as a missing delivery.
  if (!delivery || delivery.recipient_user_id !== principal.userId) {
    throw deliveryNotFound();
  }
  return delivery;
}

/**
 * Rejects work claimed under a membership that no longer exists or has been
 * replaced by a newer generation.
 */
export async function ensureDeliveryMembership(
  tx: DbExecutor,
  principal: NetworkPrincipal,
  delivery: DeliveryRow,
): Promise<void> {
  if (delivery.room_id === null) return;

  const rows = (await tx`
    select m.generation
    from room_memberships m
    join rooms r on r.id = m.room_id
    where m.room_id = ${delivery.room_id}
      and m.user_id = ${principal.userId}
      and m.left_at is null
      and r.organization_id = ${principal.organizationId}
      and r.status = 'active'
    limit 1
  `) as unknown as { generation: string | number | bigint }[];
  const membership = rows[0];
  const expected =
    delivery.recipient_room_membership_generation === null
      ? null
      : String(delivery.recipient_room_membership_generation);
  if (!membership || expected === null || String(membership.generation) !== expected) {
    throw new AppError(
      'MEMBERSHIP_GENERATION_STALE',
      'Delivery was created for a different room membership generation',
    );
  }
}
