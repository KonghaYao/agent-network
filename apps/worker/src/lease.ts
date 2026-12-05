import type { Delivery } from '@webots/sdk';
import type { DeliveryControl } from './delivery-control.ts';
import { SwarmError } from '@webots/peri-swarm';
import { WorkerToolError } from './mcp.ts';
import { NetworkApiError } from '@webots/sdk';
import type { LeaseState } from './worker-session.ts';

/**
 * Renews the active claim on a fixed interval. A superseded attempt stops the
 * timer and marks the lease lost so the host never reports success for a
 * delivery that another Worker now owns.
 */
export class LeaseKeeper implements LeaseState {
  lost = false;
  reason: string | null = null;
  #delivery: Delivery;
  readonly #control: DeliveryControl;
  readonly #leaseSeconds: number;
  readonly #intervalMs: number;
  readonly #log: (event: string, fields?: Record<string, unknown>) => void;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running = false;
  #renewals = 0;

  constructor(options: {
    readonly control: DeliveryControl;
    readonly delivery: Delivery;
    readonly leaseSeconds: number;
    readonly intervalMs: number;
    readonly log: (event: string, fields?: Record<string, unknown>) => void;
  }) {
    this.#control = options.control;
    this.#delivery = options.delivery;
    this.#leaseSeconds = options.leaseSeconds;
    this.#intervalMs = options.intervalMs;
    this.#log = options.log;
  }

  get delivery(): Delivery {
    return this.#delivery;
  }

  get renewals(): number {
    return this.#renewals;
  }

  start(): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => {
      void this.#tick();
    }, this.#intervalMs);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async #tick(): Promise<void> {
    if (this.lost || this.#running) return;
    this.#running = true;
    try {
      this.#delivery = await this.#control.renew(this.#delivery, this.#leaseSeconds);
      this.#renewals += 1;
      this.#log('worker_delivery_renewed', {
        delivery_id: this.#delivery.id,
        attempt: this.#delivery.attempt,
        claim_id: this.#delivery.claimId,
        lease_expires_at: this.#delivery.leaseExpiresAt,
        renewals: this.#renewals,
      });
    } catch (error) {
      const code = errorCode(error);
      if (
        code === 'STALE_ATTEMPT' ||
        code === 'DELIVERY_STATE_INVALID' ||
        code === 'NOT_FOUND' ||
        code === 'CLAIM_CONFLICT'
      ) {
        this.lost = true;
        this.reason = code;
        this.stop();
        this.#log('worker_lease_lost', {
          delivery_id: this.#delivery.id,
          attempt: this.#delivery.attempt,
          code,
        });
      } else {
        this.#log('worker_renew_failed', {
          delivery_id: this.#delivery.id,
          attempt: this.#delivery.attempt,
          code,
        });
      }
    } finally {
      this.#running = false;
    }
  }
}

export function errorCode(error: unknown): string {
  if (error instanceof NetworkApiError) return error.code;
  if (error instanceof WorkerToolError) return error.code;
  if (error instanceof SwarmError) return `SWARM_${error.category.toUpperCase()}`;
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code;
  }
  return 'UNKNOWN';
}
