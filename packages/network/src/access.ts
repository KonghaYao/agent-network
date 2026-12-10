import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type { NetworkPrincipal } from './contracts.ts';
import { deliveryNotFound, roomNotFound, seqString } from './sql.ts';
import type {
  BindingRow,
  ConnectionRow,
  DeliveryRow,
  DeviceRow,
  MemberRow,
  MembershipRow,
  RoomRow,
} from './views.ts';

export interface RoomAccess {
  readonly room: RoomRow;
  readonly membership: MembershipRow;
  /** True when the effective representative project role is `viewer`. */
  readonly representativeReadOnly: boolean;
}

export interface MeetingWriteState {
  readonly meetingId: string;
  readonly parentRoomId: string;
  readonly status: 'active' | 'archived';
}

export async function loadMeetingWriteState(
  tx: DbExecutor,
  roomId: string,
): Promise<MeetingWriteState | null> {
  const rows = (await tx`
    select id, parent_room_id, status from meetings where room_id = ${roomId}
  `) as unknown as { id: string; parent_room_id: string; status: 'active' | 'archived' }[];
  const row = rows[0];
  if (!row) return null;
  if (row.status !== 'active') {
    throw new AppError('MEETING_ARCHIVED', '会议已结束，不能继续发送或修改内容。');
  }
  return { meetingId: row.id, parentRoomId: row.parent_room_id, status: row.status };
}

/** 会议投递先锁房间，避免归档与 final reply/retry 的逆序锁。 */
export async function lockMeetingDeliveryRoom(tx: DbExecutor, deliveryId: string): Promise<void> {
  await tx`
    select r.id from rooms r
    join deliveries d on d.room_id = r.id
    where d.id = ${deliveryId} and r.kind = 'meeting'
    for update of r
  `;
}

type ProjectRole = 'owner' | 'admin' | 'member' | 'viewer';
type RoomRole = 'owner' | 'admin' | 'member';

const PROJECT_ROLE_RANK: Readonly<Record<ProjectRole, number>> = {
  viewer: 0,
  member: 1,
  admin: 2,
  owner: 3,
};

const ROOM_ROLE_RANK: Readonly<Record<RoomRole, number>> = {
  member: 0,
  admin: 1,
  owner: 2,
};

function minProjectRole(a: ProjectRole, b: ProjectRole): ProjectRole {
  return PROJECT_ROLE_RANK[a] <= PROJECT_ROLE_RANK[b] ? a : b;
}

function minRoomRole(a: RoomRole, b: RoomRole): RoomRole {
  return ROOM_ROLE_RANK[a] <= ROOM_ROLE_RANK[b] ? a : b;
}

/**
 * A Coordinator may only touch the requester's project groups and the one
 * direct room created for that binding. Requester history and membership are
 * intersected on every call; nothing is cached across requests.
 */
export async function loadRoomAccess(
  tx: DbExecutor,
  principal: NetworkPrincipal,
  roomId: string,
  forUpdate = false,
): Promise<RoomAccess> {
  const representative = principal.representative ?? null;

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

  const memberIds =
    representative === null
      ? [principal.userId]
      : [principal.userId, representative.requestingUserId];
  const memberships = (await tx`
    select * from room_memberships
    where room_id = ${roomId}
      and user_id = any(${memberIds}::uuid[])
      and left_at is null
    order by user_id
  `) as unknown as MembershipRow[];
  const membership = memberships.find((row) => row.user_id === principal.userId);
  if (!membership) throw roomNotFound();

  if (representative === null) {
    return { room, membership, representativeReadOnly: false };
  }

  if (
    representative.organizationId !== principal.organizationId ||
    representative.coordinatorUserId !== principal.userId
  ) {
    throw roomNotFound();
  }

  const requesterMembership = memberships.find(
    (row) => row.user_id === representative.requestingUserId,
  );
  if (!requesterMembership) throw roomNotFound();

  if (room.kind === 'direct') {
    if (room.id !== representative.directRoomId) throw roomNotFound();
  } else {
    const scoped = (await tx`
      select 1
      from project_rooms pr
      join projects p
        on p.id = pr.project_id
       and p.organization_id = ${principal.organizationId}
       and p.status = 'active'
      where pr.room_id = ${roomId}
        and pr.project_id = ${representative.projectId}
      limit 1
    `) as unknown as { '?column?': number }[];
    if (scoped.length === 0) {
      if (room.kind !== 'meeting') throw roomNotFound();
      // 会议挂在主群下；主群属于绑定项目时，代表身份可读写会议房间。
      const meetingScope = (await tx`
        select 1
        from meetings mt
        join project_rooms pr on pr.room_id = mt.parent_room_id
        join projects p
          on p.id = pr.project_id
         and p.organization_id = ${principal.organizationId}
         and p.status = 'active'
        where mt.room_id = ${roomId}
          and mt.status = 'active'
          and pr.project_id = ${representative.projectId}
        limit 1
      `) as unknown as { '?column?': number }[];
      if (meetingScope.length === 0) throw roomNotFound();
    }
  }

  const roleRows = (await tx`
    select pm.user_id, pm.role
    from project_members pm
    join projects p
      on p.id = pm.project_id
     and p.organization_id = ${principal.organizationId}
     and p.status = 'active'
    where pm.project_id = ${representative.projectId}
      and pm.removed_at is null
      and pm.user_id = any(${[principal.userId, representative.requestingUserId]}::uuid[])
  `) as unknown as { user_id: string; role: ProjectRole }[];
  const coordinatorRole = roleRows.find((row) => row.user_id === principal.userId)?.role;
  const requesterRole = roleRows.find(
    (row) => row.user_id === representative.requestingUserId,
  )?.role;
  if (coordinatorRole === undefined || requesterRole === undefined) {
    throw roomNotFound();
  }
  const effectiveRole = minProjectRole(coordinatorRole, requesterRole);

  const readableFrom =
    BigInt(requesterMembership.readable_from_seq) > BigInt(membership.readable_from_seq)
      ? requesterMembership.readable_from_seq
      : membership.readable_from_seq;

  return {
    room,
    membership: {
      ...membership,
      role: minRoomRole(membership.role, requesterMembership.role),
      readable_from_seq: readableFrom,
    },
    representativeReadOnly: effectiveRole === 'viewer',
  };
}

/**
 * List/search entries do not read one room, so they still need the same
 * representative prerequisites: active project, active Coordinator membership
 * and active requester membership. Nothing is cached across requests.
 */
export async function assertRepresentativeProjectMembership(
  tx: DbExecutor,
  principal: NetworkPrincipal,
): Promise<void> {
  const representative = principal.representative;
  if (representative === undefined) return;
  if (
    representative.organizationId !== principal.organizationId ||
    representative.coordinatorUserId !== principal.userId
  ) {
    throw new AppError('FORBIDDEN', 'Representative scope does not match the caller');
  }
  const rows = (await tx`
    select 1
    from projects p
    join project_members cpm
      on cpm.project_id = p.id
     and cpm.user_id = ${principal.userId}
     and cpm.removed_at is null
    join project_members rpm
      on rpm.project_id = p.id
     and rpm.user_id = ${representative.requestingUserId}
     and rpm.removed_at is null
    where p.id = ${representative.projectId}
      and p.organization_id = ${principal.organizationId}
      and p.status = 'active'
    limit 1
  `) as unknown as { '?column?': number }[];
  if (rows.length === 0) {
    throw new AppError('FORBIDDEN', 'Representative scope is not active');
  }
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

/** Viewer is read-only even when the requester owns the room. */
export function requireRepresentativeWriter(access: RoomAccess): void {
  if (access.representativeReadOnly) {
    throw new AppError(
      'FORBIDDEN',
      'Representative project role does not allow this action',
    );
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

/**
 * Claim paths lock the device before the delivery. Device revocation takes the
 * same lock first, so it cannot miss a claim that commits concurrently.
 */
export async function requireDeviceBindingForClaim(
  tx: DbExecutor,
  principal: NetworkPrincipal,
  deviceId: string,
): Promise<void> {
  const devices = (await tx`
    select id from devices
    where id = ${deviceId}
      and owner_user_id = ${principal.userId}
      and status = 'active'
    for share
  `) as unknown as { id: string }[];
  if (devices.length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'Device is not active for this user');
  }
  const bindings = (await tx`
    select id from device_bindings
    where device_id = ${deviceId} and user_id = ${principal.userId} and status = 'active'
    limit 1
  `) as unknown as { id: string }[];
  if (bindings.length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'Device binding is not active for this user');
  }
}

export interface DeviceConnectionContext {
  readonly device: DeviceRow;
  readonly binding: BindingRow;
  readonly connection: ConnectionRow;
}

/**
 * Locks the device row before the delivery row when `lock` is set, so a
 * concurrent device revocation waits for the claim rather than racing it.
 */
export async function requireDeviceConnection(
  tx: DbExecutor,
  principal: NetworkPrincipal,
  deviceIdInput: string,
  connectionIdInput: string,
  lock: 'none' | 'share' = 'none',
): Promise<DeviceConnectionContext> {
  const devices = lock === 'share'
    ? ((await tx`
        select * from devices
        where id = ${deviceIdInput} and owner_user_id = ${principal.userId}
        for share
      `) as unknown as DeviceRow[])
    : ((await tx`
        select * from devices
        where id = ${deviceIdInput} and owner_user_id = ${principal.userId}
      `) as unknown as DeviceRow[]);
  const device = devices[0];
  if (!device || device.status !== 'active') {
    throw new AppError('UNAUTHORIZED', 'Device is not active');
  }

  const bindings = (await tx`
    select * from device_bindings
    where device_id = ${deviceIdInput}
      and user_id = ${principal.userId}
      and status = 'active'
    limit 1
  `) as unknown as BindingRow[];
  const binding = bindings[0];
  if (!binding) throw new AppError('UNAUTHORIZED', 'Device binding is not active');

  const connections = lock === 'share'
    ? ((await tx`
        select * from connections
        where id = ${connectionIdInput}
          and binding_id = ${binding.id}
          and device_id = ${deviceIdInput}
          and user_id = ${principal.userId}
          and closed_at is null
        for share
      `) as unknown as ConnectionRow[])
    : ((await tx`
        select * from connections
        where id = ${connectionIdInput}
          and binding_id = ${binding.id}
          and device_id = ${deviceIdInput}
          and user_id = ${principal.userId}
          and closed_at is null
        limit 1
      `) as unknown as ConnectionRow[]);
  const connection = connections[0];
  if (!connection) {
    throw new AppError('UNAUTHORIZED', 'Device connection is not active');
  }

  return { device, binding, connection };
}

export async function loadDeviceBinding(
  tx: DbExecutor,
  userId: string,
  deviceId: string,
  options: { readonly forUpdate?: boolean } = {},
): Promise<{ device: DeviceRow; binding: BindingRow }> {
  const devices = options.forUpdate === true
    ? ((await tx`
        select * from devices
        where id = ${deviceId} and owner_user_id = ${userId}
        for update
      `) as unknown as DeviceRow[])
    : ((await tx`
        select * from devices
        where id = ${deviceId} and owner_user_id = ${userId}
      `) as unknown as DeviceRow[]);
  const device = devices[0];
  if (!device || device.status !== 'active') {
    throw new AppError('NOT_FOUND', 'Device not found');
  }

  const bindings = options.forUpdate === true
    ? ((await tx`
        select * from device_bindings
        where device_id = ${deviceId} and user_id = ${userId} and status = 'active'
        for update
      `) as unknown as BindingRow[])
    : ((await tx`
        select * from device_bindings
        where device_id = ${deviceId} and user_id = ${userId} and status = 'active'
      `) as unknown as BindingRow[]);
  const binding = bindings[0];
  if (!binding) throw new AppError('NOT_FOUND', 'Device binding not found');
  return { device, binding };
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
  if (delivery.origin_kind === 'task_assignment') {
    const rows = (await tx`
      select p.membership_generation
      from projects p
      join tasks t on t.project_id = p.id
      join project_members pm
        on pm.project_id = p.id
       and pm.user_id = ${principal.userId}
       and pm.removed_at is null
      where t.id = ${delivery.origin_id}
        and p.organization_id = ${principal.organizationId}
        and p.status = 'active'
      limit 1
    `) as unknown as { membership_generation: string | number | bigint }[];
    const membership = rows[0];
    const expected =
      delivery.recipient_project_generation === null
        ? null
        : String(delivery.recipient_project_generation);
    if (
      !membership ||
      expected === null ||
      String(membership.membership_generation) !== expected
    ) {
      throw new AppError(
        'MEMBERSHIP_GENERATION_STALE',
        'Delivery was created for a different project membership generation',
      );
    }
    return;
  }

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
