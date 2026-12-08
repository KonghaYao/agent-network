import type { RoomsResponse } from '@/lib/api/types';
import type { ChatMessage, RoomDetail } from '../api/types';
import { compareSeq, maxSeq } from './seq';

const PREVIEW_MAX = 240;

export function messagePreview(body: string): string {
  const oneLine = body.replace(/\s+/g, ' ').trim();
  if (oneLine.length === 0) return '（空消息）';
  return oneLine.length > PREVIEW_MAX ? `${oneLine.slice(0, PREVIEW_MAX)}…` : oneLine;
}

function newerHead(current: string, message: ChatMessage): string {
  return compareSeq(message.roomSeq, current) > 0 ? message.roomSeq : current;
}

/**
 * V1 parity: a new message only advances the head and preview. Unread stays a
 * projection of `last_read_seq`, so a message from someone else must not clear
 * it — the sidebar badge is cleared by a confirmed read watermark, not by
 * receiving or sending. Only the current user's own message may clear it.
 */
function nextUnreadCount(
  unreadCount: number,
  previousHead: string,
  headSeq: string,
  senderUserId: string,
  currentUserId: string,
): number {
  if (senderUserId === currentUserId) return 0;
  if (compareSeq(headSeq, previousHead) <= 0) return unreadCount;
  return unreadCount + Number(BigInt(headSeq) - BigInt(previousHead));
}

export function patchRoomsAfterSend(
  current: RoomsResponse | undefined,
  roomId: string,
  message: ChatMessage,
  currentUserId: string,
): RoomsResponse | undefined {
  if (current === undefined) return current;
  return {
    ...current,
    rooms: current.rooms.map((room) => {
      if (room.id !== roomId) return room;
      const headSeq = newerHead(room.headSeq, message);
      return {
        ...room,
        headSeq,
        lastMessageSeq: maxSeq(room.lastMessageSeq, message.roomSeq) ?? room.lastMessageSeq,
        lastMessageAt: message.createdAt,
        lastMessagePreview: messagePreview(message.body),
        lastMessageSenderName: message.senderDisplayName,
        unreadCount: nextUnreadCount(
          room.unreadCount,
          room.headSeq,
          headSeq,
          message.senderUserId,
          currentUserId,
        ),
      };
    }),
  };
}

export function patchRoomDetailAfterSend(
  current: RoomDetail | undefined,
  message: ChatMessage,
  currentUserId: string,
): RoomDetail | undefined {
  if (current === undefined) return current;
  const headSeq = newerHead(current.headSeq, message);
  return {
    ...current,
    headSeq,
    lastMessageSeq: maxSeq(current.lastMessageSeq, message.roomSeq) ?? current.lastMessageSeq,
    lastMessageAt: message.createdAt,
    lastMessagePreview: messagePreview(message.body),
    lastMessageSenderName: message.senderDisplayName,
    unreadCount: nextUnreadCount(
      current.unreadCount,
      current.headSeq,
      headSeq,
      message.senderUserId,
      currentUserId,
    ),
  };
}

/**
 * Applies a confirmed read watermark. The client never assumes "room open =
 * read"; only the server-confirmed position clears the badge, and partially
 * read rooms keep the remaining count. The first readable message stays
 * unread, so the pre-boundary floor is `readableFromSeq - 1`.
 */
export function patchUnreadAfterRead(
  unreadCount: number,
  headSeq: string,
  lastReadSeq: string,
  readableFromSeq: string,
): number {
  let floor = '0';
  try {
    const readableFrom = BigInt(readableFromSeq);
    floor = (readableFrom > 0n ? readableFrom - 1n : 0n).toString();
  } catch {
    floor = '0';
  }
  const effectiveRead = maxSeq(lastReadSeq, floor);
  if (effectiveRead === null) return unreadCount;
  return compareSeq(effectiveRead, headSeq) >= 0
    ? 0
    : Number(BigInt(headSeq) - BigInt(effectiveRead));
}
