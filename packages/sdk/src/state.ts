import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface ClientState {
  cursors: Record<string, string>;
  processedEventIds: string[];
  processedDeliveryIds: string[];
  deviceId: string | null;
  bindingId: string | null;
  connectionId: string | null;
}

export interface StateStore {
  load(): Promise<ClientState>;
  save(state: ClientState): Promise<void>;
}

const PROCESSED_LIMIT = 1_000;

export function emptyState(): ClientState {
  return {
    cursors: {},
    processedEventIds: [],
    processedDeliveryIds: [],
    deviceId: null,
    bindingId: null,
    connectionId: null,
  };
}

export class MemoryStateStore implements StateStore {
  #state: ClientState;

  constructor(initial: ClientState = emptyState()) {
    this.#state = clone(initial);
  }

  async load(): Promise<ClientState> {
    return clone(this.#state);
  }

  async save(state: ClientState): Promise<void> {
    this.#state = clone(state);
  }
}

/** Persists cursors and dedupe ids only; tokens never enter the state file. */
export class FileStateStore implements StateStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<ClientState> {
    try {
      const raw = await readFile(this.#path, 'utf8');
      return normalizeState(JSON.parse(raw));
    } catch (error) {
      if (isNotFound(error)) return emptyState();
      throw error;
    }
  }

  async save(state: ClientState): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    const temporary = `${this.#path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.#path);
  }
}

export function remember(set: string[], value: string): void {
  if (set.includes(value)) return;
  set.push(value);
  if (set.length > PROCESSED_LIMIT) set.splice(0, set.length - PROCESSED_LIMIT);
}

function normalizeState(value: unknown): ClientState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return emptyState();
  }
  const record = value as Record<string, unknown>;
  const cursors: Record<string, string> = {};
  if (typeof record.cursors === 'object' && record.cursors !== null) {
    for (const [key, cursor] of Object.entries(record.cursors)) {
      if (typeof cursor === 'string') cursors[key] = cursor;
    }
  }
  return {
    cursors,
    processedEventIds: stringArray(record.processedEventIds),
    processedDeliveryIds: stringArray(record.processedDeliveryIds),
    deviceId: typeof record.deviceId === 'string' ? record.deviceId : null,
    bindingId: typeof record.bindingId === 'string' ? record.bindingId : null,
    connectionId: typeof record.connectionId === 'string' ? record.connectionId : null,
  };
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').slice(-PROCESSED_LIMIT)
    : [];
}

function clone(state: ClientState): ClientState {
  return {
    cursors: { ...state.cursors },
    processedEventIds: [...state.processedEventIds],
    processedDeliveryIds: [...state.processedDeliveryIds],
    deviceId: state.deviceId,
    bindingId: state.bindingId,
    connectionId: state.connectionId,
  };
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}
