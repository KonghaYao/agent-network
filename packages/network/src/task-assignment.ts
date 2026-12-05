import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import { adjustInboxPendingCount, appendEvent, inboxStreamKey } from './events.ts';

export interface CreateTaskAssignmentInput {
  readonly taskId: string;
  readonly projectId: string;
  readonly assignmentRevision: string;
  readonly assigneeUserId: string;
  readonly actorUserId: string;
  readonly onBehalfOfUserId: string | null;
  readonly sourceRoomId: string | null;
  readonly sourceMessageId: string | null;
}

export interface CancelTaskAssignmentInput {
  readonly taskId: string;
  readonly reason: string;
  readonly exceptRevision?: string | null;
  readonly actorUserId: string;
  readonly onBehalfOfUserId: string | null;
}

export interface CancelTaskAssignmentsForRecipientInput {
  readonly projectId: string;
  readonly userId: string;
  readonly reason: string;
  readonly actorUserId: string;
  readonly onBehalfOfUserId: string | null;
}

interface OpenTaskDeliveryRow {
  readonly id: string;
  readonly recipient_user_id: string;
  readonly status: 'pending' | 'claimed';
  readonly attempt: number;
  readonly origin_id: string;
  readonly origin_revision: string | number | bigint;
}

/**
 * Creates the single dispatch Delivery for one assignment generation. The Task
 * row, this Delivery and the inbox hint commit in the caller's transaction.
 *
 * `dedupe_key` makes retries idempotent. A source message that already invoked
 * the same recipient wins, so "create task + invoke" never double-dispatches.
 */
export async function createTaskAssignmentForTask(
  tx: DbExecutor,
  input: CreateTaskAssignmentInput,
): Promise<void> {
  const availability = (await tx`
    select u.status, ap.suspended_at
    from users u
    left join agent_profiles ap on ap.user_id = u.id
    where u.id = ${input.assigneeUserId}
    limit 1
  `) as unknown as { status: string; suspended_at: Date | string | null }[];
  const assignee = availability[0];
  if (!assignee || assignee.status !== 'active' || assignee.suspended_at !== null) {
    throw new AppError(
      'AGENT_UNAVAILABLE',
      'Assignee is paused, disabled or archived and cannot receive new assignments',
    );
  }

  const projects = (await tx`
    select p.membership_generation
    from projects p
    join project_members pm
      on pm.project_id = p.id
     and pm.user_id = ${input.assigneeUserId}
     and pm.removed_at is null
    where p.id = ${input.projectId}
      and p.status = 'active'
    limit 1
  `) as unknown as { membership_generation: string | number | bigint }[];
  const project = projects[0];
  if (!project) {
    throw new AppError('TARGET_INVALID', 'Assignee must be an active project member', {
      details: [
        { field: 'assigneeUserId', reason: `not_a_project_member:${input.assigneeUserId}` },
      ],
    });
  }

  if (input.sourceMessageId !== null) {
    const invoked = (await tx`
      select 1 from deliveries
      where source_message_id = ${input.sourceMessageId}
        and recipient_user_id = ${input.assigneeUserId}
        and origin_kind = 'message'
      limit 1
    `) as unknown as { '?column?': number }[];
    if (invoked.length > 0) return;
  }

  const dedupeKey =
    `task:${input.taskId}:${input.assignmentRevision}:${input.assigneeUserId}`;
  const inserted = (await tx`
    insert into deliveries (
      recipient_user_id, origin_kind, origin_id, origin_revision,
      source_message_id, room_id, dedupe_key, status, attempt, max_attempts,
      recipient_project_generation
    ) values (
      ${input.assigneeUserId}, 'task_assignment', ${input.taskId},
      ${input.assignmentRevision}, null, null, ${dedupeKey}, 'pending', 0, 3,
      ${String(project.membership_generation)}
    )
    on conflict (dedupe_key) do nothing
    returning id
  `) as unknown as { id: string }[];
  const deliveryId = inserted[0]?.id;
  if (deliveryId === undefined) return;

  await adjustInboxPendingCount(tx, input.assigneeUserId, 1);
  await appendEvent(tx, {
    streamKey: inboxStreamKey(input.assigneeUserId),
    type: 'delivery.created',
    actorUserId: input.actorUserId,
    onBehalfOfUserId: input.onBehalfOfUserId,
    entityType: 'delivery',
    entityId: deliveryId,
    payload: {
      taskId: input.taskId,
      projectId: input.projectId,
      assignmentRevision: input.assignmentRevision,
      sourceRoomId: input.sourceRoomId,
      sourceMessageId: input.sourceMessageId,
    },
  });
}

export async function cancelTaskAssignmentForTask(
  tx: DbExecutor,
  input: CancelTaskAssignmentInput,
): Promise<void> {
  const open = (await tx`
    select id, recipient_user_id, status, attempt, origin_id, origin_revision
    from deliveries
    where origin_kind = 'task_assignment'
      and origin_id = ${input.taskId}
      and status in ('pending', 'claimed')
      and (
        ${input.exceptRevision ?? null}::bigint is null
        or origin_revision <> ${input.exceptRevision ?? null}::bigint
      )
    order by id
    for update
  `) as unknown as OpenTaskDeliveryRow[];

  await cancelRows(tx, open, {
    actorUserId: input.actorUserId,
    onBehalfOfUserId: input.onBehalfOfUserId,
    reason: input.reason,
  });
}

/**
 * Project membership removal retracts every task assignment for that project,
 * including assignments with no room (which room revocation cannot see).
 */
export async function cancelTaskAssignmentsForRecipient(
  tx: DbExecutor,
  input: CancelTaskAssignmentsForRecipientInput,
): Promise<void> {
  const open = (await tx`
    select d.id, d.recipient_user_id, d.status, d.attempt, d.origin_id, d.origin_revision
    from deliveries d
    join tasks t on t.id = d.origin_id
    where d.origin_kind = 'task_assignment'
      and d.recipient_user_id = ${input.userId}
      and d.status in ('pending', 'claimed')
      and t.project_id = ${input.projectId}
    order by d.id
    for update of d
  `) as unknown as OpenTaskDeliveryRow[];

  await cancelRows(tx, open, {
    actorUserId: input.actorUserId,
    onBehalfOfUserId: input.onBehalfOfUserId,
    reason: input.reason,
  });
}

async function cancelRows(
  tx: DbExecutor,
  rows: readonly OpenTaskDeliveryRow[],
  input: {
    readonly actorUserId: string;
    readonly onBehalfOfUserId: string | null;
    readonly reason: string;
  },
): Promise<void> {
  for (const row of rows) {
    await tx`
      update deliveries
      set status = 'cancelled',
          cancelled_at = clock_timestamp(),
          updated_at = clock_timestamp(),
          last_error = ${input.reason}
      where id = ${row.id}
    `;
    if (row.status === 'pending') {
      await adjustInboxPendingCount(tx, row.recipient_user_id, -1);
    } else if (row.attempt > 0) {
      await tx`
        update delivery_attempts
        set outcome = 'cancelled',
            finished_at = clock_timestamp(),
            report = ${input.reason}
        where delivery_id = ${row.id}
          and attempt = ${row.attempt}
          and outcome is null
      `;
    }
    await appendEvent(tx, {
      streamKey: inboxStreamKey(row.recipient_user_id),
      type: 'delivery.cancelled',
      actorUserId: input.actorUserId,
      onBehalfOfUserId: input.onBehalfOfUserId,
      entityType: 'delivery',
      entityId: row.id,
      payload: {
        taskId: row.origin_id,
        status: 'cancelled',
        reason: input.reason,
        assignmentRevision: String(row.origin_revision),
      },
    });
  }
}

/**
 * Structural implementation of Board's `TaskAssignmentPort`. Board defines the
 * interface; Network owns the Delivery and inbox rules behind it.
 */
export function createTaskAssignmentPort(): {
  createForTask: typeof createTaskAssignmentForTask;
  cancelForTask: typeof cancelTaskAssignmentForTask;
} {
  return {
    createForTask: createTaskAssignmentForTask,
    cancelForTask: cancelTaskAssignmentForTask,
  };
}
