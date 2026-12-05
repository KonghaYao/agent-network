import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import {
  COORDINATOR_ACTIVE_RUN_STATUSES,
  COORDINATOR_RUN_SOURCE_KINDS,
  type CoordinatorRun,
  type CoordinatorRunSourceKind,
  type CreateRunInput,
  type CreateRunResult,
} from './contracts.ts';
import { bindingNotFound, parseLimit, parseUuid, runNotFound } from './sql.ts';
import { runView, type RunRow } from './views.ts';

const REQUEST_KEY_MAX_LENGTH = 200;
const RUN_LIST_DEFAULT = 20;
const RUN_LIST_MAX = 100;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface NormalizedRun {
  readonly bindingId: string;
  readonly requestKey: string;
  readonly requestHash: string;
  readonly sourceKind: CoordinatorRunSourceKind;
  readonly sourceRoomId: string | null;
  readonly sourceMessageId: string | null;
  readonly sourceDeliveryId: string | null;
  readonly triggerDeliveryAttempt: number | null;
  readonly triggerDeliveryClaimId: string | null;
  readonly retryOfRunId: string | null;
  readonly swarmLogicalId: string | null;
  readonly swarmInputId: string | null;
  readonly swarmSessionGeneration: number;
}

/**
 * Runs are a repository only until M4-02e adds the controller. Creation carries
 * the duplicate-key contract: same key and hash replays, same key with a
 * different source conflicts, and one non-terminal run owns the binding.
 */
export class RunRepository {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async createRun(input: CreateRunInput): Promise<CreateRunResult> {
    const normalized = normalizeRunInput(input);

    return this.#db.begin(async (tx) => {
      const existing = await this.#findByRequestKey(tx, normalized.bindingId, normalized.requestKey);
      if (existing !== null) return replayOrConflict(existing, normalized.requestHash);

      const bindings = (await tx`
        select status from coordinator_bindings where id = ${normalized.bindingId}
      `) as unknown as { status: string }[];
      const binding = bindings[0];
      if (!binding) throw bindingNotFound();
      if (binding.status !== 'active') {
        throw new AppError('FORBIDDEN', 'Coordinator binding is not active');
      }

      const inserted = (await tx`
        insert into coordinator_runs (
          binding_id, request_key, request_hash, source_kind,
          source_room_id, source_message_id, source_delivery_id,
          trigger_delivery_attempt, trigger_delivery_claim_id, retry_of_run_id,
          status, swarm_logical_id, swarm_input_id, swarm_session_generation
        ) values (
          ${normalized.bindingId}, ${normalized.requestKey},
          ${normalized.requestHash}, ${normalized.sourceKind},
          ${normalized.sourceRoomId}, ${normalized.sourceMessageId},
          ${normalized.sourceDeliveryId}, ${normalized.triggerDeliveryAttempt},
          ${normalized.triggerDeliveryClaimId}, ${normalized.retryOfRunId},
          'pending', ${normalized.swarmLogicalId}, ${normalized.swarmInputId},
          ${normalized.swarmSessionGeneration}
        )
        on conflict do nothing
        returning *
      `) as unknown as RunRow[];

      const row = inserted[0];
      if (row !== undefined) return { run: runView(row), replayed: false };

      const raced = await this.#findByRequestKey(
        tx,
        normalized.bindingId,
        normalized.requestKey,
      );
      if (raced !== null) return replayOrConflict(raced, normalized.requestHash);

      const active = (await tx`
        select id from coordinator_runs
        where binding_id = ${normalized.bindingId}
          and status = any(${[...COORDINATOR_ACTIVE_RUN_STATUSES]}::text[])
        limit 1
      `) as unknown as { id: string }[];
      if (active.length > 0) {
        throw new AppError('CONFLICT', 'A coordinator run is already active for this binding');
      }
      throw new Error('coordinator run insert conflicted without a known constraint');
    });
  }

  async getRun(runIdInput: string): Promise<CoordinatorRun> {
    const runId = parseUuid(runIdInput, 'runId');
    const rows = (await this.#db`
      select * from coordinator_runs where id = ${runId}
    `) as unknown as RunRow[];
    const row = rows[0];
    if (!row) throw runNotFound();
    return runView(row);
  }

  async findRunByRequestKey(
    bindingIdInput: string,
    requestKey: string,
  ): Promise<CoordinatorRun | null> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    return this.#findByRequestKey(this.#db, bindingId, normalizeRequestKey(requestKey));
  }

  async listRuns(bindingIdInput: string, limitInput?: number): Promise<readonly CoordinatorRun[]> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const limit = parseLimit(limitInput, RUN_LIST_DEFAULT, RUN_LIST_MAX);
    const rows = (await this.#db`
      select * from coordinator_runs
      where binding_id = ${bindingId}
      order by created_at desc, id desc
      limit ${limit}
    `) as unknown as RunRow[];
    return rows.map(runView);
  }

  async #findByRequestKey(
    tx: DbExecutor,
    bindingId: string,
    requestKey: string,
  ): Promise<CoordinatorRun | null> {
    const rows = (await tx`
      select * from coordinator_runs
      where binding_id = ${bindingId} and request_key = ${requestKey}
      limit 1
    `) as unknown as RunRow[];
    const row = rows[0];
    return row === undefined ? null : runView(row);
  }
}

function replayOrConflict(existing: CoordinatorRun, requestHash: string): CreateRunResult {
  if (existing.requestHash !== requestHash) {
    throw new AppError(
      'CONFLICT',
      'requestKey was already used with a different coordinator request',
    );
  }
  return { run: existing, replayed: true };
}

function normalizeRunInput(input: CreateRunInput): NormalizedRun {
  const bindingId = parseUuid(input.bindingId, 'bindingId');
  const requestKey = normalizeRequestKey(input.requestKey);
  if (!COORDINATOR_RUN_SOURCE_KINDS.includes(input.sourceKind)) {
    throw new AppError('INVALID_ARGUMENT', 'sourceKind is not supported');
  }
  const sourceRoomId = optionalUuid(input.sourceRoomId, 'sourceRoomId');
  const sourceMessageId = optionalUuid(input.sourceMessageId, 'sourceMessageId');
  const sourceDeliveryId = optionalUuid(input.sourceDeliveryId, 'sourceDeliveryId');
  const triggerDeliveryAttempt = optionalAttempt(input.triggerDeliveryAttempt);
  const triggerDeliveryClaimId = optionalUuid(
    input.triggerDeliveryClaimId,
    'triggerDeliveryClaimId',
  );
  const retryOfRunId = optionalUuid(input.retryOfRunId, 'retryOfRunId');
  const swarmLogicalId = optionalText(input.swarmLogicalId, 'swarmLogicalId', 128);
  const swarmInputId = optionalText(input.swarmInputId, 'swarmInputId', 200);
  const swarmSessionGeneration = input.swarmSessionGeneration ?? 1;
  if (
    !Number.isInteger(swarmSessionGeneration) ||
    swarmSessionGeneration < 1 ||
    swarmSessionGeneration > 2_147_483_647
  ) {
    throw new AppError('INVALID_ARGUMENT', 'swarmSessionGeneration must be a positive integer');
  }
  if (sourceMessageId !== null && sourceRoomId === null) {
    throw new AppError('INVALID_ARGUMENT', 'sourceMessageId requires sourceRoomId');
  }

  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({
        bindingId,
        sourceKind: input.sourceKind,
        sourceRoomId,
        sourceMessageId,
        sourceDeliveryId,
        retryOfRunId,
      }),
    )
    .digest('hex');

  return {
    bindingId,
    requestKey,
    requestHash,
    sourceKind: input.sourceKind,
    sourceRoomId,
    sourceMessageId,
    sourceDeliveryId,
    triggerDeliveryAttempt,
    triggerDeliveryClaimId,
    retryOfRunId,
    swarmLogicalId,
    swarmInputId,
    swarmSessionGeneration,
  };
}

function normalizeRequestKey(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > REQUEST_KEY_MAX_LENGTH
  ) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `requestKey must be between 1 and ${REQUEST_KEY_MAX_LENGTH} characters`,
    );
  }
  return value;
}

function optionalUuid(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a UUID`);
  }
  return value.toLowerCase();
}

function optionalAttempt(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new AppError('INVALID_ARGUMENT', 'triggerDeliveryAttempt must be a non-negative integer');
  }
  return value;
}

function optionalText(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length < 1 || value.length > maxLength) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `${field} must be between 1 and ${maxLength} characters`,
    );
  }
  return value;
}
