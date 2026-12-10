import { apiRequest } from '@/lib/api/client';
import type {
  ChatMessage,
  ListMessagesInput,
  MarkRoomReadResult,
  MessageDelivery,
  MessagePage,
  MessageSearchPage,
  MessageSendStatus,
  PinResult,
  RoomPin,
  SearchRoomMessagesInput,
  SendMessageInput,
  SendMessageResult,
  UnpinResult,
} from './types';

export const SENT_DELIVERIES_LIMIT = 200;

function messagesPath(roomId: string): string {
  return `/api/network/rooms/${encodeURIComponent(roomId)}/messages`;
}

export function listMessages(roomId: string, input: ListMessagesInput = {}): Promise<MessagePage> {
  if (input.beforeSeq !== undefined && input.afterSeq !== undefined) {
    throw new Error('beforeSeq and afterSeq are mutually exclusive');
  }

  const params = new URLSearchParams();
  if (input.beforeSeq !== undefined) params.set('beforeSeq', input.beforeSeq);
  if (input.afterSeq !== undefined) params.set('afterSeq', input.afterSeq);
  if (input.limit !== undefined) params.set('limit', String(input.limit));

  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  return apiRequest<MessagePage>(`${messagesPath(roomId)}${suffix}`, {
    signal: input.signal,
  });
}

/**
 * Server-side search. The response is a stable snapshot: `nextCursor` keeps
 * the same head/created-at boundary even while new messages arrive.
 */
export function searchRoomMessages(
  roomId: string,
  input: SearchRoomMessagesInput,
): Promise<MessageSearchPage> {
  const params = new URLSearchParams({ q: input.query });
  if (input.mode !== undefined) params.set('mode', input.mode);
  if (input.scope !== undefined) params.set('scope', input.scope);
  if (input.from !== undefined && input.from !== null) params.set('from', input.from);
  if (input.to !== undefined && input.to !== null) params.set('to', input.to);
  for (const senderUserId of input.senderUserIds ?? []) {
    params.append('senderUserIds', senderUserId);
  }
  if (input.cursor !== undefined && input.cursor !== null) {
    params.set('cursor', input.cursor);
  }
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  return apiRequest<MessageSearchPage>(`${messagesPath(roomId)}/search?${params.toString()}`, {
    signal: input.signal,
  });
}

export function markRoomRead(roomId: string, lastReadSeq: string): Promise<MarkRoomReadResult> {
  return apiRequest<MarkRoomReadResult>(`/api/network/rooms/${encodeURIComponent(roomId)}/read`, {
    method: 'POST',
    body: JSON.stringify({ lastReadSeq }),
  });
}

/**
 * The BFF owns CSRF; `apiRequest` adds the header and retries once after
 * refreshing an expired cookie. Idempotency is keyed by `clientMessageId` and
 * `requestId`, so callers must reuse both when retrying the same draft.
 */
export function sendMessage(roomId: string, input: SendMessageInput): Promise<SendMessageResult> {
  return apiRequest<SendMessageResult>(messagesPath(roomId), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * Reconciles a send intent without creating a message. Call this before a
 * retry (and after a reload) instead of blindly resending.
 */
export function getMessageSendStatus(
  roomId: string,
  clientMessageId: string,
  signal?: AbortSignal,
): Promise<MessageSendStatus> {
  const query = new URLSearchParams({ clientMessageId });
  return apiRequest<MessageSendStatus>(
    `${messagesPath(roomId)}/send-status?${query.toString()}`,
    signal === undefined ? {} : { signal },
  );
}

function messagePath(messageId: string): string {
  return `/api/network/messages/${encodeURIComponent(messageId)}`;
}

export async function listPins(roomId: string): Promise<readonly RoomPin[]> {
  const body = await apiRequest<{ pins: RoomPin[] }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/pins`,
  );
  return body.pins;
}

export function pinMessage(messageId: string): Promise<PinResult> {
  return apiRequest<PinResult>(`${messagePath(messageId)}/pin`, { method: 'POST' });
}

export function unpinMessage(messageId: string): Promise<UnpinResult> {
  return apiRequest<UnpinResult>(`${messagePath(messageId)}/pin`, { method: 'DELETE' });
}

export function recallMessage(messageId: string, reason?: string): Promise<ChatMessage> {
  return apiRequest<{ message: ChatMessage }>(`${messagePath(messageId)}/recall`, {
    method: 'POST',
    body: JSON.stringify(reason === undefined ? {} : { reason }),
  }).then((body) => body.message);
}

export async function listSentDeliveries(
  roomId: string,
  limit = SENT_DELIVERIES_LIMIT,
): Promise<readonly MessageDelivery[]> {
  const body = await apiRequest<{ deliveries: MessageDelivery[] }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/sent-deliveries?limit=${String(limit)}`,
  );
  return body.deliveries;
}

function deliveryPath(deliveryId: string): string {
  return `/api/network/deliveries/${encodeURIComponent(deliveryId)}`;
}

export function cancelDelivery(deliveryId: string, reason?: string): Promise<MessageDelivery> {
  return apiRequest<{ delivery: MessageDelivery }>(`${deliveryPath(deliveryId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify(reason === undefined ? {} : { reason }),
  }).then((body) => body.delivery);
}

export function retryDelivery(
  deliveryId: string,
  attempt: number,
  claimId?: string | null,
): Promise<MessageDelivery> {
  return apiRequest<{ delivery: MessageDelivery }>(`${deliveryPath(deliveryId)}/retry`, {
    method: 'POST',
    body: JSON.stringify({
      attempt,
      ...(claimId === undefined || claimId === null ? {} : { claimId }),
    }),
  }).then((body) => body.delivery);
}
