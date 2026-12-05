import { ApiError, readCsrfToken, request } from './api.ts';

export type RoomKind = 'direct' | 'group';
export type PersonKind = 'human' | 'agent';
export type DeliveryStatus =
  | 'pending'
  | 'claimed'
  | 'completed'
  | 'failed'
  | 'cancelled';
export type InboxCategory = 'all' | 'notification' | 'pending' | 'receipt';

export interface NetworkPeer {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
}

export interface NetworkRoomSummary {
  readonly id: string;
  readonly organizationId: string;
  readonly kind: RoomKind;
  readonly title: string | null;
  readonly status: 'active' | 'dissolved';
  readonly headSeq: string;
  readonly lastMessageSeq: string;
  readonly lastMessageAt: string | null;
  readonly membershipGeneration: string;
  readonly unreadCount: number;
  readonly memberCount: number;
  readonly directPeer: NetworkPeer | null;
  readonly lastMessagePreview: string | null;
  readonly lastMessageSenderName: string | null;
  readonly createdAt: string;
}

export interface NetworkRoomMember {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly role: 'owner' | 'admin' | 'member';
  readonly generation: string;
  readonly joinedAt: string;
}

export interface NetworkRoomDetail extends NetworkRoomSummary {
  readonly members: readonly NetworkRoomMember[];
  readonly readableFromSeq: string;
}

export interface MessageTargetView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly mention: boolean;
  readonly invoke: boolean;
}

export interface NetworkMessage {
  readonly id: string;
  readonly roomId: string;
  readonly senderUserId: string;
  readonly senderDisplayName: string;
  readonly senderKind: PersonKind;
  readonly roomSeq: string;
  readonly clientMessageId: string;
  readonly body: string;
  readonly bodyFormat: 'markdown' | 'text';
  readonly replyToMessageId: string | null;
  readonly tombstone: boolean;
  readonly createdAt: string;
  readonly targets: readonly MessageTargetView[];
}

export interface MessagePage {
  readonly messages: readonly NetworkMessage[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly watermark: string;
  readonly membershipGeneration: string;
  readonly resetRequired: false;
}

export interface NetworkDelivery {
  readonly id: string;
  readonly recipientUserId: string;
  readonly originKind: 'message' | 'task_assignment';
  readonly originId: string;
  readonly sourceMessageId: string | null;
  readonly roomId: string | null;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly claimId: string | null;
  readonly claimedByUserId: string | null;
  readonly claimedByDeviceId: string | null;
  readonly claimedByConnectionId: string | null;
  readonly claimedAt: string | null;
  readonly leaseExpiresAt: string | null;
  readonly nextAttemptAt: string | null;
  readonly lastError: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface InboxEvent {
  readonly id: string;
  readonly streamKey: string;
  readonly seq: string;
  readonly type: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface InboxPage {
  readonly events: readonly InboxEvent[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly watermark: string;
  readonly pendingCount: number;
}

export interface MessagePageInput {
  readonly beforeSeq?: string;
  readonly afterSeq?: string;
  readonly limit?: number;
}

export interface SendMessageInput {
  readonly requestId: string;
  readonly clientMessageId: string;
  readonly senderMembershipGeneration: string;
  readonly body: string;
  readonly bodyFormat: 'markdown' | 'text';
  readonly replyToMessageId: string | null;
  readonly targets: readonly {
    readonly userId: string;
    readonly mention?: boolean;
    readonly invoke?: boolean;
  }[];
}

export interface SendMessageResult {
  readonly message: NetworkMessage;
  readonly deliveries: readonly NetworkDelivery[];
  readonly replayed: boolean;
}

function csrfHeaders(): Record<string, string> {
  const csrf = readCsrfToken();
  if (csrf === null) throw new ApiError(403, 'FORBIDDEN', '缺少 CSRF 令牌，请刷新页面');
  return { 'x-csrf-token': csrf };
}

export async function listRooms(limit = 50): Promise<readonly NetworkRoomSummary[]> {
  const body = await request<{ rooms: NetworkRoomSummary[] }>(
    `/api/network/rooms?limit=${String(limit)}`,
  );
  return body.rooms;
}

export async function getRoom(roomId: string): Promise<NetworkRoomDetail> {
  const body = await request<{ room: NetworkRoomDetail }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}`,
  );
  return body.room;
}

export async function listMessages(
  roomId: string,
  input: MessagePageInput = {},
): Promise<MessagePage> {
  const params = new URLSearchParams();
  if (input.beforeSeq !== undefined) params.set('beforeSeq', input.beforeSeq);
  if (input.afterSeq !== undefined) params.set('afterSeq', input.afterSeq);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  return request<MessagePage>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/messages${suffix}`,
  );
}

export async function sendMessage(
  roomId: string,
  input: SendMessageInput,
): Promise<SendMessageResult> {
  return request<SendMessageResult>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/messages`,
    {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify(input),
    },
  );
}

export async function markRoomRead(
  roomId: string,
  lastReadSeq: string,
): Promise<void> {
  await request<{ roomId: string; lastReadSeq: string }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/read`,
    {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ lastReadSeq }),
    },
  );
}

export async function listSentDeliveries(
  roomId: string,
  limit = 200,
): Promise<readonly NetworkDelivery[]> {
  const body = await request<{ deliveries: NetworkDelivery[] }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/sent-deliveries?limit=${String(limit)}`,
  );
  return body.deliveries;
}

export async function listInbox(
  category: InboxCategory,
  limit = 50,
): Promise<InboxPage> {
  const params = new URLSearchParams({ category, limit: String(limit) });
  return request<InboxPage>(`/api/network/inbox?${params.toString()}`);
}
