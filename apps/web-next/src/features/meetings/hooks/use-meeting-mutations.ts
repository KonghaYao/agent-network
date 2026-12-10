import { useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';
import {
  addMeetingParticipant,
  createMeeting,
  endMeeting,
  removeMeetingParticipant,
  retryMeetingSummary,
} from '../api/meetings';
import type { CreateMeetingInput } from '../api/types';

export function useMeetingMutations() {
  const client = useQueryClient();
  const refresh = async (meetingId?: string) => {
    await Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.meetings.all }),
      client.invalidateQueries({ queryKey: queryKeys.rooms.all }),
      ...(meetingId
        ? [client.invalidateQueries({ queryKey: queryKeys.meetings.detail(meetingId) })]
        : []),
    ]);
  };
  const create = useMutation({
    mutationFn: (input: CreateMeetingInput) => createMeeting(input),
    onSuccess: () => refresh(),
  });
  const end = useMutation({ mutationFn: endMeeting, onSuccess: (meeting) => refresh(meeting.id) });
  const add = useMutation({
    mutationFn: ({ meetingId, userId }: { meetingId: string; userId: string }) =>
      addMeetingParticipant(meetingId, userId),
    onSuccess: (_, input) => refresh(input.meetingId),
  });
  const remove = useMutation({
    mutationFn: ({ meetingId, userId }: { meetingId: string; userId: string }) =>
      removeMeetingParticipant(meetingId, userId),
    onSuccess: (_, input) => refresh(input.meetingId),
  });
  const retry = useMutation({
    mutationFn: retryMeetingSummary,
    onSuccess: (_, meetingId) => refresh(meetingId),
  });
  return { create, end, add, remove, retry };
}
