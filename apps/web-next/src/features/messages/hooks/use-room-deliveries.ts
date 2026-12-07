import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { roomDeliveriesQueryOptions } from '../api';
import type { DeliveryStatus, MessageDelivery } from '../api/types';

export interface DeliverySummary {
  readonly total: number;
  readonly completed: number;
  readonly failed: number;
  readonly active: number;
  readonly statuses: Readonly<Record<DeliveryStatus, number>>;
}

const EMPTY: DeliverySummary = {
  total: 0,
  completed: 0,
  failed: 0,
  active: 0,
  statuses: { pending: 0, claimed: 0, completed: 0, failed: 0, cancelled: 0 },
};

/**
 * Delivery receipts for messages the current user sent. The API only returns
 * this user's deliveries; there is no per-recipient “read” state.
 */
export function useRoomDeliveries(roomId: string, enabled = true) {
  const query = useQuery({ ...roomDeliveriesQueryOptions(roomId), enabled });

  const byMessageId = useMemo(() => {
    const map = new Map<string, MessageDelivery[]>();
    for (const delivery of query.data ?? []) {
      if (delivery.sourceMessageId === null) continue;
      const list = map.get(delivery.sourceMessageId) ?? [];
      list.push(delivery);
      map.set(delivery.sourceMessageId, list);
    }
    return map;
  }, [query.data]);

  const summaries = useMemo(() => {
    const map = new Map<string, DeliverySummary>();
    for (const [messageId, deliveries] of byMessageId) {
      const statuses: Record<DeliveryStatus, number> = {
        pending: 0,
        claimed: 0,
        completed: 0,
        failed: 0,
        cancelled: 0,
      };
      for (const delivery of deliveries) statuses[delivery.status] += 1;
      map.set(messageId, {
        total: deliveries.length,
        completed: statuses.completed,
        failed: statuses.failed,
        active: statuses.pending + statuses.claimed,
        statuses,
      });
    }
    return map;
  }, [byMessageId]);

  return {
    deliveries: query.data ?? [],
    byMessageId,
    summaries,
    isLoading: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
    emptySummary: EMPTY,
  };
}
