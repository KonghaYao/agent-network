import type { RepresentativeScope } from '@webots/contracts';

export type RoomKind = 'direct' | 'group' | 'meeting';

export interface RoomMeetingRef {
  readonly meetingId: string;
  readonly parentRoomId: string;
  readonly title: string;
  readonly status: 'active' | 'archived';
  readonly endedAt: string | null;
  readonly summaryStatus: 'pending' | 'generating' | 'ready' | 'failed';
}
export type RoomStatus = 'active' | 'dissolved';
export type MessageBodyFormat = 'markdown' | 'text';
export type DeliveryStatus = 'pending' | 'claimed' | 'completed' | 'failed' | 'cancelled';
export type DeliveryOriginKind = 'message' | 'task_assignment';

/** `members` lets every active member act; `owner_admin` restricts to managers. */
export type GroupMemberPolicy = 'members' | 'owner_admin';
/** `full` reads all history; `from_join` starts at this membership's join. */
export type GroupHistoryPolicy = 'from_join' | 'full';
/** `approval` requires an owner/admin to approve a join request. */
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

/** Derived from the caller's role and the room policies; never cached. */
export interface RoomCapabilities {
  readonly managePolicy: boolean;
  readonly manageAnnouncement: boolean;
  readonly mentionAll: boolean;
}

export interface NetworkPrincipal {
  readonly userId: string;
  readonly organizationId: string;
  readonly kind: 'human' | 'agent';
  readonly scopes: readonly string[];
  readonly representative?: RepresentativeScope;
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
  /** Advanced whenever this member's role changes; used for optimistic checks. */
  readonly roleRevision: string;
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
  /** Latest readable, non-tombstoned message body, truncated for list display. */
  readonly lastMessagePreview: string | null;
  readonly lastMessageSenderName: string | null;
  readonly createdAt: string;
}

export interface RoomDetail extends RoomSummary {
  readonly meeting: RoomMeetingRef | null;
  readonly members: readonly RoomMemberView[];
  /** First room sequence this member may read; earlier history is not visible. */
  readonly readableFromSeq: string;
  /**
   * First unread room sequence, or null when everything readable is read.
   * `max(readableFromSeq, lastReadSeq + 1)`; pre-join history never counts.
   */
  readonly unreadFromSeq: string | null;
  /** Linked project for project group rooms; direct/personal groups are null. */
  readonly projectId: string | null;
  /** Group policies; direct rooms report the defaults and never change them. */
  readonly policies: RoomPolicies;
  /** Optimistic concurrency token for `policies`. */
  readonly policyRevision: string;
  /** The caller's own role revision, for role updates by another manager. */
  readonly myRoleRevision: string;
  readonly announcement: RoomAnnouncement;
  readonly capabilities: RoomCapabilities;
}

export interface RoomListCursor {
  /** Microseconds since epoch for `coalesce(last_message_at, created_at)`. */
  readonly sortMicros: string;
  readonly id: string;
}

export interface ListRoomsPageInput {
  readonly limit?: number;
  readonly cursor?: RoomListCursor | null;
}

export interface RoomPage {
  readonly rooms: readonly RoomSummary[];
  readonly nextCursor: RoomListCursor | null;
  readonly hasMore: boolean;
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

export interface MessageClaimInput {
  readonly deliveryId: string;
  readonly attempt: number;
  readonly claimId: string;
}

export interface SendMessageInput {
  readonly requestId?: string;
  readonly clientMessageId: string;
  readonly senderMembershipGeneration?: string | number;
  readonly body?: string;
  readonly bodyFormat?: MessageBodyFormat;
  readonly replyToMessageId?: string | null;
  readonly targets?: readonly MessageTargetInput[];
  /**
   * V1 parity: an Agent reply may attach itself to the delivery it currently
   * holds. The claim must match the active attempt; when `replyToMessageId`
   * is omitted the delivery's source message becomes the parent, which
   * continues `root_id`/`hop`. Claim attachment never changes delivery state.
   */
  readonly claim?: MessageClaimInput | null;
  /**
   * Immutable ACD versions previously uploaded to this room's workspace.
   * The send transaction writes the refs and attachment rows atomically.
   */
  readonly attachments?: readonly MessageAttachmentInput[];
}

export interface MessageAttachmentInput {
  readonly fileId: string;
  readonly versionId: string;
}

export interface MessageAttachmentView {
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

export interface MessageTargetView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly mention: boolean;
  readonly invoke: boolean;
}

/**
 * One sender-visible delivery row. The sender needs the id and attempt to
 * cancel a stuck pending/claimed delivery or retry a failed/cancelled one.
 */
export interface MessageDeliveryRecipientState {
  readonly deliveryId: string;
  readonly recipientUserId: string;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly claimedAt: string | null;
  readonly updatedAt: string;
}

/**
 * Sender-facing receipt counts for one message. Only messages authored by the
 * requesting principal carry this projection; other members never see another
 * sender's delivery progress. `claimedAt`/`updatedAt` are the earliest active
 * claim and its latest update, used for the "处理中未更新" hint.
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
  /** Per-recipient rows for the same batch; never contains other senders. */
  readonly recipients: readonly MessageDeliveryRecipientState[];
}

/**
 * Bounded reply context, resolved at read time from `replyToMessageId`.
 * `null` when the parent is missing, recalled, outside the reader's boundary
 * or its sender no longer exists; the reply id itself remains available.
 */
export interface MessageQuoteView {
  readonly messageId: string;
  readonly senderUserId: string;
  readonly senderDisplayName: string;
  readonly senderKind: 'human' | 'agent';
  readonly preview: string;
  readonly createdAt: string;
}

export interface MessageView {
  readonly systemKind: 'meeting_summary' | null;
  readonly meetingId: string | null;
  readonly id: string;
  readonly roomId: string;
  readonly senderUserId: string;
  readonly senderDisplayName: string;
  readonly senderKind: 'human' | 'agent';
  readonly roomSeq: string;
  readonly clientMessageId: string;
  /** Empty after recall; the author and timestamps remain for audit. */
  readonly body: string;
  readonly bodyFormat: MessageBodyFormat;
  readonly replyToMessageId: string | null;
  /** Thread root for Agent replies; null when a human starts a new round. */
  readonly rootId: string | null;
  /** Reply depth within the thread root; 0 for a new round. */
  readonly hop: number;
  readonly quote: MessageQuoteView | null;
  readonly tombstone: boolean;
  readonly pinned: boolean;
  readonly recalledAt: string | null;
  readonly recalledByUserId: string | null;
  readonly createdAt: string;
  readonly targets: readonly MessageTargetView[];
  readonly attachments: readonly MessageAttachmentView[];
  /** Null when the viewer is not the sender or no projection was requested. */
  readonly deliveryStates: MessageDeliveryStates | null;
}

export type ContactRequestStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';

export interface ContactView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly linkedAt: string;
}

export interface ContactRequestView {
  readonly id: string;
  readonly requesterUserId: string;
  readonly requesterDisplayName: string;
  readonly recipientUserId: string;
  readonly recipientDisplayName: string;
  readonly message: string | null;
  readonly status: ContactRequestStatus;
  readonly createdAt: string;
  readonly respondedAt: string | null;
}

export interface SendContactRequestInput {
  readonly targetUserId: string;
  readonly message?: string | null;
}

export interface ListContactRequestsInput {
  readonly direction?: 'incoming' | 'outgoing';
  readonly status?: ContactRequestStatus;
  readonly limit?: number;
}

export interface ContactRequestResult {
  readonly request: ContactRequestView;
  readonly replayed: boolean;
}

/**
 * A user's private note and labels for one contact, room member or Agent.
 * Annotations are read and written only by their owner.
 */
export interface ContactTagView {
  readonly id: string;
  readonly name: string;
}

export interface ContactAnnotationView {
  readonly userId: string;
  readonly remark: string | null;
  readonly tags: readonly ContactTagView[];
}

export interface UpdateContactAnnotationInput {
  /** Omitted leaves the remark unchanged; `null` removes it. */
  readonly remark?: string | null;
  /** Omitted leaves links unchanged; an array replaces the target's tags. */
  readonly tagIds?: readonly string[];
}

export interface CreateContactTagInput {
  readonly name: string;
}

export interface BlockView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface BlockUserInput {
  readonly userId: string;
  readonly reason?: string | null;
}

export interface ReportUserInput {
  readonly targetUserId: string;
  readonly reason: string;
  readonly roomId?: string | null;
  readonly messageId?: string | null;
}

export interface ReportView {
  readonly id: string;
  readonly targetUserId: string;
  readonly roomId: string | null;
  readonly messageId: string | null;
  readonly reason: string;
  readonly createdAt: string;
}

export type RoomInvitationStatus =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'cancelled'
  | 'expired';

export interface RoomInvitationView {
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

export interface InviteRoomMemberInput {
  readonly inviteeUserId: string;
  readonly role?: 'admin' | 'member';
}

export interface RoomInvitationResult {
  readonly invitation: RoomInvitationView;
  readonly replayed: boolean;
}

export type RoomJoinRequestStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'expired';

export interface RoomJoinRequestView {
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

export interface RequestRoomJoinInput {
  readonly message?: string | null;
}

export interface RoomJoinRequestResult {
  readonly request: RoomJoinRequestView;
  readonly replayed: boolean;
}

export interface RoomPinView {
  readonly roomId: string;
  readonly messageId: string;
  readonly pinnedByUserId: string;
  readonly pinnedByDisplayName: string;
  readonly createdAt: string;
  readonly message: MessageView;
}

export interface RoomPinResult {
  readonly pin: RoomPinView;
  readonly replayed: boolean;
}

export interface UnpinMessageResult {
  readonly roomId: string;
  readonly messageId: string;
  readonly unpinned: boolean;
}

export interface RecallMessageInput {
  readonly reason?: string | null;
}

export interface LeaveRoomResult {
  readonly roomId: string;
  readonly left: true;
  readonly transferredToUserId: string | null;
  readonly replayed: boolean;
}

export interface DissolveRoomResult {
  readonly roomId: string;
  readonly dissolved: true;
  readonly memberUserIds: readonly string[];
  readonly replayed: boolean;
}

export interface TransferRoomOwnershipResult {
  readonly room: RoomDetail;
  readonly previousOwnerUserId: string;
  readonly newOwnerUserId: string;
  readonly replayed: boolean;
}

export interface SetRoomPolicyInput {
  readonly memberMessage?: GroupMemberPolicy;
  readonly memberInvite?: GroupMemberPolicy;
  readonly memberHistory?: GroupHistoryPolicy;
  readonly memberJoin?: GroupJoinPolicy;
  readonly memberProfile?: GroupMemberPolicy;
  readonly memberMentionAll?: GroupMemberPolicy;
  /** Current `RoomDetail.policyRevision`; a mismatch returns STALE_REVISION. */
  readonly expectedPolicyRevision: string;
}

export interface SetRoomPolicyResult {
  readonly room: RoomDetail;
  /** Members whose readable boundary moved when history policy changed. */
  readonly affectedMemberCount: number;
}

export interface SetRoomAnnouncementInput {
  readonly body: string;
  /** Current `RoomDetail.announcement.revision`; mismatch returns STALE_REVISION. */
  readonly expectedAnnouncementRevision: string;
}

export interface SetRoomAnnouncementResult {
  readonly room: RoomDetail;
  readonly cleared: boolean;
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
  readonly message: MessageView;
  readonly deliveries: readonly DeliveryView[];
  readonly replayed: boolean;
}

/**
 * Sender-side reconciliation. `sent` returns the same committed result a
 * replay would, so a client that lost the response never needs to resend.
 */
export type MessageSendStatus =
  | { readonly status: 'sent'; readonly result: SendMessageResult }
  | { readonly status: 'not_found' };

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
  readonly connectionId?: string | null;
  readonly leaseSeconds?: number;
}

export interface ListDeliveriesInput {
  readonly status?: DeliveryStatus;
  readonly limit?: number;
}

/** Sender-facing status view: only deliveries from the caller's own messages. */
export interface ListSentDeliveriesInput {
  readonly limit?: number;
}

export interface DeviceBindingView {
  readonly id: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly status: 'active' | 'revoked';
  readonly connectionGeneration: string;
  readonly boundAt: string;
  readonly revokedAt: string | null;
}

export interface DeviceConnectionView {
  readonly id: string;
  readonly bindingId: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly generation: string;
  readonly connectedAt: string;
  readonly lastHeartbeatAt: string;
  readonly closedAt: string | null;
  readonly closedReason: string | null;
}

export interface DeviceView {
  readonly id: string;
  readonly ownerUserId: string;
  readonly name: string;
  readonly platform: string | null;
  readonly status: 'active' | 'revoked';
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly revokedAt: string | null;
  readonly bindings: readonly DeviceBindingView[];
  readonly activeConnectionCount: number;
  readonly recentConnections: readonly DeviceConnectionView[];
}

export interface CreatePairingCodeInput {
  readonly deviceName: string;
  readonly ttlSeconds?: number;
}

export interface PairingCodeView {
  readonly id: string;
  /** The plain code is returned once and only its digest is stored. */
  readonly code: string;
  readonly deviceName: string;
  readonly expiresAt: string;
}

export interface ConfirmPairingCodeInput {
  readonly deviceName?: string | null;
}

export interface PairingResult {
  readonly device: DeviceView;
  readonly binding: DeviceBindingView;
}

/**
 * Transaction-scoped Agent provisioning. The claim use case owns the
 * transaction so the new binding, device and connection commit together.
 */
export interface ProvisionAgentDeviceInput {
  readonly agentUserId: string;
  readonly name: string;
  readonly platform: string | null;
}

export interface ProvisionedAgentDevice {
  readonly device: DeviceView;
  readonly binding: DeviceBindingView;
  readonly connection: DeviceConnectionView;
}

export interface RevokeAgentDevicesInput {
  readonly agentUserId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export interface RevokeAgentDevicesResult {
  readonly devices: number;
  readonly deviceBindings: number;
  readonly connections: number;
}

export interface OpenConnectionInput {
  readonly bindingId?: string | null;
}

export type EventStreamScope =
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'inbox' };

export interface StreamEventView {
  readonly id: string;
  readonly streamKey: string;
  readonly seq: string;
  readonly type: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface StreamPage {
  readonly streamKey: string;
  readonly events: readonly StreamEventView[];
  readonly nextCursor: string;
  readonly hasMore: boolean;
  readonly watermark: string;
  readonly membershipGeneration: string;
  readonly resetRequired: false;
}

export interface StreamSyncInput {
  readonly deviceId: string;
  readonly connectionId: string;
  readonly cursor?: string | null;
  readonly limit?: number;
  /** Long-poll budget; 0 returns immediately. Capped by NETWORK_LIMITS. */
  readonly waitMs?: number;
}

export type WebStreamResetReason =
  | 'cursor_malformed'
  | 'cursor_ahead_of_watermark'
  | 'cursor_before_readable_boundary';

export interface WebStreamReset {
  readonly reason: WebStreamResetReason;
}

/**
 * Browser (human session) stream read. It deliberately has no device binding:
 * membership is re-checked on every read, and the caller owns the connection
 * lifecycle (SSE), not a device connection row.
 */
export interface WebStreamReadInput {
  /** Resume cursor. Omitted starts at the current head. */
  readonly afterSeq?: string | null;
  readonly limit?: number;
}

export interface WebStreamRead {
  readonly streamKey: string;
  readonly headSeq: string;
  readonly readableFromSeq: string;
  readonly membershipGeneration: string;
  readonly events: readonly StreamEventView[];
  /** Full views for `room.message.created` events, resolved at read time. */
  readonly messages: readonly MessageView[];
  readonly hasMore: boolean;
  readonly reset: WebStreamReset | null;
}

export interface DeliveryProgressInput {
  readonly attempt: number;
  readonly claimId: string;
  readonly leaseSeconds?: number;
}

/** Recipient progress text; does not end the attempt or change its state. */
export interface DeliveryReportInput extends DeliveryProgressInput {
  readonly report: string;
}

export interface DeliveryCancelInput {
  readonly reason?: string | null;
}

/**
 * Explicit requeue. `attempt` is the source attempt the caller observed; a
 * sender/owner may omit `claimId`, while a recipient's claimed retry must
 * still match the active claim when it is supplied.
 */
export interface DeliveryRetryInput {
  readonly attempt: number;
  readonly claimId?: string | null;
}

export interface DeliveryFinishInput extends DeliveryProgressInput {
  readonly report?: string | null;
  /**
   * V1 parity: completing work may write the final reply atomically. The
   * message is inserted in the delivery's room as a reply to the source
   * message, continuing the Agent's root/hop chain, in the same transaction
   * that marks the delivery completed.
   */
  readonly finalBody?: string | null;
  /** Idempotency key for the final reply; defaults to the delivery id. */
  readonly clientMessageId?: string | null;
}

export interface DeliveryFailInput extends DeliveryProgressInput {
  readonly reason?: string | null;
}

export interface ListMessagesInput {
  readonly beforeSeq?: string | number;
  readonly afterSeq?: string | number;
  readonly limit?: number;
}

export type InboxCategory = 'all' | 'notification' | 'pending' | 'receipt';

export interface ListInboxInput {
  readonly afterSeq?: string | number;
  readonly limit?: number;
  readonly category?: InboxCategory;
}

export interface ListRoomsInput {
  readonly limit?: number;
}

export type SearchScope = 'contacts' | 'rooms' | 'messages';

export interface SearchInput {
  readonly query: string;
  readonly scopes?: readonly SearchScope[];
  readonly limit?: number;
  /** Number of already returned hits per category; opaque to callers. */
  readonly offset?: number;
}

export interface ContactSearchHit {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
}

export interface RoomSearchHit {
  readonly roomId: string;
  readonly kind: RoomKind;
  readonly title: string | null;
  readonly directPeer: DirectPeerView | null;
  readonly lastMessageAt: string | null;
}

export interface MessageSearchHit {
  readonly messageId: string;
  readonly roomId: string;
  readonly roomSeq: string;
  readonly senderUserId: string;
  readonly senderDisplayName: string;
  readonly createdAt: string;
  readonly snippet: string;
}

export interface SearchPage {
  readonly contacts: readonly ContactSearchHit[];
  readonly rooms: readonly RoomSearchHit[];
  readonly messages: readonly MessageSearchHit[];
  readonly hasMore: boolean;
}

export type MessageSearchMode = 'exact' | 'fuzzy';
export type MessageSearchScope = 'room' | 'all';

/** UTF-16 half-open range inside `snippet`; safe for JS `slice`. */
export interface MessageSearchRange {
  readonly start: number;
  readonly end: number;
}

/**
 * A server-side message-search hit. The body is never returned whole: callers
 * get a bounded `snippet` plus ranges that point into that snippet.
 */
export interface RoomMessageSearchHit {
  readonly messageId: string;
  readonly roomId: string;
  readonly roomKind: RoomKind;
  /** Group title or direct peer display name; null when unavailable. */
  readonly roomTitle: string | null;
  readonly roomSeq: string;
  readonly senderUserId: string;
  readonly senderDisplayName: string;
  readonly senderKind: 'human' | 'agent';
  readonly createdAt: string;
  readonly snippet: string;
  readonly matchRanges: readonly MessageSearchRange[];
}

export interface RoomMessageSearchInput {
  readonly query: string;
  readonly mode?: MessageSearchMode;
  /** `room` only searches the path room; `all` searches every readable room. */
  readonly scope?: MessageSearchScope;
  /**
   * Inclusive lower bound on `messages.created_at` (ISO 8601). A date-only
   * value means 00:00:00 UTC; a time without an offset also means UTC.
   */
  readonly from?: string | null;
  /** Exclusive upper bound on `messages.created_at`; same parsing as `from`. */
  readonly to?: string | null;
  /**
   * Restrict hits to these senders. Empty or absent means every sender.
   * Every id must be an active member of the path room (`scope=room`) or of a
   * room the viewer can read (`scope=all`).
   */
  readonly senderUserIds?: readonly string[] | null;
  /** Opaque snapshot cursor returned as `nextCursor`; bound to all filters. */
  readonly cursor?: string | null;
  readonly limit?: number;
}

export interface RoomMessageSearchSnapshot {
  /** Room head at search start; the anchor room for `scope=all`. */
  readonly headSeq: string;
  readonly snapshotAt: string;
}

/**
 * A member the current viewer has @-mentioned in this room. Aggregated from
 * `message_targets`; only active members are returned.
 */
export interface MentionSuggestionView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly count: number;
  readonly lastMentionedAt: string;
}

export interface RoomMessageSearchPage {
  readonly hits: readonly RoomMessageSearchHit[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  /** Candidate rows inspected for this page. */
  readonly scanned: number;
  /** True when a scan or byte budget stopped the page before the end. */
  readonly scanLimited: boolean;
  readonly mode: MessageSearchMode;
  readonly scope: MessageSearchScope;
  readonly snapshot: RoomMessageSearchSnapshot;
}
