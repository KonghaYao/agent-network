import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import type { NetworkPrincipal } from './contracts.ts';
import { appendEvent } from './events.ts';

/**
 * Contacts and blocks are personal. A Coordinator acting for a requester must
 * not read or mutate the requester's private social graph.
 */
export function assertPersonalPrincipal(principal: NetworkPrincipal): void {
  if (principal.representative !== undefined) {
    throw new AppError('FORBIDDEN', 'Representative scope cannot manage contacts');
  }
}

export async function isBlockedBetween(
  tx: DbExecutor,
  userA: string,
  userB: string,
): Promise<boolean> {
  const rows = (await tx`
    select 1
    from contact_blocks
    where (blocker_user_id = ${userA} and blocked_user_id = ${userB})
       or (blocker_user_id = ${userB} and blocked_user_id = ${userA})
    limit 1
  `) as unknown as { '?column?': number }[];
  return rows.length > 0;
}

export async function assertNotBlocked(
  tx: DbExecutor,
  userA: string,
  userB: string,
  message: string,
): Promise<void> {
  if (await isBlockedBetween(tx, userA, userB)) {
    throw new AppError('FORBIDDEN', message);
  }
}

/**
 * A project group may only contain project members. The database trigger is
 * the final guard; this check returns a stable TARGET_INVALID first.
 */
export async function assertRoomProjectMember(
  tx: DbExecutor,
  roomId: string,
  userId: string,
): Promise<void> {
  const projects = (await tx`
    select project_id from project_rooms where room_id = ${roomId} limit 1
  `) as unknown as { project_id: string }[];
  const projectId = projects[0]?.project_id;
  if (projectId === undefined) return;

  const members = (await tx`
    select 1
    from project_members
    where project_id = ${projectId}
      and user_id = ${userId}
      and removed_at is null
    limit 1
  `) as unknown as { '?column?': number }[];
  if (members.length === 0) {
    throw new AppError('TARGET_INVALID', 'Room members must be project members', {
      details: [{ field: 'userId', reason: `not_a_project_member:${userId}` }],
    });
  }
}

export async function linkedProjectId(
  tx: DbExecutor,
  roomId: string,
): Promise<string | null> {
  const rows = (await tx`
    select project_id from project_rooms where room_id = ${roomId} limit 1
  `) as unknown as { project_id: string }[];
  return rows[0]?.project_id ?? null;
}

export interface ProjectRoomEventInput {
  readonly roomId: string;
  readonly type: string;
  readonly action: string;
  readonly actorUserId: string;
  readonly onBehalfOfUserId?: string | null;
  readonly ref?: Readonly<Record<string, unknown>>;
}

/**
 * Room governance also has to be visible in Project Activity for linked rooms.
 * Project membership is not changed here; only the event/activity projection.
 */
export async function recordProjectRoomEvent(
  tx: DbExecutor,
  input: ProjectRoomEventInput,
): Promise<void> {
  const projectId = await linkedProjectId(tx, input.roomId);
  if (projectId === null) return;

  const ref = {
    ...(input.ref ?? {}),
    ...(input.onBehalfOfUserId === undefined || input.onBehalfOfUserId === null
      ? {}
      : { onBehalfOfUserId: input.onBehalfOfUserId }),
  };
  const event = await appendEvent(tx, {
    streamKey: `project:${projectId}`,
    type: input.type,
    actorUserId: input.actorUserId,
    onBehalfOfUserId: input.onBehalfOfUserId ?? null,
    entityType: 'room',
    entityId: input.roomId,
    payload: { projectId, roomId: input.roomId, ...ref },
  });
  await tx`
    insert into activity (source_event_id, project_id, actor_user_id, action, ref)
    values (
      ${event.eventId}, ${projectId}, ${input.actorUserId}, ${input.action},
      ${JSON.stringify(ref)}::text::jsonb
    )
  `;
  await tx`update projects set updated_at = now() where id = ${projectId}`;
}

/** Direct rooms have exactly one peer. Used for block enforcement. */
export function directPeerUserId(
  low: string | null,
  high: string | null,
  userId: string,
): string | null {
  if (low === null || high === null) return null;
  if (low === userId) return high;
  if (high === userId) return low;
  return null;
}
