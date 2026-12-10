import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import { loadRoomAccess } from '@webots/network';
import type { MeetingCapabilities, MeetingPrincipal } from './contracts.ts';
import type { MeetingRow } from './sql.ts';
import { MEETING_LIMITS } from './limits.ts';

export function requireHuman(principal: MeetingPrincipal): void {
  if (principal.kind !== 'human' || principal.representative !== undefined) {
    throw new AppError('FORBIDDEN', '只有人类可以管理会议');
  }
}

export function requireCreator(principal: MeetingPrincipal, meeting: MeetingRow): void {
  requireHuman(principal);
  if (meeting.created_by_user_id !== principal.userId) {
    throw new AppError('FORBIDDEN', '只有会议创建者可以结束会议或管理参与者。');
  }
}

export function requireActive(meeting: MeetingRow): void {
  if (meeting.status !== 'active') {
    throw new AppError('MEETING_ARCHIVED', '会议已结束，不能继续发送或修改内容。');
  }
}

export async function meetingCapabilities(
  tx: DbExecutor, principal: MeetingPrincipal, meeting: MeetingRow,
): Promise<MeetingCapabilities> {
  if (principal.representative !== undefined) throw new AppError('NOT_FOUND', '会议不存在');
  const members = (await tx`
    select 1 from room_memberships where room_id = ${meeting.room_id}
      and user_id = ${principal.userId} and left_at is null
  `) as unknown as unknown[];
  const participant = members.length > 0;
  if (!participant) {
    if (principal.kind !== 'human') throw new AppError('NOT_FOUND', '会议不存在');
    await loadRoomAccess(tx, principal, meeting.parent_room_id);
  }
  const creator = participant && principal.kind === 'human' && meeting.created_by_user_id === principal.userId;
  return {
    canReadTranscript: participant,
    canSend: participant && meeting.status === 'active',
    canEnd: creator && meeting.status === 'active',
    canManageParticipants: creator && meeting.status === 'active',
    canRetrySummary: creator && meeting.status === 'archived' && meeting.summary_attempts < MEETING_LIMITS.summaryAttemptsMax &&
      (meeting.summary_status === 'failed' || (meeting.summary_status === 'ready' && meeting.summary_storage === 'inline' && meeting.project_id !== null)),
  };
}

export async function eligibleAgents(tx: DbExecutor, principal: MeetingPrincipal, parentRoomId: string) {
  const rows = (await tx`
    select u.id as user_id, u.display_name
    from room_memberships rm join users u on u.id = rm.user_id
    join organization_members om on om.user_id = u.id and om.organization_id = ${principal.organizationId} and om.status = 'active'
    left join agent_profiles ap on ap.user_id = u.id
    where rm.room_id = ${parentRoomId} and rm.left_at is null and u.kind = 'agent' and u.status = 'active'
      and ap.runtime_kind is distinct from 'coordinator_swarm'
    order by u.id
    for share of rm, u, om
  `) as unknown as { user_id: string; display_name: string }[];
  return rows.map((row) => ({ userId: row.user_id, displayName: row.display_name }));
}
