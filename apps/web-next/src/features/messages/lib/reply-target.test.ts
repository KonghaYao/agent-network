import { describe, expect, it } from 'vitest';
import type { ChatMessage, RoomMember } from '../api/types';
import { appendMention, bodyHasMention, resolveReplyAgentTarget } from './reply-target';

function message(overrides: Partial<ChatMessage> & { readonly id: string }): ChatMessage {
  return {
    roomId: 'room_1',
    senderUserId: 'human_1',
    senderDisplayName: 'Human',
    senderKind: 'human',
    roomSeq: '1',
    clientMessageId: `client_${overrides.id}`,
    body: 'body',
    bodyFormat: 'text',
    replyToMessageId: null,
    tombstone: false,
    pinned: false,
    recalledAt: null,
    recalledByUserId: null,
    createdAt: '2026-11-04T10:00:00.000Z',
    targets: [],
    attachments: [],
    ...overrides,
  };
}

function member(userId: string, displayName: string, kind: 'human' | 'agent'): RoomMember {
  return {
    userId,
    displayName,
    kind,
    role: 'member',
    generation: '1',
    roleRevision: '1',
    joinedAt: '2026-11-04T09:00:00.000Z',
  };
}

describe('reply mention helpers', () => {
  it('appends an independent mention once with V1 word boundaries', () => {
    expect(appendMention('', 'Peri')).toBe('@Peri ');
    expect(appendMention('处理一下', 'Peri')).toBe('处理一下 @Peri ');
    expect(appendMention('处理一下 ', 'Peri')).toBe('处理一下 @Peri ');
    expect(appendMention('@Peri 已提到', 'Peri')).toBe('@Peri 已提到');
  });

  it('does not treat a name embedded in a word as an existing mention', () => {
    expect(bodyHasMention('foo@Peri', 'Peri')).toBe(false);
    expect(bodyHasMention('@Peri2', 'Peri')).toBe(false);
    expect(bodyHasMention('你好，@Peri', 'Peri')).toBe(true);
  });
});

describe('resolveReplyAgentTarget', () => {
  const members = [
    member('human_1', '阿甲', 'human'),
    member('human_2', '阿乙', 'human'),
    member('agent_a', 'Agent A', 'agent'),
    member('agent_b', 'Agent B', 'agent'),
  ];

  it('prefers the replied Agent sender', () => {
    const target = message({
      id: 'm1',
      senderUserId: 'agent_a',
      senderDisplayName: 'Agent A',
      senderKind: 'agent',
    });
    const found = resolveReplyAgentTarget({
      messages: [target],
      messageId: target.id,
      members,
      currentUserId: 'human_1',
    });
    expect(found?.userId).toBe('agent_a');
  });

  it('falls back to the loaded root Agent, then the topmost parent Agent', () => {
    const root = message({
      id: 'root',
      roomSeq: '1',
      senderUserId: 'agent_a',
      senderDisplayName: 'Agent A',
      senderKind: 'agent',
    });
    const middle = message({
      id: 'middle',
      roomSeq: '2',
      senderUserId: 'agent_b',
      senderDisplayName: 'Agent B',
      senderKind: 'agent',
      replyToMessageId: 'root',
      rootId: 'root',
      hop: 1,
    });
    const leaf = message({
      id: 'leaf',
      roomSeq: '3',
      senderUserId: 'human_2',
      senderDisplayName: '阿乙',
      replyToMessageId: 'middle',
    });
    const found = resolveReplyAgentTarget({
      messages: [root, middle, leaf],
      messageId: 'leaf',
      members,
      currentUserId: 'human_1',
    });
    expect(found?.userId).toBe('agent_a');
  });

  it('never targets the current user or a human', () => {
    const own = message({
      id: 'own',
      senderUserId: 'human_1',
      senderDisplayName: '阿甲',
    });
    const human = message({
      id: 'human',
      senderUserId: 'human_2',
      senderDisplayName: '阿乙',
      replyToMessageId: 'own',
    });
    expect(
      resolveReplyAgentTarget({
        messages: [own, human],
        messageId: 'human',
        members,
        currentUserId: 'human_1',
      }),
    ).toBeNull();
  });
});
