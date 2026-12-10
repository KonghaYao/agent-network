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

export interface DeliveryStateEventInput {
  readonly actorUserId: string | null;
  readonly onBehalfOfUserId?: string | null;
  readonly deliveryId: string;
  readonly recipientUserId: string;
  readonly roomId: string | null;
  readonly messageId: string | null;
  readonly eventType:
    | 'claimed'
    | 'renewed'
    | 'progress'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'retried';
  readonly status: string;
  readonly previousStatus?: string | null;
  readonly attempt?: number | null;
  readonly claimId?: string | null;
  readonly runId?: string | null;
  readonly reason?: string | null;
  readonly report?: string | null;
}

/**
 * Delivery state changes are visible to both sides:
 *
 * - the recipient's inbox stream drives its own queue and pending counter;
 * - the room stream lets the sender update receipts through SSE without
 *   advancing `rooms.head_seq` (receipts are not messages, so they must not
 *   create unread state), and replays correctly after reconnect.
 *
 * Both events commit with the delivery update, and each append also writes an
 * outbox row, so nothing is published before the transaction commits.
 */
export async function appendDeliveryStateEvent(
  tx: DbExecutor,
  input: DeliveryStateEventInput,
): Promise<void> {
  const meetingRows = input.roomId === null ? [] : (await tx`
    select id, parent_room_id from meetings where room_id = ${input.roomId}
  `) as unknown as { id: string; parent_room_id: string }[];
  const meeting = meetingRows[0];
  const payload: Record<string, unknown> = {
    deliveryId: input.deliveryId,
    messageId: input.messageId,
    sourceMessageId: input.messageId,
    roomId: input.roomId,
    recipientUserId: input.recipientUserId,
    ...(meeting === undefined ? {} : { meetingId: meeting.id, parentRoomId: meeting.parent_room_id }),
    status: input.status,
    ...(input.previousStatus === undefined || input.previousStatus === null
      ? {}
      : { previousStatus: input.previousStatus }),
    ...(input.attempt === undefined || input.attempt === null
      ? {}
      : { attempt: input.attempt }),
    ...(input.claimId === undefined || input.claimId === null
      ? {}
      : { claimId: input.claimId }),
    ...(input.runId === undefined || input.runId === null ? {} : { runId: input.runId }),
    ...(input.reason === undefined || input.reason === null
      ? {}
      : { reason: input.reason }),
    ...(input.report === undefined || input.report === null
      ? {}
      : { report: input.report }),
  };

  await appendEvent(tx, {
    streamKey: inboxStreamKey(input.recipientUserId),
    type: `delivery.${input.eventType}`,
    actorUserId: input.actorUserId,
    onBehalfOfUserId: input.onBehalfOfUserId ?? null,
    entityType: 'delivery',
    entityId: input.deliveryId,
    payload,
  });

  if (input.roomId !== null) {
    await appendEvent(tx, {
      streamKey: roomStreamKey(input.roomId),
      type: `delivery.${input.eventType}`,
      actorUserId: input.actorUserId,
      onBehalfOfUserId: input.onBehalfOfUserId ?? null,
      entityType: 'delivery',
      entityId: input.deliveryId,
      payload,
    });
  }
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
