import { describe, expect, it } from 'vitest';
import type { RoomDetail } from '../api/types';
import { makeMessage } from '@/test/message-fixtures';
import { mockRooms } from '@/lib/mock/fixtures';
import { patchRoomDetailAfterSend, patchRoomsAfterSend, patchUnreadAfterRead } from './room-cache';

const ROOM = mockRooms[0];

if (ROOM === undefined) throw new Error('fixture missing');

const DETAIL: RoomDetail = {
  ...ROOM,
  members: [],
  readableFromSeq: '1',
  unreadFromSeq: null,
  projectId: null,
  policies: {
    memberMessage: 'members',
    memberInvite: 'owner_admin',
    memberHistory: 'full',
    memberJoin: 'open',
    memberProfile: 'owner_admin',
    memberMentionAll: 'owner_admin',
  },
  policyRevision: '1',
  myRoleRevision: '1',
  announcement: { body: '', revision: '1', updatedAt: null, updatedByUserId: null },
  capabilities: { managePolicy: false, manageAnnouncement: false, mentionAll: false },
};

describe('room cache patches', () => {
  it('advances head and preview after a successful send by the current user', () => {
    const message = makeMessage({
      roomId: ROOM.id,
      roomSeq: '999',
      senderUserId: 'user_me',
      body: '新的最后一条\n消息',
      senderDisplayName: '我',
      createdAt: '2026-11-04T12:00:00.000Z',
    });

    const list = patchRoomsAfterSend({ rooms: [ROOM] }, ROOM.id, message, 'user_me');
    expect(list?.rooms[0]?.headSeq).toBe('999');
    expect(list?.rooms[0]?.lastMessageSeq).toBe('999');
    expect(list?.rooms[0]?.lastMessagePreview).toBe('新的最后一条 消息');
    expect(list?.rooms[0]?.lastMessageSenderName).toBe('我');
    expect(list?.rooms[0]?.unreadCount).toBe(0);

    const detail = patchRoomDetailAfterSend(DETAIL, message, 'user_me');
    expect(detail?.headSeq).toBe('999');
    expect(detail?.lastMessageAt).toBe('2026-11-04T12:00:00.000Z');
  });

  it('keeps unread when another member sends while the user is scrolled up', () => {
    const unreadRoom = { ...ROOM, headSeq: '10', lastMessageSeq: '10', unreadCount: 3 };
    const message = makeMessage({
      roomId: unreadRoom.id,
      roomSeq: '11',
      senderUserId: 'user_yi',
      senderDisplayName: 'Yi',
    });

    const list = patchRoomsAfterSend({ rooms: [unreadRoom] }, unreadRoom.id, message, 'user_me');
    expect(list?.rooms[0]?.headSeq).toBe('11');
    expect(list?.rooms[0]?.unreadCount).toBe(4);

    const detail = patchRoomDetailAfterSend(
      { ...DETAIL, headSeq: '10', lastMessageSeq: '10', unreadCount: 3 },
      message,
      'user_me',
    );
    expect(detail?.unreadCount).toBe(4);
  });

  it('never moves head backwards for an out-of-order reply', () => {
    const message = makeMessage({ roomId: ROOM.id, roomSeq: '1', senderUserId: 'user_yi' });
    const detail = patchRoomDetailAfterSend(DETAIL, message, 'user_me');
    expect(detail?.headSeq).toBe(ROOM.headSeq);
    expect(detail?.unreadCount).toBe(ROOM.unreadCount);
  });

  it('clears unread only when the confirmed watermark covers the head', () => {
    expect(patchUnreadAfterRead(4, '31', '27', '1')).toBe(4);
    expect(patchUnreadAfterRead(4, '31', '31', '1')).toBe(0);
    // readableFrom=28 makes 28 the first unread message, not 29.
    expect(patchUnreadAfterRead(4, '31', '5', '28')).toBe(4);
    expect(patchUnreadAfterRead(1, '31', '0', '31')).toBe(1);
  });
});
