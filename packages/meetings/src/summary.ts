import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import { appendEvent, loadRoomAccess, roomStreamKey, type NetworkService } from '@webots/network';
import { requireCreator, requireHuman } from './access.ts';
import type { MeetingDetailView, MeetingMinutesContext, MeetingPrincipal } from './contracts.ts';
import { MEETING_LIMITS } from './limits.ts';
import { buildLocalMinutes } from './minutes.ts';
import { meetingMinutesPath, type MeetingLibraryPort } from './library.ts';
import { notifyMeetingReady } from './notification.ts';
import type { MeetingCoordinatorErrorCode, MeetingCoordinatorPort, MeetingCoordinatorRun } from './coordinator-port.ts';
import { iso, loadMeeting, loadParticipants, readTranscript, uuid } from './sql.ts';
import { meetingView } from './views.ts';

const COORDINATOR_TIMEOUT_MS = 180_000;
const LEASE_SECONDS = 210;

export interface MeetingSummaryServiceOptions {
  readonly coordinator?: MeetingCoordinatorPort | null;
  readonly library?: MeetingLibraryPort | null;
  readonly coordinatorTimeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export class MeetingSummaryService {
  readonly #db: Db;
  readonly #network: NetworkService;
  readonly #coordinatorTimeoutMs: number;
  readonly #pollIntervalMs: number;
  #coordinator: MeetingCoordinatorPort | null;
  #library: MeetingLibraryPort | null;

  setProviders(options: MeetingSummaryServiceOptions): void {
    this.#coordinator = options.coordinator ?? null;
    this.#library = options.library ?? null;
  }
  constructor(db: Db, network: NetworkService, options: MeetingSummaryServiceOptions = {}) {
    this.#db = db;
    this.#network = network;
    this.#coordinatorTimeoutMs = options.coordinatorTimeoutMs ?? COORDINATOR_TIMEOUT_MS;
    this.#pollIntervalMs = options.pollIntervalMs ?? 250;
    this.#coordinator = options.coordinator ?? null;
    this.#library = options.library ?? null;
  }

  async buildContext(meetingIdInput: string, principal: MeetingPrincipal): Promise<MeetingMinutesContext> {
    const meetingId = uuid(meetingIdInput, 'meetingId');
    return this.#db.begin(async (tx) => {
      const meeting = await loadMeeting(tx, meetingId, principal.organizationId);
      await loadRoomAccess(tx, principal, meeting.room_id);
      return contextOf(meeting, await loadParticipants(tx, meeting.room_id), await readTranscript(tx, meeting.room_id));
    });
  }

  /** 为 server adapter 提供已授权的会议快照；不向模型暴露会议房间权限。 */
  async buildCoordinatorContext(meetingIdInput: string, organizationId: string): Promise<MeetingMinutesContext | null> {
    const meetingId = uuid(meetingIdInput, 'meetingId');
    return this.#db.begin(async (tx) => {
      const meeting = await loadMeeting(tx, meetingId, organizationId);
      if (meeting.status !== 'archived' || meeting.project_id === null) return null;
      return contextOf(meeting, await loadParticipants(tx, meeting.room_id), await readTranscript(tx, meeting.room_id));
    });
  }

  async retry(principal: MeetingPrincipal, meetingIdInput: string): Promise<MeetingDetailView> {
    requireHuman(principal);
    const meetingId = uuid(meetingIdInput, 'meetingId');
    return this.#db.begin(async (tx) => {
      const meeting = await loadMeeting(tx, meetingId, principal.organizationId);
      requireCreator(principal, meeting);
      await loadRoomAccess(tx, principal, meeting.room_id, true);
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

  async runOnce(): Promise<{ generated: number; notified: number }> {
    let generated = 0;
    for (let index = 0; index < MEETING_LIMITS.summaryBatchMax; index += 1) {
      const claimed = await this.#claim();
      if (claimed === null) break;
      const result = await this.#generate(claimed.id, claimed.organizationId, claimed.leaseExpiresAt);
      if (result) generated += 1;
    }

    const pending = (await this.#db`
      select id, organization_id from meetings where status = 'archived' and summary_status = 'ready'
        and notify_on_ready and notification_message_id is null and (summary_next_attempt_at is null or summary_next_attempt_at <= now())
      order by updated_at, id limit ${MEETING_LIMITS.summaryBatchMax}
    `) as unknown as { id: string; organization_id: string }[];
    let notified = 0;
    for (const row of pending) {
      const meeting = await loadMeeting(this.#db, row.id, row.organization_id);
      if (await notifyMeetingReady(this.#db, this.#network, meeting)) notified += 1;
    }
    return { generated, notified };
  }

  async #claim(): Promise<{ id: string; organizationId: string; leaseExpiresAt: string } | null> {
    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        select id, organization_id, now() + make_interval(secs => ${LEASE_SECONDS}) as lease_expires_at from meetings
        where status = 'archived' and (
          (summary_status in ('pending', 'failed') and (summary_next_attempt_at is null or summary_next_attempt_at <= now()))
          or (summary_status = 'generating' and summary_lease_expires_at < now())
        ) and summary_attempts < ${MEETING_LIMITS.summaryAttemptsMax}
        order by summary_next_attempt_at nulls first, id limit 1 for update skip locked
      `) as unknown as { id: string; organization_id: string; lease_expires_at: string }[];
      const row = rows[0];
      if (row === undefined) return null;
      const claimed = (await tx`
        update meetings set summary_status = 'generating', summary_attempts = summary_attempts + 1,
          summary_lease_expires_at = ${row.lease_expires_at},
          summary_deadline_at = now() + make_interval(secs => ${Math.floor(this.#coordinatorTimeoutMs / 1000)}), updated_at = now()
        where id = ${row.id} and status = 'archived' and summary_attempts < ${MEETING_LIMITS.summaryAttemptsMax}
        returning id
      `) as unknown as { id: string }[];
      return claimed[0] === undefined ? null : { id: row.id, organizationId: row.organization_id, leaseExpiresAt: row.lease_expires_at };
    });
  }

  async #generate(meetingId: string, organizationId: string, leaseExpiresAt: string): Promise<boolean> {
    const meeting = await loadMeeting(this.#db, meetingId, organizationId);
    if (meeting.summary_status !== 'generating' || meeting.summary_lease_expires_at === null ||
      new Date(meeting.summary_lease_expires_at).getTime() !== new Date(leaseExpiresAt).getTime()) return false;
    const context = await this.#db.begin(async (tx) =>
      contextOf(meeting, await loadParticipants(tx, meeting.room_id), await readTranscript(tx, meeting.room_id)));
    if (context.transcript.messageCount === 0) {
      await this.#finishLocal(meeting, context, null, leaseExpiresAt);
      return true;
    }

    if (this.#coordinator !== null && meeting.project_id !== null && meeting.end_reason === 'manual' &&
      await this.#canUseCoordinator(meeting)) {
      try {
        const run = await this.#runCoordinator(meeting, context);
        const file = validFile(run, meeting.id, meeting.project_id);
        if (file !== null) {
          await this.#finishLibrary(meeting, file.fileRefId, file.path, file.contentText ?? `纪要已写入资料库：${file.path}`, null, leaseExpiresAt);
          return true;
        }
        await this.#finishLocal(meeting, context, 'coordinator_invalid_result', leaseExpiresAt);
        return true;
      } catch (error) {
        const code = this.#coordinator.classifyError(error);
        if (code === 'active_run') {
          await this.#resetPending(meeting.id, leaseExpiresAt);
          return false;
        }
        await this.#finishLocal(meeting, context, `coordinator_${code}`, leaseExpiresAt);
        return true;
      }
    }
    await this.#finishLocal(meeting, context, null, leaseExpiresAt);
    return true;
  }

  async #canUseCoordinator(meeting: Awaited<ReturnType<typeof loadMeeting>>): Promise<boolean> {
    return meeting.end_reason === 'manual' && meeting.project_id !== null;
  }

  async #runCoordinator(meeting: Awaited<ReturnType<typeof loadMeeting>>, context: MeetingMinutesContext): Promise<MeetingCoordinatorRun> {
    const attempt = meeting.summary_coordinator_attempts + 1;
    if (attempt > 3) throw new AppError('LIMIT', 'Coordinator summary attempts exhausted');
    const input = {
      context,
      minutesPath: meetingMinutesPath(context, meeting.id),
      requestId: `meeting-minutes:${meeting.id}:${meeting.summary_attempts + 1}:coordinator`,
      attempt,
    };
    const submitted = await withTimeout(this.#coordinator!.submit(input), this.#remainingTimeout(meeting));
    await this.#db`
      update meetings set summary_coordinator_attempts = summary_coordinator_attempts + 1, summary_run_id = ${submitted.id}, updated_at = now()
      where id = ${meeting.id} and summary_status = 'generating' and summary_lease_expires_at > now()
    `;
    let run = submitted;
    const deadline = this.#deadline(meeting);
    while (!['succeeded', 'failed', 'cancelled'].includes(run.status)) {
      if (Date.now() >= deadline) {
        await withTimeout(this.#coordinator!.requestCancel(run.id, 'meeting_summary_timeout'), 5_000);
        throw new AppError('UNAVAILABLE', 'Coordinator summary timed out');
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(this.#pollIntervalMs, Math.max(1, deadline - Date.now()))));
      run = await withTimeout(this.#coordinator!.getRun(run.id), Math.min(5_000, Math.max(1, deadline - Date.now())));
    }
    if (run.status !== 'succeeded') throw new AppError('UNAVAILABLE', run.errorCode ?? 'Coordinator summary failed');
    return run;
  }

  #deadline(meeting: Awaited<ReturnType<typeof loadMeeting>>): number {
    return meeting.summary_deadline_at === null
      ? Date.now() + this.#coordinatorTimeoutMs
      : new Date(meeting.summary_deadline_at).getTime();
  }

  #remainingTimeout(meeting: Awaited<ReturnType<typeof loadMeeting>>): number {
    return Math.max(1, this.#deadline(meeting) - Date.now());
  }

  async #finishLocal(meeting: Awaited<ReturnType<typeof loadMeeting>>, context: MeetingMinutesContext, errorCode: string | null, leaseExpiresAt: string): Promise<void> {
    const markdown = buildLocalMinutes(context);
    if (this.#library !== null && meeting.project_id !== null) {
      try {
        const file = await this.#library.writeMinutes({
          principal: { userId: meeting.created_by_user_id, organizationId: meeting.organization_id, kind: 'human', scopes: ['network:read', 'network:write', 'file:read', 'file:write'] },
          projectId: meeting.project_id, path: meetingMinutesPath(context, meeting.id), markdown,
          requestId: `meeting-minutes:${meeting.id}:${meeting.summary_attempts}:local`, meetingId: meeting.id, parentRoomId: meeting.parent_room_id,
        });
        await this.#finishLibrary(meeting, file.fileRefId, file.path, file.contentText ?? markdown, errorCode, leaseExpiresAt);
        return;
      } catch (error) {
        errorCode = errorCode ?? (error instanceof AppError && error.code === 'FORBIDDEN'
          ? 'library_forbidden'
          : 'library_unavailable');
      }
    }
    await this.#finishInline(meeting, markdown, errorCode, leaseExpiresAt);
  }

  async #finishLibrary(meeting: Awaited<ReturnType<typeof loadMeeting>>, fileRefId: string, path: string, markdown: string, errorCode: string | null, leaseExpiresAt: string): Promise<void> {
    await this.#db.begin(async (tx) => {
      const updated = (await tx`update meetings set summary_status = 'ready', summary_storage = 'library', summary_markdown = ${markdown.slice(0, MEETING_LIMITS.summaryMax)},
        summary_file_ref_id = ${fileRefId}, summary_file_path = ${path}, summary_ready_at = clock_timestamp(),
        summary_error_code = ${errorCode}, summary_error_message = null, summary_next_attempt_at = null, summary_lease_expires_at = null, summary_deadline_at = null, updated_at = now()
        where id = ${meeting.id} and summary_status = 'generating' and summary_lease_expires_at = ${leaseExpiresAt} returning id`) as unknown as { id: string }[];
      if (updated[0] !== undefined) await this.#readyEvents(tx, meeting, 'library', path);
    });
  }

  async #finishInline(meeting: Awaited<ReturnType<typeof loadMeeting>>, markdown: string, errorCode: string | null, leaseExpiresAt: string): Promise<void> {
    await this.#db.begin(async (tx) => {
      const updated = (await tx`update meetings set summary_status = 'ready', summary_storage = 'inline', summary_markdown = ${markdown.slice(0, MEETING_LIMITS.summaryMax)},
        summary_file_ref_id = null, summary_file_path = null, summary_ready_at = clock_timestamp(),
        summary_error_code = ${errorCode}, summary_error_message = null, summary_next_attempt_at = null, summary_lease_expires_at = null, summary_deadline_at = null, updated_at = now()
        where id = ${meeting.id} and summary_status = 'generating' and summary_lease_expires_at = ${leaseExpiresAt} returning id`) as unknown as { id: string }[];
      if (updated[0] !== undefined) await this.#readyEvents(tx, meeting, 'inline', null);
    });
  }

  async #resetPending(meetingId: string, leaseExpiresAt: string): Promise<void> {
    await this.#db`update meetings set summary_status = 'pending', summary_next_attempt_at = now() + make_interval(secs => ${MEETING_LIMITS.summaryRetrySeconds}),
      summary_attempts = greatest(summary_attempts - 1, 0), summary_lease_expires_at = null, summary_deadline_at = null, updated_at = now()
      where id = ${meetingId} and summary_status = 'generating' and summary_lease_expires_at = ${leaseExpiresAt}`;
  }

  async #readyEvents(tx: DbExecutor, meeting: Awaited<ReturnType<typeof loadMeeting>>, storage: 'inline' | 'library', path: string | null): Promise<void> {
    for (const roomId of [meeting.room_id, meeting.parent_room_id]) {
      await appendEvent(tx, { streamKey: roomStreamKey(roomId), type: 'meeting.summary.ready', actorUserId: meeting.created_by_user_id,
        entityType: 'meeting', entityId: meeting.id, payload: { meetingId: meeting.id, roomId: meeting.room_id, parentRoomId: meeting.parent_room_id, storage, path } });
    }
  }
}

function contextOf(meeting: Awaited<ReturnType<typeof loadMeeting>>, participants: Awaited<ReturnType<typeof loadParticipants>>, transcript: Awaited<ReturnType<typeof readTranscript>>): MeetingMinutesContext {
  return { meetingId: meeting.id, organizationId: meeting.organization_id, createdByUserId: meeting.created_by_user_id,
    parentRoomId: meeting.parent_room_id, projectId: meeting.project_id, title: meeting.title, parentRoomTitle: meeting.parent_room_title,
    startedAt: iso(meeting.started_at), endedAt: meeting.ended_at === null ? null : iso(meeting.ended_at), endReason: meeting.end_reason, participants, transcript };
}

function validFile(run: MeetingCoordinatorRun, meetingId: string, projectId: string | null): MeetingCoordinatorRun['resultFileRefs'][number] | null {
  for (const file of run.resultFileRefs) {
    if (file.spacePurpose === 'library' && file.projectId === projectId && file.path.startsWith('/Deliverables/') && file.path.endsWith('.md') && file.mediaType === 'text/markdown' &&
      file.sizeBytes > 0 && file.sizeBytes <= 20_000 && file.metadata.kind === 'meeting_minutes' &&
      file.metadata.meeting_id === meetingId) return file;
  }
  return null;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new AppError('UNAVAILABLE', '外部纪要服务超时')), timeoutMs);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}
