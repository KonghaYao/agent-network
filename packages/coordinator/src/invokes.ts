import type { Db } from '@webots/db';
import { COORDINATOR_ACTIVE_RUN_STATUSES } from './contracts.ts';

/** A pending `network_send.invoke` delivery addressed to a Coordinator Agent. */
export interface PendingCoordinatorInvoke {
  readonly deliveryId: string;
  readonly bindingId: string;
  readonly projectId: string;
  readonly requestingUserId: string;
  readonly coordinatorUserId: string;
  readonly roomId: string;
  readonly roomKind: 'direct' | 'group' | 'meeting';
  readonly sourceMessageId: string;
}

interface PendingInvokeRow {
  readonly delivery_id: string;
  readonly binding_id: string;
  readonly project_id: string;
  readonly requesting_user_id: string;
  readonly coordinator_user_id: string;
  readonly room_id: string;
  readonly room_kind: 'direct' | 'group' | 'meeting';
  readonly source_message_id: string;
}

/** A terminal invoke run whose source delivery has not reached a terminal state. */
export interface ReconcilableInvoke {
  readonly runId: string;
  readonly runStatus: 'succeeded' | 'failed' | 'cancelled';
  readonly deliveryId: string;
  readonly coordinatorUserId: string;
  readonly sourceMessageId: string;
  readonly errorCode: string | null;
  readonly errorClass: string | null;
}

interface ReconcilableInvokeRow {
  readonly run_id: string;
  readonly run_status: 'succeeded' | 'failed' | 'cancelled';
  readonly delivery_id: string;
  readonly coordinator_user_id: string;
  readonly source_message_id: string;
  readonly error_code: string | null;
  readonly error_class: string | null;
}

const PENDING_INVOKE_LIMIT = 20;

/**
 * Reads the message deliveries that are waiting for a Coordinator run. A
 * delivery is only a trigger: the run itself is the durable unit of work, so
 * this query never mutates delivery state.
 *
 * The `not exists` clauses are the idempotency boundary. The request key
 * mirrors the run key written by the bridge, and the active-run guard keeps a
 * second delivery from racing the binding's single dispatch slot.
 */
export class InvokeRepository {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async listPendingInvokes(
    limit = PENDING_INVOKE_LIMIT,
  ): Promise<readonly PendingCoordinatorInvoke[]> {
    const rows = (await this.#db`
      select
        d.id as delivery_id,
        b.id as binding_id,
        b.project_id,
        b.requesting_user_id,
        b.coordinator_user_id,
        d.room_id,
        r.kind as room_kind,
        d.source_message_id
      from deliveries d
      join coordinator_bindings b
        on b.coordinator_user_id = d.recipient_user_id
       and b.status = 'active'
      join agent_profiles ap
        on ap.user_id = d.recipient_user_id
       and ap.runtime_kind = 'coordinator_swarm'
       and ap.runtime_ref = b.id::text
      join rooms r
        on r.id = d.room_id
       and r.status = 'active'
      join messages m
        on m.id = d.source_message_id
       and m.room_id = d.room_id
       and m.tombstone = false
      where d.origin_kind = 'message'
        and d.status = 'pending'
        and d.source_message_id is not null
        and d.room_id is not null
        and m.sender_user_id <> b.coordinator_user_id
        and (
          (r.kind = 'direct' and r.id = b.direct_room_id)
          or (
            r.kind = 'group'
            and exists (
              select 1 from project_rooms pr
              where pr.room_id = r.id and pr.project_id = b.project_id
            )
            and exists (
              select 1 from room_memberships rm
              where rm.room_id = r.id
                and rm.user_id = b.coordinator_user_id
                and rm.left_at is null
            )
            and exists (
              select 1 from room_memberships rm
              where rm.room_id = r.id
                and rm.user_id = b.requesting_user_id
                and rm.left_at is null
            )
          )
          or (
            r.kind = 'meeting'
            and exists (
              select 1
              from meetings mt
              join project_rooms pr on pr.room_id = mt.parent_room_id
              where mt.room_id = r.id
                and mt.status = 'active'
                and pr.project_id = b.project_id
            )
            and exists (
              select 1 from room_memberships rm
              where rm.room_id = r.id
                and rm.user_id = b.coordinator_user_id
                and rm.left_at is null
            )
            and exists (
              select 1 from room_memberships rm
              where rm.room_id = r.id
                and rm.user_id = b.requesting_user_id
                and rm.left_at is null
            )
          )
        )
        and not exists (
          select 1 from coordinator_runs cr
          where cr.binding_id = b.id
            and cr.request_key = 'invoke:' || d.id::text
        )
        and not exists (
          select 1 from coordinator_runs active
          where active.binding_id = b.id
            and active.status = any(${[...COORDINATOR_ACTIVE_RUN_STATUSES]}::text[])
        )
      order by d.created_at, d.id
      limit ${limit}
    `) as unknown as PendingInvokeRow[];
    return rows.map((row) => ({
      deliveryId: row.delivery_id,
      bindingId: row.binding_id,
      projectId: row.project_id,
      requestingUserId: row.requesting_user_id,
      coordinatorUserId: row.coordinator_user_id,
      roomId: row.room_id,
      roomKind: row.room_kind,
      sourceMessageId: row.source_message_id,
    }));
  }

  /**
   * Terminal runs whose source delivery is still pending/claimed. This is the
   * crash-recovery path for the window between the run transition commit and
   * delivery finalization; it is also the one-time backfill for runs completed
   * before finalization existed.
   */
  async listReconcilableDeliveries(
    limit = PENDING_INVOKE_LIMIT,
  ): Promise<readonly ReconcilableInvoke[]> {
    const rows = (await this.#db`
      select
        cr.id as run_id,
        cr.status as run_status,
        d.id as delivery_id,
        b.coordinator_user_id,
        d.source_message_id,
        cr.error_code,
        cr.error_class
      from coordinator_runs cr
      join deliveries d on d.id = cr.source_delivery_id
      join coordinator_bindings b on b.id = cr.binding_id
      where cr.status in ('succeeded', 'failed', 'cancelled')
        and d.status in ('pending', 'claimed')
        and d.source_message_id is not null
      order by cr.completed_at nulls first, cr.id
      limit ${limit}
    `) as unknown as ReconcilableInvokeRow[];
    return rows.map((row) => ({
      runId: row.run_id,
      runStatus: row.run_status,
      deliveryId: row.delivery_id,
      coordinatorUserId: row.coordinator_user_id,
      sourceMessageId: row.source_message_id,
      errorCode: row.error_code,
      errorClass: row.error_class,
    }));
  }
}
