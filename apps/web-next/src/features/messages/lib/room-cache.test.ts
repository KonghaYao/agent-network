import { describe, expect, it } from 'vitest';
import type { RoomDetail } from '../api/types';
import { makeMessage } from '@/test/message-fixtures';
import { mockRooms } from '@/lib/mock/fixtures';
import { patchRoomDetailAfterSend, patchRoomsAfterSend } from './room-cache';

const ROOM = mockRooms[0];

if (ROOM === undefined) throw new Error('fixture missing');

const DETAIL: RoomDetail = {
  ...ROOM,
  members: [],
  readableFromSeq: '1',
  projectId: null,
};

describe('room cache patches', () => {
  it('advances head and preview after a successful send', () => {
    const message = makeMessage({
      roomId: ROOM.id,
      roomSeq: '999',
      body: '新的最后一条\n消息',
      senderDisplayName: '我',
      createdAt: '2026-11-04T12:00:00.000Z',
    });

    const list = patchRoomsAfterSend({ rooms: [ROOM] }, ROOM.id, message);
    expect(list?.rooms[0]?.headSeq).toBe('999');
    expect(list?.rooms[0]?.lastMessageSeq).toBe('999');
    expect(list?.rooms[0]?.lastMessagePreview).toBe('新的最后一条 消息');
    expect(list?.rooms[0]?.lastMessageSenderName).toBe('我');
    expect(list?.rooms[0]?.unreadCount).toBe(0);

    const detail = patchRoomDetailAfterSend(DETAIL, message);
    expect(detail?.headSeq).toBe('999');
    expect(detail?.lastMessageAt).toBe('2026-11-04T12:00:00.000Z');
  });

  it('never moves head backwards for an out-of-order reply', () => {
    const message = makeMessage({ roomId: ROOM.id, roomSeq: '1' });
    const detail = patchRoomDetailAfterSend(DETAIL, message);
    expect(detail?.headSeq).toBe(ROOM.headSeq);
  });
});
