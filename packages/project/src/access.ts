import { AppError, type RepresentativeScope } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type { ProjectRole } from './contracts.ts';
import { projectNotFound } from './sql.ts';

export interface ProjectRow {
  readonly id: string;
  readonly organization_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: 'active' | 'archived';
  readonly created_by: string;
  readonly membership_generation: string | number | bigint;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export interface ProjectMemberRow {
  readonly project_id: string;
  readonly user_id: string;
  readonly role: ProjectRole;
  readonly joined_at: Date;
  readonly removed_at: Date | null;
  readonly invited_by: string | null;
}

export interface ProjectAccess {
  readonly project: ProjectRow;
  readonly membership: ProjectMemberRow;
  readonly role: ProjectRole;
}

const PROJECT_ROLE_RANK: Readonly<Record<ProjectRole, number>> = {
  viewer: 0,
  member: 1,
  admin: 2,
  owner: 3,
};

/** The representative never gains a role the requester does not already have. */
export function effectiveProjectRole(
  coordinatorRole: ProjectRole,
  requesterRole: ProjectRole,
): ProjectRole {
  return PROJECT_ROLE_RANK[coordinatorRole] <= PROJECT_ROLE_RANK[requesterRole]
    ? coordinatorRole
    : requesterRole;
}

function assertRepresentativeTarget(
  representative: RepresentativeScope,
  userId: string,
  organizationId: string,
  projectId: string,
): void {
  if (
    representative.projectId !== projectId ||
    representative.organizationId !== organizationId ||
    representative.coordinatorUserId !== userId
  ) {
    throw new AppError(
      'FORBIDDEN',
      'Representative scope does not allow access to this project',
    );
  }
}

/**
 * Project visibility is membership-based: non-members receive NOT_FOUND so the
 * API does not confirm that a project exists. Role checks come afterwards.
 *
 * A representative caller (Coordinator) must also be an active member of the
 * requesting user, and receives the lower of the two project roles. Both
 * memberships are re-read on every call; a removed requester or Coordinator
 * fails closed immediately.
 */
export async function loadProjectAccess(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  projectId: string,
  forUpdate = false,
  representative: RepresentativeScope | null = null,
): Promise<ProjectAccess> {
  if (representative !== null) {
    assertRepresentativeTarget(representative, userId, organizationId, projectId);
  }

  const projects = forUpdate
    ? ((await tx`
        select * from projects
        where id = ${projectId}
          and organization_id = ${organizationId}
          and status = 'active'
        for update
      `) as unknown as ProjectRow[])
    : ((await tx`
        select * from projects
        where id = ${projectId}
          and organization_id = ${organizationId}
          and status = 'active'
      `) as unknown as ProjectRow[]);

  const project = projects[0];
  if (!project) throw projectNotFound();

  const memberIds =
    representative === null
      ? [userId]
      : [userId, representative.requestingUserId];
  const members = (await tx`
    select * from project_members
    where project_id = ${projectId}
      and user_id = any(${memberIds}::uuid[])
      and removed_at is null
    order by user_id
  `) as unknown as ProjectMemberRow[];
  const membership = members.find((row) => row.user_id === userId);
  if (!membership) throw projectNotFound();

  let role = membership.role;
  if (representative !== null) {
    const requester = members.find(
      (row) => row.user_id === representative.requestingUserId,
    );
    if (!requester) throw projectNotFound();
    role = effectiveProjectRole(membership.role, requester.role);
  }

  return { project, membership, role };
}

export function requireProjectRole(
  access: ProjectAccess,
  roles: readonly ProjectRole[],
): void {
  if (!roles.includes(access.role)) {
    throw new AppError('FORBIDDEN', 'Project role does not allow this action');
  }
}

export function isWriter(role: ProjectRole): boolean {
  return role !== 'viewer';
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
 * Project members must be active users in an active organization. Organization
 * membership is necessary but never grants project access by itself.
 */
export async function ensureActiveOrganizationMembers(
  tx: DbExecutor,
  organizationId: string,
  userIds: readonly string[],
  failure: 'FORBIDDEN' | 'TARGET_INVALID',
): Promise<Map<string, OrganizationUserRow>> {
  if (userIds.length === 0) return new Map();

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
        : 'Some users are not active members of this organization',
      { details: invalid.map((userId) => ({ field: 'userId', reason: `inactive:${userId}` })) },
    );
  }
  return byId;
}

export async function isActiveProjectMember(
  tx: DbExecutor,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const rows = (await tx`
    select 1 from project_members
    where project_id = ${projectId} and user_id = ${userId} and removed_at is null
    limit 1
  `) as unknown as { '?column?': number }[];
  return rows.length > 0;
}

export async function countActiveOwners(
  tx: DbExecutor,
  projectId: string,
): Promise<number> {
  const rows = (await tx`
    select count(*)::int as count from project_members
    where project_id = ${projectId} and role = 'owner' and removed_at is null
  `) as unknown as { count: number }[];
  return rows[0]?.count ?? 0;
}
