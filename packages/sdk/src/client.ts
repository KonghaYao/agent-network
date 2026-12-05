import type {
  AgentClaimResult,
  Delivery,
  Device,
  DeviceConnection,
  EventStreamScope,
  Pairing,
  StreamEvent,
  StreamPage,
} from './types.ts';
import {
  DeviceNotClaimedError,
  NetworkApiError,
  NetworkTransportError,
} from './types.ts';
import {
  FileStateStore,
  MemoryStateStore,
  remember,
  type ClientState,
  type StateStore,
} from './state.ts';

export interface NetworkClientOptions {
  readonly baseUrl: string;
  /** Agent Bearer token. Omit when a host supplies session headers. */
  readonly token?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly deviceName?: string;
  readonly state?: StateStore;
  readonly fetchImpl?: typeof fetch;
}

export interface FetchStreamOptions {
  readonly cursor?: string | null;
  readonly limit?: number;
  readonly waitMs?: number;
  /** Reliable consumers persist the cursor only after handling the page. */
  readonly persistCursor?: boolean;
}

export interface PollOptions {
  readonly waitMs?: number;
  readonly signal?: AbortSignal;
  readonly onTransportError?: (error: unknown) => void;
}

export interface InboxProcessResult {
  readonly page: StreamPage;
  readonly handled: number;
  readonly hasMore: boolean;
}

export type DeliveryHandler = (
  deliveryId: string,
  event: StreamEvent,
) => Promise<'handled' | 'skipped'>;

const MAX_BACKOFF_MS = 30_000;

/**
 * Minimal host SDK. It owns device/connection setup, cursor persistence,
 * backoff and response-loss reconciliation; business handling stays with the
 * caller.
 */
export class NetworkClient {
  readonly #baseUrl: string;
  readonly #token: string | undefined;
  readonly #extraHeaders: Readonly<Record<string, string>>;
  readonly #deviceName: string;
  readonly #stateStore: StateStore;
  readonly #fetch: typeof fetch;
  #state: ClientState | undefined;
  #deviceId: string | null = null;
  #connectionId: string | null = null;

  constructor(options: NetworkClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.#token = options.token;
    this.#extraHeaders = options.headers ?? {};
    this.#deviceName = options.deviceName ?? `sdk-${process.pid}`;
    this.#stateStore = options.state ?? new MemoryStateStore();
    this.#fetch = options.fetchImpl ?? fetch;
  }

  get deviceId(): string | null {
    return this.#deviceId;
  }

  get connectionId(): string | null {
    return this.#connectionId;
  }

  async ensureDevice(): Promise<Device> {
    const state = await this.#loadState();
    if (state.deviceId !== null) {
      try {
        const device = await this.getDevice(state.deviceId);
        if (
          device.status === 'active' &&
          device.bindings.some((binding) => binding.status === 'active')
        ) {
          this.#deviceId = device.id;
          return device;
        }
      } catch (error) {
        if (!(error instanceof NetworkApiError) || error.status !== 404) throw error;
      }
      state.deviceId = null;
      state.bindingId = null;
      state.connectionId = null;
      await this.#saveState();
    }

    // Agent devices are provisioned by POST /api/agent-claims/confirm with an
    // owner-issued code. The SDK never creates its own pairing code.
    throw new DeviceNotClaimedError();
  }

  /**
   * Redeems a one-time claim code with the Agent bearer token. The response
   * contains the device, binding and initial connection created in the claim
   * transaction; all three are persisted for reconnects.
   */
  async claimAgent(input: {
    readonly code: string;
    readonly deviceName?: string;
    readonly platform?: string | null;
  }): Promise<AgentClaimResult> {
    const body = await this.request<{ claim: AgentClaimResult }>(
      'POST',
      '/api/agent-claims/confirm',
      {
        code: input.code,
        deviceName: input.deviceName ?? this.#deviceName,
        ...(input.platform === undefined ? {} : { platform: input.platform }),
      },
    );
    const claim = body.claim;
    const state = await this.#loadState();
    state.deviceId = claim.device.id;
    state.bindingId = claim.binding.id;
    state.connectionId = claim.connection.id;
    await this.#saveState();
    this.#deviceId = claim.device.id;
    this.#connectionId = claim.connection.id;
    return claim;
  }

  async createPairingCode(deviceName = this.#deviceName): Promise<Pairing> {
    const body = await this.request<{ pairing: Pairing }>(
      'POST',
      '/api/network/devices/pairing-codes',
      { deviceName },
    );
    return body.pairing;
  }

  async confirmPairingCode(
    code: string,
  ): Promise<{ device: Device; binding: { id: string } }> {
    return this.request('POST', '/api/network/devices/pairing-codes/confirm', {
      code,
    });
  }

  async listDevices(): Promise<Device[]> {
    const body = await this.request<{ devices: Device[] }>('GET', '/api/network/devices');
    return body.devices;
  }

  async getDevice(deviceId: string): Promise<Device> {
    const body = await this.request<{ device: Device }>(
      'GET',
      `/api/network/devices/${encodeURIComponent(deviceId)}`,
    );
    return body.device;
  }

  async revokeDevice(deviceId: string): Promise<Device> {
    const body = await this.request<{ device: Device }>(
      'DELETE',
      `/api/network/devices/${encodeURIComponent(deviceId)}`,
    );
    return body.device;
  }

  async openConnection(): Promise<DeviceConnection> {
    const device = await this.ensureDevice();
    const state = await this.#loadState();

    // A claim response already contains an open connection. Reuse it when the
    // server still accepts heartbeats instead of leaving an orphan connection.
    if (state.connectionId !== null) {
      try {
        const connection = await this.heartbeat(state.connectionId);
        this.#deviceId = device.id;
        this.#connectionId = connection.id;
        return connection;
      } catch (error) {
        if (
          !(error instanceof NetworkApiError) ||
          (error.status !== 401 && error.status !== 404 && error.status !== 409)
        ) {
          throw error;
        }
        state.connectionId = null;
        await this.#saveState();
      }
    }

    const body = await this.request<{ connection: DeviceConnection }>(
      'POST',
      `/api/network/devices/${encodeURIComponent(device.id)}/connections`,
      {},
    );
    this.#deviceId = device.id;
    this.#connectionId = body.connection.id;
    state.connectionId = body.connection.id;
    await this.#saveState();
    return body.connection;
  }

  async closeConnection(connectionId = this.#connectionId): Promise<DeviceConnection> {
    if (connectionId === null) throw new Error('No active connection');
    const body = await this.request<{ connection: DeviceConnection }>(
      'POST',
      `/api/network/connections/${encodeURIComponent(connectionId)}/close`,
    );
    if (this.#connectionId === connectionId) this.#connectionId = null;
    const state = await this.#loadState();
    if (state.connectionId === connectionId) {
      state.connectionId = null;
      await this.#saveState();
    }
    return body.connection;
  }

  async heartbeat(connectionId = this.#connectionId): Promise<DeviceConnection> {
    if (connectionId === null) throw new Error('No active connection');
    const body = await this.request<{ connection: DeviceConnection }>(
      'POST',
      `/api/network/connections/${encodeURIComponent(connectionId)}/heartbeat`,
    );
    return body.connection;
  }

  async fetchStream(
    scope: EventStreamScope,
    options: FetchStreamOptions = {},
  ): Promise<StreamPage> {
    if (this.#deviceId === null || this.#connectionId === null) {
      throw new Error('openConnection() is required before fetching a stream');
    }
    const state = await this.#loadState();
    const key = streamKey(scope);
    const cursor =
      options.cursor === undefined ? state.cursors[key] : options.cursor;
    const params = new URLSearchParams({
      deviceId: this.#deviceId,
      connectionId: this.#connectionId,
    });
    if (cursor !== undefined && cursor !== null && cursor !== '') {
      params.set('cursor', cursor);
    }
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.waitMs !== undefined) params.set('waitMs', String(options.waitMs));

    const path =
      scope.kind === 'inbox'
        ? '/api/network/streams/inbox/events'
        : `/api/network/streams/room/${encodeURIComponent(scope.roomId)}/events`;
    const page = await this.request<StreamPage>('GET', `${path}?${params.toString()}`);

    if (options.persistCursor !== false && page.nextCursor) {
      state.cursors[key] = page.nextCursor;
      await this.#saveState();
    }
    return page;
  }

  /** Initial snapshot: starts at the membership read boundary, not history. */
  async snapshot(scope: EventStreamScope): Promise<StreamPage> {
    return this.fetchStream(scope, { cursor: null, persistCursor: false });
  }

  async *poll(
    scope: EventStreamScope,
    options: PollOptions = {},
  ): AsyncGenerator<StreamEvent> {
    let backoff = 250;
    while (options.signal?.aborted !== true) {
      let page: StreamPage;
      try {
        page = await this.fetchStream(scope, {
          waitMs: options.waitMs ?? 1_000,
          persistCursor: false,
        });
        backoff = 250;
      } catch (error) {
        if (error instanceof NetworkApiError && error.code === 'RESET_REQUIRED') {
          await this.resetCursor(scope);
          continue;
        }
        if (isRetryable(error)) {
          options.onTransportError?.(error);
          await sleep(backoff);
          backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
          continue;
        }
        throw error;
      }

      let yielded = 0;
      for (const event of page.events) {
        yield event;
        yielded += 1;
      }
      if (yielded === page.events.length) {
        await this.commitCursor(scope, page.nextCursor);
      }
    }
  }

  async listDeliveries(status?: Delivery['status']): Promise<Delivery[]> {
    const params = new URLSearchParams();
    if (status !== undefined) params.set('status', status);
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const body = await this.request<{ deliveries: Delivery[] }>(
      'GET',
      `/api/network/deliveries${suffix}`,
    );
    return body.deliveries;
  }

  async getDelivery(deliveryId: string): Promise<Delivery> {
    const body = await this.request<{ delivery: Delivery }>(
      'GET',
      `/api/network/deliveries/${encodeURIComponent(deliveryId)}`,
    );
    return body.delivery;
  }

  async claim(
    deliveryId: string,
    options: { leaseSeconds?: number } = {},
  ): Promise<Delivery> {
    if (this.#deviceId === null || this.#connectionId === null) {
      throw new Error('openConnection() is required before claiming');
    }
    const payload = {
      deviceId: this.#deviceId,
      connectionId: this.#connectionId,
      ...(options.leaseSeconds === undefined
        ? {}
        : { leaseSeconds: options.leaseSeconds }),
    };

    try {
      const body = await this.request<{ delivery: Delivery }>(
        'POST',
        `/api/network/deliveries/${encodeURIComponent(deliveryId)}/claim`,
        payload,
      );
      return body.delivery;
    } catch (error) {
      // A lost response may hide a committed claim. Reconcile with the
      // original delivery before issuing a second attempt.
      if (!isRetryable(error)) throw error;
      await sleep(250);
      const current = await this.getDelivery(deliveryId);
      if (
        current.status === 'claimed' &&
        current.claimId !== null &&
        current.claimedByDeviceId === this.#deviceId &&
        current.claimedByConnectionId === this.#connectionId
      ) {
        return current;
      }
      if (current.status !== 'pending') throw error;
      const body = await this.request<{ delivery: Delivery }>(
        'POST',
        `/api/network/deliveries/${encodeURIComponent(deliveryId)}/claim`,
        payload,
      );
      return body.delivery;
    }
  }

  async renew(
    delivery: Delivery,
    options: { leaseSeconds?: number } = {},
  ): Promise<Delivery> {
    const body = await this.request<{ delivery: Delivery }>(
      'POST',
      `/api/network/deliveries/${encodeURIComponent(delivery.id)}/renew`,
      {
        attempt: delivery.attempt,
        claimId: requireClaim(delivery),
        ...(options.leaseSeconds === undefined
          ? {}
          : { leaseSeconds: options.leaseSeconds }),
      },
    );
    return body.delivery;
  }

  async finish(delivery: Delivery, report?: string | null): Promise<Delivery> {
    if (delivery.status === 'completed') return delivery;
    return this.#terminal(delivery, 'finish', {
      attempt: delivery.attempt,
      claimId: requireClaim(delivery),
      ...(report === undefined ? {} : { report }),
    });
  }

  async fail(delivery: Delivery, reason?: string | null): Promise<Delivery> {
    if (delivery.status === 'failed') return delivery;
    return this.#terminal(delivery, 'fail', {
      attempt: delivery.attempt,
      claimId: requireClaim(delivery),
      ...(reason === undefined ? {} : { reason }),
    });
  }

  /** Reliable inbox page: cursor advances only after every event is handled. */
  async processInboxOnce(
    handler: DeliveryHandler,
    options: { waitMs?: number } = {},
  ): Promise<InboxProcessResult> {
    const page = await this.fetchStream(
      { kind: 'inbox' },
      { waitMs: options.waitMs ?? 0, persistCursor: false },
    );
    const state = await this.#loadState();
    let handled = 0;

    for (const event of page.events) {
      if (state.processedEventIds.includes(event.id)) continue;

      if (isDeliveryWakeup(event.type)) {
        const deliveryId =
          typeof event.payload.deliveryId === 'string'
            ? event.payload.deliveryId
            : event.entityType === 'delivery'
              ? event.entityId
              : null;
        if (typeof deliveryId === 'string') {
          // A retry/release makes the same delivery claimable again. Clear the
          // handled marker before the handler so the worker can recover after
          // a failed attempt without creating a second delivery or task.
          if (event.type === 'delivery.retried' || event.type === 'delivery.released') {
            state.processedDeliveryIds = state.processedDeliveryIds.filter(
              (id) => id !== deliveryId,
            );
          }
          if (!state.processedDeliveryIds.includes(deliveryId)) {
            const outcome = await handler(deliveryId, event);
            if (outcome === 'handled') {
              handled += 1;
              // Only handled work is deduped. A conflict may become available
              // again through delivery.retried/released.
              remember(state.processedDeliveryIds, deliveryId);
            }
          }
        }
      }

      remember(state.processedEventIds, event.id);
      await this.#saveState();
    }

    state.cursors[streamKey({ kind: 'inbox' })] = page.nextCursor;
    await this.#saveState();
    return { page, handled, hasMore: page.hasMore };
  }

  async resetCursor(scope: EventStreamScope): Promise<void> {
    const state = await this.#loadState();
    delete state.cursors[streamKey(scope)];
    await this.#saveState();
  }

  async commitCursor(scope: EventStreamScope, cursor: string): Promise<void> {
    const state = await this.#loadState();
    state.cursors[streamKey(scope)] = cursor;
    await this.#saveState();
  }

  async #terminal(
    delivery: Delivery,
    action: 'finish' | 'fail',
    payload: Record<string, unknown>,
  ): Promise<Delivery> {
    let backoff = 250;
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const body = await this.request<{ delivery: Delivery }>(
          'POST',
          `/api/network/deliveries/${encodeURIComponent(delivery.id)}/${action}`,
          payload,
        );
        return body.delivery;
      } catch (error) {
        if (!isRetryable(error)) throw error;
        lastError = error;
        await sleep(backoff);
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      }
    }
    throw lastError;
  }

  async #loadState(): Promise<ClientState> {
    if (this.#state === undefined) this.#state = await this.#stateStore.load();
    return this.#state;
  }

  async #saveState(): Promise<void> {
    if (this.#state === undefined) return;
    await this.#stateStore.save(this.#state);
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...this.#extraHeaders,
    };
    if (this.#token !== undefined && this.#token !== '') {
      headers.authorization = `Bearer ${this.#token}`;
    }
    if (body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new NetworkTransportError('network request failed', { cause: error });
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text.trim() !== '') {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const error = errorBody(parsed);
      throw new NetworkApiError(error.message ?? `HTTP ${response.status}`, {
        code: error.code,
        status: response.status,
        requestId: error.requestId ?? response.headers.get('x-request-id') ?? undefined,
      });
    }
    return parsed as T;
  }
}

export function createFileClient(options: Omit<NetworkClientOptions, 'state'> & { statePath: string }): NetworkClient {
  return new NetworkClient({ ...options, state: new FileStateStore(options.statePath) });
}

function isDeliveryWakeup(type: string): boolean {
  return (
    type === 'delivery.created' ||
    type === 'delivery.retried' ||
    type === 'delivery.released'
  );
}

function streamKey(scope: EventStreamScope): string {
  return scope.kind === 'inbox' ? 'inbox' : `room:${scope.roomId}`;
}

function requireClaim(delivery: Delivery): string {
  if (delivery.claimId === null) {
    throw new NetworkApiError('Delivery has no active claim', {
      code: 'DELIVERY_STATE_INVALID',
      status: 409,
    });
  }
  return delivery.claimId;
}

function isRetryable(error: unknown): boolean {
  return (
    error instanceof NetworkTransportError ||
    (error instanceof NetworkApiError && error.status >= 500)
  );
}

function errorBody(value: unknown): {
  code: string | undefined;
  message: string | undefined;
  requestId: string | undefined;
} {
  if (typeof value !== 'object' || value === null) {
    return { code: undefined, message: undefined, requestId: undefined };
  }
  const error = (value as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) {
    return { code: undefined, message: undefined, requestId: undefined };
  }
  const record = error as Record<string, unknown>;
  return {
    code: typeof record.code === 'string' ? record.code : undefined,
    message: typeof record.message === 'string' ? record.message : undefined,
    requestId: typeof record.request_id === 'string' ? record.request_id : undefined,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}
