import { describe, expect, test } from 'bun:test';
import type { NetworkDelivery, NetworkMessage } from '../lib/network-api.ts';
import { deliveryFor, hasActiveDeliveries, mergeDeliveries, mergeMessages } from './merge.ts';
import { unreadBoundarySeq } from './format.ts';

function message(
  id: string,
  roomSeq: string,
  clientMessageId = id,
): NetworkMessage {
  return {
    id,
    roomId: 'room-1',
    senderUserId: 'user-1',
    senderDisplayName: 'User One',
    senderKind: 'human',
    roomSeq,
    clientMessageId,
    body: `body ${id}`,
    bodyFormat: 'markdown',
    replyToMessageId: null,
    tombstone: false,
    pinned: false,
    recalledAt: null,
    recalledByUserId: null,
    createdAt: '2026-11-04T00:00:00.000Z',
    targets: [],
    attachments: [],
  };
}

function delivery(
  id: string,
  status: NetworkDelivery['status'],
): NetworkDelivery {
  return {
    id,
    recipientUserId: 'agent-1',
    originKind: 'message',
    originId: 'message-1',
    sourceMessageId: 'message-1',
    roomId: 'room-1',
    status,
    attempt: 0,
    maxAttempts: 3,
    claimId: null,
    claimedByUserId: null,
    claimedByDeviceId: null,
    claimedByConnectionId: null,
    claimedAt: null,
    leaseExpiresAt: null,
    nextAttemptAt: null,
    lastError: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: '2026-11-04T00:00:00.000Z',
    updatedAt: '2026-11-04T00:00:00.000Z',
  };
}

describe('message merge', () => {
  test('deduplicates by server id and client message id', () => {
    const first = message('m1', '1');
    const replay = message('m1', '1');
    expect(mergeMessages([first], [replay])).toHaveLength(1);
    expect(mergeMessages([first], [message('m2', '2', 'm1')])).toHaveLength(1);
  });

  test('orders older/newer pages by room sequence', () => {
    const merged = mergeMessages(
      [message('m3', '3'), message('m5', '5')],
      [message('m4', '4')],
    );
    expect(merged.map((item) => item.roomSeq)).toEqual(['3', '4', '5']);
  });

  test('keeps optimistic-looking duplicates out when reconnecting', () => {
    const current = [message('m1', '1'), message('m2', '2')];
    const merged = mergeMessages(current, [
      message('m1', '1'),
      message('m2', '2'),
      message('m3', '3'),
    ]);
    expect(merged).toHaveLength(3);
    expect(merged.map((item) => item.id)).toEqual(['m1', 'm2', 'm3']);
  });
});

describe('delivery merge', () => {
  test('newer status replaces the old status for the same delivery', () => {
    const merged = mergeDeliveries(
      [delivery('d1', 'pending')],
      [delivery('d1', 'completed')],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.status).toBe('completed');
  });

  test('active and per-message lookup', () => {
    const pending = delivery('d1', 'pending');
    const completed = delivery('d2', 'completed');
    expect(hasActiveDeliveries([pending, completed])).toBe(true);
    expect(hasActiveDeliveries([completed])).toBe(false);
    expect(deliveryFor([pending], 'message-1', 'agent-1')?.id).toBe('d1');
    expect(deliveryFor([pending], 'message-1', 'agent-2')).toBeUndefined();
  });
});

describe('unread boundary', () => {
  test('uses head minus unread count as the first unread sequence', () => {
    expect(
      unreadBoundarySeq({
        id: 'room-1',
        organizationId: 'org-1',
        kind: 'group',
        title: null,
        status: 'active',
        headSeq: '10',
        lastMessageSeq: '10',
        lastMessageAt: null,
        membershipGeneration: '1',
        unreadCount: 3,
        memberCount: 2,
        directPeer: null,
        lastMessagePreview: null,
        lastMessageSenderName: null,
        createdAt: '2026-11-04T00:00:00.000Z',
      }),
    ).toBe(8n);
  });

  test('no divider when nothing is unread', () => {
    expect(
      unreadBoundarySeq({
        id: 'room-1',
        organizationId: 'org-1',
        kind: 'direct',
        title: null,
        status: 'active',
        headSeq: '1',
        lastMessageSeq: '1',
        lastMessageAt: null,
        membershipGeneration: '1',
        unreadCount: 0,
        memberCount: 2,
        directPeer: null,
        lastMessagePreview: null,
        lastMessageSenderName: null,
        createdAt: '2026-11-04T00:00:00.000Z',
      }),
    ).toBeNull();
  });
});
