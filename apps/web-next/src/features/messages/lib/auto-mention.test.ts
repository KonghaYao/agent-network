import { describe, expect, it } from 'vitest';
import type { ChatMessage, RoomMember } from '../api/types';
import { appendLegacyGroupAutoMention } from './auto-mention';

const self: RoomMember = {
  userId: 'self', displayName: '我', kind: 'human', role: 'owner', generation: '1', roleRevision: '1', joinedAt: '',
};
const alice: RoomMember = {
  userId: 'alice', displayName: 'Alice', kind: 'human', role: 'member', generation: '1', roleRevision: '1', joinedAt: '',
};
const agent: RoomMember = {
  userId: 'agent', displayName: 'WeBots 维护员', kind: 'agent', role: 'member', generation: '1', roleRevision: '1', joinedAt: '',
};
function message(senderUserId: string, roomSeq: string): ChatMessage {
  return { id: roomSeq, roomId: 'room', senderUserId, senderDisplayName: '', senderKind: 'human', roomSeq,
    clientMessageId: roomSeq, body: '', bodyFormat: 'markdown', replyToMessageId: null, tombstone: false,
    pinned: false, recalledAt: null, recalledByUserId: null, createdAt: '', targets: [], attachments: [] };
}
const base = { members: [self, alice], messages: [], currentUserId: 'self', hasAttachments: false };

describe('legacy group auto mention', () => {
  it('adds a unique name found in the body', () => {
    expect(appendLegacyGroupAutoMention({ ...base, body: '请 Alice 看看' })).toBe('请 Alice 看看\n@Alice ');
  });
  it('does not guess duplicate names or multiple member hits', () => {
    const duplicate = { ...alice, userId: 'alice-2' };
    expect(appendLegacyGroupAutoMention({ ...base, members: [self, alice, duplicate], body: 'Alice' })).toBe('Alice');
    expect(appendLegacyGroupAutoMention({ ...base, members: [self, alice, { ...agent, userId: 'other', displayName: 'Bob' }], body: 'Alice Bob' })).toBe('Alice Bob');
  });
  it('uses the latest loaded sender as fallback', () => {
    expect(appendLegacyGroupAutoMention({ ...base, body: '你好', messages: [message('self', '2'), message('alice', '3')] })).toBe('你好\n@Alice ');
  });
  it('uses the unique maintainer only as an attachment fallback', () => {
    expect(appendLegacyGroupAutoMention({ ...base, members: [self, agent], body: '', hasAttachments: true })).toBe('\n@WeBots 维护员 ');
  });
  it('does not add when any active member is already mentioned', () => {
    expect(appendLegacyGroupAutoMention({ ...base, body: '@Alice 已经提到' })).toBe('@Alice 已经提到');
  });
  it('does not revive a manually removed token once the body no longer resolves a target', () => {
    expect(appendLegacyGroupAutoMention({ ...base, body: '已删除 @Alice' })).toBe('已删除 @Alice');
  });
});
