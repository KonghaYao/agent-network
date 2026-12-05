export type RoomKind = 'direct' | 'group';
export type RoomStatus = 'active' | 'dissolved';
export type MessageBodyFormat = 'markdown' | 'text';
export type DeliveryStatus = 'pending' | 'claimed' | 'completed' | 'failed' | 'cancelled';
export type DeliveryOriginKind = 'message' | 'task_assignment';

export interface NetworkPrincipal {
  readonly userId: string;
  readonly organizationId: string;
  readonly kind: 'human' | 'agent';
  readonly scopes: readonly string[];
}

export interface DirectPeerView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
}

export interface RoomMemberView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly role: 'owner' | 'admin' | 'member';
  readonly generation: string;
  readonly joinedAt: string;
}

export interface RoomSummary {
  readonly id: string;
  readonly organizationId: string;
  readonly kind: RoomKind;
  readonly title: string | null;
  readonly status: RoomStatus;
  readonly headSeq: string;
  readonly lastMessageSeq: string;
  readonly lastMessageAt: string | null;
  readonly membershipGeneration: string;
  readonly unreadCount: number;
  readonly memberCount: number;
  readonly directPeer: DirectPeerView | null;
  readonly createdAt: string;
}

export interface RoomDetail extends RoomSummary {
  readonly members: readonly RoomMemberView[];
}

export interface CreateDirectRoomInput {
  readonly peerUserId: string;
}

export interface CreateGroupRoomInput {
  readonly title?: string | null;
  readonly memberUserIds: readonly string[];
}

export interface AddRoomMemberInput {
  readonly userId: string;
}

export interface MessageTargetInput {
  readonly userId: string;
  readonly mention?: boolean;
  readonly invoke?: boolean;
}

export interface SendMessageInput {
  readonly requestId?: string;
  readonly clientMessageId: string;
  readonly senderMembershipGeneration?: string | number;
  readonly body?: string;
  readonly bodyFormat?: MessageBodyFormat;
  readonly replyToMessageId?: string | null;
  readonly targets?: readonly MessageTargetInput[];
}

export interface MessageTargetView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly mention: boolean;
  readonly invoke: boolean;
}

export interface MessageView {
  readonly id: string;
  readonly roomId: string;
  readonly senderUserId: string;
  readonly senderDisplayName: string;
  readonly senderKind: 'human' | 'agent';
  readonly roomSeq: string;
  readonly clientMessageId: string;
  readonly body: string;
  readonly bodyFormat: MessageBodyFormat;
  readonly replyToMessageId: string | null;
  readonly tombstone: boolean;
  readonly createdAt: string;
  readonly targets: readonly MessageTargetView[];
}

export interface DeliveryView {
  readonly id: string;
  readonly recipientUserId: string;
  readonly originKind: DeliveryOriginKind;
  readonly originId: string;
  readonly sourceMessageId: string | null;
  readonly roomId: string | null;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly claimId: string | null;
  readonly claimedByUserId: string | null;
  readonly claimedByDeviceId: string | null;
  readonly claimedAt: string | null;
  readonly leaseExpiresAt: string | null;
  readonly nextAttemptAt: string | null;
  readonly lastError: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SendMessageResult {
  readonly message: MessageView;
  readonly deliveries: readonly DeliveryView[];
  readonly replayed: boolean;
}

export interface MessagePage {
  readonly messages: readonly MessageView[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly watermark: string;
  readonly membershipGeneration: string;
  readonly resetRequired: false;
}

export interface MarkReadInput {
  readonly lastReadSeq: string | number;
}

export interface MarkReadResult {
  readonly roomId: string;
  readonly lastReadSeq: string;
}

export interface InboxEventView {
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
  readonly events: readonly InboxEventView[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly watermark: string;
  readonly pendingCount: number;
}

export interface ClaimDeliveryInput {
  readonly deviceId?: string | null;
  readonly leaseSeconds?: number;
}

export interface DeliveryProgressInput {
  readonly attempt: number;
  readonly claimId: string;
  readonly leaseSeconds?: number;
}

export interface DeliveryFinishInput extends DeliveryProgressInput {
  readonly report?: string | null;
}

export interface DeliveryFailInput extends DeliveryProgressInput {
  readonly reason?: string | null;
}

export interface ListMessagesInput {
  readonly beforeSeq?: string | number;
  readonly afterSeq?: string | number;
  readonly limit?: number;
}

export interface ListInboxInput {
  readonly afterSeq?: string | number;
  readonly limit?: number;
}

export interface ListRoomsInput {
  readonly limit?: number;
}
