import type { DbExecutor } from '@webots/db';

export interface AppendEventInput {
  readonly streamKey: string;
  readonly type: string;
  readonly actorUserId?: string | null;
  readonly onBehalfOfUserId?: string | null;
  readonly entityType?: string | null;
  readonly entityId?: string | null;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export interface AppendedEvent {
  readonly eventId: string;
  readonly streamKey: string;
  readonly streamSeq: string;
}

/**
 * Allocates the next sequence inside the caller's transaction. The event and
 * its outbox row commit or roll back with the business write, so nothing is
 * published before commit and a failed send leaves no gap.
 */
export async function appendEvent(
  tx: DbExecutor,
  input: AppendEventInput,
): Promise<AppendedEvent> {
  const streams = (await tx`
    insert into event_streams (stream_key, head_seq)
    values (${input.streamKey}, 1)
    on conflict (stream_key) do update
      set head_seq = event_streams.head_seq + 1
    returning head_seq
  `) as unknown as { head_seq: string | number | bigint }[];
  const stream = streams[0];
  if (!stream) throw new Error('event stream allocation failed');
  const streamSeq = BigInt(stream.head_seq);

  const events = (await tx`
    insert into events (
      stream_key, stream_seq, type, actor_user_id, on_behalf_of_user_id,
      entity_type, entity_id, payload
    ) values (
      ${input.streamKey}, ${streamSeq.toString()}, ${input.type},
      ${input.actorUserId ?? null}, ${input.onBehalfOfUserId ?? null},
      ${input.entityType ?? null}, ${input.entityId ?? null},
      ${JSON.stringify(input.payload ?? {})}::text::jsonb
    )
    returning id
  `) as unknown as { id: string }[];
  const event = events[0];
  if (!event) throw new Error('event insert failed');

  await tx`insert into outbox (event_id) values (${event.id})`;

  return { eventId: event.id, streamKey: input.streamKey, streamSeq: streamSeq.toString() };
}

export function roomStreamKey(roomId: string): string {
  return `room:${roomId}`;
}

export function inboxStreamKey(userId: string): string {
  return `inbox:${userId}`;
}

export async function currentStreamHead(tx: DbExecutor, streamKey: string): Promise<bigint> {
  const rows = (await tx`
    select head_seq from event_streams where stream_key = ${streamKey} limit 1
  `) as unknown as { head_seq: string | number | bigint }[];
  return BigInt(rows[0]?.head_seq ?? 0);
}

/**
 * inbox_state is a repairable counter for pending work, not a watermark.
 * Callers change it in the same transaction as the delivery state transition.
 */
export async function adjustInboxPendingCount(
  tx: DbExecutor,
  userId: string,
  delta: 1 | -1,
): Promise<void> {
  if (delta === 1) {
    await tx`
      insert into inbox_state (user_id, pending_count)
      values (${userId}, 1)
      on conflict (user_id) do update
        set pending_count = inbox_state.pending_count + 1,
            updated_at = now()
    `;
    return;
  }

  // A negative proposed row would violate the check before ON CONFLICT runs,
  // so decrement an existing row instead of attempting an upsert.
  const rows = (await tx`
    update inbox_state
    set pending_count = pending_count - 1, updated_at = now()
    where user_id = ${userId}
    returning pending_count
  `) as unknown as { pending_count: number }[];
  if (!rows[0]) throw new Error('inbox_state row is missing');
}
