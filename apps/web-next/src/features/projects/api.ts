import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import type {
  ActivityView,
  CreateProjectResult,
  ProjectDetailView,
  ProjectInvitationView,
  ProjectMemberView,
  ProjectRole,
  ProjectsResponse,
} from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

const ACTIVITY_LIMIT = 100;
const TASK_ACTIVITY_LIMIT = 30;

export function fetchProjects(): Promise<ProjectsResponse> {
  return apiRequest<ProjectsResponse>('/api/projects');
}

export const projectsQueryOptions = queryOptions({
  queryKey: queryKeys.projects.list(),
  queryFn: fetchProjects,
  staleTime: 30_000,
});

export function fetchProject(projectId: string): Promise<ProjectDetailView> {
  return apiRequest<ProjectDetailView>(`/api/projects/${encodeURIComponent(projectId)}`);
}

export function projectDetailQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.projects.detail(projectId),
    queryFn: () => fetchProject(projectId),
    staleTime: 30_000,
  });
}

export function fetchProjectInvitations(
  projectId: string,
): Promise<readonly ProjectInvitationView[]> {
  return apiRequest<{ invitations: readonly ProjectInvitationView[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/invitations`,
  ).then((body) => body.invitations);
}

export function projectInvitationsQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.projects.invitations(projectId),
    queryFn: () => fetchProjectInvitations(projectId),
    staleTime: 15_000,
  });
}

export function fetchProjectActivity(
  projectId: string,
  limit = ACTIVITY_LIMIT,
  taskId: string | null = null,
): Promise<readonly ActivityView[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (taskId !== null) params.set('taskId', taskId);
  return apiRequest<{ activity: readonly ActivityView[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/activity?${params.toString()}`,
  ).then((body) => body.activity);
}

export function projectActivityQueryOptions(projectId: string, limit = ACTIVITY_LIMIT) {
  return queryOptions({
    queryKey: queryKeys.projects.activity(projectId, limit),
    queryFn: () => fetchProjectActivity(projectId, limit),
    staleTime: 20_000,
    refetchOnWindowFocus: true,
  });
}

export function projectTaskActivityQueryOptions(
  projectId: string,
  taskId: string,
  limit = TASK_ACTIVITY_LIMIT,
) {
  return queryOptions({
    queryKey: queryKeys.projects.activity(projectId, limit, taskId),
    queryFn: () => fetchProjectActivity(projectId, limit, taskId),
    staleTime: 15_000,
  });
}

export interface InviteProjectMemberInput {
  readonly inviteeUserId: string;
  readonly role: ProjectRole;
}

export function inviteProjectMember(
  projectId: string,
  input: InviteProjectMemberInput,
): Promise<ProjectInvitationView> {
  return apiRequest<{ invitation: ProjectInvitationView }>(
    `/api/projects/${encodeURIComponent(projectId)}/invitations`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  ).then((body) => body.invitation);
}

export function changeProjectMemberRole(
  projectId: string,
  userId: string,
  role: ProjectRole,
): Promise<ProjectMemberView> {
  return apiRequest<{ member: ProjectMemberView }>(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    },
  ).then((body) => body.member);
}

export function removeProjectMember(projectId: string, userId: string): Promise<void> {
  return apiRequest<{ ok: true }>(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  ).then(() => undefined);
}

export function acceptProjectInvitation(
  projectId: string,
  invitationId: string,
): Promise<ProjectMemberView> {
  return apiRequest<{ member: ProjectMemberView }>(
    `/api/projects/${encodeURIComponent(projectId)}/invitations/${encodeURIComponent(
      invitationId,
    )}/accept`,
    { method: 'POST' },
  ).then((body) => body.member);
}

export interface CreateProjectInput {
  readonly requestId: string;
  readonly name: string;
  readonly description?: string;
  readonly memberUserIds?: readonly string[];
  readonly createGroup?: {
    readonly title?: string | null;
    readonly memberUserIds?: readonly string[];
  };
}

/**
 * The request id makes retries idempotent: the same payload replays the first
 * result instead of creating a second project.
 */
export function createProject(input: CreateProjectInput): Promise<CreateProjectResult> {
  return apiRequest<CreateProjectResult>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
