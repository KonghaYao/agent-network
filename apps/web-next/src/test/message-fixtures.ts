import type { ChatMessage, MessagePage } from '@/features/messages/api/types';

let sequence = 0;

export function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  sequence += 1;
  const roomSeq = overrides.roomSeq ?? String(sequence);
  return {
    id: `msg_${roomSeq}_${String(sequence)}`,
    roomId: 'room_test',
    senderUserId: 'user_other',
    senderDisplayName: '林可',
    senderKind: 'human',
    roomSeq,
    clientMessageId: `client_${roomSeq}_${String(sequence)}`,
    body: `消息 ${roomSeq}`,
    bodyFormat: 'text',
    replyToMessageId: null,
    tombstone: false,
    pinned: false,
    recalledAt: null,
    recalledByUserId: null,
    createdAt: '2026-11-04T10:00:00.000Z',
    targets: [],
    attachments: [],
    systemKind: null,
    meetingId: null,
    ...overrides,
  };
}

export function makePage(
  messages: readonly ChatMessage[],
  overrides: Partial<MessagePage> = {},
): MessagePage {
  return {
    messages,
    nextCursor: null,
    hasMore: false,
    watermark: messages[messages.length - 1]?.roomSeq ?? '0',
    membershipGeneration: '1',
    resetRequired: false,
    ...overrides,
  };
}
