import { describe, expect, it } from 'vitest';
import { makeMessage } from '@/test/message-fixtures';
import {
  buildTimelineRows,
  estimateRowSize,
  formatDayLabel,
  visibleMessageWatermark,
} from './timeline-rows';

const at = (day: number, hour: number, minute: number): string =>
  new Date(2026, 10, day, hour, minute, 0).toISOString();

describe('timeline-rows', () => {
  it('sorts messages and inserts one date separator per day', () => {
    const rows = buildTimelineRows(
      [
        makeMessage({ id: 'b', roomSeq: '2', createdAt: at(5, 9, 0) }),
        makeMessage({ id: 'a', roomSeq: '1', createdAt: at(4, 18, 0) }),
      ],
      { currentUserId: 'me', unreadFromSeq: null, unreadCount: 0 },
    );

    expect(rows.map((row) => row.kind)).toEqual(['date', 'message', 'date', 'message']);
    expect(rows[1]?.kind === 'message' ? rows[1].message.id : null).toBe('a');
  });

  it('inserts the unread divider before the first unread message from someone else', () => {
    const messages = [1, 2, 3, 4, 5].map((seq) =>
      makeMessage({ id: `m${String(seq)}`, roomSeq: String(seq) }),
    );
    const rows = buildTimelineRows(messages, {
      currentUserId: 'me',
      unreadFromSeq: '3',
      unreadCount: 3,
    });

    const unreadIndex = rows.findIndex((row) => row.kind === 'unread');
    expect(unreadIndex).toBeGreaterThan(-1);
    expect(rows[unreadIndex]?.kind === 'unread' ? rows[unreadIndex].count : null).toBe(3);
    const after = rows.slice(unreadIndex + 1).find((row) => row.kind === 'message');
    expect(after?.kind === 'message' ? after.message.roomSeq : null).toBe('3');
    const before = rows.slice(0, unreadIndex).filter((row) => row.kind === 'message');
    expect(before.map((row) => (row.kind === 'message' ? row.message.roomSeq : ''))).toEqual([
      '1',
      '2',
    ]);
  });

  it('does not divide before the user’s own message at the boundary', () => {
    const messages = [1, 2, 3, 4, 5].map((seq) =>
      makeMessage({
        id: `m${String(seq)}`,
        roomSeq: String(seq),
        senderUserId: seq === 4 ? 'me' : 'other',
      }),
    );
    const rows = buildTimelineRows(messages, {
      currentUserId: 'me',
      unreadFromSeq: '4',
      unreadCount: 2,
    });

    const unreadIndex = rows.findIndex((row) => row.kind === 'unread');
    const after = rows.slice(unreadIndex + 1).find((row) => row.kind === 'message');
    expect(after?.kind === 'message' ? after.message.roomSeq : null).toBe('5');
  });

  it('groups consecutive messages from the same sender within five minutes', () => {
    const rows = buildTimelineRows(
      [
        makeMessage({ id: 'm1', roomSeq: '1', senderUserId: 'u1', createdAt: at(4, 10, 0) }),
        makeMessage({ id: 'm2', roomSeq: '2', senderUserId: 'u1', createdAt: at(4, 10, 3) }),
        makeMessage({ id: 'm3', roomSeq: '3', senderUserId: 'u1', createdAt: at(4, 10, 20) }),
        makeMessage({ id: 'm4', roomSeq: '4', senderUserId: 'u2', createdAt: at(4, 10, 21) }),
      ],
      { currentUserId: 'me', unreadFromSeq: null, unreadCount: 0 },
    );

    const messageRows = rows.filter((row) => row.kind === 'message');
    expect(messageRows.map((row) => (row.kind === 'message' ? row.continuation : null))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  it('keeps own messages aligned and estimates dynamic row heights', () => {
    const rows = buildTimelineRows(
      [
        makeMessage({
          id: 'own',
          roomSeq: '1',
          senderUserId: 'me',
          body: 'a'.repeat(160),
        }),
      ],
      { currentUserId: 'me', unreadFromSeq: null, unreadCount: 0 },
    );

    const messageRow = rows.find((row) => row.kind === 'message');
    expect(messageRow?.kind === 'message' ? messageRow.isOwn : null).toBe(true);
    expect(estimateRowSize(messageRow)).toBeGreaterThan(72);
    expect(estimateRowSize(undefined)).toBe(56);
  });

  it('derives the read watermark only from rows intersecting the viewport', () => {
    const rows = buildTimelineRows(
      [
        makeMessage({ id: 'm1', roomSeq: '1', createdAt: at(4, 10, 0) }),
        makeMessage({ id: 'm2', roomSeq: '2', createdAt: at(4, 10, 1) }),
        makeMessage({ id: 'm3', roomSeq: '3', createdAt: at(4, 10, 2) }),
      ],
      { currentUserId: 'me', unreadFromSeq: null, unreadCount: 0 },
    );
    const messageIndexes = rows
      .map((row, index) => (row.kind === 'message' ? index : -1))
      .filter((index) => index >= 0);

    // Row 0 is the date separator. Viewport covers only message seq 2.
    const items = rows.map((_, index) => ({
      index,
      start: index * 40,
      end: index * 40 + 40,
    }));
    expect(visibleMessageWatermark(rows, items, 45, 85)).toBe('2');
    expect(visibleMessageWatermark(rows, items, 400, 500)).toBeNull();
    expect(messageIndexes).toHaveLength(3);
  });

  it('formats today and yesterday labels', () => {
    expect(formatDayLabel(new Date())).toBe('今天');
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    expect(formatDayLabel(yesterday)).toBe('昨天');
  });
});
