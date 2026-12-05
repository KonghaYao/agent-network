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

export const ROOM_ATTACHMENT_MAX_BYTES = 16 * 1024 * 1024;
export const ROOM_ATTACHMENT_MAX_COUNT = 5;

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
  readonly projectId: string | null;
}

export interface MessageTargetView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly mention: boolean;
  readonly invoke: boolean;
}

export interface NetworkMessageAttachment {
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
  readonly pinned: boolean;
  readonly recalledAt: string | null;
  readonly recalledByUserId: string | null;
  readonly createdAt: string;
  readonly targets: readonly MessageTargetView[];
  readonly attachments: readonly NetworkMessageAttachment[];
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
  readonly attachments?: readonly {
    readonly fileId: string;
    readonly versionId: string;
  }[];
}

export interface SendMessageResult {
  readonly message: NetworkMessage;
  readonly deliveries: readonly NetworkDelivery[];
  readonly replayed: boolean;
}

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
  readonly attachment: NetworkMessageAttachment;
  readonly contentText: string | null;
  readonly contentUrl: string;
  readonly downloadUrl: string;
  readonly previewable: boolean;
  readonly inlineText: boolean;
}

export function roomAttachmentContentUrl(
  roomId: string,
  fileRefId: string,
  download = false,
): string {
  const base = `/api/network/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(fileRefId)}/content`;
  return download ? `${base}?download=1` : base;
}

export type ContactRequestStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';

export interface NetworkContact {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  /** Contact search hits do not include the link timestamp. */
  readonly linkedAt?: string | null;
}

export interface NetworkContactRequest {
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

export interface NetworkBlock {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface NetworkReport {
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

export interface NetworkRoomInvitation {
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

export type RoomJoinRequestStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'expired';

export interface NetworkJoinRequest {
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

export interface NetworkRoomPin {
  readonly roomId: string;
  readonly messageId: string;
  readonly pinnedByUserId: string;
  readonly pinnedByDisplayName: string;
  readonly createdAt: string;
  readonly message: NetworkMessage;
}

export interface PinResult {
  readonly pin: NetworkRoomPin;
  readonly replayed: boolean;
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
  readonly room: NetworkRoomDetail;
  readonly previousOwnerUserId: string;
  readonly newOwnerUserId: string;
  readonly replayed: boolean;
}


function csrfHeaders(): Record<string, string> {
  const csrf = readCsrfToken();
  if (csrf === null) throw new ApiError(403, 'FORBIDDEN', '缺少 CSRF 令牌，请刷新页面');
  return { 'x-csrf-token': csrf };
}

function parseXhrBody(text: string): unknown {
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function xhrError(status: number, body: unknown): ApiError {
  const failure = (body as {
    error?: { code?: string; message?: string; details?: readonly { field?: string; reason: string }[] };
  } | null)?.error;
  return new ApiError(
    status,
    failure?.code ?? 'UNAVAILABLE',
    failure?.message ?? '上传失败',
    failure?.details ?? [],
  );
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

/**
 * Multipart upload with progress and cancellation. The bytes go to the room's
 * ACD workspace; the message transaction later pins the returned version.
 */
export function uploadRoomAttachment(
  roomId: string,
  file: File,
  requestId: string,
  options: {
    readonly onProgress?: (loaded: number, total: number) => void;
    readonly signal?: AbortSignal;
  } = {},
): Promise<RoomAttachmentUpload> {
  if (file.size > ROOM_ATTACHMENT_MAX_BYTES) {
    return Promise.reject(
      new ApiError(413, 'INVALID_ARGUMENT', '单个附件不能超过 16 MiB'),
    );
  }
  const csrf = readCsrfToken();
  if (csrf === null) {
    return Promise.reject(new ApiError(403, 'FORBIDDEN', '缺少 CSRF 令牌，请刷新页面'));
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('request_id', requestId);
    const abort = () => xhr.abort();
    xhr.open('POST', `/api/network/rooms/${encodeURIComponent(roomId)}/attachments`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('x-csrf-token', csrf);
    xhr.setRequestHeader('accept', 'application/json');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) options.onProgress?.(event.loaded, event.total);
    };
    xhr.onload = () => {
      options.signal?.removeEventListener('abort', abort);
      const body = parseXhrBody(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) {
        const attachment = (body as { attachment?: RoomAttachmentUpload } | null)
          ?.attachment;
        if (attachment === undefined) {
          reject(new ApiError(xhr.status, 'UNAVAILABLE', '上传响应无效'));
          return;
        }
        resolve(attachment);
        return;
      }
      reject(xhrError(xhr.status, body));
    };
    xhr.onerror = () => {
      options.signal?.removeEventListener('abort', abort);
      reject(new ApiError(0, 'UNAVAILABLE', '上传失败，请检查网络后重试'));
    };
    xhr.onabort = () => {
      options.signal?.removeEventListener('abort', abort);
      const error = new DOMException('Upload aborted', 'AbortError');
      reject(error);
    };
    if (options.signal?.aborted === true) {
      const error = new DOMException('Upload aborted', 'AbortError');
      reject(error);
      return;
    }
    options.signal?.addEventListener('abort', abort, { once: true });
    xhr.send(form);
  });
}

export async function readRoomAttachment(
  roomId: string,
  fileRefId: string,
): Promise<RoomAttachmentRead> {
  return request<RoomAttachmentRead>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(fileRefId)}`,
  );
}

export async function copyRoomAttachmentToLibrary(
  projectId: string,
  input: {
    readonly roomId: string;
    readonly fileRefId: string;
    readonly requestId: string;
    readonly path?: string;
  },
): Promise<{ readonly fileRefId: string; readonly entry: { readonly path: string } }> {
  return request(
    `/api/files/projects/${encodeURIComponent(projectId)}/room-refs`,
    {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({
        room_id: input.roomId,
        file_ref_id: input.fileRefId,
        request_id: input.requestId,
        ...(input.path === undefined ? {} : { path: input.path }),
      }),
    },
  );
}

export async function createDirectRoom(peerUserId: string): Promise<NetworkRoomDetail> {
  const body = await request<{ room: NetworkRoomDetail }>('/api/network/rooms/direct', {
    method: 'POST',
    headers: csrfHeaders(),
    body: JSON.stringify({ peerUserId }),
  });
  return body.room;
}

export async function listContacts(): Promise<readonly NetworkContact[]> {
  const body = await request<{ contacts: NetworkContact[] }>('/api/network/contacts');
  return body.contacts;
}

export async function searchContacts(
  query: string,
): Promise<readonly NetworkContact[]> {
  const params = new URLSearchParams({ query });
  const body = await request<{ contacts: NetworkContact[] }>(
    `/api/network/contacts/search?${params.toString()}`,
  );
  return body.contacts;
}

export async function sendContactRequest(
  targetUserId: string,
  message: string | null = null,
): Promise<NetworkContactRequest> {
  const body = await request<{ request: NetworkContactRequest }>(
    '/api/network/contact-requests',
    {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ targetUserId, message }),
    },
  );
  return body.request;
}

export async function listContactRequests(
  direction: 'incoming' | 'outgoing',
  status: ContactRequestStatus = 'pending',
): Promise<readonly NetworkContactRequest[]> {
  const params = new URLSearchParams({ direction, status });
  const body = await request<{ requests: NetworkContactRequest[] }>(
    `/api/network/contact-requests?${params.toString()}`,
  );
  return body.requests;
}

export async function respondContactRequest(
  requestId: string,
  action: 'accept' | 'decline' | 'cancel',
): Promise<NetworkContactRequest> {
  const body = await request<{ request: NetworkContactRequest }>(
    `/api/network/contact-requests/${encodeURIComponent(requestId)}/${action}`,
    { method: 'POST', headers: csrfHeaders() },
  );
  return body.request;
}

export async function removeContact(userId: string): Promise<boolean> {
  const body = await request<{ removed: boolean }>(
    `/api/network/contacts/${encodeURIComponent(userId)}`,
    { method: 'DELETE', headers: csrfHeaders() },
  );
  return body.removed;
}

export async function listBlocks(): Promise<readonly NetworkBlock[]> {
  const body = await request<{ blocks: NetworkBlock[] }>('/api/network/blocks');
  return body.blocks;
}

export async function blockUser(
  userId: string,
  reason: string | null = null,
): Promise<NetworkBlock> {
  const body = await request<{ block: NetworkBlock }>('/api/network/blocks', {
    method: 'POST',
    headers: csrfHeaders(),
    body: JSON.stringify({ userId, reason }),
  });
  return body.block;
}

export async function unblockUser(userId: string): Promise<boolean> {
  const body = await request<{ removed: boolean }>(
    `/api/network/blocks/${encodeURIComponent(userId)}`,
    { method: 'DELETE', headers: csrfHeaders() },
  );
  return body.removed;
}

export async function reportUser(input: {
  readonly targetUserId: string;
  readonly reason: string;
  readonly roomId?: string | null;
  readonly messageId?: string | null;
}): Promise<NetworkReport> {
  const body = await request<{ report: NetworkReport }>('/api/network/reports', {
    method: 'POST',
    headers: csrfHeaders(),
    body: JSON.stringify(input),
  });
  return body.report;
}

export async function listMyInvitations(
  status: RoomInvitationStatus = 'pending',
): Promise<readonly NetworkRoomInvitation[]> {
  const params = new URLSearchParams({ status });
  const body = await request<{ invitations: NetworkRoomInvitation[] }>(
    `/api/network/invitations?${params.toString()}`,
  );
  return body.invitations;
}

export async function respondInvitation(
  invitationId: string,
  action: 'accept' | 'decline',
): Promise<NetworkRoomInvitation | NetworkRoomDetail> {
  const path = `/api/network/invitations/${encodeURIComponent(invitationId)}/${action}`;
  if (action === 'accept') {
    const body = await request<{ room: NetworkRoomDetail }>(path, {
      method: 'POST',
      headers: csrfHeaders(),
    });
    return body.room;
  }
  const body = await request<{ invitation: NetworkRoomInvitation }>(path, {
    method: 'POST',
    headers: csrfHeaders(),
  });
  return body.invitation;
}

export async function listRoomInvitations(
  roomId: string,
  status: RoomInvitationStatus = 'pending',
): Promise<readonly NetworkRoomInvitation[]> {
  const params = new URLSearchParams({ status });
  const body = await request<{ invitations: NetworkRoomInvitation[] }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/invitations?${params.toString()}`,
  );
  return body.invitations;
}

export async function inviteRoomMember(
  roomId: string,
  inviteeUserId: string,
  role: 'admin' | 'member' = 'member',
): Promise<NetworkRoomInvitation> {
  const body = await request<{ invitation: NetworkRoomInvitation }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/invitations`,
    {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ inviteeUserId, role }),
    },
  );
  return body.invitation;
}

export async function cancelRoomInvitation(
  invitationId: string,
): Promise<NetworkRoomInvitation> {
  const body = await request<{ invitation: NetworkRoomInvitation }>(
    `/api/network/invitations/${encodeURIComponent(invitationId)}/cancel`,
    { method: 'POST', headers: csrfHeaders() },
  );
  return body.invitation;
}

export async function listJoinRequests(
  roomId: string,
  status: RoomJoinRequestStatus = 'pending',
): Promise<readonly NetworkJoinRequest[]> {
  const params = new URLSearchParams({ status });
  const body = await request<{ requests: NetworkJoinRequest[] }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/join-requests?${params.toString()}`,
  );
  return body.requests;
}

export async function approveJoinRequest(
  roomId: string,
  requestId: string,
): Promise<NetworkRoomMember> {
  const body = await request<{ member: NetworkRoomMember }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/join-requests/${encodeURIComponent(requestId)}/approve`,
    { method: 'POST', headers: csrfHeaders() },
  );
  return body.member;
}

export async function rejectJoinRequest(
  roomId: string,
  requestId: string,
): Promise<NetworkJoinRequest> {
  const body = await request<{ request: NetworkJoinRequest }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/join-requests/${encodeURIComponent(requestId)}/reject`,
    { method: 'POST', headers: csrfHeaders() },
  );
  return body.request;
}

export async function setRoomMemberRole(
  roomId: string,
  userId: string,
  role: 'admin' | 'member',
): Promise<NetworkRoomMember> {
  const body = await request<{ member: NetworkRoomMember }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ role }),
    },
  );
  return body.member;
}

export async function removeRoomMember(roomId: string, userId: string): Promise<void> {
  await request<{ ok: boolean }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(userId)}`,
    { method: 'DELETE', headers: csrfHeaders() },
  );
}

export async function transferRoomOwnership(
  roomId: string,
  targetUserId: string,
): Promise<TransferRoomOwnershipResult> {
  return request<TransferRoomOwnershipResult>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/transfer`,
    {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ targetUserId }),
    },
  );
}

export async function leaveRoom(roomId: string): Promise<LeaveRoomResult> {
  return request<LeaveRoomResult>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/leave`,
    { method: 'POST', headers: csrfHeaders() },
  );
}

export async function dissolveRoom(roomId: string): Promise<DissolveRoomResult> {
  return request<DissolveRoomResult>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/dissolve`,
    { method: 'POST', headers: csrfHeaders() },
  );
}

export async function listPins(roomId: string): Promise<readonly NetworkRoomPin[]> {
  const body = await request<{ pins: NetworkRoomPin[] }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}/pins`,
  );
  return body.pins;
}

export async function pinMessage(messageId: string): Promise<PinResult> {
  return request<PinResult>(`/api/network/messages/${encodeURIComponent(messageId)}/pin`, {
    method: 'POST',
    headers: csrfHeaders(),
  });
}

export async function unpinMessage(
  messageId: string,
): Promise<{ roomId: string; messageId: string; unpinned: boolean }> {
  return request<{ roomId: string; messageId: string; unpinned: boolean }>(
    `/api/network/messages/${encodeURIComponent(messageId)}/pin`,
    { method: 'DELETE', headers: csrfHeaders() },
  );
}

export async function recallMessage(
  messageId: string,
  reason: string | null = null,
): Promise<NetworkMessage> {
  const body = await request<{ message: NetworkMessage }>(
    `/api/network/messages/${encodeURIComponent(messageId)}/recall`,
    {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ reason }),
    },
  );
  return body.message;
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
