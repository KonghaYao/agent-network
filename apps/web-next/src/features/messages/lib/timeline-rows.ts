import {
  differenceInMinutes,
  format,
  isSameYear,
  isToday,
  isYesterday,
  isValid,
  parseISO,
} from 'date-fns';
import { zhCN } from 'date-fns/locale';
import type { ChatMessage } from '../api/types';
import { compareSeq } from './seq';
import { dedupeMessages } from './timeline-cache';

export interface TimelineDateRow {
  readonly kind: 'date';
  readonly key: string;
  readonly day: string;
  readonly label: string;
}

export interface TimelineUnreadRow {
  readonly kind: 'unread';
  readonly key: string;
  readonly count: number;
}

export interface TimelineMessageRow {
  readonly kind: 'message';
  readonly key: string;
  readonly message: ChatMessage;
  readonly replyTo: ChatMessage | null;
  readonly isOwn: boolean;
  readonly continuation: boolean;
  readonly showSender: boolean;
  readonly showTime: boolean;
}

export type TimelineRow = TimelineDateRow | TimelineUnreadRow | TimelineMessageRow;

export interface TimelineRowsOptions {
  readonly currentUserId: string;
  readonly unreadFromSeq: string | null;
  readonly unreadCount: number;
}

const GROUP_WINDOW_MINUTES = 5;

export function formatDayKey(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

export function formatDayLabel(date: Date, now: Date = new Date()): string {
  if (isToday(date)) return '今天';
  if (isYesterday(date)) return '昨天';
  return format(date, isSameYear(date, now) ? 'M月d日 EEEE' : 'yyyy年M月d日 EEEE', {
    locale: zhCN,
  });
}

export function formatMessageTime(value: string): string {
  const date = parseISO(value);
  return isValid(date) ? format(date, 'HH:mm') : '';
}

export function buildTimelineRows(
  messages: readonly ChatMessage[],
  options: TimelineRowsOptions,
): TimelineRow[] {
  const ordered = dedupeMessages(messages);
  const byId = new Map(ordered.map((message) => [message.id, message]));
  const rows: TimelineRow[] = [];

  let previousDay: string | null = null;
  let previousMessage: ChatMessage | null = null;
  let previousDate: Date | null = null;
  let unreadInserted = options.unreadFromSeq === null;

  for (const message of ordered) {
    const parsed = parseISO(message.createdAt);
    const date = isValid(parsed) ? parsed : null;
    const day = date === null ? 'unknown' : formatDayKey(date);

    if (day !== previousDay) {
      rows.push({
        kind: 'date',
        key: `date:${day}`,
        day,
        label: date === null ? '' : formatDayLabel(date),
      });
      previousDay = day;
      previousMessage = null;
      previousDate = null;
    }

    const isOwn = message.senderUserId === options.currentUserId;
    const shouldShowUnread =
      !unreadInserted &&
      options.unreadFromSeq !== null &&
      !isOwn &&
      compareSeq(message.roomSeq, options.unreadFromSeq) >= 0;

    if (shouldShowUnread) {
      rows.push({
        kind: 'unread',
        key: `unread:${options.unreadFromSeq ?? 'none'}`,
        count: options.unreadCount,
      });
      unreadInserted = true;
      previousMessage = null;
      previousDate = null;
    }

    const sameSender =
      previousMessage !== null &&
      previousDate !== null &&
      date !== null &&
      previousMessage.senderUserId === message.senderUserId;
    const closeInTime =
      sameSender &&
      previousDate !== null &&
      date !== null &&
      Math.abs(differenceInMinutes(date, previousDate)) <= GROUP_WINDOW_MINUTES;
    const canGroup =
      previousMessage !== null &&
      previousDate !== null &&
      date !== null &&
      sameSender &&
      closeInTime &&
      !shouldShowUnread &&
      !previousMessage.tombstone &&
      !message.tombstone;

    rows.push({
      kind: 'message',
      key: `message:${message.id}`,
      message,
      replyTo:
        message.replyToMessageId === null ? null : (byId.get(message.replyToMessageId) ?? null),
      isOwn,
      continuation: canGroup,
      showSender: !canGroup,
      showTime: !canGroup,
    });

    previousMessage = message;
    previousDate = date;
  }

  return rows;
}

export interface TimelineVisibleItem {
  readonly index: number;
  readonly start: number;
  readonly end: number;
}

/**
 * Highest message seq among rows intersecting the viewport. Read watermarks
 * must come from what the user can actually see, never from the room head.
 */
export function visibleMessageWatermark(
  rows: readonly TimelineRow[],
  items: readonly TimelineVisibleItem[],
  viewportTop: number,
  viewportBottom: number,
): string | null {
  if (viewportBottom <= viewportTop) return null;
  let watermark: string | null = null;
  for (const item of items) {
    if (item.end <= viewportTop || item.start >= viewportBottom) continue;
    const row = rows[item.index];
    if (row?.kind !== 'message') continue;
    if (watermark === null || compareSeq(row.message.roomSeq, watermark) > 0) {
      watermark = row.message.roomSeq;
    }
  }
  return watermark;
}

export function estimateRowSize(row: TimelineRow | undefined): number {
  if (row === undefined) return 56;
  if (row.kind === 'date') return 40;
  if (row.kind === 'unread') return 40;

  // Keep estimates close to the real bubble metrics: a 13px message line is
  // ~21px tall, the sender/time line is ~16px plus 4px gap, and the group top
  // margin is 12px vs 2px for continuations. Accurate estimates matter because
  // unrendered history above the viewport is not measured until it scrolls in.
  const lines = Math.min(8, Math.max(1, Math.ceil(row.message.body.length / 30)));
  const meta = row.message.attachments.length > 0 ? 18 : 0;
  const targets = row.message.targets.length > 0 ? 20 : 0;
  // The V1-aligned quote card sits outside the bubble and adds one row.
  const quote = row.message.replyToMessageId === null ? 0 : 30;
  const base = row.showSender ? 54 : 24;
  return base + lines * 21 + meta + targets + quote;
}
