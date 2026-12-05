import { AppError } from '@webots/contracts';

export type ProjectRole = 'owner' | 'admin' | 'member' | 'viewer';
export type ProjectStatus = 'active' | 'archived';

export interface ProjectView {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: ProjectStatus;
  readonly createdBy: string;
  readonly membershipGeneration: string;
  readonly role: ProjectRole;
  readonly memberCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectMemberView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly role: ProjectRole;
  readonly joinedAt: string;
}

export interface ProjectRoomView {
  readonly roomId: string;
  readonly roomKind: 'group';
  readonly title: string | null;
  readonly linkedAt: string;
}

export interface ProjectDetailView {
  readonly project: ProjectView;
  readonly members: readonly ProjectMemberView[];
  readonly rooms: readonly ProjectRoomView[];
}

export interface ProjectInvitationView {
  readonly id: string;
  readonly projectId: string;
  readonly inviterUserId: string;
  readonly inviterDisplayName: string;
  readonly inviteeUserId: string;
  readonly inviteeDisplayName: string;
  readonly role: ProjectRole;
  readonly status: ProjectInvitationStatus;
  readonly createdAt: string;
  readonly expiresAt: string | null;
}

export type ProjectInvitationStatus =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'cancelled'
  | 'expired';

export interface CreateProjectGroupInput {
  readonly title?: string | null;
  /** Defaults to every project member when omitted. */
  readonly memberUserIds?: readonly string[];
}

export interface CreateProjectInput {
  readonly requestId?: string;
  readonly name: string;
  readonly description?: string | null;
  readonly memberUserIds?: readonly string[];
  readonly createGroup?: CreateProjectGroupInput;
  readonly linkRoomId?: string;
}

export interface CreateProjectResult {
  readonly project: ProjectDetailView;
  readonly replayed: boolean;
}

export interface InviteProjectMemberInput {
  readonly inviteeUserId: string;
  readonly role?: ProjectRole;
  readonly expiresInSeconds?: number;
}


export const PROJECT_ROLES: readonly ProjectRole[] = ['owner', 'admin', 'member', 'viewer'];

export function parseProjectRole(value: unknown, field = 'role'): ProjectRole {
  if (typeof value !== 'string' || !PROJECT_ROLES.includes(value as ProjectRole)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be owner, admin, member or viewer`);
  }
  return value as ProjectRole;
}
