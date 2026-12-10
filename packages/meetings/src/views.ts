import type { DbExecutor } from '@webots/db';
import type { MeetingDetailView, MeetingPrincipal } from './contracts.ts';
import { meetingCapabilities } from './access.ts';
import { iso, nullableIso, loadParticipants, type MeetingRow } from './sql.ts';

export async function meetingView(tx: DbExecutor, principal: MeetingPrincipal, row: MeetingRow): Promise<MeetingDetailView> {
  const capabilities = await meetingCapabilities(tx, principal, row);
  const participants = await loadParticipants(tx, row.room_id);
  const active = participants.filter((member) => member.leftAt === null);
  const reads = capabilities.canReadTranscript ? (await tx`
    select last_read_seq from read_positions where room_id = ${row.room_id} and user_id = ${principal.userId}
  `) as unknown as { last_read_seq: string }[] : [];
  return {
    id: row.id, organizationId: row.organization_id, parentRoomId: row.parent_room_id,
    parentRoomTitle: row.parent_room_title, roomId: row.room_id, projectId: row.project_id, title: row.title,
    status: row.status, createdByUserId: row.created_by_user_id, createdByName: row.created_by_name,
    startedAt: iso(row.started_at), endedAt: nullableIso(row.ended_at), endedByUserId: row.ended_by_user_id,
    endedByName: row.ended_by_name, endReason: row.end_reason,
    participantCount: active.length, agentCount: active.filter((member) => member.kind === 'agent').length,
    unreadCount: capabilities.canReadTranscript ? Math.max(0, Number(BigInt(row.head_seq) - BigInt(reads[0]?.last_read_seq ?? 0))) : 0,
    lastMessageAt: nullableIso(row.last_message_at),
    summary: { status: row.summary_status, storage: row.summary_storage, fileRefId: row.summary_file_ref_id,
      fileId: row.file_id, libraryPath: row.file_path ?? row.summary_file_path, versionId: row.version_id,
      readyAt: nullableIso(row.summary_ready_at), errorCode: row.summary_error_code,
      errorMessage: row.summary_error_message, attempts: row.summary_attempts },
    capabilities, participants, summaryMarkdown: row.summary_markdown, notificationMessageId: row.notification_message_id,
  };
}
