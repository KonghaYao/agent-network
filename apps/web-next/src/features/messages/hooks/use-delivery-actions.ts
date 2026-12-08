import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { describeActionError } from '@/features/shell/lib/errors';
import { queryKeys } from '@/lib/query/keys';
import { cancelDelivery, retryDelivery, TIMELINE_PAGE_SIZE } from '../api';
import { patchTimelineRecipientDelivery, type TimelineData } from '../lib/timeline-cache';

/**
 * Sender-side controls for one delivery. The action response is authoritative:
 * patching the loaded timeline keeps the chip correct even when the room SSE
 * is degraded. A room delivery event will independently converge the same row.
 */
export function useDeliveryActions(roomId: string) {
  const queryClient = useQueryClient();

  const apply = (delivery: Awaited<ReturnType<typeof cancelDelivery>>) => {
    queryClient.setQueryData<TimelineData>(
      queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE),
      (timeline) => patchTimelineRecipientDelivery(timeline, delivery.sourceMessageId, delivery),
    );
  };

  const cancel = useMutation({
    mutationFn: (deliveryId: string) => cancelDelivery(deliveryId),
    onSuccess: (delivery) => {
      apply(delivery);
      toast.success('已取消这次派发');
    },
    onError: (error: unknown) => {
      toast.error(describeActionError(error, '取消派发失败，请重试。'));
    },
  });

  const retry = useMutation({
    mutationFn: (input: { readonly deliveryId: string; readonly attempt: number }) =>
      retryDelivery(input.deliveryId, input.attempt),
    onSuccess: (delivery) => {
      apply(delivery);
      toast.success('已重新派发');
    },
    onError: (error: unknown) => {
      toast.error(describeActionError(error, '重新派发失败，请重试。'));
    },
  });

  return {
    cancel,
    retry,
    busy: cancel.isPending || retry.isPending,
  };
}
