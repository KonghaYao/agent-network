import type { ProjectRole } from '@/lib/api/types';

export const PROJECT_ROLES: readonly ProjectRole[] = ['owner', 'admin', 'member', 'viewer'];

export const PROJECT_ROLE_LABELS: Readonly<Record<ProjectRole, string>> = {
  owner: '所有者',
  admin: '管理员',
  member: '成员',
  viewer: '只读',
};

export function roleLabel(role: ProjectRole): string {
  return PROJECT_ROLE_LABELS[role];
}

export function hasProjectWriteScope(scopes: readonly string[]): boolean {
  return scopes.includes('task:write');
}

/** Owners and admins may manage members, but the scope is checked again here. */
export function canManageMembers(role: ProjectRole, scopes: readonly string[]): boolean {
  return (role === 'owner' || role === 'admin') && hasProjectWriteScope(scopes);
}

export function canManageMemberRow(actorRole: ProjectRole, targetRole: ProjectRole): boolean {
  if (actorRole === 'owner') return true;
  if (actorRole === 'admin') return targetRole === 'member' || targetRole === 'viewer';
  return false;
}

/**
 * Admins only see member/viewer targets and options; owners can change every
 * row, except that the final owner cannot be demoted.
 */
export function assignableRoles(
  actorRole: ProjectRole,
  targetRole: ProjectRole,
  lastOwner: boolean,
): readonly ProjectRole[] {
  if (!canManageMemberRow(actorRole, targetRole)) return [];
  if (actorRole === 'admin') return ['member', 'viewer'];
  return lastOwner ? ['owner'] : PROJECT_ROLES;
}

export function assignableInviteRoles(actorRole: ProjectRole): readonly ProjectRole[] {
  return actorRole === 'owner' ? PROJECT_ROLES : ['member', 'viewer'];
}

export function canRemoveMember(
  actorRole: ProjectRole,
  targetRole: ProjectRole,
  ownerCount: number,
  isSelf: boolean,
): boolean {
  if (isSelf) return false;
  if (actorRole === 'owner') {
    return targetRole !== 'owner' || ownerCount > 1;
  }
  if (actorRole === 'admin') {
    return targetRole === 'member' || targetRole === 'viewer';
  }
  return false;
}

export function countOwners(members: readonly { readonly role: ProjectRole }[]): number {
  return members.filter((member) => member.role === 'owner').length;
}

export function isLastOwner(member: { readonly role: ProjectRole }, ownerCount: number): boolean {
  return member.role === 'owner' && ownerCount <= 1;
}
