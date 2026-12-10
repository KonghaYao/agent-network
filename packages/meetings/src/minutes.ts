import type { MeetingMinutesContext } from './contracts.ts';
import { MEETING_LIMITS } from './limits.ts';

const END_REASONS = {
  manual: '手动结束', idle_timeout: '空闲自动归档', max_duration: '超过最长时长', parent_dissolved: '主群已解散',
} as const;

function label(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/[\\`*_{}\[\]()<>#!|]/g, '\\$&');
}
function time(value: string | null): string {
  return value === null ? '未结束' : `${new Date(value).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** 仅统计结构信息，不把私密 transcript 正文传播到主群可见纪要。 */
export function buildLocalMinutes(context: MeetingMinutesContext): string {
  const { transcript } = context;
  const agents = context.participants.filter((member) => member.kind === 'agent');
  const participants = context.participants.map((member) => `${label(member.displayName)} (${member.kind})`).join('、');
  const last = transcript.lastSpeaker;
  return [
    `# ${label(context.title)}`,
    `- 主群：${label(context.parentRoomTitle ?? '未命名群')}`,
    `- 时间：${time(context.startedAt)} – ${time(context.endedAt)}`,
    `- 参与者：${participants || '无'}`,
    `- 结束方式：${context.endReason === null ? '未结束' : END_REASONS[context.endReason]}`,
    '', '## 概要',
    `- 消息 ${transcript.messageCount} 条；参与 Agent ${agents.length} 个；最后发言 ${last ? `${label(last.displayName)} ${time(last.createdAt)}` : '无'}`,
    `- 发言分布：${transcript.speakers.map((speaker) => `${label(speaker.displayName)} ${speaker.count} 条`).join('、') || '无'}`,
    ...(transcript.messageCount === 0 ? ['- 本次会议没有发言记录。'] : []),
    '', '## 说明',
    '> 本纪要为系统按会议记录自动整理，未经 Coordinator 复核；完整会议记录仅参与者可见。', '',
  ].join('\n').slice(0, MEETING_LIMITS.summaryMax);
}
