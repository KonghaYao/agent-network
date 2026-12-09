import { describe, expect, test } from 'bun:test';
import { roomSummaryFromRow, type RoomListRow } from './views.ts';

function row(overrides: Partial<RoomListRow> = {}): RoomListRow {
  return {
    id: 'room_1',
    organization_id: 'org_1',
    kind: 'group',
    title: 'Room',
    created_by: 'user_1',
    status: 'active',
    head_seq: '4',
    membership_generation: '1',
    last_message_seq: '4',
    last_message_at: '2026-11-04T10:00:00.000Z',
    direct_user_low: null,
    direct_user_high: null,
    created_at: '2026-11-04T09:00:00.000Z',
    policy_revision: '1',
    member_message_policy: 'members',
    member_invite_policy: 'owner_admin',
    member_history_policy: 'full',
    member_join_policy: 'open',
    member_profile_policy: 'owner_admin',
    member_mention_all_policy: 'owner_admin',
    announcement: '',
    announcement_revision: '1',
    announcement_updated_at: null,
    announcement_updated_by: null,
    last_read_seq: null,
    readable_from_seq: '0',
    member_count: '2',
    peer_user_id: null,
    peer_display_name: null,
    peer_kind: null,
    last_message_preview: null,
    last_message_sender_name: null,
    ...overrides,
  };
}

describe('roomSummaryFromRow unread boundary', () => {
  test('a full-history room counts every message from seq 1', () => {
    expect(roomSummaryFromRow(row({ head_seq: '4', readable_from_seq: '0' })).unreadCount).toBe(4);
  });

  test('readableFrom=1 keeps the first message unread', () => {
    expect(roomSummaryFromRow(row({ head_seq: '4', readable_from_seq: '1' })).unreadCount).toBe(4);
  });

  test('rejoining at the head leaves the first readable message unread', () => {
    expect(
      roomSummaryFromRow(
        row({ head_seq: '4', last_read_seq: '0', readable_from_seq: '4' }),
      ).unreadCount,
    ).toBe(1);
  });

  test('a read watermark at the boundary clears it and never goes negative', () => {
    expect(
      roomSummaryFromRow(
        row({ head_seq: '4', last_read_seq: '4', readable_from_seq: '4' }),
      ).unreadCount,
    ).toBe(0);
    expect(
      roomSummaryFromRow(
        row({ head_seq: '4', last_read_seq: '9', readable_from_seq: '4' }),
      ).unreadCount,
    ).toBe(0);
  });
});
