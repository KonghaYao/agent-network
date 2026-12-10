import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  ClaimDeliveryInput,
  DeliveryCancelInput,
  DeliveryFailInput,
  DeliveryFinishInput,
  DeliveryProgressInput,
  DeliveryReportInput,
  DeliveryRetryInput,
  DeliveryView,
  InboxCategory,
  InboxPage,
  ListDeliveriesInput,
  ListInboxInput,
  ListSentDeliveriesInput,
  NetworkPrincipal,
} from './contracts.ts';
import {
  ensureDeliveryMembership,
  loadRoomAccess,
  loadMeetingWriteState,
  lockMeetingDeliveryRoom,
  lockDelivery,
  requireDeviceBindingForClaim,
  requireDeviceConnection,
} from './access.ts';
import { adjustInboxPendingCount, appendDeliveryStateEvent, inboxStreamKey } from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import {
  deliveryNotFound,
  normalizeLeaseSeconds,
  normalizePageLimit,
  optionalString,
  parseSeq,
  parseUuid,
  requiredString,
  seqString,
} from './sql.ts';
import {
  deliveryView,
  type DeliveryRow,
  type EventRow,
} from './views.ts';

interface TerminalInput extends DeliveryProgressInput {
  readonly report?: string | null;
  readonly finalBody?: string | null;
  readonly clientMessageId?: string | null;
}

/**
 * Writes the final reply inside the delivery transaction. Implemented by
 * MessageService and wired in NetworkService; keeping it a port avoids a
 * delivery-service -> message-service dependency cycle.
 */
export interface FinalReplyPort {
  insertFinalReplyInTransaction(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    input: {
      readonly roomId: string;
      readonly sourceMessageId: string;
      readonly body: string;
      readonly clientMessageId: string;
    },
  ): Promise<unknown>;
}

export interface DeliveryServiceOptions {
  readonly finalReplies?: FinalReplyPort | null;
}

export type RunDeliveryOutcome = 'succeeded' | 'failed' | 'cancelled';

export interface FinalizeRunDeliveryInput {
  readonly deliveryId: string;
  readonly runId: string;
  readonly runStatus: RunDeliveryOutcome;
  /** Expected coordinator recipient; a mismatch is ignored, never overwritten. */
  readonly expectedRecipientUserId?: string | null;
  /** Expected source message; guards against a corrupted run link. */
  readonly expectedSourceMessageId?: string | null;
  readonly reason?: string | null;
}

export interface FinalizeRunDeliveryResult {
  readonly delivery: DeliveryView;
  /** False when the delivery was already terminal (idempotent replay). */
  readonly changed: boolean;
}

export class DeliveryService {
  readonly #db: Db;
  readonly #finalReplies: FinalReplyPort | null;

  constructor(db: Db, options: DeliveryServiceOptions = {}) {
    this.#db = db;
    this.#finalReplies = options.finalReplies ?? null;
  }

  async listInbox(
    principal: NetworkPrincipal,
    input: ListInboxInput = {},
  ): Promise<InboxPage> {
    const after = parseSeq(input.afterSeq ?? 0, 'afterSeq');
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.inboxPageDefault,
      NETWORK_LIMITS.inboxPageMax,
    );
    const streamKey = inboxStreamKey(principal.userId);
    const category = input.category ?? 'all';

    return this.#db.begin(async (tx) => {
      const streams = (await tx`
        select head_seq from event_streams where stream_key = ${streamKey} limit 1
      `) as unknown as { head_seq: string | number | bigint }[];
      const head = BigInt(streams[0]?.head_seq ?? 0);

      const rows = await this.#inboxRows(
        tx,
        streamKey,
        after,
        limit,
        category,
        principal.userId,
      );
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);

      const states = (await tx`
        select pending_count from inbox_state where user_id = ${principal.userId} limit 1
      `) as unknown as { pending_count: number }[];

      return {
        events: page.map((row) => ({
          id: row.id,
          streamKey: row.stream_key,
          seq: seqString(row.stream_seq),
          type: row.type,
          entityType: row.entity_type,
          entityId: row.entity_id,
          payload: row.payload ?? {},
          createdAt: new Date(row.created_at).toISOString(),
        })),
        nextCursor: page.length > 0 ? seqString(page[page.length - 1]?.stream_seq) : null,
        hasMore,
        watermark: head.toString(),
        pendingCount: states[0]?.pending_count ?? 0,
      };
    });
  }

  async #inboxRows(
    tx: DbExecutor,
    streamKey: string,
    after: bigint,
    limit: number,
    category: InboxCategory,
    userId: string,
  ): Promise<EventRow[]> {
    if (category === 'notification') {
      return (await tx`
        select * from events
        where stream_key = ${streamKey}
          and stream_seq > ${after.toString()}
          and type in ('delivery.created', 'mention.reminder')
        order by stream_seq asc
        limit ${limit + 1}
      `) as unknown as EventRow[];
    }
    if (category === 'receipt') {
      return (await tx`
        select * from events
        where stream_key = ${streamKey}
          and stream_seq > ${after.toString()}
          and type in (
            'delivery.claimed', 'delivery.completed', 'delivery.failed',
            'delivery.retried', 'delivery.cancelled', 'delivery.released',
            'delivery.progress'
          )
        order by stream_seq asc
        limit ${limit + 1}
      `) as unknown as EventRow[];
    }
    if (category === 'pending') {
      return (await tx`
        select e.* from events e
        where e.stream_key = ${streamKey}
          and e.stream_seq > ${after.toString()}
          and e.type = 'delivery.created'
          and exists (
            select 1 from deliveries d
            where d.id = e.entity_id
              and d.recipient_user_id = ${userId}
              and d.status in ('pending', 'claimed')
          )
        order by e.stream_seq asc
        limit ${limit + 1}
      `) as unknown as EventRow[];
    }
    return (await tx`
      select * from events
      where stream_key = ${streamKey} and stream_seq > ${after.toString()}
      order by stream_seq asc
      limit ${limit + 1}
    `) as unknown as EventRow[];
  }

  async getDelivery(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
  ): Promise<DeliveryView> {
    const deliveryId = parseUuid(deliveryIdInput, 'deliveryId');
    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        select * from deliveries
        where id = ${deliveryId} and recipient_user_id = ${principal.userId}
        limit 1
      `) as unknown as DeliveryRow[];
      const row = rows[0];
      if (!row) throw deliveryNotFound();
      return deliveryView(row);
    });
  }

  async listDeliveries(
    principal: NetworkPrincipal,
    input: ListDeliveriesInput = {},
  ): Promise<DeliveryView[]> {
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.deliveryPageDefault,
      NETWORK_LIMITS.deliveryPageMax,
    );
    return this.#db.begin(async (tx) => {
      const rows = input.status === undefined
        ? ((await tx`
            select * from deliveries
            where recipient_user_id = ${principal.userId}
            order by created_at desc, id
            limit ${limit}
          `) as unknown as DeliveryRow[])
        : ((await tx`
            select * from deliveries
            where recipient_user_id = ${principal.userId} and status = ${input.status}
            order by created_at desc, id
            limit ${limit}
          `) as unknown as DeliveryRow[]);
      return rows.map(deliveryView);
    });
  }

  /**
   * Sender-facing delivery status. Restricting to messages authored by the
   * caller avoids widening recipient delivery visibility to other room
   * members, while still letting the web UI show pending/claimed/completed.
   */
  async listSentInRoom(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: ListSentDeliveriesInput = {},
  ): Promise<DeliveryView[]> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.deliveryPageDefault,
      NETWORK_LIMITS.deliveryPageMax,
    );
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      const rows = (await tx`
        select d.*
        from deliveries d
        join messages msg
          on msg.id = d.source_message_id and msg.room_id = d.room_id
        where d.room_id = ${roomId}
          and msg.sender_user_id = ${principal.userId}
          and msg.room_seq >= ${String(access.membership.readable_from_seq)}
        order by d.created_at desc, d.id desc
        limit ${limit}
      `) as unknown as DeliveryRow[];
      return rows.map(deliveryView);
    });
  }

  async claim(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: ClaimDeliveryInput,
  ): Promise<DeliveryView> {
    const deliveryId = parseUuid(deliveryIdInput, 'deliveryId');
    const leaseSeconds = normalizeLeaseSeconds(input.leaseSeconds);
    const requestedDeviceId =
      input.deviceId === undefined || input.deviceId === null
        ? null
        : parseUuid(input.deviceId, 'deviceId');
    const connectionId =
      input.connectionId === undefined || input.connectionId === null
        ? null
        : parseUuid(input.connectionId, 'connectionId');

    return this.#db.begin(async (tx) => {
      let deviceId = requestedDeviceId;
      if (connectionId !== null) {
        if (deviceId === null) {
          const rows = (await tx`
            select device_id from connections
            where id = ${connectionId} and user_id = ${principal.userId}
            limit 1
          `) as unknown as { device_id: string }[];
          const row = rows[0];
          if (!row) throw new AppError('UNAUTHORIZED', 'Device connection is not active');
          deviceId = row.device_id;
        }
        await requireDeviceConnection(
          tx,
          principal,
          deviceId,
          connectionId,
          'share',
        );
      } else if (deviceId !== null) {
        await requireDeviceBindingForClaim(tx, principal, deviceId);
      }

      const delivery = await lockDelivery(tx, principal, deliveryId);
      const claimed = (await tx`
        select
          (lease_expires_at is not null and lease_expires_at <= clock_timestamp())
            as lease_expired
        from deliveries where id = ${deliveryId}
      `) as unknown as { lease_expired: boolean }[];
      const leaseExpired = claimed[0]?.lease_expired === true;

      if (delivery.status === 'claimed') {
        if (!leaseExpired) {
          throw new AppError('CLAIM_CONFLICT', 'Delivery is already claimed');
        }
      } else if (delivery.status !== 'pending') {
        throw new AppError('CLAIM_CONFLICT', 'Delivery is not claimable');
      }

      await ensureDeliveryMembership(tx, principal, delivery);

      if (delivery.status === 'claimed' && delivery.attempt > 0) {
        // The previous lease expired; keep the attempt history honest.
        await tx`
          update delivery_attempts
          set outcome = 'released', finished_at = clock_timestamp(),
              report = 'lease_expired'
          where delivery_id = ${deliveryId}
            and attempt = ${delivery.attempt}
            and outcome is null
        `;
      }

      const claimId = crypto.randomUUID();
      const nextAttempt = delivery.attempt + 1;
      const updated = (await tx`
        update deliveries
        set status = 'claimed',
            attempt = ${nextAttempt},
            claim_id = ${claimId},
            claimed_by_user_id = ${principal.userId},
            claimed_by_device_id = ${deviceId},
            claimed_by_connection_id = ${connectionId},
            claimed_at = clock_timestamp(),
            lease_expires_at = clock_timestamp()
              + (${leaseSeconds}::int * interval '1 second'),
            next_attempt_at = null,
            updated_at = clock_timestamp()
        where id = ${deliveryId}
        returning *
      `) as unknown as DeliveryRow[];

      await tx`
        insert into delivery_attempts (
          delivery_id, attempt, claim_id, claimed_by_user_id, device_id, connection_id,
          claimed_at, lease_expires_at
        ) values (
          ${deliveryId}, ${nextAttempt}, ${claimId}, ${principal.userId}, ${deviceId},
          ${connectionId}, clock_timestamp(),
          clock_timestamp() + (${leaseSeconds}::int * interval '1 second')
        )
      `;

      if (delivery.status === 'pending') {
        await adjustInboxPendingCount(tx, principal.userId, -1);
      }
      await this.#appendDeliveryEvent(tx, principal.userId, 'claimed', delivery, {
        deliveryId,
        roomId: delivery.room_id,
        sourceMessageId: delivery.source_message_id,
        status: 'claimed',
        attempt: nextAttempt,
        claimId,
      });

      const next = updated[0];
      if (!next) throw deliveryNotFound();
      return deliveryView(next);
    });
  }

  async renew(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: DeliveryProgressInput,
  ): Promise<DeliveryView> {
    const deliveryId = parseUuid(deliveryIdInput, 'deliveryId');
    const { attempt, claimId } = normalizeProgress(input);
    const leaseSeconds = normalizeLeaseSeconds(input.leaseSeconds);

    return this.#db.begin(async (tx) => {
      const delivery = await lockDelivery(tx, principal, deliveryId);
      requireCurrentAttempt(delivery, attempt, claimId);
      if (delivery.status !== 'claimed') {
        throw new AppError('DELIVERY_STATE_INVALID', 'Delivery is not claimed');
      }
      await requireUnexpiredLease(tx, deliveryId);
      await ensureDeliveryMembership(tx, principal, delivery);

      const updated = (await tx`
        update deliveries
        set lease_expires_at = clock_timestamp()
              + (${leaseSeconds}::int * interval '1 second'),
            updated_at = clock_timestamp()
        where id = ${deliveryId}
        returning *
      `) as unknown as DeliveryRow[];

      await tx`
        update delivery_attempts
        set lease_expires_at = clock_timestamp()
              + (${leaseSeconds}::int * interval '1 second'),
            reported_at = clock_timestamp()
        where delivery_id = ${deliveryId} and attempt = ${attempt}
      `;
      if (delivery.claimed_by_connection_id !== null) {
        await tx`
          update connections
          set last_heartbeat_at = clock_timestamp()
          where id = ${delivery.claimed_by_connection_id} and closed_at is null
        `;
      }

      await this.#appendDeliveryEvent(tx, principal.userId, 'renewed', delivery, {
        deliveryId,
        roomId: delivery.room_id,
        sourceMessageId: delivery.source_message_id,
        status: 'claimed',
        attempt,
        claimId,
      });

      const next = updated[0];
      if (!next) throw deliveryNotFound();
      return deliveryView(next);
    });
  }

  /**
   * Record progress text on the active attempt. This is not a heartbeat and
   * never changes the delivery state; it only clears the "no update" hint and
   * emits a room receipt so the sender can see the Agent is still working.
   */
  async report(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: DeliveryReportInput,
  ): Promise<DeliveryView> {
    const deliveryId = parseUuid(deliveryIdInput, 'deliveryId');
    const { attempt, claimId } = normalizeProgress(input);
    const report = requiredString(input.report, 'report', NETWORK_LIMITS.reportMax);

    return this.#db.begin(async (tx) => {
      const delivery = await lockDelivery(tx, principal, deliveryId);
      requireCurrentAttempt(delivery, attempt, claimId);
      if (delivery.status !== 'claimed') {
        throw new AppError('DELIVERY_STATE_INVALID', 'Delivery is not claimed');
      }
      await requireUnexpiredLease(tx, deliveryId);
      await ensureDeliveryMembership(tx, principal, delivery);

      const updated = (await tx`
        update deliveries
        set updated_at = clock_timestamp()
        where id = ${deliveryId}
        returning *
      `) as unknown as DeliveryRow[];

      await tx`
        update delivery_attempts
        set reported_at = clock_timestamp(), report = ${report}
        where delivery_id = ${deliveryId} and attempt = ${attempt}
      `;

      await this.#appendDeliveryEvent(tx, principal.userId, 'progress', delivery, {
        deliveryId,
        roomId: delivery.room_id,
        sourceMessageId: delivery.source_message_id,
        status: 'claimed',
        attempt,
        claimId,
        report,
      });

      const next = updated[0];
      if (!next) throw deliveryNotFound();
      return deliveryView(next);
    });
  }

  async finish(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: DeliveryFinishInput,
  ): Promise<DeliveryView> {
    return this.#terminal(principal, deliveryIdInput, input, 'completed');
  }

  async fail(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: DeliveryFailInput,
  ): Promise<DeliveryView> {
    const reason = optionalString(input.reason, 'reason', NETWORK_LIMITS.reportMax);
    return this.#terminal(
      principal,
      deliveryIdInput,
      {
        attempt: input.attempt,
        claimId: input.claimId,
        ...(input.leaseSeconds === undefined ? {} : { leaseSeconds: input.leaseSeconds }),
        report: reason,
      },
      'failed',
    );
  }

  /** 调用方持有会议房间锁，取消投递与归档必须原子提交。 */
  async cancelOpenForRoomInTransaction(
    tx: DbExecutor,
    input: { readonly roomId: string; readonly actorUserId: string; readonly reason: 'meeting_ended' },
  ): Promise<void> {
    const open = (await tx`
      select * from deliveries where room_id = ${input.roomId} and status in ('pending', 'claimed')
      order by recipient_user_id, id for update
    `) as unknown as DeliveryRow[];
    for (const delivery of open) {
      await tx`
        update deliveries set status = 'cancelled', claim_id = null,
          claimed_by_user_id = null, claimed_by_device_id = null, claimed_by_connection_id = null,
          claimed_at = null, lease_expires_at = null, next_attempt_at = null,
          cancelled_at = clock_timestamp(), updated_at = clock_timestamp(), last_error = ${input.reason}
        where id = ${delivery.id}
      `;
      if (delivery.status === 'pending') {
        await adjustInboxPendingCount(tx, delivery.recipient_user_id, -1);
      } else {
        await tx`
          update delivery_attempts set outcome = 'cancelled', finished_at = clock_timestamp(), report = ${input.reason}
          where delivery_id = ${delivery.id} and attempt = ${delivery.attempt} and outcome is null
        `;
      }
      await this.#appendDeliveryEvent(tx, input.actorUserId, 'cancelled', delivery, {
        status: 'cancelled', previousStatus: delivery.status, reason: input.reason,
      });
    }
  }

  async cancel(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: DeliveryCancelInput = {},
  ): Promise<DeliveryView> {
    const deliveryId = parseUuid(deliveryIdInput, 'deliveryId');
    const reason = optionalString(input.reason, 'reason', NETWORK_LIMITS.reportMax);

    return this.#db.begin(async (tx) => {
      const delivery = await this.#loadControllableDelivery(tx, principal, deliveryId);
      if (delivery.status === 'cancelled') return deliveryView(delivery);
      if (delivery.status === 'completed' || delivery.status === 'failed') {
        throw new AppError('CONFLICT', 'Finished work cannot be cancelled', {
          details: [{ reason: `delivery_${delivery.status}` }],
        });
      }

      const wasPending = delivery.status === 'pending';
      const previousStatus = delivery.status;
      const updated = (await tx`
        update deliveries
        set status = 'cancelled',
            claim_id = null,
            claimed_by_user_id = null,
            claimed_by_device_id = null,
            claimed_by_connection_id = null,
            claimed_at = null,
            lease_expires_at = null,
            next_attempt_at = null,
            last_error = ${reason},
            cancelled_at = clock_timestamp(),
            updated_at = clock_timestamp()
        where id = ${deliveryId}
        returning *
      `) as unknown as DeliveryRow[];

      if (previousStatus === 'claimed') {
        await tx`
          update delivery_attempts
          set outcome = 'cancelled',
              finished_at = clock_timestamp(),
              report = ${reason}
          where delivery_id = ${deliveryId}
            and attempt = ${delivery.attempt}
            and outcome is null
        `;
      }
      if (wasPending) {
        await adjustInboxPendingCount(tx, delivery.recipient_user_id, -1);
      }
      await this.#appendDeliveryEvent(tx, principal.userId, 'cancelled', delivery, {
        deliveryId,
        roomId: delivery.room_id,
        sourceMessageId: delivery.source_message_id,
        status: 'cancelled',
        previousStatus,
        attempt: delivery.attempt,
        claimId: delivery.claim_id,
        ...(reason === null ? {} : { reason }),
      });

      const next = updated[0];
      if (!next) throw deliveryNotFound();
      return deliveryView(next);
    });
  }

  /**
   * Requeue failed, cancelled or stuck claimed work by its observed attempt.
   * Recipient, message sender and room owner are allowed; the source message
   * must still exist and must not be tombstoned. A sender/owner may omit the
   * claim id, which is exactly how a stuck claimed delivery is released
   * without waiting for the lease.
   */
  async retry(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: DeliveryRetryInput,
  ): Promise<DeliveryView> {
    const deliveryId = parseUuid(deliveryIdInput, 'deliveryId');
    const attempt = normalizeExpectedAttempt(input.attempt);
    const claimId =
      input.claimId === undefined || input.claimId === null
        ? null
        : parseUuid(input.claimId, 'claimId');

    return this.#db.begin(async (tx) => {
      await lockMeetingDeliveryRoom(tx, deliveryId);
      const delivery = await this.#loadControllableDelivery(tx, principal, deliveryId);
      if (delivery.room_id !== null) await loadMeetingWriteState(tx, delivery.room_id);
      if (delivery.attempt !== attempt) {
        throw new AppError('STALE_ATTEMPT', 'The claim was superseded by another attempt');
      }
      if (delivery.status === 'pending') {
        // A lost response may replay the same requeue.
        return deliveryView(delivery);
      }
      if (
        delivery.status !== 'failed' &&
        delivery.status !== 'cancelled' &&
        delivery.status !== 'claimed'
      ) {
        throw new AppError('DELIVERY_STATE_INVALID', 'Delivery cannot be retried');
      }
      if (
        delivery.status === 'claimed' &&
        claimId !== null &&
        delivery.claim_id !== claimId
      ) {
        throw new AppError('STALE_ATTEMPT', 'The claim was superseded by another attempt');
      }
      if (delivery.origin_kind === 'message') {
        await assertMessageSourceAvailable(tx, delivery);
      }
      await ensureDeliveryMembership(
        tx,
        { ...principal, userId: delivery.recipient_user_id },
        delivery,
      );

      const pending = (await tx`
        select count(*)::int as count
        from deliveries
        where recipient_user_id = ${delivery.recipient_user_id} and status = 'pending'
      `) as unknown as { count: number }[];
      if ((pending[0]?.count ?? 0) >= NETWORK_LIMITS.pendingPerActor) {
        throw new AppError('LIMIT', 'The recipient has too much pending work');
      }

      const previousStatus = delivery.status;
      const updated = (await tx`
        update deliveries
        set status = 'pending',
            claim_id = null,
            claimed_by_user_id = null,
            claimed_by_device_id = null,
            claimed_by_connection_id = null,
            claimed_at = null,
            lease_expires_at = null,
            next_attempt_at = clock_timestamp(),
            last_error = null,
            cancelled_at = null,
            updated_at = clock_timestamp()
        where id = ${deliveryId}
        returning *
      `) as unknown as DeliveryRow[];

      if (previousStatus === 'claimed') {
        await tx`
          update delivery_attempts
          set outcome = 'released',
              finished_at = clock_timestamp(),
              report = 'retried'
          where delivery_id = ${deliveryId}
            and attempt = ${delivery.attempt}
            and outcome is null
        `;
      }
      await adjustInboxPendingCount(tx, delivery.recipient_user_id, 1);
      await this.#appendDeliveryEvent(tx, principal.userId, 'retried', delivery, {
        deliveryId,
        roomId: delivery.room_id,
        sourceMessageId: delivery.source_message_id,
        status: 'pending',
        previousStatus,
        attempt: delivery.attempt,
        claimId: delivery.claim_id,
      });

      const next = updated[0];
      if (!next) throw deliveryNotFound();
      return deliveryView(next);
    });
  }

  /**
   * Load a delivery for a control action (cancel/retry). The caller must be
   * the recipient, the source message sender or an active room owner. Others
   * get the same NOT_FOUND as a missing delivery so ids cannot be probed.
   */
  async #loadControllableDelivery(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    deliveryId: string,
  ): Promise<DeliveryRow> {
    const rows = (await tx`
      select d.*, m.sender_user_id as source_sender_user_id
      from deliveries d
      left join messages m on m.id = d.source_message_id
      where d.id = ${deliveryId}
      for update of d
    `) as unknown as (DeliveryRow & { readonly source_sender_user_id: string | null })[];
    const delivery = rows[0];
    if (!delivery) throw deliveryNotFound();
    if (delivery.recipient_user_id === principal.userId) return delivery;
    if (delivery.source_sender_user_id === principal.userId) return delivery;
    if (delivery.room_id !== null) {
      const owners = (await tx`
        select role from room_memberships
        where room_id = ${delivery.room_id}
          and user_id = ${principal.userId}
          and left_at is null
        limit 1
      `) as unknown as { role: 'owner' | 'admin' | 'member' }[];
      if (owners[0]?.role === 'owner') return delivery;
    }
    throw deliveryNotFound();
  }

  /**
   * Finalizes the delivery that triggered a Coordinator run. The run is the
   * durable unit of work, so a terminal run owns the delivery's terminal
   * state: succeeded -> completed, failed -> failed, cancelled -> cancelled.
   *
   * This intentionally uses the same transaction shape as claim/complete/fail
   * (attempt row, inbox counter, inbox + room events) instead of updating the
   * delivery directly. A repeated call, a retried run, or a duplicate tick
   * sees the terminal row and returns it unchanged, so no event is emitted
   * twice and an existing terminal state is never overwritten.
   */
  async finalizeFromRun(
    input: FinalizeRunDeliveryInput,
  ): Promise<FinalizeRunDeliveryResult | null> {
    const deliveryId = parseUuid(input.deliveryId, 'deliveryId');
    const runId = parseUuid(input.runId, 'runId');
    if (!['succeeded', 'failed', 'cancelled'].includes(input.runStatus)) {
      throw new AppError('INVALID_ARGUMENT', 'runStatus is not terminal');
    }
    const outcome =
      input.runStatus === 'succeeded'
        ? 'completed'
        : input.runStatus === 'cancelled'
          ? 'cancelled'
          : 'failed';
    const reason = optionalString(input.reason, 'reason', NETWORK_LIMITS.reportMax);

    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        select * from deliveries where id = ${deliveryId} limit 1 for update
      `) as unknown as DeliveryRow[];
      const delivery = rows[0];
      if (!delivery) return null;
      if (
        input.expectedRecipientUserId !== undefined &&
        input.expectedRecipientUserId !== null &&
        delivery.recipient_user_id !== input.expectedRecipientUserId
      ) {
        return null;
      }
      if (
        input.expectedSourceMessageId !== undefined &&
        input.expectedSourceMessageId !== null &&
        delivery.source_message_id !== input.expectedSourceMessageId
      ) {
        return null;
      }
      if (
        delivery.status === 'completed' ||
        delivery.status === 'failed' ||
        delivery.status === 'cancelled'
      ) {
        return { delivery: deliveryView(delivery), changed: false };
      }

      let attempt = delivery.attempt;
      let claimId = delivery.claim_id;

      if (delivery.status === 'pending') {
        attempt = delivery.attempt + 1;
        claimId = crypto.randomUUID();
        const updated = (await tx`
          update deliveries
          set status = ${outcome},
              attempt = ${attempt},
              claim_id = ${claimId},
              claimed_by_user_id = ${delivery.recipient_user_id},
              claimed_by_device_id = null,
              claimed_by_connection_id = null,
              claimed_at = clock_timestamp(),
              lease_expires_at = clock_timestamp(),
              next_attempt_at = null,
              last_error = ${outcome === 'completed' ? null : reason},
              completed_at = case
                when ${outcome} = 'completed' then clock_timestamp()
                else null
              end,
              cancelled_at = case
                when ${outcome} = 'cancelled' then clock_timestamp()
                else null
              end,
              updated_at = clock_timestamp()
          where id = ${deliveryId} and status = 'pending'
          returning *
        `) as unknown as DeliveryRow[];
        const next = updated[0];
        if (!next) return { delivery: deliveryView(delivery), changed: false };

        await tx`
          insert into delivery_attempts (
            delivery_id, attempt, claim_id, claimed_by_user_id,
            claimed_at, lease_expires_at, finished_at, outcome, report
          ) values (
            ${deliveryId}, ${attempt}, ${claimId}, ${delivery.recipient_user_id},
            clock_timestamp(), clock_timestamp(), clock_timestamp(),
            ${outcome}, ${reason}
          )
        `;
        await adjustInboxPendingCount(tx, delivery.recipient_user_id, -1);
        await this.#appendDeliveryEvent(
          tx,
          delivery.recipient_user_id,
          outcome === 'completed' ? 'completed' : outcome,
          delivery,
          {
            deliveryId,
            roomId: delivery.room_id,
            sourceMessageId: delivery.source_message_id,
            status: outcome,
            attempt,
            claimId,
            runId,
            ...(reason === null ? {} : { reason }),
          },
        );
        return { delivery: deliveryView(next), changed: true };
      }

      // The Coordinator may have claimed the delivery through the normal tool
      // path. Finalizing does not require an unexpired lease: the run result is
      // authoritative, and an expired claim is exactly the case that needs a
      // terminal state.
      const updated = (await tx`
        update deliveries
        set status = ${outcome},
            last_error = ${outcome === 'completed' ? null : reason},
            completed_at = case
              when ${outcome} = 'completed' then clock_timestamp()
              else null
            end,
            cancelled_at = case
              when ${outcome} = 'cancelled' then clock_timestamp()
              else null
            end,
            updated_at = clock_timestamp()
        where id = ${deliveryId} and status = 'claimed'
        returning *
      `) as unknown as DeliveryRow[];
      const next = updated[0];
      if (!next) return { delivery: deliveryView(delivery), changed: false };

      await tx`
        update delivery_attempts
        set outcome = ${outcome},
            finished_at = clock_timestamp(),
            report = ${reason}
        where delivery_id = ${deliveryId}
          and attempt = ${delivery.attempt}
          and outcome is null
      `;
      await this.#appendDeliveryEvent(
        tx,
        delivery.recipient_user_id,
        outcome === 'completed' ? 'completed' : outcome,
        delivery,
        {
          deliveryId,
          roomId: delivery.room_id,
          sourceMessageId: delivery.source_message_id,
          status: outcome,
          attempt,
          claimId,
          runId,
          ...(reason === null ? {} : { reason }),
        },
      );
      return { delivery: deliveryView(next), changed: true };
    });
  }

  async #terminal(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: TerminalInput,
    status: 'completed' | 'failed',
  ): Promise<DeliveryView> {
    const deliveryId = parseUuid(deliveryIdInput, 'deliveryId');
    const { attempt, claimId } = normalizeProgress(input);
    const report = optionalString(input.report, 'report', NETWORK_LIMITS.reportMax);

    return this.#db.begin(async (tx) => {
      await lockMeetingDeliveryRoom(tx, deliveryId);
      const delivery = await lockDelivery(tx, principal, deliveryId);
      if (delivery.room_id !== null) await loadMeetingWriteState(tx, delivery.room_id);
      requireCurrentAttempt(delivery, attempt, claimId);

      if (input.finalBody !== undefined && input.finalBody !== null) {
        if (status !== 'completed') {
          throw new AppError('INVALID_ARGUMENT', 'final_body is only valid when completing work');
        }
      }

      if (delivery.status === status) {
        // A lost response may replay the same terminal commit. A caller that
        // asks for a final reply must get the reply it already committed, not a
        // silent success with no message.
        if (
          status === 'completed' &&
          input.finalBody !== undefined &&
          input.finalBody !== null &&
          delivery.room_id !== null
        ) {
          const clientMessageId =
            input.clientMessageId ?? `delivery-final-${delivery.id}`;
          const existingReply = (await tx`
            select 1 from messages
            where sender_user_id = ${principal.userId}
              and room_id = ${delivery.room_id}
              and client_message_id = ${clientMessageId}
            limit 1
          `) as unknown as unknown[];
          if (existingReply.length === 0) {
            throw new AppError(
              'CONFLICT',
              'Delivery is already completed without this final reply',
            );
          }
        }
        return deliveryView(delivery);
      }
      if (delivery.status !== 'claimed') {
        throw new AppError('DELIVERY_STATE_INVALID', 'Delivery is not claimed');
      }
      await requireUnexpiredLease(tx, deliveryId);
      await ensureDeliveryMembership(tx, principal, delivery);

      if (input.finalBody !== undefined && input.finalBody !== null) {
        if (this.#finalReplies === null) {
          throw new AppError('UNAVAILABLE', 'Final reply support is not configured');
        }
        if (delivery.room_id === null || delivery.source_message_id === null) {
          throw new AppError('INVALID_ARGUMENT', 'The delivery has no source message to reply to');
        }
        await this.#finalReplies.insertFinalReplyInTransaction(tx, principal, {
          roomId: delivery.room_id,
          sourceMessageId: delivery.source_message_id,
          body: input.finalBody,
          clientMessageId:
            input.clientMessageId ??
            `delivery-final-${delivery.id}`,
        });
      }

      const updated = (await tx`
        update deliveries
        set status = ${status},
            last_error = ${status === 'failed' ? report : null},
            completed_at = case
              when ${status} = 'completed' then clock_timestamp()
              else null
            end,
            updated_at = clock_timestamp()
        where id = ${deliveryId}
        returning *
      `) as unknown as DeliveryRow[];

      await tx`
        update delivery_attempts
        set outcome = ${status},
            finished_at = clock_timestamp(),
            report = ${report}
        where delivery_id = ${deliveryId} and attempt = ${attempt}
      `;
      await this.#appendDeliveryEvent(
        tx,
        principal.userId,
        status === 'completed' ? 'completed' : 'failed',
        delivery,
        {
          deliveryId,
          roomId: delivery.room_id,
          sourceMessageId: delivery.source_message_id,
          status,
          attempt,
          ...(status === 'failed' && report !== null ? { reason: report } : {}),
        },
      );

      const next = updated[0];
      if (!next) throw deliveryNotFound();
      return deliveryView(next);
    });
  }

  async #appendDeliveryEvent(
    tx: DbExecutor,
    userId: string,
    eventType:
      | 'claimed'
      | 'renewed'
      | 'progress'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'retried',
    delivery: DeliveryRow,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const status = typeof payload.status === 'string' ? payload.status : delivery.status;
    const attempt =
      typeof payload.attempt === 'number' ? payload.attempt : delivery.attempt;
    const claimId =
      typeof payload.claimId === 'string'
        ? payload.claimId
        : delivery.claim_id;
    const runId = typeof payload.runId === 'string' ? payload.runId : null;
    const reason = typeof payload.reason === 'string' ? payload.reason : null;
    const report = typeof payload.report === 'string' ? payload.report : null;
    await appendDeliveryStateEvent(tx, {
      actorUserId: userId,
      deliveryId: delivery.id,
      // The inbox event belongs to the delivery recipient, not to a sender
      // or owner who happens to be the actor for a cancel/retry action.
      recipientUserId: delivery.recipient_user_id,
      roomId: delivery.room_id,
      messageId: delivery.source_message_id,
      eventType,
      status,
      previousStatus:
        typeof payload.previousStatus === 'string' ? payload.previousStatus : delivery.status,
      attempt,
      claimId,
      runId,
      reason,
      report,
    });
  }
}

function normalizeExpectedAttempt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AppError('INVALID_ARGUMENT', 'attempt must be a positive integer');
  }
  return value;
}

/**
 * Retry/cancel must not resurrect work whose source message was recalled.
 * The explicit reason lets clients distinguish this from a stale attempt.
 */
async function assertMessageSourceAvailable(
  tx: DbExecutor,
  delivery: DeliveryRow,
): Promise<void> {
  if (delivery.source_message_id === null) return;
  const rows = (await tx`
    select tombstone from messages where id = ${delivery.source_message_id} limit 1
  `) as unknown as { tombstone: boolean }[];
  if (!rows[0] || rows[0].tombstone) {
    throw new AppError('CONFLICT', 'The source message was recalled', {
      details: [{ reason: 'message_recalled' }],
    });
  }
}

function normalizeProgress(input: DeliveryProgressInput): {
  attempt: number;
  claimId: string;
} {
  if (
    typeof input.attempt !== 'number' ||
    !Number.isInteger(input.attempt) ||
    input.attempt < 1
  ) {
    throw new AppError('INVALID_ARGUMENT', 'attempt must be a positive integer');
  }
  return { attempt: input.attempt, claimId: parseUuid(input.claimId, 'claimId') };
}

function requireCurrentAttempt(
  delivery: DeliveryRow,
  attempt: number,
  claimId: string,
): void {
  if (delivery.attempt !== attempt || delivery.claim_id !== claimId) {
    throw new AppError(
      'STALE_ATTEMPT',
      'The claim was superseded by another attempt',
    );
  }
}

async function requireUnexpiredLease(
  tx: DbExecutor,
  deliveryId: string,
): Promise<void> {
  const rows = (await tx`
    select (lease_expires_at is not null and lease_expires_at <= clock_timestamp())
      as expired
    from deliveries where id = ${deliveryId}
  `) as unknown as { expired: boolean }[];
  if (rows[0]?.expired === true) {
    throw new AppError('STALE_ATTEMPT', 'The delivery lease has expired');
  }
}
