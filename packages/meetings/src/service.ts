import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import { appendEvent, createNetworkService, loadRoomAccess, roomStreamKey, type NetworkService } from '@webots/network';
import type {
  CreateMeetingInput, ListMeetingsInput, MeetingDetailView, MeetingMutationResult,
  MeetingPage, MeetingPrincipal, MeetingTranscript,
} from './contracts.ts';
import { eligibleAgents, meetingCapabilities, requireActive, requireCreator, requireHuman } from './access.ts';
import { claimIdempotency, completeIdempotency, hashCreate } from './idempotency.ts';
import { MEETING_LIMITS } from './limits.ts';
import { iso, loadMeeting, readTranscript, uuid, type MeetingRow } from './sql.ts';
import { meetingView } from './views.ts';
import { MeetingSummaryService, type MeetingSummaryServiceOptions } from './summary.ts';

export class MeetingService {
  readonly #db: Db;
  readonly #network: NetworkService;
  readonly summary: MeetingSummaryService;

  constructor(db: Db, network: NetworkService = createNetworkService(db), summaryOptions: MeetingSummaryServiceOptions = {}) {
    this.#db = db;
    this.#network = network;
    this.summary = new MeetingSummaryService(db, network, summaryOptions);
  }

  async eligibleAgents(principal: MeetingPrincipal, parentRoomIdInput: string) {
    requireHuman(principal);
    const parentRoomId = uuid(parentRoomIdInput, 'parentRoomId');
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, parentRoomId);
      if (access.room.kind !== 'group') throw new AppError('INVALID_ARGUMENT', '只能在群中创建会议');
      return eligibleAgents(tx, principal, parentRoomId);
    });
  }

  async create(principal: MeetingPrincipal, input: CreateMeetingInput): Promise<MeetingMutationResult> {
    requireHuman(principal);
    const parentRoomId = uuid(input.parentRoomId, 'parentRoomId');
    const title = normalizeTitle(input.title);
    if (!Array.isArray(input.participantUserIds)) throw new AppError('INVALID_ARGUMENT', 'participantUserIds 必须是数组');
    const participantUserIds = [...new Set(input.participantUserIds.map((id) => uuid(id, 'participantUserIds')))].sort();
    requireAgentCount(participantUserIds.length);
    if (typeof input.requestId !== 'string' || !input.requestId.trim() || input.requestId.length > MEETING_LIMITS.requestIdMax) {
      throw new AppError('INVALID_ARGUMENT', 'requestId 无效');
    }
    const key = { organizationId: principal.organizationId, userId: principal.userId,
      requestId: input.requestId, requestHash: hashCreate({ parentRoomId, title, participantUserIds }) };
    return this.#db.begin(async (tx) => {
      const parent = await loadRoomAccess(tx, principal, parentRoomId, true);
      if (parent.room.kind !== 'group') throw new AppError('INVALID_ARGUMENT', '只能在群中创建会议');
      const replay = await claimIdempotency(tx, key);
      if (replay !== null) return { meeting: await meetingView(tx, principal, await loadMeeting(tx, replay, principal.organizationId)), replayed: true };
      if (parent.room.member_message_policy === 'owner_admin' && parent.membership.role === 'member') {
        throw new AppError('FORBIDDEN', '只有群主或管理员可以在该群创建会议');
      }
      await validateAgents(tx, principal, parentRoomId, participantUserIds);
      const counts = (await tx`
        select count(*)::int as count from meetings where parent_room_id = ${parentRoomId} and status = 'active'
      `) as unknown as { count: number }[];
      if ((counts[0]?.count ?? 0) >= MEETING_LIMITS.activePerParentMax) {
        throw new AppError('LIMIT', `该群进行中的会议已达上限（${MEETING_LIMITS.activePerParentMax} 场），请先结束一场。`);
      }
      const times = (await tx`select now() as started_at`) as unknown as { started_at: Date }[];
      const resolvedTitle = title ?? `会议 ${iso(times[0]!.started_at).slice(0, 16).replace('T', ' ')}`;
      const roomId = await this.#network.rooms.createMeetingRoomInTransaction(tx, principal, { title: resolvedTitle, participantUserIds });
      const rows = (await tx`
        insert into meetings (organization_id, parent_room_id, room_id, project_id, title, created_by_user_id)
        values (${principal.organizationId}, ${parentRoomId}, ${roomId},
          (select project_id from project_rooms where room_id = ${parentRoomId}), ${resolvedTitle}, ${principal.userId})
        returning id
      `) as unknown as { id: string }[];
      const meetingId = rows[0]?.id;
      if (!meetingId) throw new Error('meeting insert failed');
      await appendEvent(tx, { streamKey: roomStreamKey(parentRoomId), type: 'meeting.created', actorUserId: principal.userId,
        entityType: 'meeting', entityId: meetingId, payload: { meetingId, roomId, parentRoomId } });
      await completeIdempotency(tx, key, meetingId);
      return { meeting: await meetingView(tx, principal, await loadMeeting(tx, meetingId, principal.organizationId)), replayed: false };
    });
  }

  async get(principal: MeetingPrincipal, meetingIdInput: string): Promise<MeetingDetailView> {
    const meetingId = uuid(meetingIdInput, 'meetingId');
    return this.#db.begin(async (tx) => meetingView(tx, principal, await loadMeeting(tx, meetingId, principal.organizationId)));
  }

  async list(principal: MeetingPrincipal, input: ListMeetingsInput): Promise<MeetingPage> {
    requireHuman(principal);
    const parentRoomId = uuid(input.parentRoomId, 'parentRoomId');
    const status = input.status ?? 'all';
    if (!['active', 'archived', 'all'].includes(status)) throw new AppError('INVALID_ARGUMENT', 'status 无效');
    const limit = input.limit ?? MEETING_LIMITS.pageDefault;
    if (!Number.isInteger(limit) || limit < 1 || limit > MEETING_LIMITS.pageMax) throw new AppError('INVALID_ARGUMENT', 'limit 无效');
    const cursor = input.cursor ?? null;
    if (cursor !== null && (typeof cursor.startedAt !== 'string' || !Number.isFinite(Date.parse(cursor.startedAt)))) {
      throw new AppError('INVALID_ARGUMENT', 'cursor.startedAt 无效');
    }
    const cursorId = cursor ? uuid(cursor.id, 'cursor.id') : null;
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, parentRoomId);
      if (access.room.kind !== 'group') throw new AppError('INVALID_ARGUMENT', '只能列出群会议');
      const rows = (await tx`
        select id from meetings where parent_room_id = ${parentRoomId} and organization_id = ${principal.organizationId}
          and (${status} = 'all' or status = ${status})
          and (${cursorId}::uuid is null or (started_at, id) < (${cursor?.startedAt ?? null}::timestamptz, ${cursorId}::uuid))
        order by started_at desc, id desc limit ${limit + 1}
      `) as unknown as { id: string }[];
      const meetings: MeetingDetailView[] = [];
      let last: MeetingRow | undefined;
      for (const item of rows.slice(0, limit)) {
        last = await loadMeeting(tx, item.id, principal.organizationId);
        meetings.push(await meetingView(tx, principal, last));
      }
      const hasMore = rows.length > limit;
      return { meetings, hasMore, nextCursor: hasMore && last ? { startedAt: last.started_at_cursor, id: last.id } : null };
    });
  }

  async end(principal: MeetingPrincipal, meetingIdInput: string): Promise<MeetingMutationResult> {
    requireHuman(principal);
    const meetingId = uuid(meetingIdInput, 'meetingId');
    return this.#db.begin(async (tx) => {
      const meeting = await lockMeeting(tx, principal, meetingId);
      requireCreator(principal, meeting);
      if (meeting.status === 'archived') return { meeting: await meetingView(tx, principal, meeting), replayed: true };
      await tx`
        update meetings set status = 'archived', ended_at = clock_timestamp(), ended_by_user_id = ${principal.userId},
          end_reason = 'manual', summary_status = 'pending', summary_next_attempt_at = now(), summary_attempts = 0,
          notify_on_ready = true, notification_error = null, updated_at = now()
        where id = ${meetingId}
      `;
      await this.#network.deliveries.cancelOpenForRoomInTransaction(tx, {
        roomId: meeting.room_id, actorUserId: principal.userId, reason: 'meeting_ended',
      });
      const updated = await loadMeeting(tx, meetingId, principal.organizationId);
      for (const roomId of [meeting.room_id, meeting.parent_room_id]) {
        await appendEvent(tx, { streamKey: roomStreamKey(roomId), type: 'meeting.ended', actorUserId: principal.userId,
          entityType: 'meeting', entityId: meetingId, payload: { meetingId, roomId: meeting.room_id,
            parentRoomId: meeting.parent_room_id, endedAt: updated.ended_at === null ? null : iso(updated.ended_at),
            endedBy: principal.userId, reason: 'manual' } });
      }
      return { meeting: await meetingView(tx, principal, updated), replayed: false };
    });
  }

  async addParticipant(principal: MeetingPrincipal, meetingIdInput: string, userIdInput: string): Promise<MeetingDetailView> {
    requireHuman(principal);
    const meetingId = uuid(meetingIdInput, 'meetingId');
    const userId = uuid(userIdInput, 'userId');
    return this.#db.begin(async (tx) => {
      const meeting = await lockMeeting(tx, principal, meetingId);
      requireCreator(principal, meeting);
      requireActive(meeting);
      await validateAgents(tx, principal, meeting.parent_room_id, [userId]);
      const active = (await tx`
        select user_id from room_memberships where room_id = ${meeting.room_id} and left_at is null
      `) as unknown as { user_id: string }[];
      if (active.some((row) => row.user_id === userId)) return meetingView(tx, principal, meeting);
      requireAgentCount(active.length);
      await this.#network.rooms.addMemberInTransaction(tx, { roomId: meeting.room_id, userId,
        actorUserId: principal.userId, role: 'member', via: 'meeting', invitedByUserId: principal.userId });
      return meetingView(tx, principal, await loadMeeting(tx, meetingId, principal.organizationId));
    });
  }

  async removeParticipant(principal: MeetingPrincipal, meetingIdInput: string, userIdInput: string): Promise<MeetingDetailView> {
    requireHuman(principal);
    const meetingId = uuid(meetingIdInput, 'meetingId');
    const userId = uuid(userIdInput, 'userId');
    return this.#db.begin(async (tx) => {
      const meeting = await lockMeeting(tx, principal, meetingId);
      requireCreator(principal, meeting);
      requireActive(meeting);
      if (userId === meeting.created_by_user_id) throw new AppError('INVALID_ARGUMENT', '不能移除会议创建者');
      const active = (await tx`
        select user_id from room_memberships where room_id = ${meeting.room_id} and left_at is null
      `) as unknown as { user_id: string }[];
      if (!active.some((member) => member.user_id === userId)) return meetingView(tx, principal, meeting);
      await this.#network.rooms.revokeMembershipInTransaction(tx, {
        roomId: meeting.room_id, userId, actorUserId: principal.userId, reason: 'removed',
      });
      return meetingView(tx, principal, await loadMeeting(tx, meetingId, principal.organizationId));
    });
  }

  async transcript(principal: MeetingPrincipal, meetingIdInput: string): Promise<MeetingTranscript> {
    const meetingId = uuid(meetingIdInput, 'meetingId');
    return this.#db.begin(async (tx) => {
      const meeting = await loadMeeting(tx, meetingId, principal.organizationId);
      const capabilities = await meetingCapabilities(tx, principal, meeting);
      if (!capabilities.canReadTranscript) throw new AppError('FORBIDDEN', '完整会议记录仅参与者可见');
      return readTranscript(tx, meeting.room_id);
    });
  }
}

export async function lockMeeting(tx: DbExecutor, principal: MeetingPrincipal, meetingId: string): Promise<MeetingRow> {
  const initial = await loadMeeting(tx, meetingId, principal.organizationId);
  requireCreator(principal, initial);
  await loadRoomAccess(tx, principal, initial.room_id, true);
  await tx`select id from meetings where id = ${meetingId} for update`;
  return loadMeeting(tx, meetingId, principal.organizationId);
}

async function validateAgents(tx: DbExecutor, principal: MeetingPrincipal, parentRoomId: string, ids: readonly string[]): Promise<void> {
  const eligible = new Set((await eligibleAgents(tx, principal, parentRoomId)).map((agent) => agent.userId));
  if (ids.some((id) => !eligible.has(id))) throw new AppError('TARGET_INVALID', '只能邀请本群内的 Agent。');
}

function requireAgentCount(count: number): void {
  if (count < 1 || count > MEETING_LIMITS.agentsMax) {
    throw new AppError('INVALID_ARGUMENT', `会议需要至少 1 个、最多 ${MEETING_LIMITS.agentsMax} 个 Agent 参与。`);
  }
}

function normalizeTitle(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > MEETING_LIMITS.titleMax) {
    throw new AppError('INVALID_ARGUMENT', '会议标题长度无效');
  }
  return value.trim();
}

export function createMeetingService(db: Db, network?: NetworkService, summaryOptions: MeetingSummaryServiceOptions = {}): MeetingService {
  return new MeetingService(db, network, summaryOptions);
}
