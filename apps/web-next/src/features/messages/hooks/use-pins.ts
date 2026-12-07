import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { queryKeys } from '@/lib/query/keys';
import { pinMessage, roomPinsQueryOptions, unpinMessage } from '../api';
import type { PinResult, RoomPin, UnpinResult } from '../api/types';
import { TIMELINE_PAGE_SIZE } from '../api/query-options';
import { describeMessageActionError } from '../lib/message-actions';
import { patchTimelineMessage, type TimelineData } from '../lib/timeline-cache';

function timelineKey(roomId: string) {
  return queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE);
}

function removePin(pins: readonly RoomPin[] | undefined, messageId: string): readonly RoomPin[] {
  return (pins ?? []).filter((pin) => pin.messageId !== messageId);
}

export function useRoomPins(roomId: string) {
  return useQuery(roomPinsQueryOptions(roomId));
}

interface PinContext {
  readonly timeline: TimelineData | undefined;
  readonly pins: readonly RoomPin[] | undefined;
}

export function usePinMutations(roomId: string) {
  const queryClient = useQueryClient();
  const pinsKey = queryKeys.messages.pins(roomId);
  const timeline = timelineKey(roomId);

  const pin = useMutation<PinResult, Error, string, PinContext>({
    mutationFn: (messageId) => pinMessage(messageId),
    onMutate: async (messageId) => {
      await queryClient.cancelQueries({ queryKey: pinsKey });
      const previousTimeline = queryClient.getQueryData<TimelineData>(timeline);
      const previousPins = queryClient.getQueryData<readonly RoomPin[]>(pinsKey);
      queryClient.setQueryData<TimelineData>(timeline, (current) =>
        patchTimelineMessage(current, messageId, { pinned: true }),
      );
      return { timeline: previousTimeline, pins: previousPins };
    },
    onError: (error, _messageId, context) => {
      if (context !== undefined) {
        queryClient.setQueryData(timeline, context.timeline);
        queryClient.setQueryData(pinsKey, context.pins);
      }
      toast.error(describeMessageActionError(error, 'pin'));
    },
    onSuccess: (result) => {
      queryClient.setQueryData<TimelineData>(timeline, (current) =>
        patchTimelineMessage(current, result.pin.messageId, {
          ...result.pin.message,
          pinned: true,
        }),
      );
      queryClient.setQueryData<readonly RoomPin[]>(pinsKey, (current) => [
        result.pin,
        ...removePin(current, result.pin.messageId),
      ]);
      toast.success('已置顶');
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: pinsKey });
    },
  });

  const unpin = useMutation<UnpinResult, Error, string, PinContext>({
    mutationFn: (messageId) => unpinMessage(messageId),
    onMutate: async (messageId) => {
      await queryClient.cancelQueries({ queryKey: pinsKey });
      const previousTimeline = queryClient.getQueryData<TimelineData>(timeline);
      const previousPins = queryClient.getQueryData<readonly RoomPin[]>(pinsKey);
      queryClient.setQueryData<TimelineData>(timeline, (current) =>
        patchTimelineMessage(current, messageId, { pinned: false }),
      );
      queryClient.setQueryData<readonly RoomPin[]>(pinsKey, (current) =>
        removePin(current, messageId),
      );
      return { timeline: previousTimeline, pins: previousPins };
    },
    onError: (error, _messageId, context) => {
      if (context !== undefined) {
        queryClient.setQueryData(timeline, context.timeline);
        queryClient.setQueryData(pinsKey, context.pins);
      }
      toast.error(describeMessageActionError(error, 'unpin'));
    },
    onSuccess: (result) => {
      queryClient.setQueryData<TimelineData>(timeline, (current) =>
        patchTimelineMessage(current, result.messageId, { pinned: false }),
      );
      queryClient.setQueryData<readonly RoomPin[]>(pinsKey, (current) =>
        removePin(current, result.messageId),
      );
      toast.success('已取消置顶');
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: pinsKey });
    },
  });

  return {
    pin: (messageId: string) => pin.mutate(messageId),
    unpin: (messageId: string) => unpin.mutate(messageId),
    pinPending: pin.isPending,
    unpinPending: unpin.isPending,
    isPending: pin.isPending || unpin.isPending,
  };
}
