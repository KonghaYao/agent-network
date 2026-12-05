import { AppError, type RepresentativeScope } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type { FileSpaceStatus, FileSpaceView, FileSpacePurpose } from './contracts.ts';
import { dateString, requiredDateString } from './helpers.ts';

export type ProjectRole = 'owner' | 'admin' | 'member' | 'viewer';

const PROJECT_ROLE_RANK: Readonly<Record<ProjectRole, number>> = {
  viewer: 0,
  member: 1,
  admin: 2,
  owner: 3,
};

function effectiveProjectRole(
  coordinatorRole: ProjectRole,
  requesterRole: ProjectRole,
): ProjectRole {
  return PROJECT_ROLE_RANK[coordinatorRole] <= PROJECT_ROLE_RANK[requesterRole]
    ? coordinatorRole
    : requesterRole;
}

function assertRepresentativeProject(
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
      'Representative scope does not allow access to this project library',
    );
  }
}

export interface FileSpaceRow {
  readonly id: string;
  readonly organization_id: string;
  readonly project_id: string | null;
  readonly room_id: string | null;
  readonly purpose: FileSpacePurpose;
  readonly acd_space_id: string | null;
  readonly template: string[];
  readonly status: FileSpaceStatus;
  readonly request_key: string;
  readonly last_error: string | null;
  readonly ready_at: Date | string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

export interface FileSpaceAccess {
  readonly space: FileSpaceRow;
  readonly role: ProjectRole;
}

export interface ProjectProvisioningRow {
  readonly id: string;
  readonly organization_id: string;
  readonly name: string;
  readonly status: string;
}

export function spaceView(row: FileSpaceRow): FileSpaceView {
  return {
    id: row.id,
    projectId: row.project_id,
    roomId: row.room_id,
    organizationId: row.organization_id,
    purpose: row.purpose,
    status: row.status,
    template: [...row.template],
    readyAt: dateString(row.ready_at),
    lastError: row.last_error,
    createdAt: requiredDateString(row.created_at),
    updatedAt: requiredDateString(row.updated_at),
  };
}

/**
 * Project libraries are visible only to active members of an active project in
 * the caller's organization. A missing row and a missing membership are both
 * NOT_FOUND so the API never confirms that a project exists.
 */
export async function loadProjectLibrary(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  projectId: string,
  forUpdate = false,
  representative: RepresentativeScope | null = null,
): Promise<FileSpaceAccess> {
  if (representative !== null) {
    assertRepresentativeProject(representative, userId, organizationId, projectId);
  }
  const requesterId = representative?.requestingUserId ?? userId;
  const rows = forUpdate
    ? ((await tx`
        select fs.*, pm.role, rpm.role as requester_role
        from file_spaces fs
        join projects p
          on p.id = fs.project_id and p.organization_id = fs.organization_id
         and p.status = 'active'
        join project_members pm
          on pm.project_id = fs.project_id and pm.user_id = ${userId}
         and pm.removed_at is null
        left join project_members rpm
          on rpm.project_id = fs.project_id and rpm.user_id = ${requesterId}
         and rpm.removed_at is null
        where fs.project_id = ${projectId}
          and fs.organization_id = ${organizationId}
          and fs.purpose = 'library'
        for update of fs
      `) as unknown as (FileSpaceRow & {
        role: ProjectRole;
        requester_role: ProjectRole | null;
      })[])
    : ((await tx`
        select fs.*, pm.role, rpm.role as requester_role
        from file_spaces fs
        join projects p
          on p.id = fs.project_id and p.organization_id = fs.organization_id
         and p.status = 'active'
        join project_members pm
          on pm.project_id = fs.project_id and pm.user_id = ${userId}
         and pm.removed_at is null
        left join project_members rpm
          on rpm.project_id = fs.project_id and rpm.user_id = ${requesterId}
         and rpm.removed_at is null
        where fs.project_id = ${projectId}
          and fs.organization_id = ${organizationId}
          and fs.purpose = 'library'
      `) as unknown as (FileSpaceRow & {
        role: ProjectRole;
        requester_role: ProjectRole | null;
      })[]);
  const row = rows[0];
  if (row === undefined) throw libraryNotFound();
  if (representative !== null && row.requester_role === null) throw libraryNotFound();
  const role =
    representative === null || row.requester_role === null
      ? row.role
      : effectiveProjectRole(row.role, row.requester_role);
  return { space: row, role };
}

export async function loadLibraryById(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  spaceId: string,
  representative: RepresentativeScope | null = null,
): Promise<FileSpaceAccess> {
  const requesterId = representative?.requestingUserId ?? userId;
  const rows = (await tx`
    select fs.*, pm.role, rpm.role as requester_role
    from file_spaces fs
    join projects p
      on p.id = fs.project_id and p.organization_id = fs.organization_id
     and p.status = 'active'
    join project_members pm
      on pm.project_id = fs.project_id and pm.user_id = ${userId}
     and pm.removed_at is null
    left join project_members rpm
      on rpm.project_id = fs.project_id and rpm.user_id = ${requesterId}
     and rpm.removed_at is null
    where fs.id = ${spaceId}
      and fs.organization_id = ${organizationId}
      and fs.purpose = 'library'
  `) as unknown as (FileSpaceRow & {
    role: ProjectRole;
    requester_role: ProjectRole | null;
  })[];
  const row = rows[0];
  if (row === undefined) throw libraryNotFound();
  if (representative !== null) {
    if (
      row.project_id !== representative.projectId ||
      representative.organizationId !== organizationId ||
      representative.coordinatorUserId !== userId
    ) {
      throw libraryNotFound();
    }
    if (row.requester_role === null) throw libraryNotFound();
  }
  const role =
    representative === null || row.requester_role === null
      ? row.role
      : effectiveProjectRole(row.role, row.requester_role);
  return { space: row, role };
}

export async function listAccessibleLibraries(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  representative: RepresentativeScope | null = null,
): Promise<FileSpaceAccess[]> {
  const requesterId = representative?.requestingUserId ?? userId;
  const projectId = representative?.projectId ?? null;
  if (representative !== null && representative.coordinatorUserId !== userId) {
    return [];
  }
  const rows = (await tx`
    select fs.*, pm.role, rpm.role as requester_role
    from file_spaces fs
    join projects p
      on p.id = fs.project_id and p.organization_id = fs.organization_id
     and p.status = 'active'
    join project_members pm
      on pm.project_id = fs.project_id and pm.user_id = ${userId}
     and pm.removed_at is null
    left join project_members rpm
      on rpm.project_id = fs.project_id and rpm.user_id = ${requesterId}
     and rpm.removed_at is null
    where fs.organization_id = ${organizationId}
      and fs.purpose = 'library'
      and (${projectId}::uuid is null or fs.project_id = ${projectId}::uuid)
      and (${representative === null} or rpm.role is not null)
    order by p.updated_at desc, fs.id
  `) as unknown as (FileSpaceRow & {
    role: ProjectRole;
    requester_role: ProjectRole | null;
  })[];
  return rows.map((row) => ({
    space: row,
    role:
      representative === null || row.requester_role === null
        ? row.role
        : effectiveProjectRole(row.role, row.requester_role),
  }));
}

export async function assertProjectMember(
  tx: DbExecutor,
  userId: string,
  organizationId: string,
  projectId: string,
  representative: RepresentativeScope | null = null,
): Promise<void> {
  if (representative !== null) {
    assertRepresentativeProject(representative, userId, organizationId, projectId);
  }
  const requesterId = representative?.requestingUserId ?? userId;
  const rows = (await tx`
    select 1
    from projects p
    join project_members pm
      on pm.project_id = p.id and pm.user_id = ${userId} and pm.removed_at is null
    join project_members rpm
      on rpm.project_id = p.id and rpm.user_id = ${requesterId} and rpm.removed_at is null
    where p.id = ${projectId}
      and p.organization_id = ${organizationId}
      and p.status = 'active'
    limit 1
  `) as unknown as { '?column?': number }[];
  if (rows.length === 0) throw libraryNotFound();
}

export async function loadProjectForProvisioning(
  tx: DbExecutor,
  projectId: string,
): Promise<ProjectProvisioningRow | null> {
  const rows = (await tx`
    select id, organization_id, name, status
    from projects
    where id = ${projectId}
    limit 1
  `) as unknown as ProjectProvisioningRow[];
  return rows[0] ?? null;
}

export async function loadProjectMemberIds(
  tx: DbExecutor,
  projectId: string,
): Promise<string[]> {
  const rows = (await tx`
    select user_id from project_members
    where project_id = ${projectId} and removed_at is null
    order by joined_at, user_id
  `) as unknown as { user_id: string }[];
  return rows.map((row) => row.user_id);
}

/** ACD roles are space-wide; project viewers stay readers, everyone else writes. */
export function acdRoleForProjectRole(role: ProjectRole): 'reader' | 'writer' {
  return role === 'viewer' ? 'reader' : 'writer';
}

export function requireLibraryWriter(access: FileSpaceAccess): void {
  if (access.role === 'viewer') {
    throw new AppError('FORBIDDEN', 'Project role does not allow file writes');
  }
}

export function libraryNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Project library not found');
}
