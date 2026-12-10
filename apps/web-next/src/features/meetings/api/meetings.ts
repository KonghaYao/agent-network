import { apiRequest } from '@/lib/api/client';
import type {
  CreateMeetingInput,
  EligibleAgentsResponse,
  MeetingDetailView,
  MeetingResponse,
  MeetingView,
} from './types';

export interface MeetingPage {
  readonly meetings: readonly MeetingView[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export async function fetchMeetings(
  parentRoomId: string,
  status: 'active' | 'archived',
  cursor?: string | null,
): Promise<MeetingPage> {
  const params = new URLSearchParams({ parentRoomId, status, limit: '20' });
  if (cursor) params.set('cursor', cursor);
  return apiRequest<MeetingPage>(`/api/meetings?${params.toString()}`);
}

export async function fetchMeeting(meetingId: string): Promise<MeetingDetailView> {
  const result = await apiRequest<MeetingResponse>(
    `/api/meetings/${encodeURIComponent(meetingId)}`,
  );
  return result.meeting;
}

export async function fetchEligibleAgents(parentRoomId: string) {
  const result = await apiRequest<EligibleAgentsResponse>(
    `/api/meetings/eligible-agents?parentRoomId=${encodeURIComponent(parentRoomId)}`,
  );
  return result.agents;
}

export async function createMeeting(input: CreateMeetingInput): Promise<MeetingDetailView> {
  const result = await apiRequest<MeetingResponse>('/api/meetings', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return result.meeting;
}

export async function endMeeting(meetingId: string): Promise<MeetingDetailView> {
  const result = await apiRequest<MeetingResponse>(
    `/api/meetings/${encodeURIComponent(meetingId)}/end`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  return result.meeting;
}

export async function addMeetingParticipant(
  meetingId: string,
  userId: string,
): Promise<MeetingDetailView> {
  return (
    await apiRequest<MeetingResponse>(
      `/api/meetings/${encodeURIComponent(meetingId)}/participants`,
      {
        method: 'POST',
        body: JSON.stringify({ userId }),
      },
    )
  ).meeting;
}

export async function removeMeetingParticipant(
  meetingId: string,
  userId: string,
): Promise<MeetingDetailView> {
  return (
    await apiRequest<MeetingResponse>(
      `/api/meetings/${encodeURIComponent(meetingId)}/participants/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    )
  ).meeting;
}

export async function retryMeetingSummary(meetingId: string): Promise<MeetingDetailView> {
  return (
    await apiRequest<MeetingResponse>(
      `/api/meetings/${encodeURIComponent(meetingId)}/summary/retry`,
      { method: 'POST', body: JSON.stringify({}) },
    )
  ).meeting;
}
