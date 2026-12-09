import type { ChatMessage } from '../api/types';
import { MESSAGE_BODY_MAX } from './composer-draft';

export const FORWARD_NOTE_MAX = 500;

function compact(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

/**
 * Forwarded text is derived from the authoritative loaded message, never from
 * a preview. It contains no message IDs, file IDs or mention metadata: those
 * would either leak room internals or silently dispatch work in the target
 * room. Attachments cannot be copied across rooms, so the text says so
 * explicitly instead of pretending a file was forwarded.
 */
export function buildForwardBody(input: {
  readonly message: Pick<
    ChatMessage,
    'body' | 'attachments' | 'quote' | 'quoteRecalled' | 'tombstone'
  >;
  readonly senderLabel: string;
  readonly note?: string;
}): string {
  const { message, senderLabel } = input;
  const note = compact(input.note ?? '');
  const body = message.tombstone ? '' : message.body.trim();
  const lines: string[] = [];
  if (note.length > 0) lines.push(note);
  lines.push(`【转发消息】${senderLabel}：`);
  lines.push(body.length > 0 ? body : '（原消息无正文）');

  const quote = message.quote;
  if (!message.tombstone && !message.quoteRecalled && quote !== null && quote !== undefined) {
    const preview = compact(quote.preview);
    if (preview.length > 0) {
      lines.push('', `> 引用 ${quote.senderDisplayName}：${preview}`);
    }
  }

  if (!message.tombstone && message.attachments.length > 0) {
    lines.push(
      '',
      `（原消息含 ${String(message.attachments.length)} 个附件，跨会话转发只发送文本，附件未转发）`,
    );
  }

  return lines.join('\n');
}

export function forwardBodyError(body: string): string | null {
  if (body.trim().length === 0) return '没有可以转发的正文。';
  if (body.length > MESSAGE_BODY_MAX) {
    return `转发后的正文超过 ${String(MESSAGE_BODY_MAX)} 字符，请缩短原消息或说明后再转发。`;
  }
  return null;
}

export function forwardSenderLabel(
  message: Pick<ChatMessage, 'senderUserId' | 'senderDisplayName'>,
  currentUserId: string,
): string {
  return message.senderUserId === currentUserId ? '我' : message.senderDisplayName;
}
