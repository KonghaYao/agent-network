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

export function patchRoomsAfterSend(
  current: RoomsResponse | undefined,
  roomId: string,
  message: ChatMessage,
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
        unreadCount: 0,
      };
    }),
  };
}

export function patchRoomDetailAfterSend(
  current: RoomDetail | undefined,
  message: ChatMessage,
): RoomDetail | undefined {
  if (current === undefined) return current;
  return {
    ...current,
    headSeq: newerHead(current.headSeq, message),
    lastMessageSeq: maxSeq(current.lastMessageSeq, message.roomSeq) ?? current.lastMessageSeq,
    lastMessageAt: message.createdAt,
    lastMessagePreview: messagePreview(message.body),
    lastMessageSenderName: message.senderDisplayName,
    unreadCount: 0,
  };
}
