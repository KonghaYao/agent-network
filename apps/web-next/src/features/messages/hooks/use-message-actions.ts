import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { queryKeys } from '@/lib/query/keys';
import { ROOM_LIST_LIMIT } from '../api/rooms';
import { recallMessage } from '../api/messages';
import { TIMELINE_PAGE_SIZE } from '../api/query-options';
import type { ChatMessage, RoomPin } from '../api/types';
import { describeMessageActionError } from '../lib/message-actions';
import { replaceTimelineMessage, type TimelineData } from '../lib/timeline-cache';

/**
 * Recalls an owned/moderated message. The server clears the body, removes the
 * pin and cancels deliveries in one transaction; the timeline is patched with
 * the authoritative tombstone so replies update immediately.
 */
export function useRecallMessage(roomId: string) {
  const queryClient = useQueryClient();
  const timeline = queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE);

  return useMutation<ChatMessage, Error, string>({
    mutationFn: (messageId) => recallMessage(messageId),
    onSuccess: (message) => {
      queryClient.setQueryData<TimelineData>(timeline, (current) =>
        replaceTimelineMessage(current, message),
      );
      queryClient.setQueryData<readonly RoomPin[]>(queryKeys.messages.pins(roomId), (current) =>
        (current ?? []).filter((pin) => pin.messageId !== message.id),
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.pins(roomId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.deliveries(roomId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.list(ROOM_LIST_LIMIT) });
      toast.success('消息已撤回');
    },
    onError: (error) => {
      toast.error(describeMessageActionError(error, 'recall'));
    },
  });
}
