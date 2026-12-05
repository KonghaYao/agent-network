import type { DbExecutor } from '@webots/db';

export interface RecordActivityInput {
  readonly sourceEventId: string;
  readonly projectId: string;
  readonly taskId?: string | null;
  readonly actorUserId?: string | null;
  readonly onBehalfOfUserId?: string | null;
  readonly action: string;
  readonly ref?: Readonly<Record<string, unknown>>;
}

/**
 * Activity is written in the same transaction as the event it projects. It
 * stores references only; message bodies and file bytes never enter the row.
 * `onBehalfOfUserId` lives in `ref` because Activity has no separate column;
 * the actor stays the Coordinator.
 */
export async function recordActivity(
  tx: DbExecutor,
  input: RecordActivityInput,
): Promise<void> {
  const ref =
    input.onBehalfOfUserId === undefined || input.onBehalfOfUserId === null
      ? (input.ref ?? {})
      : { ...input.ref, onBehalfOfUserId: input.onBehalfOfUserId };
  await tx`
    insert into activity (
      source_event_id, project_id, task_id, actor_user_id, action, ref
    ) values (
      ${input.sourceEventId}, ${input.projectId}, ${input.taskId ?? null},
      ${input.actorUserId ?? null}, ${input.action},
      ${JSON.stringify(ref)}::text::jsonb
    )
  `;
}

export function projectStreamKey(projectId: string): string {
  return `project:${projectId}`;
}
