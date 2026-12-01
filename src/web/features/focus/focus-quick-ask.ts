/**
 * 快速询问的纯逻辑：可读来源筛选、发送目标解析与正文 @ 前缀。
 *
 * 只使用证据自身已授权的定位字段；`readable=false` 时不推断房间或消息。
 * 发送人必须来自 `network_message_context`，缺字段就拒绝发送，避免猜错对象。
 */

import { LIMITS } from '../../../contracts/limits';
import { messageBodyBytes } from '../../lib/chat';
import type { FocusEvidence } from './focus-types';

export interface FocusAskSource {
  evidenceId: string;
  roomId: string;
  messageId: string;
  roomLabel: string;
  excerpt: string;
}

export interface FocusAskContextItem {
  message_id: string;
  sender_id: string;
  sender_name: string;
  sender_kind: string;
}

export interface FocusAskTarget {
  senderId: string;
  senderName: string;
  senderKind: 'human' | 'agent';
}

/** 只保留 readable 且有 room/message 定位的证据，按发生时间倒序（默认最新）。 */
export function focusAskSources(
  evidence: readonly FocusEvidence[],
  roomName: (roomId: string | undefined) => string,
): FocusAskSource[] {
  const at = (value: string): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return [...evidence]
    .reverse()
    .filter(
      (entry): entry is FocusEvidence & { room_id: string; message_id: string } =>
        entry.readable && Boolean(entry.room_id && entry.message_id),
    )
    .sort((left, right) => at(right.occurred_at) - at(left.occurred_at))
    .map((entry) => ({
      evidenceId: entry.evidence_id,
      roomId: entry.room_id,
      messageId: entry.message_id,
      roomLabel: entry.room_name || roomName(entry.room_id),
      excerpt: entry.excerpt ?? '',
    }));
}

/** 从上下文消息中定位来源发送人；缺 sender_id/sender_name/kind 时返回 null。 */
export function focusAskTarget(
  items: readonly FocusAskContextItem[],
  messageId: string,
): FocusAskTarget | null {
  const item = items.find((entry) => entry.message_id === messageId);
  if (!item) return null;
  const senderKind =
    item.sender_kind === 'agent' ? 'agent' : item.sender_kind === 'human' ? 'human' : null;
  if (!senderKind || !item.sender_id || !item.sender_name) return null;
  return {
    senderId: item.sender_id,
    senderName: item.sender_name,
    senderKind,
  };
}

function startsWithMention(body: string, name: string): boolean {
  return Boolean(name) && body.startsWith(`@${name}`);
}

/** 用户没写 `@发送人` 时补在正文开头；已写则原样保留。 */
export function composeFocusAskBody(input: string, senderName: string): string {
  const body = input.trim();
  if (!body) return '';
  return startsWithMention(body, senderName) ? body : `@${senderName} ${body}`;
}

/** Agent 走 invoke 派活，人类走 mentions 提醒；两者都不依赖正文解析。 */
export function focusAskSendArgs(
  target: FocusAskTarget,
): { invoke: string[] } | { mentions: string[] } {
  return target.senderKind === 'agent'
    ? { invoke: [target.senderId] }
    : { mentions: [target.senderId] };
}

/** 含 @ 前缀的最终正文是否超过服务端 UTF-8 字节上限。 */
export function focusAskBodyTooLong(body: string): boolean {
  return messageBodyBytes(body) > LIMITS.messageBodyBytes;
}
