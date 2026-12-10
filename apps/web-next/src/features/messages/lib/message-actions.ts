import { ApiError } from '@/lib/api/types';
import type { ChatMessage, RoomDetail, RoomMember } from '../api/types';

export const RECALL_WINDOW_MS = 120_000;

export function currentMember(
  room: Pick<RoomDetail, 'members'>,
  currentUserId: string,
): RoomMember | null {
  return room.members.find((member) => member.userId === currentUserId) ?? null;
}

/** V1 parity: group pins belong to the owner; direct rooms cannot pin. */
export function canPinMessages(
  room: Pick<RoomDetail, 'kind' | 'members'>,
  currentUserId: string,
): boolean {
  if (room.kind !== 'group') return false;
  const member = currentMember(room, currentUserId);
  return member?.role === 'owner';
}

/**
 * V2 has no `read_only` flag; the equivalent is a group whose
 * `memberMessage` policy is `owner_admin`. Members of such a room can read but
 * must not see reply/quote/re-edit entry points. Direct rooms are writable
 * unless the membership is gone; blocks are enforced by the server.
 */
export function canSendInRoom(
  room: Pick<RoomDetail, 'kind' | 'members' | 'policies' | 'status' | 'meeting'>,
  currentUserId: string,
): boolean {
  if (room.status === 'dissolved' || room.meeting?.status === 'archived') return false;
  const member = currentMember(room, currentUserId);
  if (member === null) return false;
  if (room.kind === 'direct') return true;
  return !(room.policies.memberMessage === 'owner_admin' && member.role === 'member');
}

/**
 * Reachability hint only. The server decides; the author window is 120s and
 * the group owner can moderate any message. Admin does not inherit it.
 */
export function canRecallMessage(
  message: Pick<ChatMessage, 'senderUserId' | 'tombstone' | 'createdAt'>,
  room: Pick<RoomDetail, 'kind' | 'members' | 'meeting'>,
  currentUserId: string,
  now = Date.now(),
): boolean {
  if (message.tombstone || room.meeting?.status === 'archived') return false;
  if (room.kind === 'group') {
    const member = currentMember(room, currentUserId);
    if (member?.role === 'owner') return true;
  }
  if (message.senderUserId !== currentUserId) return false;
  const createdAt = Date.parse(message.createdAt);
  if (Number.isNaN(createdAt)) return false;
  return now - createdAt <= RECALL_WINDOW_MS;
}

export function describeMessageActionError(
  error: unknown,
  action: 'pin' | 'unpin' | 'recall',
): string {
  if (!(error instanceof ApiError)) {
    return error instanceof Error && error.message.length > 0
      ? error.message
      : '操作失败，请稍后重试。';
  }

  if (error.status === 0 || error.code === 'NETWORK_ERROR') {
    return '网络连接失败，请稍后重试。';
  }
  if (error.status === 404) {
    return '消息不存在，可能已超出可读历史。';
  }
  if (error.status === 403) {
    if (/recall window/i.test(error.message)) {
      return '已超过 120 秒撤回时限；群主可以撤回任意消息。';
    }
    if (action === 'recall') {
      return '当前没有撤回权限：仅作者在 120 秒内或群主可以撤回。';
    }
    return '当前没有置顶权限：仅群主可以置顶，私聊不支持置顶。';
  }
  if (error.code === 'LIMIT') {
    return '置顶数量已达上限（每群最多 3 条），请先取消一条置顶。';
  }
  if (error.code === 'CSRF_MISSING') {
    return '会话校验已过期，请刷新页面后重试。';
  }
  return error.message.length > 0 ? error.message : '操作失败，请稍后重试。';
}
