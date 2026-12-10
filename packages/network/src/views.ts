import type { DbExecutor } from '@webots/db';
import type {
  DeliveryOriginKind,
  DeliveryStatus,
  DeliveryView,
  DeviceBindingView,
  DeviceConnectionView,
  GroupHistoryPolicy,
  GroupJoinPolicy,
  GroupMemberPolicy,
  MessageBodyFormat,
  MessageAttachmentView,
  MessageDeliveryRecipientState,
  MessageDeliveryStates,
  MessageQuoteView,
  MessageTargetView,
  MessageView,
  RoomAnnouncement,
  RoomCapabilities,
  RoomKind,
  RoomMeetingRef,
  RoomMemberView,
  RoomPolicies,
  RoomStatus,
  RoomSummary,
} from './contracts.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { dateString, requiredDateString, seqString } from './sql.ts';

export interface RoomRow {
  readonly id: string;
  readonly organization_id: string;
  readonly kind: RoomKind;
  readonly title: string | null;
  readonly created_by: string;
  readonly status: RoomStatus;
  readonly head_seq: string | number | bigint;
  readonly membership_generation: string | number | bigint;
  readonly last_message_seq: string | number | bigint;
  readonly last_message_at: Date | string | null;
  readonly direct_user_low: string | null;
  readonly direct_user_high: string | null;
  readonly created_at: Date | string;
  readonly policy_revision: string | number | bigint;
  readonly member_message_policy: GroupMemberPolicy;
  readonly member_invite_policy: GroupMemberPolicy;
  readonly member_history_policy: GroupHistoryPolicy;
  readonly member_join_policy: GroupJoinPolicy;
  readonly member_profile_policy: GroupMemberPolicy;
  readonly member_mention_all_policy: GroupMemberPolicy;
  readonly announcement: string;
  readonly announcement_revision: string | number | bigint;
  readonly announcement_updated_at: Date | string | null;
  readonly announcement_updated_by: string | null;
}

export interface RoomListRow extends RoomRow {
  readonly last_read_seq: string | number | bigint | null;
  /** This viewer's membership boundary; pre-join history is not unread. */
  readonly readable_from_seq: string | number | bigint;
  readonly member_count: string | number | bigint;
  readonly peer_user_id: string | null;
  readonly peer_display_name: string | null;
  readonly peer_kind: 'human' | 'agent' | null;
  readonly last_message_preview: string | null;
  readonly last_message_sender_name: string | null;
}

export interface MembershipRow {
  readonly id: string;
  readonly room_id: string;
  readonly user_id: string;
  readonly generation: string | number | bigint;
  readonly role: 'owner' | 'admin' | 'member';
  readonly role_revision: string | number | bigint;
  readonly readable_from_seq: string | number | bigint;
  readonly readable_from_event_seq: string | number | bigint;
  readonly joined_seq: string | number | bigint;
  readonly joined_at: Date | string;
  readonly left_at: Date | string | null;
}

export interface MemberRow extends MembershipRow {
  readonly display_name: string;
  readonly kind: 'human' | 'agent';
}

export interface MessageRow {
  readonly system_kind?: 'meeting_summary' | null;
  readonly meeting_id?: string | null;
  readonly id: string;
  readonly room_id: string;
  readonly sender_user_id: string;
  readonly sender_display_name: string;
  readonly sender_kind: 'human' | 'agent';
  readonly room_seq: string | number | bigint;
  readonly client_message_id: string;
  readonly body: string;
  readonly body_format: MessageBodyFormat;
  readonly reply_to_message_id: string | null;
  readonly root_id: string | null;
  readonly hop: number;
  readonly tombstone: boolean;
  readonly pinned?: boolean;
  readonly recalled_at: Date | string | null;
  readonly recalled_by: string | null;
  readonly created_at: Date | string;
}

export interface TargetRow {
  readonly message_id: string;
  readonly user_id: string;
  readonly display_name: string;
  readonly kind: 'human' | 'agent';
  readonly mention: boolean;
  readonly invoke: boolean;
}

/** Parent row used to project a bounded quote without copying the body. */
export interface QuoteParentRow {
  readonly id: string;
  readonly room_id: string;
  readonly sender_user_id: string;
  readonly sender_display_name: string;
  readonly sender_kind: 'human' | 'agent';
  readonly body: string;
  readonly room_seq: string | number | bigint;
  readonly tombstone: boolean;
  readonly created_at: Date | string;
}

export interface AttachmentRow {  readonly message_id: string;  readonly ordinal: number;
  readonly id: string;
  readonly acd_file_id: string;
  readonly acd_version_id: string;
  readonly version_seq: string | number | bigint;
  readonly name: string;
  readonly mime_type: string;
  readonly size_bytes: string | number | bigint;
  readonly sha256: string;
  readonly author_user_id: string;
  readonly author_name: string | null;
  readonly created_at: Date | string;
}

export interface PinRow extends MessageRow {
  readonly message_id: string;
  readonly pinned_by: string;
  readonly pinned_at: Date | string;
  readonly pinned_by_display_name: string;
}

export interface DeliveryRow {
  readonly id: string;
  readonly recipient_user_id: string;
  readonly origin_kind: DeliveryOriginKind;
  readonly origin_id: string;
  readonly source_message_id: string | null;
  readonly room_id: string | null;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly max_attempts: number;
  readonly recipient_room_membership_generation: string | number | bigint | null;
  readonly recipient_project_generation: string | number | bigint | null;
  readonly claim_id: string | null;
  readonly claimed_by_user_id: string | null;
  readonly claimed_by_device_id: string | null;
  readonly claimed_by_connection_id: string | null;
  readonly claimed_at: Date | string | null;
  readonly lease_expires_at: Date | string | null;
  readonly next_attempt_at: Date | string | null;
  readonly last_error: string | null;
  readonly completed_at: Date | string | null;
  readonly cancelled_at: Date | string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

export interface EventRow {
  readonly id: string;
  readonly stream_key: string;
  readonly stream_seq: string | number | bigint;
  readonly type: string;
  readonly entity_type: string | null;
  readonly entity_id: string | null;
  readonly payload: Record<string, unknown>;
  readonly created_at: Date | string;
}

export interface DeviceRow {
  readonly id: string;
  readonly owner_user_id: string;
  readonly name: string;
  readonly platform: string | null;
  readonly status: 'active' | 'revoked';
  readonly created_at: Date | string;
  readonly last_seen_at: Date | string | null;
  readonly revoked_at: Date | string | null;
  readonly revoked_by: string | null;
}

export interface BindingRow {
  readonly id: string;
  readonly device_id: string;
  readonly user_id: string;
  readonly status: 'active' | 'revoked';
  readonly connection_generation: string | number | bigint;
  readonly bound_at: Date | string;
  readonly revoked_at: Date | string | null;
  readonly revoked_by: string | null;
}

export interface ConnectionRow {
  readonly id: string;
  readonly binding_id: string;
  readonly device_id: string;
  readonly user_id: string;
  readonly generation: string | number | bigint;
  readonly connected_at: Date | string;
  readonly last_heartbeat_at: Date | string;
  readonly closed_at: Date | string | null;
  readonly closed_reason: string | null;
}

export function bindingView(row: BindingRow): DeviceBindingView {
  return {
    id: row.id,
    deviceId: row.device_id,
    userId: row.user_id,
    status: row.status,
    connectionGeneration: seqString(row.connection_generation),
    boundAt: requiredDateString(row.bound_at),
    revokedAt: dateString(row.revoked_at),
  };
}

export function connectionView(row: ConnectionRow): DeviceConnectionView {
  return {
    id: row.id,
    bindingId: row.binding_id,
    deviceId: row.device_id,
    userId: row.user_id,
    generation: seqString(row.generation),
    connectedAt: requiredDateString(row.connected_at),
    lastHeartbeatAt: requiredDateString(row.last_heartbeat_at),
    closedAt: dateString(row.closed_at),
    closedReason: row.closed_reason,
  };
}

export function roomSummaryFromRow(row: RoomListRow): RoomSummary {
  const headSeq = BigInt(row.head_seq);
  // V1 parity: pre-join history is never unread, but the membership boundary
  // itself is readable. Treat seqs below `readable_from_seq` as read, so a
  // rejoin with `head == readableFrom` starts with exactly one unread message.
  const lastRead = BigInt(row.last_read_seq ?? 0);
  const readableFrom = BigInt(row.readable_from_seq);
  const readableFloor = readableFrom > 0n ? readableFrom - 1n : 0n;
  const effectiveRead = lastRead > readableFloor ? lastRead : readableFloor;
  const unread = headSeq > effectiveRead ? Number(headSeq - effectiveRead) : 0;

  return {
    id: row.id,
    organizationId: row.organization_id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    headSeq: headSeq.toString(),
    lastMessageSeq: seqString(row.last_message_seq),
    lastMessageAt: dateString(row.last_message_at),
    membershipGeneration: seqString(row.membership_generation),
    unreadCount: unread,
    memberCount: Number(row.member_count),
    directPeer:
      row.kind === 'direct' && row.peer_user_id !== null && row.peer_display_name !== null
        ? {
            userId: row.peer_user_id,
            displayName: row.peer_display_name,
            kind: row.peer_kind ?? 'human',
          }
        : null,
    lastMessagePreview: row.last_message_preview ?? null,
    lastMessageSenderName: row.last_message_sender_name ?? null,
    createdAt: requiredDateString(row.created_at),
  };
}

export function memberView(row: MemberRow): RoomMemberView {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    kind: row.kind,
    role: row.role,
    generation: seqString(row.generation),
    roleRevision: seqString(row.role_revision),
    joinedAt: requiredDateString(row.joined_at),
  };
}

/** Policy projection shared by room detail and policy updates. */
export function roomPoliciesFromRow(
  room: Pick<
    RoomRow,
    | 'kind'
    | 'member_message_policy'
    | 'member_invite_policy'
    | 'member_history_policy'
    | 'member_join_policy'
    | 'member_profile_policy'
    | 'member_mention_all_policy'
  >,
): RoomPolicies {
  // Direct rooms have no join boundary and no group policy surface; report the
  // defaults so clients can render one schema without special cases.
  if (room.kind === 'direct') {
    return {
      memberMessage: 'members',
      memberInvite: 'owner_admin',
      memberHistory: 'full',
      memberJoin: 'open',
      memberProfile: 'owner_admin',
      memberMentionAll: 'owner_admin',
    };
  }
  return {
    memberMessage: room.member_message_policy,
    memberInvite: room.member_invite_policy,
    memberHistory: room.member_history_policy,
    memberJoin: room.member_join_policy,
    memberProfile: room.member_profile_policy,
    memberMentionAll: room.member_mention_all_policy,
  };
}

export function roomCapabilitiesFromRow(
  room: Pick<RoomRow, 'kind' | 'member_mention_all_policy' | 'status'>,
  role: 'owner' | 'admin' | 'member',
): RoomCapabilities {
  const group = room.kind === 'group';
  const manager = role === 'owner' || role === 'admin';
  const writable = group && room.status === 'active';
  return {
    managePolicy: writable && role === 'owner',
    manageAnnouncement: writable && manager,
    mentionAll:
      room.kind === 'direct' || manager || room.member_mention_all_policy === 'members',
  };
}

export function roomAnnouncementFromRow(
  room: Pick<
    RoomRow,
    'announcement' | 'announcement_revision' | 'announcement_updated_at' | 'announcement_updated_by'
  >,
): RoomAnnouncement {
  return {
    body: room.announcement,
    revision: seqString(room.announcement_revision),
    updatedAt: dateString(room.announcement_updated_at),
    updatedByUserId: room.announcement_updated_by,
  };
}

export async function roomMeetingRef(tx: DbExecutor, roomId: string): Promise<RoomMeetingRef | null> {
  const rows = (await tx`
    select id, parent_room_id, title, status, ended_at, summary_status
    from meetings where room_id = ${roomId}
  `) as unknown as {
    id: string; parent_room_id: string; title: string; status: 'active' | 'archived';
    ended_at: Date | string | null; summary_status: RoomMeetingRef['summaryStatus'];
  }[];
  const row = rows[0];
  return row ? {
    meetingId: row.id, parentRoomId: row.parent_room_id, title: row.title,
    status: row.status, endedAt: dateString(row.ended_at), summaryStatus: row.summary_status,
  } : null;
}

export function messageView(
  row: MessageRow,
  targets: readonly TargetRow[],
  attachments: readonly AttachmentRow[] = [],
  deliveryStates: MessageDeliveryStates | null = null,
  quote: MessageQuoteView | null = null,
): MessageView {
  return {
    id: row.id,
    roomId: row.room_id,
    senderUserId: row.sender_user_id,
    senderDisplayName: row.sender_display_name,
    senderKind: row.sender_kind,
    roomSeq: seqString(row.room_seq),
    clientMessageId: row.client_message_id,
    body: row.body,
    bodyFormat: row.body_format,
    systemKind: row.system_kind ?? null,
    meetingId: row.meeting_id ?? null,
    replyToMessageId: row.reply_to_message_id,
    rootId: row.root_id,
    hop: row.hop,
    quote,
    tombstone: row.tombstone,
    pinned: row.pinned === true,
    recalledAt: dateString(row.recalled_at),
    recalledByUserId: row.recalled_by,
    createdAt: requiredDateString(row.created_at),
    targets: targets.map(targetView),
    attachments: attachments.map(attachmentViewFromRow),
    deliveryStates,
  };
}

function attachmentViewFromRow(row: AttachmentRow): MessageAttachmentView {
  return {
    fileRefId: row.id,
    fileId: row.acd_file_id,
    versionId: row.acd_version_id,
    versionSeq: Number(row.version_seq),
    name: row.name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    hash: row.sha256,
    authorUserId: row.author_user_id,
    authorName: row.author_name,
    createdAt: requiredDateString(row.created_at),
  };
}

function targetView(row: TargetRow): MessageTargetView {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    kind: row.kind,
    mention: row.mention,
    invoke: row.invoke,
  };
}

export function deliveryView(row: DeliveryRow): DeliveryView {
  return {
    id: row.id,
    recipientUserId: row.recipient_user_id,
    originKind: row.origin_kind,
    originId: row.origin_id,
    sourceMessageId: row.source_message_id,
    roomId: row.room_id,
    status: row.status,
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    claimId: row.claim_id,
    claimedByUserId: row.claimed_by_user_id,
    claimedByDeviceId: row.claimed_by_device_id,
    claimedByConnectionId: row.claimed_by_connection_id,
    claimedAt: dateString(row.claimed_at),
    leaseExpiresAt: dateString(row.lease_expires_at),
    nextAttemptAt: dateString(row.next_attempt_at),
    lastError: row.last_error,
    completedAt: dateString(row.completed_at),
    cancelledAt: dateString(row.cancelled_at),
    createdAt: requiredDateString(row.created_at),
    updatedAt: requiredDateString(row.updated_at),
  };
}

/**
 * Every read path must pass the reader's history boundary explicitly. `null`
 * is only allowed for a caller reconciling its own committed send, where the
 * message is known to be inside the sender's window; it is not a way to skip
 * the boundary for quote projection.
 */
export async function loadMessageViews(
  tx: DbExecutor,
  rows: readonly MessageRow[],
  viewerUserId: string | null,
  readableFromSeq: string | number | bigint | null,
): Promise<MessageView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const targets = (await tx`
    select t.message_id, t.user_id, t.mention, t.invoke, u.display_name, u.kind
    from message_targets t
    join users u on u.id = t.user_id
    where t.message_id = any(${ids}::uuid[])
    order by t.user_id
  `) as unknown as TargetRow[];

  const byMessage = new Map<string, TargetRow[]>();
  for (const target of targets) {
    const list = byMessage.get(target.message_id) ?? [];
    list.push(target);
    byMessage.set(target.message_id, list);
  }

  const attachments = (await tx`
    select
      ma.message_id, ma.ordinal, fr.id, fr.acd_file_id, fr.acd_version_id,
      fr.version_seq, fr.name, fr.mime_type, fr.size_bytes, fr.sha256,
      fr.author_user_id, fr.created_at, u.display_name as author_name
    from message_attachments ma
    join file_refs fr on fr.id = ma.file_ref_id
    left join users u on u.id = fr.author_user_id
    where ma.message_id = any(${ids}::uuid[])
    order by ma.message_id, ma.ordinal
  `) as unknown as AttachmentRow[];
  const attachmentsByMessage = new Map<string, AttachmentRow[]>();
  for (const attachment of attachments) {
    const list = attachmentsByMessage.get(attachment.message_id) ?? [];
    list.push(attachment);
    attachmentsByMessage.set(attachment.message_id, list);
  }

  const ownMessageIds =
    viewerUserId === null
      ? []
      : rows.filter((row) => row.sender_user_id === viewerUserId).map((row) => row.id);
  const deliveryStates = await loadMessageDeliveryStates(tx, ids, ownMessageIds, viewerUserId);
  const quotes = await loadMessageQuotes(tx, rows, readableFromSeq);

  return rows.map((row) =>
    messageView(
      row,
      byMessage.get(row.id) ?? [],
      attachmentsByMessage.get(row.id) ?? [],
      deliveryStates.get(row.id) ?? null,
      quotes.get(row.id) ?? null,
    ),
  );
}

interface DeliveryStateRow {
  readonly id: string;
  readonly source_message_id: string;
  readonly recipient_user_id: string;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly claimed_at: Date | string | null;
  readonly updated_at: Date | string;
}

/**
 * Batched sender-only receipt projection. One joined query returns every
 * delivery row for the page, including older history; the web UI no longer
 * depends on a separate 200-row window. Rows are only selected for messages
 * authored by the viewer, so a shared room stream cannot leak another
 * sender's progress.
 */
async function loadMessageDeliveryStates(
  tx: DbExecutor,
  messageIds: readonly string[],
  ownMessageIds: readonly string[],
  viewerUserId: string | null,
): Promise<Map<string, MessageDeliveryStates>> {
  const result = new Map<string, MessageDeliveryStates>();
  if (viewerUserId === null || ownMessageIds.length === 0) return result;

  for (const messageId of ownMessageIds) {
    result.set(messageId, {
      total: 0,
      pending: 0,
      claimed: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      claimedAt: null,
      updatedAt: null,
      recipients: [],
    });
  }

  const rows = (await tx`
    select
      d.id, d.source_message_id, d.recipient_user_id, d.status, d.attempt,
      d.claimed_at, d.updated_at
    from deliveries d
    join messages m on m.id = d.source_message_id
    where d.source_message_id = any(${messageIds}::uuid[])
      and d.origin_kind = 'message'
      and m.sender_user_id = ${viewerUserId}
    order by d.source_message_id, d.recipient_user_id, d.id
  `) as unknown as DeliveryStateRow[];

  const byMessage = new Map<string, DeliveryStateRow[]>();
  for (const row of rows) {
    const list = byMessage.get(row.source_message_id) ?? [];
    list.push(row);
    byMessage.set(row.source_message_id, list);
  }

  for (const [messageId, deliveries] of byMessage) {
    const recipients: MessageDeliveryRecipientState[] = [];
    let claimedAt: string | null = null;
    let updatedAt: string | null = null;
    const counts = { pending: 0, claimed: 0, completed: 0, failed: 0, cancelled: 0 };
    for (const delivery of deliveries) {
      counts[delivery.status] += 1;
      const claimed = dateString(delivery.claimed_at);
      const updated = requiredDateString(delivery.updated_at);
      if (delivery.status === 'claimed') {
        if (claimed !== null && (claimedAt === null || claimed < claimedAt)) claimedAt = claimed;
        if (updatedAt === null || updated > updatedAt) updatedAt = updated;
      }
      recipients.push({
        deliveryId: delivery.id,
        recipientUserId: delivery.recipient_user_id,
        status: delivery.status,
        attempt: delivery.attempt,
        claimedAt: claimed,
        updatedAt: updated,
      });
    }
    result.set(messageId, {
      total: deliveries.length,
      ...counts,
      claimedAt,
      updatedAt,
      recipients,
    });
  }
  return result;
}

/**
 * Resolve reply quotes for the whole page in one parent query. The quote is
 * bounded by the reader's readable boundary, the parent's tombstone state and
 * an existing sender; any failure yields `null` without widening history.
 */
async function loadMessageQuotes(
  tx: DbExecutor,
  rows: readonly MessageRow[],
  readableFromSeq: string | number | bigint | null,
): Promise<Map<string, MessageQuoteView>> {
  const result = new Map<string, MessageQuoteView>();
  const parentIds = [
    ...new Set(
      rows
        .map((row) => row.reply_to_message_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  if (parentIds.length === 0) return result;

  const parents = (await tx`
    select
      m.id, m.room_id, m.sender_user_id, m.body, m.room_seq, m.tombstone,
      m.created_at, u.display_name as sender_display_name, u.kind as sender_kind
    from messages m
    join users u on u.id = m.sender_user_id
    where m.id = any(${parentIds}::uuid[])
  `) as unknown as QuoteParentRow[];
  const byId = new Map(parents.map((parent) => [parent.id, parent]));
  const floor = readableFromSeq === null ? null : BigInt(readableFromSeq);

  for (const row of rows) {
    if (row.reply_to_message_id === null) continue;
    const parent = byId.get(row.reply_to_message_id);
    if (parent === undefined) continue;
    if (parent.room_id !== row.room_id) continue;
    if (parent.tombstone || parent.body.trim().length === 0) continue;
    if (floor !== null && BigInt(parent.room_seq) < floor) continue;
    result.set(row.id, {
      messageId: parent.id,
      senderUserId: parent.sender_user_id,
      senderDisplayName: parent.sender_display_name,
      senderKind: parent.sender_kind,
      preview: truncateUtf8(
        parent.body.replace(/\s+/gu, ' ').trim(),
        NETWORK_LIMITS.quotePreviewBytes,
      ),
      createdAt: requiredDateString(parent.created_at),
    });
  }
  return result;
}

/** Quote preview is bounded by UTF-8 bytes, matching V1's 120-byte limit. */
function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let result = '';
  let bytes = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maxBytes) break;
    result += char;
    bytes += size;
  }
  return result;
}

export async function loadDeliveryRows(
  tx: DbExecutor,
  deliveryIds: readonly string[],
): Promise<DeliveryRow[]> {
  if (deliveryIds.length === 0) return [];
  return (await tx`
    select *
    from deliveries
    where id = any(${deliveryIds}::uuid[])
    order by recipient_user_id, id
  `) as unknown as DeliveryRow[];
}
