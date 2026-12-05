import { describe, expect, test } from 'bun:test';
import type { NetworkMessage } from '../lib/network-api.ts';
import {
  anchorAtOffset,
  buildTimelineLayout,
  estimateMessageHeight,
  indexAtOffset,
  offsetForAnchor,
  windowRange,
} from './timeline-math.ts';

function message(
  id: string,
  body = `body ${id}`,
  overrides: Partial<NetworkMessage> = {},
): NetworkMessage {
  return {
    id,
    roomId: 'room-1',
    senderUserId: 'user-1',
    senderDisplayName: 'User One',
    senderKind: 'human',
    roomSeq: id,
    clientMessageId: id,
    body,
    bodyFormat: 'markdown',
    replyToMessageId: null,
    tombstone: false,
    pinned: false,
    recalledAt: null,
    recalledByUserId: null,
    createdAt: '2026-11-04T00:00:00.000Z',
    targets: [],
    attachments: [],
    ...overrides,
  };
}

function attachment(): NetworkMessage['attachments'][number] {
  return {
    fileRefId: 'ref-1',
    fileId: 'file-1',
    versionId: 'version-1',
    versionSeq: 1,
    name: 'note.txt',
    mimeType: 'text/plain',
    sizeBytes: 10,
    hash: 'a'.repeat(64),
    authorUserId: 'user-1',
    authorName: 'User One',
    createdAt: '2026-11-04T00:00:00.000Z',
  };
}

describe('timeline layout', () => {
  test('uses measured heights and falls back to estimates', () => {
    const messages = [message('1'), message('2'), message('3')];
    const layout = buildTimelineLayout(
      messages,
      new Map([['2', 200]]),
      false,
    );
    expect(layout.heights).toHaveLength(3);
    expect(layout.heights[1]).toBe(200);
    expect(layout.offsets).toEqual([
      0,
      layout.heights[0]!,
      layout.heights[0]! + 200,
      layout.total,
    ]);
  });

  test('long messages and attachments estimate taller than plain text', () => {
    const plain = estimateMessageHeight(message('1'), false);
    const long = estimateMessageHeight(message('2', '长'.repeat(2_000)), false);
    const withAttachment = estimateMessageHeight(
      message('3', '附件', { attachments: [attachment()] }),
      false,
    );
    const withReply = estimateMessageHeight(
      message('4', '回复', { replyToMessageId: '1' }),
      false,
    );
    expect(long).toBeGreaterThan(plain);
    expect(withAttachment).toBeGreaterThan(plain);
    expect(withReply).toBeGreaterThan(plain);
  });

  test('index lookup clamps before and after the list', () => {
    const layout = buildTimelineLayout(
      [message('1'), message('2'), message('3')],
      new Map([
        ['1', 100],
        ['2', 100],
        ['3', 100],
      ]),
      false,
    );
    expect(indexAtOffset(layout.offsets, -1)).toBe(-1);
    expect(indexAtOffset(layout.offsets, 0)).toBe(0);
    expect(indexAtOffset(layout.offsets, 99)).toBe(0);
    expect(indexAtOffset(layout.offsets, 100)).toBe(1);
    expect(indexAtOffset(layout.offsets, 10_000)).toBe(2);
  });

  test('window covers the viewport plus overscan and stays bounded', () => {
    const messages = Array.from({ length: 1_000 }, (_, index) =>
      message(String(index + 1)),
    );
    const layout = buildTimelineLayout(
      messages,
      new Map(messages.map((row) => [row.id, 100])),
      false,
    );
    const middle = windowRange(layout, 50_000, 800);
    expect(middle.start).toBe(492);
    expect(middle.end).toBe(517);
    expect(middle.end - middle.start).toBeLessThan(300);

    const top = windowRange(layout, 0, 800);
    expect(top.start).toBe(0);
    expect(top.end).toBe(17);

    const bottom = windowRange(layout, layout.total - 800, 800);
    expect(bottom.end).toBe(1_000);
    expect(bottom.start).toBeGreaterThan(980);
  });

  test('empty timeline produces an empty range', () => {
    const layout = buildTimelineLayout([], new Map(), false);
    expect(layout.total).toBe(0);
    expect(windowRange(layout, 0, 800)).toEqual({ start: 0, end: 0 });
    expect(anchorAtOffset(layout, [], 0)).toBeNull();
  });
});

describe('timeline anchor', () => {
  test('prepending older messages keeps the same content under the viewport', () => {
    const later = [message('b'), message('c')];
    const before = buildTimelineLayout(
      later,
      new Map([
        ['b', 100],
        ['c', 100],
      ]),
      false,
    );
    const anchor = anchorAtOffset(before, later, 40);
    expect(anchor).toEqual({ id: 'b', delta: 40 });

    const older = [message('a'), message('b'), message('c')];
    const after = buildTimelineLayout(
      older,
      new Map([
        ['a', 120],
        ['b', 100],
        ['c', 100],
      ]),
      false,
    );
    const index = older.findIndex((row) => row.id === anchor!.id);
    expect(offsetForAnchor(after, index, anchor!)).toBe(160);
  });

  test('anchor stays on the last message when scrolled past the end', () => {
    const messages = [message('1'), message('2')];
    const layout = buildTimelineLayout(
      messages,
      new Map([
        ['1', 80],
        ['2', 80],
      ]),
      false,
    );
    expect(anchorAtOffset(layout, messages, 500)).toEqual({
      id: '2',
      delta: 420,
    });
  });
});
