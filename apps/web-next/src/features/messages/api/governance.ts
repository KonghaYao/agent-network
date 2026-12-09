import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import { queryKeys } from '@/lib/query/keys';
import type {
  DissolveRoomResult,
  GroupHistoryPolicy,
  GroupJoinPolicy,
  GroupMemberPolicy,
  InviteRoomMemberResult,
  RoomDetail,
  RoomInvitation,
  RoomInvitationStatus,
  RoomJoinRequest,
  RoomJoinRequestStatus,
  TransferRoomOwnershipResult,
} from './types';

export interface RoomPolicyPatch {
  readonly memberMessage?: GroupMemberPolicy;
  readonly memberInvite?: GroupMemberPolicy;
  readonly memberHistory?: GroupHistoryPolicy;
  readonly memberJoin?: GroupJoinPolicy;
  readonly memberProfile?: GroupMemberPolicy;
  readonly memberMentionAll?: GroupMemberPolicy;
  readonly expectedPolicyRevision: string;
}

export interface SetRoomPolicyResponse {
  readonly room: RoomDetail;
  readonly affectedMemberCount: number;
}

export interface SetRoomAnnouncementResponse {
  readonly room: RoomDetail;
  readonly cleared: boolean;
}

function roomPath(roomId: string): string {
  return `/api/network/rooms/${encodeURIComponent(roomId)}`;
}

export async function listMyInvitations(
  status: RoomInvitationStatus = 'pending',
): Promise<readonly RoomInvitation[]> {
  const params = new URLSearchParams({ status });
  const body = await apiRequest<{ invitations: RoomInvitation[] }>(
    `/api/network/invitations?${params.toString()}`,
  );
  return body.invitations;
}

export async function acceptInvitation(invitationId: string): Promise<RoomDetail> {
  const body = await apiRequest<{ room: RoomDetail }>(
    `/api/network/invitations/${encodeURIComponent(invitationId)}/accept`,
    { method: 'POST' },
  );
  return body.room;
}

export async function declineInvitation(invitationId: string): Promise<RoomInvitation> {
  const body = await apiRequest<{ invitation: RoomInvitation }>(
    `/api/network/invitations/${encodeURIComponent(invitationId)}/decline`,
    { method: 'POST' },
  );
  return body.invitation;
}

export async function listRoomInvitations(
  roomId: string,
  status: RoomInvitationStatus = 'pending',
): Promise<readonly RoomInvitation[]> {
  const params = new URLSearchParams({ status });
  const body = await apiRequest<{ invitations: RoomInvitation[] }>(
    `${roomPath(roomId)}/invitations?${params.toString()}`,
  );
  return body.invitations;
}

export async function inviteRoomMember(
  roomId: string,
  inviteeUserId: string,
  role: 'admin' | 'member' = 'member',
): Promise<InviteRoomMemberResult> {
  return apiRequest<InviteRoomMemberResult>(`${roomPath(roomId)}/invitations`, {
    method: 'POST',
    body: JSON.stringify({ inviteeUserId, role }),
  });
}

export async function cancelRoomInvitation(invitationId: string): Promise<RoomInvitation> {
  const body = await apiRequest<{ invitation: RoomInvitation }>(
    `/api/network/invitations/${encodeURIComponent(invitationId)}/cancel`,
    { method: 'POST' },
  );
  return body.invitation;
}

export async function listJoinRequests(
  roomId: string,
  status: RoomJoinRequestStatus = 'pending',
): Promise<readonly RoomJoinRequest[]> {
  const params = new URLSearchParams({ status });
  const body = await apiRequest<{ requests: RoomJoinRequest[] }>(
    `${roomPath(roomId)}/join-requests?${params.toString()}`,
  );
  return body.requests;
}

export async function approveJoinRequest(roomId: string, requestId: string): Promise<void> {
  await apiRequest<{ member: unknown }>(
    `${roomPath(roomId)}/join-requests/${encodeURIComponent(requestId)}/approve`,
    { method: 'POST' },
  );
}

export async function rejectJoinRequest(
  roomId: string,
  requestId: string,
): Promise<RoomJoinRequest> {
  const body = await apiRequest<{ request: RoomJoinRequest }>(
    `${roomPath(roomId)}/join-requests/${encodeURIComponent(requestId)}/reject`,
    { method: 'POST' },
  );
  return body.request;
}

export async function setRoomMemberRole(
  roomId: string,
  userId: string,
  role: 'admin' | 'member',
  expectedRoleRevision?: string,
): Promise<void> {
  await apiRequest<{ member: unknown }>(
    `${roomPath(roomId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        role,
        ...(expectedRoleRevision === undefined ? {} : { expectedRoleRevision }),
      }),
    },
  );
}

export function setRoomPolicies(
  roomId: string,
  patch: RoomPolicyPatch,
): Promise<SetRoomPolicyResponse> {
  return apiRequest<SetRoomPolicyResponse>(`${roomPath(roomId)}/policies`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function setRoomAnnouncement(
  roomId: string,
  announcement: string,
  expectedAnnouncementRevision: string,
): Promise<SetRoomAnnouncementResponse> {
  return apiRequest<SetRoomAnnouncementResponse>(`${roomPath(roomId)}/announcement`, {
    method: 'PATCH',
    body: JSON.stringify({ announcement, expectedAnnouncementRevision }),
  });
}

export async function removeRoomMember(roomId: string, userId: string): Promise<void> {
  await apiRequest<{ ok: boolean }>(`${roomPath(roomId)}/members/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
}

export function transferRoomOwnership(
  roomId: string,
  targetUserId: string,
): Promise<TransferRoomOwnershipResult> {
  return apiRequest<TransferRoomOwnershipResult>(`${roomPath(roomId)}/transfer`, {
    method: 'POST',
    body: JSON.stringify({ targetUserId }),
  });
}

export function dissolveRoom(roomId: string): Promise<DissolveRoomResult> {
  return apiRequest<DissolveRoomResult>(`${roomPath(roomId)}/dissolve`, { method: 'POST' });
}

export function myInvitationsQueryOptions(enabled = true) {
  return queryOptions({
    queryKey: queryKeys.invitations.mine(),
    queryFn: () => listMyInvitations('pending'),
    staleTime: 15_000,
    refetchInterval: 30_000,
    enabled,
  });
}

export function roomInvitationsQueryOptions(roomId: string, enabled = true) {
  return queryOptions({
    queryKey: queryKeys.invitations.room(roomId),
    queryFn: () => listRoomInvitations(roomId, 'pending'),
    staleTime: 15_000,
    enabled,
  });
}

export function roomJoinRequestsQueryOptions(roomId: string, enabled = true) {
  return queryOptions({
    queryKey: queryKeys.joinRequests.room(roomId),
    queryFn: () => listJoinRequests(roomId, 'pending'),
    staleTime: 15_000,
    enabled,
  });
}
