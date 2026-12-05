import type { NetworkDelivery, NetworkMessage } from '../lib/network-api.ts';

export function compareSeq(left: string, right: string): number {
  const a = BigInt(left);
  const b = BigInt(right);
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Messages can arrive from the initial page, an older page, a newer page or a
 * reconnect fetch. Identity is the server message id; client_message_id is a
 * second guard so an idempotent replay never renders twice.
 */
export function mergeMessages(
  current: readonly NetworkMessage[],
  incoming: readonly NetworkMessage[],
): NetworkMessage[] {
  const byId = new Map<string, NetworkMessage>();
  const clientIds = new Map<string, string>();
  for (const message of current) {
    byId.set(message.id, message);
    clientIds.set(message.clientMessageId, message.id);
  }
  for (const message of incoming) {
    const duplicateId = clientIds.get(message.clientMessageId);
    if (duplicateId !== undefined && duplicateId !== message.id) continue;
    byId.set(message.id, message);
    clientIds.set(message.clientMessageId, message.id);
  }
  return [...byId.values()].sort((left, right) =>
    compareSeq(left.roomSeq, right.roomSeq),
  );
}

export function mergeDeliveries(
  current: readonly NetworkDelivery[],
  incoming: readonly NetworkDelivery[],
): NetworkDelivery[] {
  const byId = new Map<string, NetworkDelivery>();
  for (const delivery of current) byId.set(delivery.id, delivery);
  for (const delivery of incoming) byId.set(delivery.id, delivery);
  return [...byId.values()].sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  );
}

export function lastSeq(messages: readonly NetworkMessage[]): string | null {
  const last = messages[messages.length - 1];
  return last?.roomSeq ?? null;
}

export function firstSeq(messages: readonly NetworkMessage[]): string | null {
  const first = messages[0];
  return first?.roomSeq ?? null;
}

export function hasActiveDeliveries(deliveries: readonly NetworkDelivery[]): boolean {
  return deliveries.some(
    (delivery) => delivery.status === 'pending' || delivery.status === 'claimed',
  );
}

export function deliveryFor(
  deliveries: readonly NetworkDelivery[],
  messageId: string,
  recipientUserId: string,
): NetworkDelivery | undefined {
  return deliveries.find(
    (delivery) =>
      delivery.sourceMessageId === messageId &&
      delivery.recipientUserId === recipientUserId,
  );
}
