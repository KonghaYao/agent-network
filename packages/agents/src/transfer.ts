import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import {
  adjustInboxPendingCount,
  appendEvent,
  inboxStreamKey,
} from '@webots/network';
import type { AgentTransferStatus, AgentTransferView } from './contracts.ts';
import { dateString, optionalDateString } from './sql.ts';

/** The proposer already confirmed; the target has one day to respond. */
export const TRANSFER_TTL_SECONDS = 24 * 60 * 60;
export const TRANSFER_TTL_MIN_SECONDS = 60;
export const TRANSFER_TTL_MAX_SECONDS = 7 * 24 * 60 * 60;

export const TRANSFER_CREATE_OPERATION = 'agent.transfer.create';
export const TRANSFER_ACCEPT_OPERATION = 'agent.transfer.accept';
export const TRANSFER_REJECT_OPERATION = 'agent.transfer.reject';
export const TRANSFER_CANCEL_OPERATION = 'agent.transfer.cancel';

export interface TransferRow {
  readonly id: string;
  readonly agent_user_id: string;
  readonly from_owner_user_id: string;
  readonly to_owner_user_id: string;
  readonly requested_by_user_id: string;
  readonly status: AgentTransferStatus;
  readonly from_confirmed_at: Date | string | null;
  readonly to_confirmed_at: Date | string | null;
  readonly requested_at: Date | string;
  readonly resolved_at: Date | string | null;
  readonly resolved_by_user_id: string | null;
  readonly expires_at: Date | string;
  readonly expired: boolean;
}

export interface TransferViewRow extends TransferRow {
  readonly from_owner_display_name: string;
  readonly to_owner_display_name: string;
}

export interface CancelledDeliverySummary {
  readonly pending: number;
  readonly claimed: number;
}

interface OpenDeliveryRow {
  readonly id: string;
  readonly status: 'pending' | 'claimed';
  readonly attempt: number;
  readonly room_id: string | null;
  readonly source_message_id: string | null;
}

export function normalizeTransferTtl(value: unknown): number {
  if (value === undefined) return TRANSFER_TTL_SECONDS;
  if (!Number.isInteger(value)) {
    throw new AppError('INVALID_ARGUMENT', 'ttlSeconds must be an integer');
  }
  const ttl = value as number;
  if (ttl < TRANSFER_TTL_MIN_SECONDS || ttl > TRANSFER_TTL_MAX_SECONDS) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `ttlSeconds must be between ${TRANSFER_TTL_MIN_SECONDS} and ${TRANSFER_TTL_MAX_SECONDS}`,
    );
  }
  return ttl;
}

export function transferView(row: TransferViewRow): AgentTransferView {
  return {
    id: row.id,
    agentId: row.agent_user_id,
    fromOwnerUserId: row.from_owner_user_id,
    fromOwnerDisplayName: row.from_owner_display_name,
    toOwnerUserId: row.to_owner_user_id,
    toOwnerDisplayName: row.to_owner_display_name,
    requestedByUserId: row.requested_by_user_id,
    status: row.status,
    requestedAt: dateString(row.requested_at),
    expiresAt: dateString(row.expires_at),
    fromConfirmedAt: optionalDateString(row.from_confirmed_at),
    toConfirmedAt: optionalDateString(row.to_confirmed_at),
    resolvedAt: optionalDateString(row.resolved_at),
    resolvedByUserId: row.resolved_by_user_id,
  };
}

/**
 * Cancels every open Delivery for the Agent in the caller's transfer
 * transaction. The recipient keeps its history; pending work is not silently
 * handed to the new owner. Pending rows decrement inbox_state (claimed rows
 * already did at claim time) and both record a cancelled attempt plus an inbox
 * event, matching room removal and task cancellation semantics.
 */
export async function cancelOpenDeliveries(
  tx: DbExecutor,
  input: {
    readonly agentUserId: string;
    readonly actorUserId: string;
    readonly reason: string;
  },
): Promise<CancelledDeliverySummary> {
  const rows = (await tx`
    select id, status, attempt, room_id, source_message_id
    from deliveries
    where recipient_user_id = ${input.agentUserId}
      and status in ('pending', 'claimed')
    order by id
    for update
  `) as unknown as OpenDeliveryRow[];

  let pending = 0;
  let claimed = 0;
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
      pending += 1;
      await adjustInboxPendingCount(tx, input.agentUserId, -1);
    } else {
      claimed += 1;
      if (row.attempt > 0) {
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
    }

    await appendEvent(tx, {
      streamKey: inboxStreamKey(input.agentUserId),
      type: 'delivery.cancelled',
      actorUserId: input.actorUserId,
      entityType: 'delivery',
      entityId: row.id,
      payload: {
        deliveryId: row.id,
        roomId: row.room_id,
        sourceMessageId: row.source_message_id,
        status: 'cancelled',
        reason: input.reason,
      },
    });
  }

  return { pending, claimed };
}

export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: unknown }).code === '23505';
}
