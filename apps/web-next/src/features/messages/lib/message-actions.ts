import { ApiError } from '@/lib/api/types';
import type { ChatMessage, RoomDetail, RoomMember } from '../api/types';

export const RECALL_WINDOW_MS = 120_000;

export function currentMember(
  room: Pick<RoomDetail, 'members'>,
  currentUserId: string,
): RoomMember | null {
  return room.members.find((member) => member.userId === currentUserId) ?? null;
}

/** Group pins are owner/admin; direct rooms allow either participant. */
export function canPinMessages(
  room: Pick<RoomDetail, 'kind' | 'members'>,
  currentUserId: string,
): boolean {
  if (room.kind === 'direct') return true;
  const member = currentMember(room, currentUserId);
  return member?.role === 'owner' || member?.role === 'admin';
}

/**
 * Reachability hint only. The server decides; the author window is 120s and
 * group moderators are unrestricted.
 */
export function canRecallMessage(
  message: Pick<ChatMessage, 'senderUserId' | 'tombstone' | 'createdAt'>,
  room: Pick<RoomDetail, 'kind' | 'members'>,
  currentUserId: string,
  now = Date.now(),
): boolean {
  if (message.tombstone) return false;
  if (room.kind === 'group') {
    const member = currentMember(room, currentUserId);
    if (member?.role === 'owner' || member?.role === 'admin') return true;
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
      return '已超过 120 秒撤回时限；群主或管理员可以撤回任意消息。';
    }
    if (action === 'recall') {
      return '当前没有撤回权限：仅作者在 120 秒内或群主/管理员可以撤回。';
    }
    return '当前没有置顶权限：群聊仅群主/管理员，私聊双方可以置顶。';
  }
  if (error.code === 'LIMIT') {
    return '置顶数量已达上限，请先取消一条置顶。';
  }
  if (error.code === 'CSRF_MISSING') {
    return '会话校验已过期，请刷新页面后重试。';
  }
  return error.message.length > 0 ? error.message : '操作失败，请稍后重试。';
}
