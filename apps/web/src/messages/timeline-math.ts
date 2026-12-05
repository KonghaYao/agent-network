import type { NetworkMessage } from '../lib/network-api.ts';

/**
 * Pure geometry for the windowed message timeline. Keeping this file free of
 * React and DOM lets the anchor/range rules be unit tested without a browser.
 */

export const TIMELINE_OVERSCAN = 8;
export const TIMELINE_MIN_WINDOW = 14;
export const TIMELINE_FALLBACK_HEIGHT = 96;

export interface TimelineLayout {
  /** `offsets[i]` is the top of message `i`; the last entry is the total. */
  readonly offsets: readonly number[];
  readonly heights: readonly number[];
  readonly total: number;
}

export interface TimelineRange {
  readonly start: number;
  readonly end: number;
}

export interface TimelineAnchor {
  readonly id: string;
  /** Distance from the message top to the viewport top (may be negative). */
  readonly delta: number;
}

const MAX_ESTIMATED_LINES = 60;
const CHARS_PER_LINE = 36;
const LINE_HEIGHT = 20;
const BASE_HEIGHT = 58;
const ATTACHMENT_HEIGHT = 78;
const REPLY_HEIGHT = 34;
const SENDER_HEIGHT = 18;

function finitePositive(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

/**
 * Estimated height is only used for messages outside the mounted window. The
 * mounted window is always measured, and the anchor is restored after those
 * measurements land, so an estimate never becomes the final geometry for a
 * visible message.
 */
export function estimateMessageHeight(
  message: NetworkMessage,
  isGroup: boolean,
): number {
  const explicitLines = message.body.split('\n').length;
  const wrappedLines = Math.ceil(message.body.length / CHARS_PER_LINE);
  const lines = Math.min(
    MAX_ESTIMATED_LINES,
    Math.max(1, explicitLines, wrappedLines),
  );
  const showSender = isGroup && message.senderKind !== 'human';
  return (
    BASE_HEIGHT +
    lines * LINE_HEIGHT +
    message.attachments.length * ATTACHMENT_HEIGHT +
    (message.replyToMessageId === null ? 0 : REPLY_HEIGHT) +
    (showSender ? SENDER_HEIGHT : 0)
  );
}

export function buildTimelineLayout(
  messages: readonly NetworkMessage[],
  measured: ReadonlyMap<string, number>,
  isGroup: boolean,
): TimelineLayout {
  const heights: number[] = new Array<number>(messages.length);
  const offsets: number[] = new Array<number>(messages.length + 1);
  offsets[0] = 0;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    const height =
      finitePositive(measured.get(message.id)) ??
      finitePositive(estimateMessageHeight(message, isGroup)) ??
      TIMELINE_FALLBACK_HEIGHT;
    heights[index] = height;
    offsets[index + 1] = offsets[index]! + height;
  }
  return { offsets, heights, total: offsets[messages.length] ?? 0 };
}

/**
 * Largest index whose top is at or above `y`. Returns `-1` before the first
 * message and the last index after the end.
 */
export function indexAtOffset(offsets: readonly number[], y: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return -1;
  if (y < offsets[0]!) return -1;
  let low = 0;
  let high = count - 1;
  let answer = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (offsets[middle]! <= y) {
      answer = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return answer;
}

export function windowRange(
  layout: TimelineLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = TIMELINE_OVERSCAN,
  minCount = TIMELINE_MIN_WINDOW,
): TimelineRange {
  const count = layout.heights.length;
  if (count === 0) return { start: 0, end: 0 };
  const top = Math.max(0, Math.min(scrollTop, Math.max(0, layout.total - 1)));
  const bottom = top + Math.max(0, viewportHeight);
  const firstVisible = Math.max(0, indexAtOffset(layout.offsets, top));
  const lastVisible = Math.max(
    firstVisible,
    indexAtOffset(layout.offsets, bottom),
  );
  let start = Math.max(0, firstVisible - overscan);
  let end = Math.min(count, lastVisible + 1 + overscan);
  if (end - start < minCount) {
    end = Math.min(count, start + minCount);
    start = Math.max(0, end - minCount);
  }
  return { start, end };
}

export function anchorAtOffset(
  layout: TimelineLayout,
  messages: readonly NetworkMessage[],
  scrollTop: number,
): TimelineAnchor | null {
  if (messages.length === 0) return null;
  const index = Math.max(0, indexAtOffset(layout.offsets, scrollTop));
  const message = messages[index];
  if (message === undefined) return null;
  return {
    id: message.id,
    delta: scrollTop - (layout.offsets[index] ?? 0),
  };
}

export function offsetForAnchor(
  layout: TimelineLayout,
  index: number,
  anchor: TimelineAnchor,
): number {
  return (layout.offsets[index] ?? 0) + anchor.delta;
}
