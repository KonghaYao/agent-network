import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import {
  COORDINATOR_ACTIVE_RUN_STATUSES,
  COORDINATOR_RUN_SOURCE_KINDS,
  COORDINATOR_RUN_STATUSES,
  type CoordinatorRun,
  type CoordinatorRunSourceKind,
  type CoordinatorRunStatus,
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
  readonly sourceMeetingId: string | null;
  readonly sourceDeliveryId: string | null;
  readonly triggerDeliveryAttempt: number | null;
  readonly triggerDeliveryClaimId: string | null;
  readonly retryOfRunId: string | null;
  readonly swarmLogicalId: string | null;
  readonly swarmInputId: string | null;
  readonly swarmSessionGeneration: number;
}

export interface RunTransition {
  readonly status: CoordinatorRunStatus;
  readonly swarmTurnId?: string | null;
  readonly swarmInputId?: string | null;
  readonly lastItemSeq?: number;
  readonly lastConfirmedEvent?: string | null;
  readonly result?: Readonly<Record<string, unknown>>;
  readonly recovery?: Readonly<Record<string, unknown>>;
  readonly errorCode?: string | null;
  readonly errorClass?: string | null;
  readonly cancelAttemptsDelta?: number;
}

/**
 * Runs are the durable dispatch/observation state machine. Creation carries
 * the duplicate-key contract; transitions only move non-terminal rows, so a
 * late poll can never overwrite a terminal result.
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
          source_room_id, source_message_id, source_meeting_id, source_delivery_id,
          trigger_delivery_attempt, trigger_delivery_claim_id, retry_of_run_id,
          status, swarm_logical_id, swarm_input_id, swarm_session_generation
        ) values (
          ${normalized.bindingId}, ${normalized.requestKey},
          ${normalized.requestHash}, ${normalized.sourceKind},
          ${normalized.sourceRoomId}, ${normalized.sourceMessageId},
          ${normalized.sourceMeetingId}, ${normalized.sourceDeliveryId}, ${normalized.triggerDeliveryAttempt},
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

  /**
   * Proactive runs and their source queue rows commit together. A crash can
   * therefore leave neither a run without consumed events nor consumed events
   * without a run. Replaying the same request key attaches any still-pending
   * rows to the existing run instead of dispatching twice.
   */
  async createProactiveRun(
    input: CreateRunInput,
    eventIds: readonly string[],
  ): Promise<CreateRunResult> {
    if (input.sourceKind !== 'proactive') {
      throw new AppError('INVALID_ARGUMENT', 'createProactiveRun requires sourceKind proactive');
    }
    if (eventIds.length === 0) {
      throw new AppError('INVALID_ARGUMENT', 'createProactiveRun requires at least one event');
    }
    const normalized = normalizeRunInput(input);

    return this.#db.begin(async (tx) => {
      const existing = await this.#findByRequestKey(
        tx,
        normalized.bindingId,
        normalized.requestKey,
      );
      if (existing !== null) {
        const result = replayOrConflict(existing, normalized.requestHash);
        await attachProactiveEvents(tx, normalized.bindingId, existing.id, eventIds);
        return result;
      }

      const bindings = (await tx`
        select status, proactive_enabled
        from coordinator_bindings
        where id = ${normalized.bindingId}
      `) as unknown as { status: string; proactive_enabled: boolean }[];
      const binding = bindings[0];
      if (!binding) throw bindingNotFound();
      if (binding.status !== 'active' || !binding.proactive_enabled) {
        throw new AppError('FORBIDDEN', 'Coordinator proactive triage is not active');
      }

      const inserted = (await tx`
        insert into coordinator_runs (
          binding_id, request_key, request_hash, source_kind,
          source_room_id, source_message_id, source_meeting_id, source_delivery_id,
          trigger_delivery_attempt, trigger_delivery_claim_id, retry_of_run_id,
          status, swarm_logical_id, swarm_input_id, swarm_session_generation
        ) values (
          ${normalized.bindingId}, ${normalized.requestKey},
          ${normalized.requestHash}, ${normalized.sourceKind},
          null, null, null, null, null, null, null,
          'pending', ${normalized.swarmLogicalId}, ${normalized.swarmInputId},
          ${normalized.swarmSessionGeneration}
        )
        on conflict do nothing
        returning *
      `) as unknown as RunRow[];

      const row = inserted[0];
      if (row !== undefined) {
        await attachProactiveEvents(tx, normalized.bindingId, row.id, eventIds);
        return { run: runView(row), replayed: false };
      }

      const raced = await this.#findByRequestKey(
        tx,
        normalized.bindingId,
        normalized.requestKey,
      );
      if (raced !== null) {
        await attachProactiveEvents(tx, normalized.bindingId, raced.id, eventIds);
        return replayOrConflict(raced, normalized.requestHash);
      }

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

  async hasActiveRun(bindingIdInput: string): Promise<boolean> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const rows = (await this.#db`
      select 1 from coordinator_runs
      where binding_id = ${bindingId}
        and status = any(${[...COORDINATOR_ACTIVE_RUN_STATUSES]}::text[])
      limit 1
    `) as unknown as { '?column?': number }[];
    return rows.length > 0;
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

  async listActiveRuns(limit = RUN_LIST_MAX): Promise<readonly CoordinatorRun[]> {
    const rows = (await this.#db`
      select * from coordinator_runs
      where status = any(${[...COORDINATOR_ACTIVE_RUN_STATUSES]}::text[])
      order by updated_at, id
      limit ${parseLimit(limit, RUN_LIST_DEFAULT, RUN_LIST_MAX)}
    `) as unknown as RunRow[];
    return rows.map(runView);
  }

  /**
   * Claims the single dispatch slot. A repeated HTTP request with the same
   * request_key returns the existing run and never enters this path.
   */
  async claimForDispatch(runIdInput: string): Promise<CoordinatorRun | null> {
    const runId = parseUuid(runIdInput, 'runId');
    const rows = (await this.#db`
      update coordinator_runs
      set status = 'dispatching',
          started_at = coalesce(started_at, now()),
          updated_at = now()
      where id = ${runId} and status = 'pending'
      returning *
    `) as unknown as RunRow[];
    const row = rows[0];
    return row === undefined ? null : runView(row);
  }

  async transition(runIdInput: string, transition: RunTransition): Promise<CoordinatorRun> {
    const runId = parseUuid(runIdInput, 'runId');
    if (!COORDINATOR_RUN_STATUSES.includes(transition.status)) {
      throw new AppError('INVALID_ARGUMENT', 'status is not supported');
    }
    const terminal = ['succeeded', 'failed', 'cancelled'].includes(transition.status);
    const resultJson =
      transition.result === undefined ? null : JSON.stringify(transition.result);
    const recoveryJson =
      transition.recovery === undefined ? null : JSON.stringify(transition.recovery);
    const errorCodeSet = transition.errorCode !== undefined;
    const errorClassSet = transition.errorClass !== undefined;
    const rows = (await this.#db`
      update coordinator_runs
      set status = ${transition.status},
          swarm_turn_id = coalesce(${transition.swarmTurnId ?? null}, swarm_turn_id),
          swarm_input_id = coalesce(${transition.swarmInputId ?? null}, swarm_input_id),
          last_item_seq = greatest(last_item_seq, ${transition.lastItemSeq ?? 0}),
          last_event_at = now(),
          last_confirmed_event = coalesce(
            ${transition.lastConfirmedEvent ?? null}, last_confirmed_event
          ),
          result = coalesce(${resultJson}::text::jsonb, result),
          recovery = coalesce(${recoveryJson}::text::jsonb, recovery),
          error_code = case when ${errorCodeSet} then ${transition.errorCode ?? null} else error_code end,
          error_class = case when ${errorClassSet} then ${transition.errorClass ?? null} else error_class end,
          cancel_attempts = cancel_attempts + ${transition.cancelAttemptsDelta ?? 0},
          started_at = coalesce(started_at, now()),
          completed_at = case when ${terminal} then now() else null end,
          cancelled_at = case when ${transition.status} = 'cancelled' then now() else null end,
          updated_at = now()
      where id = ${runId}
        and status = any(${[...COORDINATOR_ACTIVE_RUN_STATUSES]}::text[])
      returning *
    `) as unknown as RunRow[];
    const row = rows[0];
    if (row !== undefined) return runView(row);
    return this.getRun(runId);
  }

  /**
   * Cancellation is a durable request. The controller owns the external Swarm
   * call so the HTTP transaction never depends on Peri availability.
   */
  async requestCancel(runIdInput: string, reasonInput?: string | null): Promise<CoordinatorRun> {
    const runId = parseUuid(runIdInput, 'runId');
    const reason = normalizeCancelReason(reasonInput);
    const rows = (await this.#db`
      update coordinator_runs
      set cancel_requested_at = coalesce(cancel_requested_at, now()),
          cancel_reason = coalesce(cancel_reason, ${reason}),
          updated_at = now()
      where id = ${runId}
        and status = any(${[...COORDINATOR_ACTIVE_RUN_STATUSES]}::text[])
      returning *
    `) as unknown as RunRow[];
    const row = rows[0];
    if (row !== undefined) return runView(row);
    return this.getRun(runId);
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

async function attachProactiveEvents(
  tx: DbExecutor,
  bindingId: string,
  runId: string,
  eventIds: readonly string[],
): Promise<void> {
  await tx`
    update coordinator_proactive_events
    set processed_at = now(),
        run_id = ${runId},
        ignored_reason = null
    where binding_id = ${bindingId}
      and id = any(${[...eventIds]}::uuid[])
      and processed_at is null
  `;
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
  const sourceMeetingId = optionalUuid(input.sourceMeetingId, 'sourceMeetingId');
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
  if (input.sourceKind === 'meeting_summary' && sourceMeetingId === null) {
    throw new AppError('INVALID_ARGUMENT', 'meeting_summary requires sourceMeetingId');
  }

  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({
        bindingId,
        sourceKind: input.sourceKind,
        sourceRoomId,
        sourceMessageId,
        sourceMeetingId,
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
    sourceMeetingId,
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

function normalizeCancelReason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'cancelReason must be a string');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > 500) {
    throw new AppError('INVALID_ARGUMENT', 'cancelReason must be at most 500 characters');
  }
  return trimmed;
}
