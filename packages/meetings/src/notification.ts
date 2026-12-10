import { AppError } from '@webots/contracts';
import type { Db } from '@webots/db';
import type { NetworkService } from '@webots/network';
import { MEETING_LIMITS } from './limits.ts';
import type { MeetingRow } from './sql.ts';

export async function notifyMeetingReady(db: Db, network: NetworkService, meeting: MeetingRow): Promise<boolean> {
  if (!meeting.notify_on_ready || meeting.notification_message_id !== null) return false;
  const counts = (await db`
    select count(distinct rm.user_id)::int as count from room_memberships rm
    join users u on u.id = rm.user_id where rm.room_id = ${meeting.room_id} and u.kind = 'agent'
  `) as unknown as { count: number }[];
  const minutes = meeting.ended_at === null ? 0 : Math.max(0, Math.round((new Date(meeting.ended_at).getTime() - new Date(meeting.started_at).getTime()) / 60_000));
  const location = meeting.summary_storage === 'library' && meeting.summary_file_path
    ? `纪要：${meeting.summary_file_path.replace(/^\//, '')}`
    : '纪要未写入资料库，可在会议页查看。';
  const body = [
    `会议「${meeting.title}」已结束，纪要已生成。`,
    `参与：${counts[0]?.count ?? 0} 位 Agent；时长：${minutes} 分钟。`,
    location,
  ].join('\n');
  try {
    const result = await network.messages.sendMeetingSummaryMessage({
      userId: meeting.created_by_user_id, organizationId: meeting.organization_id,
      kind: 'human', scopes: ['network:read', 'network:write'],
    }, meeting.parent_room_id, { meetingId: meeting.id, clientMessageId: `meeting-summary:${meeting.id}`, body });
    await db`
      update meetings set notification_message_id = ${result.message.id}, notification_error = null,
        summary_next_attempt_at = null, updated_at = now() where id = ${meeting.id}
    `;
    return true;
  } catch (error) {
    const permanent = error instanceof AppError && ['NOT_FOUND', 'FORBIDDEN', 'INVALID_ARGUMENT'].includes(error.code);
    // 不存储驱动异常文本，避免连接信息或 SQL 参数进入业务视图。
    await db`
      update meetings set notification_error = ${permanent ? error.code : 'UNAVAILABLE'},
        summary_next_attempt_at = case when ${permanent} then null else now() + make_interval(secs => ${MEETING_LIMITS.summaryRetrySeconds}) end,
        updated_at = now() where id = ${meeting.id} and notification_message_id is null
    `;
    if (!permanent) throw error;
    return false;
  }
}
