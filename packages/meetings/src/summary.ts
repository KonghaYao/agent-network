import { AppError } from '@webots/contracts';
import type { Db } from '@webots/db';
import { appendEvent, loadRoomAccess, roomStreamKey, type NetworkService } from '@webots/network';
import { requireCreator, requireHuman } from './access.ts';
import type { MeetingDetailView, MeetingMinutesContext, MeetingPrincipal } from './contracts.ts';
import { MEETING_LIMITS } from './limits.ts';
import { buildLocalMinutes } from './minutes.ts';
import { notifyMeetingReady } from './notification.ts';
import { iso, loadMeeting, loadParticipants, readTranscript, uuid } from './sql.ts';
import { meetingView } from './views.ts';

export class MeetingSummaryService {
  readonly #db: Db;
  readonly #network: NetworkService;
  constructor(db: Db, network: NetworkService) { this.#db = db; this.#network = network; }

  async buildContext(meetingIdInput: string, principal: MeetingPrincipal): Promise<MeetingMinutesContext> {
    const meetingId = uuid(meetingIdInput, 'meetingId');
    return this.#db.begin(async (tx) => {
      const meeting = await loadMeeting(tx, meetingId, principal.organizationId);
      await loadRoomAccess(tx, principal, meeting.room_id);
      return {
        title: meeting.title, parentRoomTitle: meeting.parent_room_title, startedAt: iso(meeting.started_at),
        endedAt: meeting.ended_at === null ? null : iso(meeting.ended_at), endReason: meeting.end_reason,
        participants: await loadParticipants(tx, meeting.room_id), transcript: await readTranscript(tx, meeting.room_id),
      };
    });
  }

  /** P1 的本地 provider 无外部 I/O，领取、快照与 ready 在同一短事务提交。 */
  async runOnce(): Promise<{ generated: number; notified: number }> {
    let generated = 0;
    for (let index = 0; index < MEETING_LIMITS.summaryBatchMax; index += 1) {
      const changed = await this.#db.begin(async (tx) => {
        const rows = (await tx`
          select id, organization_id from meetings
          where status = 'archived' and summary_status in ('pending', 'failed')
            and summary_next_attempt_at <= now() and summary_attempts < ${MEETING_LIMITS.summaryAttemptsMax}
          order by summary_next_attempt_at, id limit 1 for update skip locked
        `) as unknown as { id: string; organization_id: string }[];
        const claimed = rows[0];
        if (!claimed) return false;
        const meeting = await loadMeeting(tx, claimed.id, claimed.organization_id);
        const markdown = buildLocalMinutes({
          title: meeting.title, parentRoomTitle: meeting.parent_room_title, startedAt: iso(meeting.started_at),
          endedAt: meeting.ended_at === null ? null : iso(meeting.ended_at), endReason: meeting.end_reason,
          participants: await loadParticipants(tx, meeting.room_id), transcript: await readTranscript(tx, meeting.room_id),
        });
        await tx`
          update meetings set summary_status = 'ready', summary_storage = 'inline', summary_markdown = ${markdown},
            summary_ready_at = clock_timestamp(), summary_attempts = summary_attempts + 1,
            summary_error_code = null, summary_error_message = null, summary_next_attempt_at = now(), updated_at = now()
          where id = ${meeting.id}
        `;
        for (const roomId of [meeting.room_id, meeting.parent_room_id]) {
          await appendEvent(tx, { streamKey: roomStreamKey(roomId), type: 'meeting.summary.ready',
            actorUserId: meeting.created_by_user_id, entityType: 'meeting', entityId: meeting.id,
            payload: { meetingId: meeting.id, roomId: meeting.room_id, parentRoomId: meeting.parent_room_id, storage: 'inline' } });
        }
        return true;
      });
      if (!changed) break;
      generated += 1;
    }
    const pending = (await this.#db`
      select id, organization_id from meetings where status = 'archived' and summary_status = 'ready'
        and notify_on_ready and notification_message_id is null and summary_next_attempt_at <= now()
      order by summary_next_attempt_at, id limit ${MEETING_LIMITS.summaryBatchMax}
    `) as unknown as { id: string; organization_id: string }[];
    let notified = 0;
    for (const row of pending) {
      const meeting = await loadMeeting(this.#db, row.id, row.organization_id);
      if (await notifyMeetingReady(this.#db, this.#network, meeting)) notified += 1;
    }
    return { generated, notified };
  }

  async retry(principal: MeetingPrincipal, meetingIdInput: string): Promise<MeetingDetailView> {
    requireHuman(principal);
    const meetingId = uuid(meetingIdInput, 'meetingId');
    return this.#db.begin(async (tx) => {
      const initial = await loadMeeting(tx, meetingId, principal.organizationId);
      requireCreator(principal, initial);
      await loadRoomAccess(tx, principal, initial.room_id, true);
      await tx`select id from meetings where id = ${meetingId} for update`;
      const meeting = await loadMeeting(tx, meetingId, principal.organizationId);
      requireCreator(principal, meeting);
      if (meeting.summary_attempts >= MEETING_LIMITS.summaryAttemptsMax) throw new AppError('LIMIT', '纪要重试次数已达上限');
      if (meeting.status !== 'archived' || !(meeting.summary_status === 'failed' ||
        (meeting.summary_status === 'ready' && meeting.summary_storage === 'inline' && meeting.project_id !== null))) {
        throw new AppError('CONFLICT', '当前会议纪要不能重试');
      }
      await tx`
        update meetings set summary_status = 'pending', summary_next_attempt_at = now(),
          summary_coordinator_attempts = 0, summary_lease_expires_at = null, summary_deadline_at = null,
          notify_on_ready = true, notification_error = null, updated_at = now() where id = ${meetingId}
      `;
      return meetingView(tx, principal, await loadMeeting(tx, meetingId, principal.organizationId));
    });
  }
}
