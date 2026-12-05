import type { DbExecutor } from '@webots/db';
import type { ProjectRole } from '@webots/project';
import { bindingNotFound, forbiddenBinding } from './sql.ts';
import { bindingView, type BindingRow } from './views.ts';
import type { CoordinatorBinding } from './contracts.ts';

export interface BindingAccessState {
  readonly binding: CoordinatorBinding;
  readonly projectStatus: string;
  readonly organizationStatus: string;
  readonly requesterUserStatus: string;
  readonly coordinatorUserStatus: string;
  readonly requesterOrganizationStatus: string | null;
  readonly coordinatorOrganizationStatus: string | null;
  readonly requesterProjectRole: ProjectRole | null;
  readonly coordinatorProjectRole: ProjectRole | null;
  readonly coordinatorDisplayName: string | null;
  readonly organizationName: string | null;
  readonly coordinatorRoles: readonly string[] | null;
  readonly coordinatorRuntimeKind: string | null;
  readonly coordinatorRuntimeRef: string | null;
  readonly roomKind: string;
  readonly roomStatus: string;
  readonly directUserLow: string | null;
  readonly directUserHigh: string | null;
  readonly requesterRoomMember: boolean;
  readonly coordinatorRoomMember: boolean;
}

interface BindingAccessRow extends BindingRow {
  readonly project_status: string;
  readonly organization_status: string;
  readonly requester_user_status: string;
  readonly coordinator_user_status: string;
  readonly requester_organization_status: string | null;
  readonly coordinator_organization_status: string | null;
  readonly requester_project_role: ProjectRole | null;
  readonly coordinator_project_role: ProjectRole | null;
  readonly coordinator_display_name: string | null;
  readonly organization_name: string | null;
  readonly coordinator_roles: string[] | null;
  readonly coordinator_runtime_kind: string | null;
  readonly coordinator_runtime_ref: string | null;
  readonly room_kind: string;
  readonly room_status: string;
  readonly direct_user_low: string | null;
  readonly direct_user_high: string | null;
  readonly requester_room_member: boolean;
  readonly coordinator_room_member: boolean;
}

export async function loadBinding(
  tx: DbExecutor,
  bindingId: string,
  forUpdate = false,
): Promise<CoordinatorBinding> {
  const rows = forUpdate
    ? ((await tx`
        select * from coordinator_bindings where id = ${bindingId} for update
      `) as unknown as BindingRow[])
    : ((await tx`
        select * from coordinator_bindings where id = ${bindingId}
      `) as unknown as BindingRow[]);
  const row = rows[0];
  if (!row) throw bindingNotFound();
  return bindingView(row);
}

export async function findActiveBinding(
  tx: DbExecutor,
  projectId: string,
  requestingUserId: string,
): Promise<CoordinatorBinding | null> {
  const rows = (await tx`
    select * from coordinator_bindings
    where project_id = ${projectId}
      and requesting_user_id = ${requestingUserId}
      and status <> 'revoked'
    order by created_at, id
    limit 1
  `) as unknown as BindingRow[];
  const row = rows[0];
  return row === undefined ? null : bindingView(row);
}

/**
 * Token verification reads every dependency in one statement. Callers decide
 * whether a missing binding is an authentication failure (token) or NOT_FOUND
 * (administrative lookup); the state itself is never cached across requests.
 */
export async function loadBindingAccess(
  tx: DbExecutor,
  bindingId: string,
): Promise<BindingAccessState | null> {
  const rows = (await tx`
    select
      b.*,
      p.status as project_status,
      o.status as organization_status,
      ru.status as requester_user_status,
      cu.status as coordinator_user_status,
      rom.status as requester_organization_status,
      com.status as coordinator_organization_status,
      rpm.role as requester_project_role,
      cpm.role as coordinator_project_role,
      cu.display_name as coordinator_display_name,
      o.name as organization_name,
      com.roles as coordinator_roles,
      cap.runtime_kind as coordinator_runtime_kind,
      cap.runtime_ref as coordinator_runtime_ref,
      r.kind as room_kind,
      r.status as room_status,
      r.direct_user_low,
      r.direct_user_high,
      exists (
        select 1 from room_memberships rm
        where rm.room_id = b.direct_room_id
          and rm.user_id = b.requesting_user_id
          and rm.left_at is null
      ) as requester_room_member,
      exists (
        select 1 from room_memberships rm
        where rm.room_id = b.direct_room_id
          and rm.user_id = b.coordinator_user_id
          and rm.left_at is null
      ) as coordinator_room_member
    from coordinator_bindings b
    join projects p on p.id = b.project_id
    join organizations o on o.id = b.organization_id
    join users ru on ru.id = b.requesting_user_id
    join users cu on cu.id = b.coordinator_user_id
    join rooms r on r.id = b.direct_room_id
    left join organization_members rom
      on rom.organization_id = b.organization_id
     and rom.user_id = b.requesting_user_id
    left join organization_members com
      on com.organization_id = b.organization_id
     and com.user_id = b.coordinator_user_id
    left join project_members rpm
      on rpm.project_id = b.project_id
     and rpm.user_id = b.requesting_user_id
     and rpm.removed_at is null
    left join project_members cpm
      on cpm.project_id = b.project_id
     and cpm.user_id = b.coordinator_user_id
     and cpm.removed_at is null
    left join agent_profiles cap on cap.user_id = b.coordinator_user_id
    where b.id = ${bindingId}
  `) as unknown as BindingAccessRow[];
  const row = rows[0];
  if (!row) return null;
  return {
    binding: bindingView(row),
    projectStatus: row.project_status,
    organizationStatus: row.organization_status,
    requesterUserStatus: row.requester_user_status,
    coordinatorUserStatus: row.coordinator_user_status,
    requesterOrganizationStatus: row.requester_organization_status,
    coordinatorOrganizationStatus: row.coordinator_organization_status,
    requesterProjectRole: row.requester_project_role,
    coordinatorProjectRole: row.coordinator_project_role,
    coordinatorDisplayName: row.coordinator_display_name,
    organizationName: row.organization_name,
    coordinatorRoles: row.coordinator_roles,
    coordinatorRuntimeKind: row.coordinator_runtime_kind,
    coordinatorRuntimeRef: row.coordinator_runtime_ref,
    roomKind: row.room_kind,
    roomStatus: row.room_status,
    directUserLow: row.direct_user_low,
    directUserHigh: row.direct_user_high,
    requesterRoomMember: row.requester_room_member,
    coordinatorRoomMember: row.coordinator_room_member,
  };
}

/** Every dependency is re-checked on each request; none of these checks is cached. */
export function assertBindingAccess(state: BindingAccessState): void {
  if (state.binding.status !== 'active') throw forbiddenBinding();
  if (state.projectStatus !== 'active' || state.organizationStatus !== 'active') {
    throw forbiddenBinding();
  }
  if (state.requesterUserStatus !== 'active' || state.coordinatorUserStatus !== 'active') {
    throw forbiddenBinding();
  }
  if (
    state.requesterOrganizationStatus !== 'active' ||
    state.coordinatorOrganizationStatus !== 'active'
  ) {
    throw forbiddenBinding();
  }
  if (state.requesterProjectRole === null || state.coordinatorProjectRole === null) {
    throw forbiddenBinding();
  }
  if (state.coordinatorDisplayName === null || state.organizationName === null) {
    throw forbiddenBinding();
  }
  if (state.roomKind !== 'direct' || state.roomStatus !== 'active') {
    throw forbiddenBinding();
  }
  const [low, high] = [state.binding.requestingUserId, state.binding.coordinatorUserId].sort();
  if (state.directUserLow !== low || state.directUserHigh !== high) {
    throw forbiddenBinding();
  }
  if (!state.requesterRoomMember || !state.coordinatorRoomMember) {
    throw forbiddenBinding();
  }
}
