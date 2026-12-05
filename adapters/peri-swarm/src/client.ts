export type SwarmErrorCategory =
  | 'not_found'
  | 'unauthorized'
  | 'conflict'
  | 'unavailable'
  | 'rejected'
  | 'contract';

/**
 * Fixed error classification. Messages never include upstream response bodies,
 * request headers or model output, so callers can log the category safely.
 */
export class SwarmError extends Error {
  readonly category: SwarmErrorCategory;
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(category: SwarmErrorCategory, status: number | null = null) {
    super(category);
    this.name = 'SwarmError';
    this.category = category;
    this.status = status;
    this.retryable = category === 'unavailable' || category === 'conflict';
  }
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface SwarmClientOptions {
  /** Base URL such as `http://swarm:8080`; `/v1/agents` is appended. */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly fetch?: FetchLike;
}

export interface McpToolSpec {
  readonly type: 'mcp';
  readonly server_label: string;
  readonly transport: {
    readonly type: 'http';
    readonly server_url: string;
    readonly headers: readonly { readonly name: string; readonly value: string }[];
  };
  readonly allowed_tools: readonly string[];
  readonly require_approval: 'never';
}

export interface CreateSessionInput {
  readonly logicalId: string;
  readonly cwd: string;
  readonly model: string;
  readonly instructions: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly tools: readonly McpToolSpec[];
  readonly input?: string;
}

export interface SwarmSessionStatus {
  readonly logicalId: string;
  readonly rootSessionId: string | null;
  readonly status: string | null;
  readonly state: string | null;
  readonly lastItemSeq: number;
  readonly error: string | null;
  readonly requiredActions: readonly string[];
  readonly usage: Readonly<Record<string, unknown>> | null;
}

export interface SwarmTurn {
  readonly id: string;
  readonly status: string | null;
  readonly error: string | null;
  readonly createdAt: number | null;
  readonly completedAt: number | null;
  readonly usage: Readonly<Record<string, unknown>> | null;
}

export interface SwarmItem {
  readonly type: string | null;
  readonly id: string | null;
  readonly turnId: string | null;
  readonly name: string | null;
  readonly callId: string | null;
  readonly role: string | null;
  readonly status: string | null;
  readonly content: readonly unknown[];
  readonly output: unknown;
  readonly error: string | null;
}

export interface SwarmInputReceipt {
  readonly inputId: string;
  readonly accepted: boolean;
  readonly disposition: string | null;
  readonly mode: string | null;
  readonly lastItemSeq: number | null;
}

/** Same shape as the input receipt; a cancel event has no turn to report. */
export type AppendInputResult = SwarmInputReceipt;

const DEFAULT_TIMEOUT_MS = 30_000;

export class SwarmClient {
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #timeoutMs: number;
  readonly #fetch: FetchLike;

  constructor(options: SwarmClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.#apiKey = options.apiKey;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#fetch = options.fetch ?? fetch;
    if (!this.#baseUrl.startsWith('http://') && !this.#baseUrl.startsWith('https://')) {
      throw new Error('SWARM_URL must be an http(s) URL');
    }
    if (this.#apiKey.length === 0) throw new Error('SWARM_API_KEY is required');
  }

  async createSession(input: CreateSessionInput): Promise<SwarmSessionStatus> {
    const payload = {
      logicalId: input.logicalId,
      cwd: input.cwd,
      environment: { type: 'none' },
      metadata: input.metadata,
      ...(input.input === undefined ? {} : { input: input.input }),
      agent: {
        model: input.model,
        instructions: input.instructions,
        tools: input.tools,
      },
    };
    const body = await this.#request(
      'POST',
      '/v1/agents/sessions',
      payload,
      `create:${input.logicalId}`,
    );
    return parseSession(body);
  }

  async getSession(logicalId: string): Promise<SwarmSessionStatus> {
    const body = await this.#request(
      'GET',
      `/v1/agents/sessions/${encodeURIComponent(logicalId)}`,
    );
    return parseSession(body);
  }

  async appendInput(
    logicalId: string,
    text: string,
    idempotencyKey: string,
  ): Promise<AppendInputResult> {
    const body = await this.#request(
      'POST',
      `/v1/agents/sessions/${encodeURIComponent(logicalId)}/events`,
      {
        events: [
          {
            type: 'agent.session.input.message',
            input: [
              {
                role: 'user',
                content: [{ type: 'input_text', text }],
              },
            ],
          },
        ],
      },
      idempotencyKey,
    );
    return parseReceipt(body);
  }

  async cancel(logicalId: string, idempotencyKey: string): Promise<AppendInputResult> {
    const body = await this.#request(
      'POST',
      `/v1/agents/sessions/${encodeURIComponent(logicalId)}/events`,
      { events: [{ type: 'agent.session.input.cancel' }] },
      idempotencyKey,
    );
    return parseReceipt(body);
  }

  async listTurns(logicalId: string, limit = 20): Promise<readonly SwarmTurn[]> {
    const body = await this.#request(
      'GET',
      `/v1/agents/sessions/${encodeURIComponent(logicalId)}/turns?limit=${limit}&order=desc`,
    );
    const data = readArray(body, 'data');
    return data.map(parseTurn);
  }

  async listItems(
    logicalId: string,
    options: { readonly limit?: number; readonly afterItemSeq?: number } = {},
  ): Promise<readonly SwarmItem[]> {
    const limit = options.limit ?? 200;
    const after =
      options.afterItemSeq === undefined ? '' : `&after=${options.afterItemSeq}`;
    const body = await this.#request(
      'GET',
      `/v1/agents/sessions/${encodeURIComponent(logicalId)}/items?limit=${limit}&order=asc${after}`,
    );
    const record = readRecord(body);
    const data = record?.data ?? record?.items;
    if (!Array.isArray(data)) throw new SwarmError('contract');
    return data.map(parseItem);
  }

  async #request(
    method: string,
    path: string,
    payload?: unknown,
    idempotencyKey?: string,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.#apiKey}`,
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
          ...(idempotencyKey === undefined ? {} : { 'idempotency-key': idempotencyKey }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw new SwarmError('unavailable');
    }

    if (response.status === 401 || response.status === 403) {
      throw new SwarmError('unauthorized', response.status);
    }
    if (response.status === 404) throw new SwarmError('not_found', response.status);
    if (response.status === 409) throw new SwarmError('conflict', response.status);
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      throw new SwarmError('unavailable', response.status);
    }
    if (!response.ok) throw new SwarmError('rejected', response.status);

    if (response.status === 204) return {};
    const text = await response.text();
    if (text.length === 0) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new SwarmError('contract', response.status);
    }
  }
}

export function createSwarmClient(options: SwarmClientOptions): SwarmClient {
  return new SwarmClient(options);
}

function parseSession(value: unknown): SwarmSessionStatus {
  const record = readRecord(value);
  if (!record) throw new SwarmError('contract');
  const logicalId = optionalString(record.logicalId);
  if (logicalId === null) throw new SwarmError('contract');
  const required = Array.isArray(record.required_actions)
    ? record.required_actions
    : Array.isArray(record.requiredActions)
      ? record.requiredActions
      : [];
  return {
    logicalId,
    rootSessionId: optionalString(record.rootSessionId ?? record.root_session_id),
    status: optionalString(record.status),
    state: optionalString(record.state),
    lastItemSeq: optionalNumber(record.lastItemSeq) ?? 0,
    error: readError(record.error),
    requiredActions: required
      .map((action) => {
        if (typeof action === 'string') return action;
        const actionRecord = readRecord(action);
        return optionalString(actionRecord?.type ?? actionRecord?.id);
      })
      .filter((action): action is string => action !== null),
    usage: readRecord(record.usage),
  };
}

function parseTurn(value: unknown): SwarmTurn {
  const record = readRecord(value);
  if (!record) throw new SwarmError('contract');
  const id = optionalString(record.id);
  if (id === null) throw new SwarmError('contract');
  return {
    id,
    status: optionalString(record.status),
    error: readError(record.error),
    createdAt: optionalNumber(record.created_at ?? record.createdAt),
    completedAt: optionalNumber(record.completed_at ?? record.completedAt),
    usage: readRecord(record.usage),
  };
}

function parseItem(value: unknown): SwarmItem {
  const record = readRecord(value);
  if (!record) throw new SwarmError('contract');
  return {
    type: optionalString(record.type),
    id: optionalString(record.id),
    turnId: optionalString(record.turn_id ?? record.turnId),
    name: optionalString(record.name),
    callId: optionalString(record.call_id ?? record.callId),
    role: optionalString(record.role),
    status: optionalString(record.status),
    content: Array.isArray(record.content) ? record.content : [],
    output: record.output,
    error: readError(record.error),
  };
}

function parseReceipt(value: unknown): SwarmInputReceipt {
  const record = readRecord(value);
  const inputId = optionalString(record?.inputId ?? record?.input_id);
  if (!record || inputId === null) throw new SwarmError('contract');
  return {
    inputId,
    accepted: record.accepted === true,
    disposition: optionalString(record.disposition),
    mode: optionalString(record.mode),
    lastItemSeq: optionalNumber(record.lastItemSeq),
  };
}

function readArray(value: unknown, key: string): readonly unknown[] {
  const record = readRecord(value);
  const data = record?.[key];
  if (!Array.isArray(data)) throw new SwarmError('contract');
  return data;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readError(value: unknown): string | null {
  if (typeof value === 'string') return value;
  const record = readRecord(value);
  return optionalString(record?.message ?? record?.code);
}
