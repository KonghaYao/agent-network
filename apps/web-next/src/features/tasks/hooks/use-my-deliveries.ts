import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { myDeliveriesQueryOptions } from '@/features/tasks/api';
import type { TaskReceiptView } from '@/lib/api/types';

export function useMyDeliveries(scopes: readonly string[], enabled = true) {
  const canRead = scopes.includes('network:read');
  return useQuery({
    ...myDeliveriesQueryOptions(),
    enabled: enabled && canRead,
  });
}

export function useReceiptMap(
  scopes: readonly string[],
  enabled = true,
): ReadonlyMap<string, TaskReceiptView> {
  const deliveries = useMyDeliveries(scopes, enabled);
  return useMemo(() => {
    const map = new Map<string, TaskReceiptView>();
    for (const delivery of deliveries.data ?? []) {
      if (delivery.originKind !== 'task_assignment') continue;
      const existing = map.get(delivery.originId);
      if (existing === undefined || existing.updatedAt < delivery.updatedAt) {
        map.set(delivery.originId, delivery);
      }
    }
    return map;
  }, [deliveries.data]);
}
