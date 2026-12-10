import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type {
  MeetingEndReason, MeetingParticipant, MeetingStatus, MeetingSummaryStatus,
  MeetingSummaryStorage, MeetingTranscript, TranscriptMessage,
} from './contracts.ts';
import { MEETING_LIMITS } from './limits.ts';

type Timestamp = Date | string;
export interface MeetingRow {
  readonly id: string;
  readonly organization_id: string;
  readonly parent_room_id: string;
  readonly parent_room_title: string | null;
  readonly room_id: string;
  readonly project_id: string | null;
  readonly title: string;
  readonly status: MeetingStatus;
  readonly created_by_user_id: string;
  readonly created_by_name: string;
  readonly started_at: Timestamp;
  readonly started_at_cursor: string;
  readonly ended_at: Timestamp | null;
  readonly ended_by_user_id: string | null;
  readonly ended_by_name: string | null;
  readonly end_reason: MeetingEndReason | null;
  readonly summary_status: MeetingSummaryStatus;
  readonly summary_storage: MeetingSummaryStorage | null;
  readonly summary_markdown: string | null;
  readonly summary_file_ref_id: string | null;
  readonly summary_file_path: string | null;
  readonly file_path: string | null;
  readonly file_id: string | null;
  readonly version_id: string | null;
  readonly summary_attempts: number;
  readonly summary_coordinator_attempts: number;
  readonly summary_ready_at: Timestamp | null;
  readonly summary_next_attempt_at: Timestamp | null;
  readonly summary_lease_expires_at: Timestamp | null;
  readonly summary_deadline_at: Timestamp | null;
  readonly summary_error_code: string | null;
  readonly summary_error_message: string | null;
  readonly notify_on_ready: boolean;
  readonly notification_message_id: string | null;
  readonly notification_error: string | null;
  readonly head_seq: string;
  readonly last_message_at: Timestamp | null;
}

export function uuid(value: string, field: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} 必须是 UUID`);
  }
  return value.toLowerCase();
}

export function iso(value: Timestamp): string { return new Date(value).toISOString(); }
export function nullableIso(value: Timestamp | null): string | null { return value === null ? null : iso(value); }

export async function loadMeeting(tx: DbExecutor, meetingId: string, organizationId: string): Promise<MeetingRow> {
  const rows = (await tx`
    select m.*, p.title as parent_room_title, creator.display_name as created_by_name,
      ender.display_name as ended_by_name, r.head_seq, r.last_message_at,
      to_char(m.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as started_at_cursor,
      f.path as file_path, f.acd_file_id as file_id, f.acd_version_id as version_id
    from meetings m
    join rooms p on p.id = m.parent_room_id
    join rooms r on r.id = m.room_id
    join users creator on creator.id = m.created_by_user_id
    left join users ender on ender.id = m.ended_by_user_id
    left join file_refs f on f.id = m.summary_file_ref_id
    where m.id = ${meetingId} and m.organization_id = ${organizationId}
  `) as unknown as MeetingRow[];
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND', '会议不存在');
  return row;
}

export async function loadParticipants(tx: DbExecutor, roomId: string): Promise<MeetingParticipant[]> {
  const rows = (await tx`
    select distinct on (rm.user_id) rm.user_id, u.display_name, u.kind, rm.role, rm.joined_at, rm.left_at
    from room_memberships rm join users u on u.id = rm.user_id
    where rm.room_id = ${roomId}
    order by rm.user_id, rm.generation desc
  `) as unknown as {
    user_id: string; display_name: string; kind: 'human' | 'agent'; role: 'owner' | 'admin' | 'member';
    joined_at: Timestamp; left_at: Timestamp | null;
  }[];
  return rows.map((row) => ({ userId: row.user_id, displayName: row.display_name, kind: row.kind,
    role: row.role, joinedAt: iso(row.joined_at), leftAt: nullableIso(row.left_at) }));
}

export async function readTranscript(tx: DbExecutor, roomId: string): Promise<MeetingTranscript> {
  const stats = (await tx`
    select m.sender_user_id, u.display_name, count(*)::int as count
    from messages m join users u on u.id = m.sender_user_id
    where m.room_id = ${roomId} and not m.tombstone and btrim(m.body) <> ''
    group by m.sender_user_id, u.display_name order by m.sender_user_id
  `) as unknown as { sender_user_id: string; display_name: string; count: number }[];
  const messageCount = stats.reduce((count, row) => count + row.count, 0);
  const rows = (await tx`
    with first_messages as (
      select m.id, m.room_seq, m.sender_user_id, left(m.body, ${MEETING_LIMITS.transcriptMessageMax}) as body, m.created_at
      from messages m where m.room_id = ${roomId} and not m.tombstone and btrim(m.body) <> ''
      order by m.room_seq limit ${MEETING_LIMITS.transcriptFirst}
    ), last_messages as (
      select m.id, m.room_seq, m.sender_user_id, left(m.body, ${MEETING_LIMITS.transcriptMessageMax}) as body, m.created_at
      from messages m where m.room_id = ${roomId} and not m.tombstone and btrim(m.body) <> ''
      order by m.room_seq desc limit ${MEETING_LIMITS.transcriptMax - MEETING_LIMITS.transcriptFirst}
    )
    select m.*, u.display_name, u.kind from (select * from first_messages union select * from last_messages) m
    join users u on u.id = m.sender_user_id order by m.room_seq
  `) as unknown as {
    id: string; room_seq: string; sender_user_id: string; body: string; created_at: Timestamp;
    display_name: string; kind: 'human' | 'agent';
  }[];
  // 优先保留首尾，字符预算不足时从中间删减，不扫描无界正文。
  const messages: TranscriptMessage[] = rows.map((row) => ({ id: row.id, roomSeq: String(row.room_seq),
    senderUserId: row.sender_user_id, body: row.body, createdAt: iso(row.created_at), displayName: row.display_name, kind: row.kind }));
  const last = messages.at(-1);
  let chars = messages.reduce((sum, message) => sum + message.body.length, 0);
  while (chars > MEETING_LIMITS.transcriptCharsMax && messages.length > 1) {
    const removed = messages.splice(Math.floor(messages.length / 2), 1)[0];
    chars -= removed?.body.length ?? 0;
  }
  return { messages, messageCount, omittedCount: messageCount - messages.length,
    speakers: stats.map((row) => ({ userId: row.sender_user_id, displayName: row.display_name, count: row.count })),
    lastSpeaker: last ? { displayName: last.displayName, createdAt: last.createdAt } : null };
}
