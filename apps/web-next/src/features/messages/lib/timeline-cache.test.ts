import { describe, expect, it } from 'vitest';
import { makeMessage, makePage } from '@/test/message-fixtures';
import {
  appendNewerMessages,
  dedupeMessages,
  findMessage,
  flattenTimeline,
  latestLoadedSeq,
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
