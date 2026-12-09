import type { ChatMessage, MessageAttachment, MessageQuote } from '../api/types';

/** V1 parity: every quote preview is one line of at most 120 characters. */
export const QUOTE_PREVIEW_MAX = 120;

export type QuoteCardState = 'loaded' | 'bounded' | 'recalled' | 'unknown';

export interface QuoteCardContent {
  readonly senderLabel: string;
  readonly preview: string;
  readonly state: QuoteCardState;
}

function compact(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function truncate(value: string): string {
  return value.length > QUOTE_PREVIEW_MAX ? value.slice(0, QUOTE_PREVIEW_MAX) : value;
}

function attachmentTypeLabel(mimeType: string): string {
  if (mimeType.startsWith('image/')) return '图片';
  if (mimeType.startsWith('video/')) return '视频';
  if (mimeType.startsWith('audio/')) return '音频';
  return '文件';
}

/**
 * A file-only parent has an empty body. V1's body carried the `/f/` URL, so
 * the quote card was never blank; V2 keeps attachments separately and must
 * synthesize a readable summary instead.
 */
export function attachmentSummary(
  attachments: readonly MessageAttachment[],
  max = QUOTE_PREVIEW_MAX,
): string | null {
  const first = attachments[0];
  if (first === undefined) return null;
  const name = compact(first.name).length > 0 ? compact(first.name) : '未命名';
  const base = `[${attachmentTypeLabel(first.mimeType)}] ${name}`;
  const summary = attachments.length > 1 ? `${base}（等 ${String(attachments.length)} 个）` : base;
  return truncate(summary).slice(0, max);
}

/** Copy text for a message: body when present, otherwise its attachments. */
export function messageCopyText(message: Pick<ChatMessage, 'body' | 'attachments'>): string {
  const body = message.body.trim();
  if (body.length > 0) return body;
  return attachmentSummary(message.attachments) ?? '（空消息）';
}

function senderLabelFor(
  senderUserId: string | null,
  senderDisplayName: string | null,
  currentUserId: string,
): string {
  if (senderUserId !== null && senderUserId === currentUserId) return '我';
  if (senderDisplayName !== null && senderDisplayName.trim().length > 0) {
    return senderDisplayName;
  }
  return '更早的消息';
}

/**
 * V1 quote content: `sender：preview`. The loaded parent always wins because
 * it is authoritative after a live patch; the bounded `quote` projection is
 * the fallback for parents outside the loaded window.
 */
export function buildQuoteCard(input: {
  readonly replyTo: ChatMessage | null;
  readonly quote: MessageQuote | null | undefined;
  readonly quoteRecalled: boolean;
  readonly currentUserId: string;
}): QuoteCardContent {
  const { replyTo, quote, quoteRecalled, currentUserId } = input;

  if (replyTo !== null) {
    const senderLabel = senderLabelFor(
      replyTo.senderUserId,
      replyTo.senderDisplayName,
      currentUserId,
    );
    if (replyTo.tombstone) {
      return { senderLabel, preview: '此消息已撤回', state: 'recalled' };
    }
    const body = compact(replyTo.body);
    if (body.length > 0) {
      return { senderLabel, preview: truncate(body), state: 'loaded' };
    }
    const attachments = attachmentSummary(replyTo.attachments);
    if (attachments !== null) {
      return { senderLabel, preview: attachments, state: 'loaded' };
    }
    return { senderLabel, preview: '（空消息）', state: 'loaded' };
  }

  const quoteSender =
    quote === null || quote === undefined
      ? null
      : senderLabelFor(quote.senderUserId, quote.senderDisplayName, currentUserId);

  if (quote !== null && quote !== undefined) {
    const preview = compact(quote.preview);
    return {
      senderLabel: quoteSender ?? '更早的消息',
      preview: preview.length > 0 ? truncate(preview) : '引用消息 · 查看上下文',
      state: 'bounded',
    };
  }

  if (quoteRecalled) {
    return {
      senderLabel: quoteSender ?? '更早的消息',
      preview: '此消息已撤回',
      state: 'recalled',
    };
  }

  return {
    senderLabel: quoteSender ?? '更早的消息',
    preview: '引用消息 · 查看上下文',
    state: 'unknown',
  };
}
