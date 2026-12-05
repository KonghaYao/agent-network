import type { Delivery, NetworkClient } from '@webots/sdk';
import { asRecord, WorkerMcpClient } from './mcp.ts';

export type FinishStatus = 'completed' | 'failed';

export interface DeliveryControl {
  readonly mode: 'auto' | 'manual';
  claim(deliveryId: string, leaseSeconds: number): Promise<Delivery>;
  renew(delivery: Delivery, leaseSeconds: number): Promise<Delivery>;
  finish(
    delivery: Delivery,
    status: FinishStatus,
    result: string | null,
  ): Promise<Delivery>;
  close(): Promise<void>;
}

/** SDK path: real device connection + Network HTTP claim/renew/finish. */
export class AutoDeliveryControl implements DeliveryControl {
  readonly mode = 'auto' as const;
  readonly #client: NetworkClient;

  constructor(client: NetworkClient) {
    this.#client = client;
  }

  async claim(deliveryId: string, leaseSeconds: number): Promise<Delivery> {
    return this.#client.claim(deliveryId, { leaseSeconds });
  }

  async renew(delivery: Delivery, leaseSeconds: number): Promise<Delivery> {
    return this.#client.renew(delivery, { leaseSeconds });
  }

  async finish(
    delivery: Delivery,
    status: FinishStatus,
    result: string | null,
  ): Promise<Delivery> {
    return status === 'completed'
      ? this.#client.finish(delivery, result)
      : this.#client.fail(delivery, result);
  }

  async close(): Promise<void> {
    if (this.#client.connectionId !== null) {
      try {
        await this.#client.closeConnection(this.#client.connectionId);
      } catch {
        // A revoked device still lets the process exit.
      }
    }
  }
}

/** Manual path: the three tools on `/mcp/manual`, no device requirement. */
export class ManualDeliveryControl implements DeliveryControl {
  readonly mode = 'manual' as const;
  readonly #client: WorkerMcpClient;

  constructor(client: WorkerMcpClient) {
    this.#client = client;
  }

  static async connect(url: string, token: string): Promise<ManualDeliveryControl> {
    return new ManualDeliveryControl(
      await WorkerMcpClient.connect(url, token, 'webots-worker-manual'),
    );
  }

  async claim(deliveryId: string, leaseSeconds: number): Promise<Delivery> {
    const payload = await this.#client.call('delivery_claim', {
      delivery_id: deliveryId,
      lease_seconds: leaseSeconds,
    });
    return deliveryFromTool(payload.delivery);
  }

  async renew(delivery: Delivery, leaseSeconds: number): Promise<Delivery> {
    const payload = await this.#client.call('delivery_renew', {
      delivery_id: delivery.id,
      attempt: delivery.attempt,
      claim_id: requireClaim(delivery),
      lease_seconds: leaseSeconds,
    });
    return deliveryFromTool(payload.delivery);
  }

  async finish(
    delivery: Delivery,
    status: FinishStatus,
    result: string | null,
  ): Promise<Delivery> {
    const payload = await this.#client.call('delivery_finish', {
      delivery_id: delivery.id,
      attempt: delivery.attempt,
      claim_id: requireClaim(delivery),
      status,
      result,
    });
    return deliveryFromTool(payload.delivery);
  }

  async close(): Promise<void> {
    await this.#client.close();
  }
}

export function deliveryFromTool(value: unknown): Delivery {
  const record = asRecord(value);
  if (record === null) throw new Error('delivery tool returned no delivery');
  const id = stringField(record, 'id');
  const recipientUserId = stringField(record, 'recipient_user_id');
  const originKind = record.origin_kind;
  if (originKind !== 'message' && originKind !== 'task_assignment') {
    throw new Error('delivery tool returned an invalid origin_kind');
  }
  const status = record.status;
  if (
    status !== 'pending' &&
    status !== 'claimed' &&
    status !== 'completed' &&
    status !== 'failed' &&
    status !== 'cancelled'
  ) {
    throw new Error('delivery tool returned an invalid status');
  }
  return {
    id,
    recipientUserId,
    originKind,
    originId: stringField(record, 'origin_id'),
    sourceMessageId: nullableString(record.source_message_id),
    roomId: nullableString(record.room_id),
    status,
    attempt: integerField(record, 'attempt'),
    maxAttempts: integerField(record, 'max_attempts'),
    claimId: nullableString(record.claim_id),
    claimedByUserId: nullableString(record.claimed_by_user_id),
    claimedByDeviceId: nullableString(record.claimed_by_device_id),
    claimedByConnectionId: nullableString(record.claimed_by_connection_id),
    claimedAt: nullableString(record.claimed_at),
    leaseExpiresAt: nullableString(record.lease_expires_at),
    nextAttemptAt: nullableString(record.next_attempt_at),
    lastError: nullableString(record.last_error),
    completedAt: nullableString(record.completed_at),
    cancelledAt: nullableString(record.cancelled_at),
    createdAt: stringField(record, 'created_at'),
    updatedAt: stringField(record, 'updated_at'),
  };
}

function requireClaim(delivery: Delivery): string {
  if (delivery.claimId === null) {
    throw new Error('delivery has no active claim');
  }
  return delivery.claimId;
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(`delivery.${key} is missing`);
  return value;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function integerField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`delivery.${key} is missing`);
  }
  return value;
}
