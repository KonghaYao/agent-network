import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface WorkerRunRecord {
  readonly deliveryId: string;
  readonly logicalId: string;
  readonly workerUserId: string;
  readonly taskId: string;
  readonly rootSessionId: string | null;
  readonly inputId: string | null;
  readonly turnId: string | null;
  readonly phase: string;
  readonly updatedAt: string;
}

interface RunsFile {
  readonly version: 1;
  readonly runs: Record<string, WorkerRunRecord>;
}

const EMPTY: RunsFile = { version: 1, runs: {} };

/**
 * Local recovery index only. Delivery/claim truth stays in PostgreSQL and the
 * Swarm session; this file lets a restarted host reopen the same session and
 * input instead of creating a second run.
 */
export class WorkerRunState {
  readonly #path: string;
  #state: RunsFile = EMPTY;

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<void> {
    try {
      const text = await readFile(this.#path, 'utf8');
      const parsed = JSON.parse(text) as unknown;
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        (parsed as { version?: unknown }).version === 1 &&
        typeof (parsed as { runs?: unknown }).runs === 'object' &&
        (parsed as { runs?: unknown }).runs !== null
      ) {
        this.#state = parsed as RunsFile;
      }
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') throw error;
      this.#state = EMPTY;
    }
  }

  get(deliveryId: string): WorkerRunRecord | null {
    return this.#state.runs[deliveryId] ?? null;
  }

  async put(record: WorkerRunRecord): Promise<void> {
    this.#state = {
      version: 1,
      runs: { ...this.#state.runs, [record.deliveryId]: record },
    };
    await mkdir(dirname(this.#path), { recursive: true });
    const temporary = `${this.#path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.#state, null, 2)}\n`, {
      mode: 0o600,
    });
    await rename(temporary, this.#path);
  }
}
