import type { NetworkPeer, NetworkRoomSummary, PersonKind, RoomKind } from '@/lib/api/types';

export interface RoomMember {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly role: 'owner' | 'admin' | 'member';
  readonly generation: string;
  readonly roleRevision: string;
  readonly joinedAt: string;
}

export type GroupMemberPolicy = 'members' | 'owner_admin';
export type GroupHistoryPolicy = 'from_join' | 'full';
export type GroupJoinPolicy = 'open' | 'approval';

export interface RoomPolicies {
  readonly memberMessage: GroupMemberPolicy;
  readonly memberInvite: GroupMemberPolicy;
  readonly memberHistory: GroupHistoryPolicy;
  readonly memberJoin: GroupJoinPolicy;
  readonly memberProfile: GroupMemberPolicy;
  readonly memberMentionAll: GroupMemberPolicy;
}

export interface RoomAnnouncement {
  readonly body: string;
  readonly revision: string;
  readonly updatedAt: string | null;
  readonly updatedByUserId: string | null;
}

export interface RoomCapabilities {
  readonly managePolicy: boolean;
  readonly manageAnnouncement: boolean;
  readonly mentionAll: boolean;
}

export interface RoomDetail extends NetworkRoomSummary {
  readonly members: readonly RoomMember[];
  readonly readableFromSeq: string;
  readonly unreadFromSeq: string | null;
  readonly projectId: string | null;
  readonly policies: RoomPolicies;
  readonly policyRevision: string;
  readonly myRoleRevision: string;
  readonly announcement: RoomAnnouncement;
  readonly capabilities: RoomCapabilities;
  readonly meeting?: import('@/lib/api/types').RoomMeetingRef | null;
}

/** Aggregated @ history for the current viewer in one room. */
export interface MentionSuggestion {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly count: number;
  readonly lastMentionedAt: string;
}

export interface LeaveRoomResult {
  readonly roomId: string;
  readonly left: true;
  readonly transferredToUserId: string | null;
  readonly replayed: boolean;
}

export interface MessageTargetView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly mention: boolean;
  readonly invoke: boolean;
}

export interface MessageQuote {
  readonly messageId: string;
  readonly senderUserId: string;
  readonly senderDisplayName: string;
  readonly senderKind: PersonKind;
  readonly preview: string;
  readonly createdAt: string;
}

export interface MessageDeliveryRecipientState {
  readonly deliveryId: string;
  readonly recipientUserId: string;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly claimedAt: string | null;
  readonly updatedAt: string;
}

export interface MessageAttachment {
  readonly fileRefId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly versionSeq: number;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly hash: string;
  readonly authorUserId: string;
  readonly authorName: string | null;
  readonly createdAt: string;
}

export interface ChatMessage {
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
  readonly rootId?: string | null;
  readonly hop?: number;
  readonly quote?: MessageQuote | null;
  /**
   * Client-only projection: a live `message.recalled` arrived for the quoted
   * parent while it was outside the loaded window. The server returns a null
   * quote on the next read; this flag keeps the card honest until then.
   */
  readonly quoteRecalled?: boolean;
  readonly tombstone: boolean;
  readonly pinned: boolean;
  readonly recalledAt: string | null;
  readonly recalledByUserId: string | null;
  readonly createdAt: string;
  readonly targets: readonly MessageTargetView[];
  readonly attachments: readonly MessageAttachment[];
  readonly systemKind?: 'meeting_summary' | null;
  readonly meetingId?: string | null;
  readonly meetingSummaryPath?: string | null;
}

export interface MessagePage {
  readonly messages: readonly ChatMessage[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly watermark: string;
  readonly membershipGeneration: string;
  readonly resetRequired: false;
}

export type MessageBodyFormat = 'markdown' | 'text';

export interface MessageTargetInput {
  readonly userId: string;
  readonly mention?: boolean;
  readonly invoke?: boolean;
}

export interface MessageAttachmentInput {
  readonly fileId: string;
  readonly versionId: string;
}

/**
 * Mirrors the server send contract. `senderMembershipGeneration` is optional
 * in the contract but the UI sends the newest generation it has observed.
 */
export interface SendMessageInput {
  readonly requestId?: string;
  readonly clientMessageId: string;
  readonly senderMembershipGeneration?: string | number;
  readonly body?: string;
  readonly bodyFormat?: MessageBodyFormat;
  readonly replyToMessageId?: string | null;
  readonly targets?: readonly MessageTargetInput[];
  readonly attachments?: readonly MessageAttachmentInput[];
}

export type DeliveryStatus = 'pending' | 'claimed' | 'completed' | 'failed' | 'cancelled';

/**
 * Sender-only receipt counts attached to a message view. `null`/absent means
 * the viewer is not the sender, so another member's delivery progress is never
 * exposed.
 */
export interface MessageDeliveryStates {
  readonly total: number;
  readonly pending: number;
  readonly claimed: number;
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly claimedAt: string | null;
  readonly updatedAt: string | null;
  /** Per-recipient rows projected with the message page (sender only). */
  readonly recipients?: readonly MessageDeliveryRecipientState[];
}

export interface ChatMessage {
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
  readonly rootId?: string | null;
  readonly hop?: number;
  readonly quote?: MessageQuote | null;
  /**
   * Client-only projection: a live `message.recalled` arrived for the quoted
   * parent while it was outside the loaded window. The server returns a null
   * quote on the next read; this flag keeps the card honest until then.
   */
  readonly quoteRecalled?: boolean;
  readonly tombstone: boolean;
  readonly pinned: boolean;
  readonly recalledAt: string | null;
  readonly recalledByUserId: string | null;
  readonly createdAt: string;
  readonly targets: readonly MessageTargetView[];
  readonly attachments: readonly MessageAttachment[];
  readonly deliveryStates?: MessageDeliveryStates | null;
}

export interface MessageDelivery {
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

export interface SendMessageResult {
  readonly message: ChatMessage;
  readonly deliveries: readonly MessageDelivery[];
  readonly replayed: boolean;
}

/** Sender-side reconciliation for a possibly lost send response. */
export type MessageSendStatus =
  | { readonly status: 'sent'; readonly result: SendMessageResult }
  | { readonly status: 'not_found' };

export interface ListMessagesInput {
  readonly beforeSeq?: string;
  readonly afterSeq?: string;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface MarkRoomReadResult {
  readonly roomId: string;
  readonly lastReadSeq: string;
}

export interface RoomPin {
  readonly roomId: string;
  readonly messageId: string;
  readonly pinnedByUserId: string;
  readonly pinnedByDisplayName: string;
  readonly createdAt: string;
  readonly message: ChatMessage;
}

export interface PinResult {
  readonly pin: RoomPin;
  readonly replayed: boolean;
}

export interface UnpinResult {
  readonly roomId: string;
  readonly messageId: string;
  readonly unpinned: boolean;
}

/** ACD room-workspace upload; the message transaction later pins this version. */
export interface RoomAttachmentUpload {
  readonly space: {
    readonly id: string;
    readonly roomId: string | null;
    readonly status: 'provisioning' | 'ready' | 'error';
  };
  readonly fileId: string;
  readonly versionId: string;
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly versionSeq: number;
  readonly hash: string;
  readonly authorUserId: string;
  readonly authorName: string | null;
}

export interface RoomAttachmentRead {
  readonly attachment: MessageAttachment;
  readonly contentText: string | null;
  readonly contentUrl: string;
  readonly downloadUrl: string;
  readonly previewable: boolean;
  readonly inlineText: boolean;
}

export type InboxCategory = 'all' | 'notification' | 'pending' | 'receipt';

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

export interface InboxPageInput {
  readonly category?: InboxCategory;
  readonly afterSeq?: string;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export type RoomInvitationStatus = 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';

export interface RoomInvitation {
  readonly id: string;
  readonly roomId: string;
  readonly roomTitle: string | null;
  readonly inviterUserId: string;
  readonly inviterDisplayName: string;
  readonly inviteeUserId: string;
  readonly inviteeDisplayName: string;
  readonly role: 'admin' | 'member';
  readonly status: RoomInvitationStatus;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly respondedAt: string | null;
}

export interface InviteRoomMemberResult {
  readonly invitation: RoomInvitation;
  readonly replayed: boolean;
}

export type RoomJoinRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';

export interface RoomJoinRequest {
  readonly id: string;
  readonly roomId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly message: string | null;
  readonly status: RoomJoinRequestStatus;
  readonly createdAt: string;
  readonly respondedAt: string | null;
  readonly respondedByUserId: string | null;
}

export interface TransferRoomOwnershipResult {
  readonly room: RoomDetail;
  readonly previousOwnerUserId: string;
  readonly newOwnerUserId: string;
  readonly replayed: boolean;
}

export interface DissolveRoomResult {
  readonly roomId: string;
  readonly dissolved: true;
  readonly memberUserIds: readonly string[];
  readonly replayed: boolean;
}

export type MessageSearchMode = 'exact' | 'fuzzy';
export type MessageSearchScope = 'room' | 'all';

export interface MessageSearchRange {
  readonly start: number;
  readonly end: number;
}

export interface MessageSearchHit {
  readonly messageId: string;
  readonly roomId: string;
  readonly roomKind: RoomKind;
  readonly roomTitle: string | null;
  readonly roomSeq: string;
  readonly senderUserId: string;
  readonly senderDisplayName: string;
  readonly senderKind: PersonKind;
  readonly createdAt: string;
  readonly snippet: string;
  readonly matchRanges: readonly MessageSearchRange[];
}

export interface MessageSearchPage {
  readonly hits: readonly MessageSearchHit[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly scanned: number;
  readonly scanLimited: boolean;
  readonly mode: MessageSearchMode;
  readonly scope: MessageSearchScope;
  readonly snapshot: {
    readonly headSeq: string;
    readonly snapshotAt: string;
  };
}

export interface SearchRoomMessagesInput {
  readonly query: string;
  readonly mode?: MessageSearchMode;
  readonly scope?: MessageSearchScope;
  /** Inclusive `created_at` lower bound; date-only means UTC midnight. */
  readonly from?: string | null;
  /** Exclusive `created_at` upper bound. */
  readonly to?: string | null;
  /** Empty or absent means every sender. */
  readonly senderUserIds?: readonly string[];
  readonly cursor?: string | null;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export type { NetworkPeer, NetworkRoomSummary };
