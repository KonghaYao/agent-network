import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  ClaimDeliveryInput,
  DeliveryFailInput,
  DeliveryFinishInput,
  DeliveryProgressInput,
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
  lockDelivery,
  requireDeviceBindingForClaim,
  requireDeviceConnection,
} from './access.ts';
import { adjustInboxPendingCount, appendEvent, inboxStreamKey } from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import {
  deliveryNotFound,
  normalizeLeaseSeconds,
  normalizePageLimit,
  optionalString,
  parseSeq,
  parseUuid,
  seqString,
} from './sql.ts';
import {
  deliveryView,
  type DeliveryRow,
  type EventRow,
} from './views.ts';

interface TerminalInput extends DeliveryProgressInput {
  readonly report?: string | null;
}

export class DeliveryService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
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
            'delivery.retried', 'delivery.cancelled', 'delivery.released'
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
      await this.#appendDeliveryEvent(tx, principal.userId, 'delivery.claimed', delivery, {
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

  async retry(
    principal: NetworkPrincipal,
    deliveryIdInput: string,
    input: DeliveryProgressInput,
  ): Promise<DeliveryView> {
    const deliveryId = parseUuid(deliveryIdInput, 'deliveryId');
    const { attempt, claimId } = normalizeProgress(input);

    return this.#db.begin(async (tx) => {
      const delivery = await lockDelivery(tx, principal, deliveryId);
      requireCurrentAttempt(delivery, attempt, claimId);
      if (delivery.status !== 'failed') {
        throw new AppError('DELIVERY_STATE_INVALID', 'Only a failed delivery can be retried');
      }
      await ensureDeliveryMembership(tx, principal, delivery);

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
            updated_at = clock_timestamp()
        where id = ${deliveryId}
        returning *
      `) as unknown as DeliveryRow[];

      await adjustInboxPendingCount(tx, principal.userId, 1);
      await this.#appendDeliveryEvent(tx, principal.userId, 'delivery.retried', delivery, {
        deliveryId,
        roomId: delivery.room_id,
        sourceMessageId: delivery.source_message_id,
        status: 'pending',
        attempt,
      });

      const next = updated[0];
      if (!next) throw deliveryNotFound();
      return deliveryView(next);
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
      const delivery = await lockDelivery(tx, principal, deliveryId);
      requireCurrentAttempt(delivery, attempt, claimId);

      if (delivery.status === status) {
        // A lost response may replay the same terminal commit.
        return deliveryView(delivery);
      }
      if (delivery.status !== 'claimed') {
        throw new AppError('DELIVERY_STATE_INVALID', 'Delivery is not claimed');
      }
      await requireUnexpiredLease(tx, deliveryId);
      await ensureDeliveryMembership(tx, principal, delivery);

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
        status === 'completed' ? 'delivery.completed' : 'delivery.failed',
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
    type: string,
    delivery: DeliveryRow,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await appendEvent(tx, {
      streamKey: inboxStreamKey(userId),
      type,
      actorUserId: userId,
      entityType: 'delivery',
      entityId: delivery.id,
      payload,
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
