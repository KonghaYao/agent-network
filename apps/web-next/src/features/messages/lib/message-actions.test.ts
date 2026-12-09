import { describe, expect, it } from 'vitest';
import type { RoomMember } from '../api/types';
import { canPinMessages, canRecallMessage } from './message-actions';

function member(role: RoomMember['role']): RoomMember {
  return {
    userId: 'user_me',
    displayName: 'Me',
    kind: 'human',
    role,
    generation: '1',
    roleRevision: '1',
    joinedAt: '2026-11-04T09:00:00.000Z',
  };
}

function room(kind: 'group' | 'direct', role: RoomMember['role']) {
  return { kind, members: [member(role)] } as const;
}

const ownMessage = {
  senderUserId: 'user_me',
  tombstone: false,
  createdAt: '2026-11-04T12:00:00.000Z',
};

describe('V1 chat action permissions', () => {
  it('only the group owner can pin', () => {
    expect(canPinMessages(room('group', 'owner'), 'user_me')).toBe(true);
    expect(canPinMessages(room('group', 'admin'), 'user_me')).toBe(false);
    expect(canPinMessages(room('group', 'member'), 'user_me')).toBe(false);
    expect(canPinMessages(room('direct', 'owner'), 'user_me')).toBe(false);
  });

  it('only the group owner can recall another member message', () => {
    const otherMessage = { ...ownMessage, senderUserId: 'user_other' };
    const now = Date.parse('2026-11-04T12:00:10.000Z');
    expect(canRecallMessage(otherMessage, room('group', 'owner'), 'user_me', now)).toBe(true);
    expect(canRecallMessage(otherMessage, room('group', 'admin'), 'user_me', now)).toBe(false);
    expect(canRecallMessage(otherMessage, room('direct', 'owner'), 'user_me', now)).toBe(false);
  });

  it('keeps the 120s author window in direct rooms', () => {
    const now = Date.parse('2026-11-04T12:00:10.000Z');
    expect(canRecallMessage(ownMessage, room('direct', 'owner'), 'user_me', now)).toBe(true);
    expect(
      canRecallMessage(
        ownMessage,
        room('direct', 'owner'),
        'user_me',
        Date.parse('2026-11-04T12:03:00.000Z'),
      ),
    ).toBe(false);
  });
});
