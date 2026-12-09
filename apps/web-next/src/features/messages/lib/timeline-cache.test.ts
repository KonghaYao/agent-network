import { describe, expect, it } from 'vitest';
import { makeMessage, makePage } from '@/test/message-fixtures';
import {
  appendNewerMessages,
  clearQuotesForRecalledParent,
  dedupeMessages,
  findMessage,
  flattenTimeline,
  latestLoadedSeq,
  patchTimelineDeliveryState,
  patchTimelineRecipientDelivery,
  type TimelineData,
} from './timeline-cache';

describe('timeline-cache', () => {
  it('flattens newest-first pages into ascending order', () => {
    const older = makePage([makeMessage({ roomSeq: '1' }), makeMessage({ roomSeq: '2' })]);
    const newest = makePage([makeMessage({ roomSeq: '4' }), makeMessage({ roomSeq: '5' })]);
    const messages = flattenTimeline([newest, older]);
    expect(messages.map((message) => message.roomSeq)).toEqual(['1', '2', '4', '5']);
  });

  it('deduplicates by id and clientMessageId', () => {
    const first = makeMessage({ id: 'm1', clientMessageId: 'c1', roomSeq: '1' });
    const duplicateId = makeMessage({ id: 'm1', clientMessageId: 'c2', roomSeq: '1' });
    const duplicateClient = makeMessage({ id: 'm2', clientMessageId: 'c1', roomSeq: '2' });
    const unique = makeMessage({ id: 'm3', clientMessageId: 'c3', roomSeq: '3' });

    const result = dedupeMessages([duplicateClient, unique, first, duplicateId]);
    expect(result.map((message) => message.id)).toEqual(['m1', 'm3']);
  });

  it('appends newer messages into pages[0] without touching older cursors', () => {
    const data: TimelineData = {
      pages: [
        makePage([makeMessage({ roomSeq: '4' }), makeMessage({ roomSeq: '5' })], {
          nextCursor: '4',
          hasMore: true,
          watermark: '5',
        }),
        makePage([makeMessage({ roomSeq: '1' }), makeMessage({ roomSeq: '2' })], {
          nextCursor: null,
          watermark: '3',
        }),
      ],
      pageParams: [null, '4'],
    };

    const result = appendNewerMessages(
      data,
      [makeMessage({ roomSeq: '6' }), makeMessage({ roomSeq: '7' })],
      { watermark: '7', membershipGeneration: '2' },
    );

    expect(result?.pages).toHaveLength(2);
    expect(result?.pages[0]?.messages.map((message) => message.roomSeq)).toEqual([
      '4',
      '5',
      '6',
      '7',
    ]);
    expect(result?.pages[0]?.nextCursor).toBe('4');
    expect(result?.pages[0]?.watermark).toBe('7');
    expect(result?.pages[0]?.membershipGeneration).toBe('2');
    expect(result?.pageParams).toEqual([null, '4']);
  });

  it('drops replayed newer messages with the same clientMessageId', () => {
    const existing = makeMessage({ id: 'm1', clientMessageId: 'c1', roomSeq: '5' });
    const data: TimelineData = {
      pages: [makePage([existing], { watermark: '5' })],
      pageParams: [null],
    };
    const replay = makeMessage({ id: 'm2', clientMessageId: 'c1', roomSeq: '6' });

    const result = appendNewerMessages(data, [replay], {
      watermark: '6',
      membershipGeneration: '1',
    });
    expect(result?.pages[0]?.messages).toHaveLength(1);
    expect(result?.pages[0]?.watermark).toBe('6');
  });

  it('clears reply quotes when the parent is recalled outside the loaded window', () => {
    const reply = makeMessage({
      id: 'reply',
      roomSeq: '9',
      replyToMessageId: 'parent',
      quote: {
        messageId: 'parent',
        senderUserId: 'user_other',
        senderDisplayName: '甲',
        senderKind: 'human',
        preview: '撤回前的引用内容',
        createdAt: '2026-11-04T10:00:00.000Z',
      },
    });
    const other = makeMessage({ id: 'other', roomSeq: '10', body: '无关消息' });
    const data: TimelineData = {
      pages: [makePage([reply, other], { watermark: '10' })],
      pageParams: [null],
    };

    const result = clearQuotesForRecalledParent(data, 'parent');
    expect(result?.pages[0]?.messages[0]?.quote).toBeNull();
    expect(result?.pages[0]?.messages[0]?.quoteRecalled).toBe(true);
    expect(result?.pages[0]?.messages[1]).toEqual(other);
    // Replaying the same event is a no-op, so React Query keeps the cache object.
    expect(clearQuotesForRecalledParent(result, 'parent')).toBe(result);
  });

  it('updates the watermark when no new messages arrive', () => {
    const data: TimelineData = {
      pages: [makePage([makeMessage({ roomSeq: '5' })], { watermark: '5' })],
      pageParams: [null],
    };
    const result = appendNewerMessages(data, [], {
      watermark: '8',
      membershipGeneration: '3',
    });
    expect(result?.pages[0]?.watermark).toBe('8');
    expect(result?.pages[0]?.membershipGeneration).toBe('3');
  });

  it('exposes helpers for latest seq and message lookup', () => {
    const data: TimelineData = {
      pages: [
        makePage([makeMessage({ roomSeq: '8' }), makeMessage({ roomSeq: '9' })]),
        makePage([makeMessage({ roomSeq: '7' })]),
      ],
      pageParams: [null, '8'],
    };
    expect(latestLoadedSeq(data)).toBe('9');
    expect(latestLoadedSeq(undefined, '3')).toBe('3');
    expect(findMessage(data.pages, data.pages[0]?.messages[0]?.id ?? '')?.roomSeq).toBe('8');
    expect(findMessage(data.pages, 'missing')).toBeNull();
  });
});

describe('delivery receipts', () => {
  it('patches one recipient and keeps aggregate counts coherent', () => {
    const message = makeMessage({
      id: 'm1',
      senderUserId: 'me',
      roomSeq: '1',
      deliveryStates: {
        total: 2,
        pending: 1,
        claimed: 1,
        completed: 0,
        failed: 0,
        cancelled: 0,
        claimedAt: '2026-11-04T10:00:00.000Z',
        updatedAt: '2026-11-04T10:00:00.000Z',
        recipients: [
          {
            deliveryId: 'd1',
            recipientUserId: 'agent_a',
            status: 'claimed',
            attempt: 1,
            claimedAt: '2026-11-04T10:00:00.000Z',
            updatedAt: '2026-11-04T10:00:00.000Z',
          },
          {
            deliveryId: 'd2',
            recipientUserId: 'agent_b',
            status: 'pending',
            attempt: 0,
            claimedAt: null,
            updatedAt: '2026-11-04T10:00:00.000Z',
          },
        ],
      },
    });
    const data: TimelineData = { pages: [makePage([message])], pageParams: [null] };

    const next = patchTimelineDeliveryState(
      data,
      'm1',
      'claimed',
      'completed',
      '2026-11-04T10:01:00.000Z',
      { deliveryId: 'd1', recipientUserId: 'agent_a', attempt: 1 },
    );
    const states = next?.pages[0]?.messages[0]?.deliveryStates;
    expect(states).toMatchObject({
      total: 2,
      pending: 1,
      claimed: 0,
      completed: 1,
      claimedAt: null,
    });
    expect(states?.recipients?.find((item) => item.deliveryId === 'd1')?.status).toBe('completed');
  });

  it('applies an action response even when SSE is degraded', () => {
    const message = makeMessage({
      id: 'm2',
      senderUserId: 'me',
      roomSeq: '2',
      deliveryStates: {
        total: 1,
        pending: 0,
        claimed: 0,
        completed: 0,
        failed: 1,
        cancelled: 0,
        claimedAt: null,
        updatedAt: '2026-11-04T10:00:00.000Z',
        recipients: [
          {
            deliveryId: 'd3',
            recipientUserId: 'agent_a',
            status: 'failed',
            attempt: 1,
            claimedAt: null,
            updatedAt: '2026-11-04T10:00:00.000Z',
          },
        ],
      },
    });
    const data: TimelineData = { pages: [makePage([message])], pageParams: [null] };
    const next = patchTimelineRecipientDelivery(data, 'm2', {
      id: 'd3',
      recipientUserId: 'agent_a',
      originKind: 'message',
      originId: 'm2',
      sourceMessageId: 'm2',
      roomId: 'room_test',
      status: 'pending',
      attempt: 1,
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
      createdAt: '2026-11-04T10:00:00.000Z',
      updatedAt: '2026-11-04T10:01:00.000Z',
    });
    expect(next?.pages[0]?.messages[0]?.deliveryStates).toMatchObject({
      total: 1,
      pending: 1,
      failed: 0,
      updatedAt: null,
    });
  });
});
