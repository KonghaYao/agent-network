import { describe, expect, test } from 'bun:test';
import { buildLocalMinutes } from './minutes.ts';
import { MEETING_LIMITS } from './limits.ts';
import type { MeetingMinutesContext } from './contracts.ts';

const context: MeetingMinutesContext = {
  meetingId: 'meeting-id', organizationId: 'org-id', createdByUserId: 'creator-id', parentRoomId: 'parent-id', projectId: null,
  title: '设计讨论', parentRoomTitle: '产品组', startedAt: '2026-12-10T01:00:00Z', endedAt: '2026-12-10T01:15:00Z', endReason: 'manual',
  participants: [{ userId: 'a', displayName: 'Agent A', kind: 'agent', role: 'member', joinedAt: '2026-12-10T01:00:00Z', leftAt: null }],
  transcript: { messages: [{ id: 'm', roomSeq: '1', senderUserId: 'a', displayName: 'Agent A', kind: 'agent', body: '不应向非参与者公开的正文', createdAt: '2026-12-10T01:01:00Z' }],
    messageCount: 1, omittedCount: 0, speakers: [{ userId: 'a', displayName: 'Agent A', count: 1 }],
    lastSpeaker: { displayName: 'Agent A', createdAt: '2026-12-10T01:01:00Z' } },
};

describe('确定性系统纪要', () => {
  test('同一输入始终产生相同纪要，且不复制 transcript 正文', () => {
    const markdown = buildLocalMinutes(context);
    expect(markdown).toBe(buildLocalMinutes(structuredClone(context)));
    expect(markdown).toContain('消息 1 条；参与 Agent 1 个');
    expect(markdown).toContain('2026-12-10 01:00 UTC');
    expect(markdown).toContain('Agent A 1 条');
    expect(markdown).toContain('未经 Coordinator 复核');
    expect(markdown).not.toContain(context.transcript.messages[0]!.body);
  });
  test('空会议提供明确说明', () => {
    expect(buildLocalMinutes({ ...context, transcript: { messages: [], messageCount: 0, omittedCount: 0, speakers: [], lastSpeaker: null } })).toContain('本次会议没有发言记录');
  });
  test('元数据转义 Markdown 和换行，输出受大小限制', () => {
    const markdown = buildLocalMinutes({ ...context, title: '# 标题\n[点击](地址)',
      participants: Array.from({ length: 200 }, (_, index) => ({ ...context.participants[0]!, userId: String(index), displayName: '名称'.repeat(200) })) });
    expect(markdown.startsWith('# \\# 标题 \\[点击\\]\\(地址\\)')).toBe(true);
    expect(markdown.length).toBeLessThanOrEqual(MEETING_LIMITS.summaryMax);
  });
});
