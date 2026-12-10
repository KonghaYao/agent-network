import { AppError } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { NetworkPrincipal, NetworkService } from '@webots/network';
import {
  SwarmError,
  type SwarmClient,
  type SwarmItem,
  type SwarmSessionStatus,
  type SwarmTurn,
} from '@webots/peri-swarm';
import {
  COORDINATOR_SWARM_MODEL,
  COORDINATOR_TOOL_NAMES,
  type CoordinatorBinding,
  type CoordinatorRun,
  type CoordinatorRunSourceKind,
  type CoordinatorWatch,
  type CreateRunResult,
  type EnsureBindingResult,
} from './contracts.ts';
import { PROACTIVE_LIMITS } from './limits.ts';
import type { ProactiveStatus, ProactiveTarget } from './proactive.ts';
import { COORDINATOR_INSTRUCTIONS, buildCoordinatorRunInput, buildMeetingSummaryRunInput, type MeetingSummaryPromptContext } from './prompt.ts';
import { normalizeRunResult } from './result.ts';
import type { RunTransition } from './runs.ts';
import type { CoordinatorService } from './service.ts';

export interface CoordinatorControllerOptions {
  readonly coordinator: CoordinatorService;
  readonly network: NetworkService;
  readonly swarm: SwarmClient;
  readonly logger: Logger;
  /** URL the Swarm container uses to reach `/mcp/coordinator`. */
  readonly mcpUrl: string;
  readonly model?: string;
  readonly pollIntervalMs?: number;
  readonly reconcileTimeoutMs?: number;
  readonly workspace?: string;
  readonly now?: () => number;
  readonly meetingSummaryContext?: (run: CoordinatorRun) => Promise<MeetingSummaryPromptContext | null>;
}

export interface SubmitRunInput {
  readonly projectId: string;
  readonly requestingUserId: string;
  /**
   * Pre-resolved binding for server-side triggers (message invokes, watches).
   * The HTTP panel path omits it and lets `ensureBinding` create the binding.
   */
  readonly bindingId?: string;
  readonly requestKey: string;
  readonly sourceKind?: CoordinatorRunSourceKind;
  readonly sourceRoomId?: string | null;
  readonly sourceMessageId?: string | null;
  readonly sourceMeetingId?: string | null;
  readonly sourceDeliveryId?: string | null;
  readonly retryOfRunId?: string | null;
}

export interface SubmitRunResult {
  readonly binding: CoordinatorBinding;
  readonly run: CoordinatorRun;
  readonly replayed: boolean;
}

export interface WatchTickSummary {
  readonly checked: number;
  readonly submitted: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface InvokeTickSummary {
  readonly checked: number;
  readonly submitted: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface ProactiveTickSummary {
  readonly targets: number;
  readonly enqueued: number;
  readonly submitted: number;
  readonly skipped: number;
  readonly failed: number;
}

const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_RECONCILE_TIMEOUT_SECONDS = 900;
const DEFAULT_WORKSPACE = '/var/lib/peri-swarm/workspace';
const CANCEL_MAX_ATTEMPTS = 10;

/**
 * Owns the run lifecycle around a persistent Swarm session. The database is
 * authoritative: a crash after Swarm accepted an input resumes observation
 * with the same input idempotency key, so reconciliation cannot append twice.
 */
export class CoordinatorController {
  readonly #coordinator: CoordinatorService;
  readonly #network: NetworkService;
  readonly #swarm: SwarmClient;
  readonly #logger: Logger;
  readonly #mcpUrl: string;
  readonly #model: string;
  readonly #pollIntervalMs: number;
  readonly #reconcileTimeoutMs: number;
  readonly #workspace: string;
  readonly #now: () => number;
  readonly #meetingSummaryContext: ((run: CoordinatorRun) => Promise<MeetingSummaryPromptContext | null>) | undefined;
  readonly #loops = new Map<string, Promise<void>>();
  #started = false;
  #watchTick: Promise<WatchTickSummary> | null = null;
  #invokeTick: Promise<InvokeTickSummary> | null = null;
  #proactiveTick: Promise<ProactiveTickSummary> | null = null;

  constructor(options: CoordinatorControllerOptions) {
    this.#coordinator = options.coordinator;
    this.#network = options.network;
    this.#swarm = options.swarm;
    this.#logger = options.logger;
    this.#mcpUrl = options.mcpUrl;
    this.#model = options.model ?? COORDINATOR_SWARM_MODEL;
    this.#pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.#reconcileTimeoutMs =
      (options.reconcileTimeoutMs ?? DEFAULT_RECONCILE_TIMEOUT_SECONDS) * 1000;
    this.#workspace = options.workspace ?? DEFAULT_WORKSPACE;
    this.#now = options.now ?? Date.now;
    this.#meetingSummaryContext = options.meetingSummaryContext;
  }

  /** Reconciles every non-terminal run after a process start. */
  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    const active = await this.#coordinator.runs.listActiveRuns();
    this.#logger.info('coordinator_reconcile_started', { active_runs: active.length });
    for (const run of active) this.#kick(run.id);
    // Pending invoke deliveries predate this process: drain them through the
    // same idempotent path as the periodic tick instead of losing the trigger.
    void this.tickInvokes().catch((error: unknown) => {
      this.#logger.warn('coordinator_invoke_backfill_failed', {
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }

  async stop(): Promise<void> {
    this.#started = false;
    await Promise.allSettled([
      ...this.#loops.values(),
      ...(this.#invokeTick === null ? [] : [this.#invokeTick]),
      ...(this.#proactiveTick === null ? [] : [this.#proactiveTick]),
    ]);
  }

  async submit(input: SubmitRunInput): Promise<SubmitRunResult> {
    const binding =
      input.bindingId === undefined
        ? (await this.#coordinator.ensureBinding(input.projectId, input.requestingUserId)).binding
        : await this.#coordinator.getBinding(input.bindingId);
    if (
      binding.projectId !== input.projectId ||
      binding.requestingUserId !== input.requestingUserId
    ) {
      throw new AppError('FORBIDDEN', 'Coordinator binding does not match the requested scope');
    }
    if (binding.status !== 'active') {
      throw new AppError('FORBIDDEN', 'Coordinator binding is not active');
    }

    const created: CreateRunResult = await this.#coordinator.runs.createRun({
      bindingId: binding.id,
      requestKey: input.requestKey,
      sourceKind: input.sourceKind ?? 'manual',
      sourceRoomId: input.sourceRoomId,
      sourceMessageId: input.sourceMessageId,
      sourceMeetingId: input.sourceMeetingId ?? null,
      sourceDeliveryId: input.sourceDeliveryId ?? null,
      ...(input.retryOfRunId === undefined ? {} : { retryOfRunId: input.retryOfRunId }),
      swarmLogicalId: binding.swarmLogicalId,
      swarmSessionGeneration: binding.swarmSessionGeneration,
    });

    if (!isTerminal(created.run)) this.#kick(created.run.id);
    return { binding, run: created.run, replayed: created.replayed };
  }

  async getRun(runId: string): Promise<CoordinatorRun> {
    return this.#coordinator.runs.getRun(runId);
  }

  ensureBinding(projectId: string, requestingUserId: string): Promise<CoordinatorBinding> {
    return this.#coordinator
      .ensureBinding(projectId, requestingUserId)
      .then((result) => result.binding);
  }

  ensureBindingResult(
    projectId: string,
    requestingUserId: string,
  ): Promise<EnsureBindingResult> {
    return this.#coordinator.ensureBinding(projectId, requestingUserId);
  }

  getBinding(bindingId: string): Promise<CoordinatorBinding> {
    return this.#coordinator.getBinding(bindingId);
  }

  /** Terminal lifecycle action; the local revocation commits before ACD cleanup. */
  revokeBinding(
    bindingId: string,
    requestingUserId: string,
    reason?: string | null,
  ): Promise<CoordinatorBinding> {
    return this.#coordinator.revokeBinding(bindingId, requestingUserId, reason);
  }

  /** Read-only binding lookup for the UI; never creates an Agent or room. */
  findBinding(
    projectId: string,
    requestingUserId: string,
  ): Promise<CoordinatorBinding | null> {
    return this.#coordinator.bindings.findLatestBinding(projectId, requestingUserId);
  }

  listRuns(bindingId: string, limit = 20): Promise<readonly CoordinatorRun[]> {
    return this.#coordinator.runs.listRuns(bindingId, limit);
  }

  listWatches(bindingId: string): Promise<readonly CoordinatorWatch[]> {
    return this.#coordinator.watches.listWatches(bindingId);
  }

  async enableWatch(
    bindingId: string,
    roomId: string,
    mode: 'mentions' | 'digest',
  ): Promise<CoordinatorWatch> {
    await this.#coordinator.watches.assertWatchable(bindingId, roomId);
    return this.#coordinator.watches.ensureWatch(bindingId, roomId, mode);
  }

  async disableWatch(bindingId: string, roomId: string): Promise<CoordinatorWatch> {
    await this.#coordinator.watches.assertWatchable(bindingId, roomId);
    return this.#coordinator.watches.disableWatch(bindingId, roomId);
  }

  findRunByRequestKey(
    bindingId: string,
    requestKey: string,
  ): Promise<CoordinatorRun | null> {
    return this.#coordinator.runs.findRunByRequestKey(bindingId, requestKey);
  }

  async assertNoActiveRun(bindingId: string): Promise<void> {
    const runs = await this.#coordinator.runs.listRuns(bindingId, 100);
    if (runs.some((run) => !isTerminal(run))) {
      throw new AppError('CONFLICT', 'A coordinator run is already active for this binding');
    }
  }

  async requestCancel(runId: string, reason?: string | null): Promise<CoordinatorRun> {
    const run = await this.#coordinator.runs.requestCancel(runId, reason);
    if (!isTerminal(run)) this.#kick(run.id);
    return run;
  }

  /**
   * One watch tick. Every run is keyed by the observed event range, so a
   * repeated tick over the same range replays the same run instead of
   * creating a second Task. An active run only defers the cursor, never
   * drops the message range.
   */
  async tickWatches(): Promise<WatchTickSummary> {
    if (this.#watchTick !== null) return this.#watchTick;
    this.#watchTick = this.#tickWatches().finally(() => {
      this.#watchTick = null;
    });
    return this.#watchTick;
  }

  /**
   * One invoke tick. A message delivery is the trigger, but the run request key
   * is derived from that delivery, so a repeated tick and a process restart
   * both replay the same run instead of creating a second one. Deliveries stay
   * untouched: the Coordinator consumes the run, not the delivery claim API.
   */
  async tickInvokes(): Promise<InvokeTickSummary> {
    if (this.#invokeTick !== null) return this.#invokeTick;
    this.#invokeTick = this.#tickInvokes()
      .then(async (summary) => {
        // Runs that reached a terminal state before the delivery was finalized
        // (crash window, or rows from before this feature) are repaired here.
        try {
          await this.reconcileInvokedDeliveries();
        } catch (error) {
          this.#logger.warn('coordinator_delivery_reconcile_failed', {
            error_name: error instanceof Error ? error.name : 'UnknownError',
          });
        }
        return summary;
      })
      .finally(() => {
        this.#invokeTick = null;
      });
    return this.#invokeTick;
  }

  /**
   * One proactive tick. Board events are already committed, so enqueueing is
   * idempotent and a run only starts after the coalescing window. The timer is
   * only a poller: removing the timer loses latency, never the committed event.
   */
  async tickProactive(): Promise<ProactiveTickSummary> {
    if (this.#proactiveTick !== null) return this.#proactiveTick;
    this.#proactiveTick = this.#tickProactive().finally(() => {
      this.#proactiveTick = null;
    });
    return this.#proactiveTick;
  }

  async proactiveStatus(
    bindingId: string,
    projectId: string,
  ): Promise<ProactiveStatus> {
    return this.#coordinator.proactive.status(bindingId, projectId);
  }

  setProactiveEnabled(
    bindingId: string,
    requestingUserId: string,
    enabled: boolean,
  ): Promise<CoordinatorBinding> {
    return this.#coordinator.proactive.setEnabled(
      bindingId,
      requestingUserId,
      enabled,
    );
  }

  async #tickProactive(): Promise<ProactiveTickSummary> {
    const targets = await this.#coordinator.proactive.listTargets();
    const summary = {
      targets: targets.length,
      enqueued: 0,
      submitted: 0,
      skipped: 0,
      failed: 0,
    };
    for (const target of targets) {
      try {
        const scan = await this.#coordinator.proactive.enqueueNewEvents(target);
        summary.enqueued += scan.inserted;
        const now = this.#now();

        if (
          (await this.#coordinator.runs.hasActiveRun(target.bindingId)) ||
          (await this.#coordinator.proactive.projectHasActiveProactiveRun(target.projectId))
        ) {
          summary.skipped += 1;
          continue;
        }

        const ready = await this.#coordinator.proactive.readyBatch(target, now);
        if (ready.length === 0) continue;

        const used = await this.#coordinator.proactive.runsLastHour(
          target.projectId,
          now,
        );
        if (used >= PROACTIVE_LIMITS.runsPerHour) {
          await this.#coordinator.proactive.ignoreEvents(
            target,
            ready.map((event) => event.id),
            'budget_exhausted',
          );
          summary.skipped += 1;
          this.#logger.info('coordinator_proactive_budget_exhausted', {
            binding_id: target.bindingId,
            project_id: target.projectId,
            runs_last_hour: used,
            dropped_events: ready.length,
          });
          continue;
        }

        const lastRunAt = await this.#coordinator.proactive.lastProactiveRunAt(
          target.projectId,
        );
        if (
          lastRunAt !== null &&
          now - Date.parse(lastRunAt) < PROACTIVE_LIMITS.minIntervalMs
        ) {
          summary.skipped += 1;
          continue;
        }

        const requestKey = this.#coordinator.proactive.requestKeyFor(
          target.projectId,
          ready,
        );
        const created = await this.#coordinator.runs.createProactiveRun(
          {
            bindingId: target.bindingId,
            requestKey,
            sourceKind: 'proactive',
            swarmLogicalId: target.swarmLogicalId,
            swarmSessionGeneration: target.swarmSessionGeneration,
          },
          ready.map((event) => event.id),
        );
        if (!isTerminal(created.run)) this.#kick(created.run.id);
        summary.submitted += 1;
        this.#logger.info('coordinator_proactive_run_submitted', {
          binding_id: target.bindingId,
          project_id: target.projectId,
          run_id: created.run.id,
          event_count: ready.length,
          event_types: [...new Set(ready.map((event) => event.eventType))].join(','),
          replayed: created.replayed,
        });
      } catch (error) {
        if (
          error instanceof AppError &&
          (error.code === 'CONFLICT' || error.code === 'FORBIDDEN')
        ) {
          summary.skipped += 1;
          continue;
        }
        summary.failed += 1;
        this.#logger.warn('coordinator_proactive_tick_failed', {
          binding_id: target.bindingId,
          project_id: target.projectId,
          error_code: error instanceof AppError ? error.code : null,
          error_name: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
    return summary;
  }

  /**
   * Idempotently finalizes the source delivery of every terminal invoke run.
   * Finalization never overwrites a terminal delivery, so a repeated tick is
   * safe and a retried run (which has no source delivery) cannot double-apply.
   */
  async reconcileInvokedDeliveries(): Promise<number> {
    const pending = await this.#coordinator.invokes.listReconcilableDeliveries();
    let finalized = 0;
    for (const invoke of pending) {
      const changed = await this.#finalizeDelivery({
        deliveryId: invoke.deliveryId,
        runId: invoke.runId,
        runStatus: invoke.runStatus,
        coordinatorUserId: invoke.coordinatorUserId,
        sourceMessageId: invoke.sourceMessageId,
        reason: invoke.errorCode ?? invoke.errorClass,
      });
      if (changed) finalized += 1;
    }
    return finalized;
  }

  async #tickInvokes(): Promise<InvokeTickSummary> {
    const pending = await this.#coordinator.invokes.listPendingInvokes();
    const summary = { checked: pending.length, submitted: 0, skipped: 0, failed: 0 };
    // One binding has one dispatch slot. Once this tick queues a run for it,
    // leave the remaining deliveries for the next tick instead of racing the
    // unique active-run index.
    const busyBindings = new Set<string>();

    for (const invoke of pending) {
      if (busyBindings.has(invoke.bindingId)) {
        summary.skipped += 1;
        continue;
      }
      try {
        const submitted = await this.submit({
          projectId: invoke.projectId,
          requestingUserId: invoke.requestingUserId,
          bindingId: invoke.bindingId,
          requestKey: `invoke:${invoke.deliveryId}`,
          sourceKind: invoke.roomKind === 'group' ? 'group_invoke' : 'direct',
          sourceRoomId: invoke.roomId,
          sourceMessageId: invoke.sourceMessageId,
          sourceDeliveryId: invoke.deliveryId,
        });
        busyBindings.add(invoke.bindingId);
        summary.submitted += 1;
        this.#logger.info('coordinator_invoke_run_submitted', {
          binding_id: invoke.bindingId,
          run_id: submitted.run.id,
          delivery_id: invoke.deliveryId,
          message_id: invoke.sourceMessageId,
          room_id: invoke.roomId,
          room_kind: invoke.roomKind,
          source_kind: submitted.run.sourceKind,
          requested_by: invoke.requestingUserId,
          replayed: submitted.replayed,
        });
      } catch (error) {
        if (
          error instanceof AppError &&
          (error.code === 'CONFLICT' || error.code === 'FORBIDDEN')
        ) {
          summary.skipped += 1;
          continue;
        }
        summary.failed += 1;
        this.#logger.warn('coordinator_invoke_tick_failed', {
          binding_id: invoke.bindingId,
          delivery_id: invoke.deliveryId,
          error_code: error instanceof AppError ? error.code : null,
          error_name: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
    return summary;
  }

  async #tickWatches(): Promise<WatchTickSummary> {
    const watches = await this.#coordinator.watches.listActiveWatches();
    const summary = { checked: watches.length, submitted: 0, skipped: 0, failed: 0 };
    for (const watch of watches) {
      try {
        const range = await this.#coordinator.watches.pendingMessages(watch);
        if (range === null) continue;
        try {
          await this.assertNoActiveRun(watch.bindingId);
        } catch (error) {
          if (error instanceof AppError && error.code === 'CONFLICT') {
            summary.skipped += 1;
            continue;
          }
          throw error;
        }

        const submitted = await this.submit({
          projectId: watch.projectId,
          requestingUserId: watch.requestingUserId,
          requestKey: `watch:${watch.roomId}:${range.fromSeq}:${range.toSeq}`,
          sourceKind: watch.mode === 'mentions' ? 'group_mention' : 'group_digest',
          sourceRoomId: watch.roomId,
          sourceMessageId: range.messageId,
        });
        await this.#coordinator.watches.observeWatch(
          watch.bindingId,
          watch.roomId,
          range.toSeq,
        );
        summary.submitted += 1;
        this.#logger.info('coordinator_watch_run_submitted', {
          binding_id: watch.bindingId,
          room_id: watch.roomId,
          run_id: submitted.run.id,
          replayed: submitted.replayed,
          from_seq: range.fromSeq,
          to_seq: range.toSeq,
        });
      } catch (error) {
        summary.failed += 1;
        this.#logger.warn('coordinator_watch_tick_failed', {
          binding_id: watch.bindingId,
          room_id: watch.roomId,
          error_code: error instanceof AppError ? error.code : null,
          error_name: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
    return summary;
  }

  #kick(runId: string): void {
    if (this.#loops.has(runId)) return;
    const loop = this.#runLoop(runId)
      .catch((error: unknown) => {
        this.#logger.warn('coordinator_run_loop_error', {
          run_id: runId,
          error_name: error instanceof Error ? error.name : 'UnknownError',
        });
      })
      .finally(() => {
        this.#loops.delete(runId);
      });
    this.#loops.set(runId, loop);
  }

  async #runLoop(runId: string): Promise<void> {
    let run = await this.#coordinator.runs.getRun(runId);
    if (isTerminal(run)) return;

    if (run.status === 'pending' || (run.status === 'dispatching' && run.swarmInputId === null)) {
      run = await this.#dispatch(run);
      if (isTerminal(run)) return;
    }
    await this.#observe(run);
  }

  async #dispatch(run: CoordinatorRun): Promise<CoordinatorRun> {
    if (run.status === 'pending') {
      const claimed = await this.#coordinator.runs.claimForDispatch(run.id);
      if (claimed === null) {
        const current = await this.#coordinator.runs.getRun(run.id);
        if (isTerminal(current) || current.swarmInputId !== null) return current;
      }
    }

    let binding = await this.#coordinator.bindings.getBinding(run.bindingId);
    if (binding.status !== 'active') {
      return this.#fail(run, 'binding_unavailable', 'binding_not_active');
    }

    const current = await this.#coordinator.runs.getRun(run.id);
    if (current.cancelRequestedAt !== null && current.swarmInputId === null) {
      return this.#transition(run, {
        status: 'cancelled',
        lastConfirmedEvent: 'cancelled_before_dispatch',
      });
    }

    try {
      binding = await this.#ensureSession(binding);
    } catch (error) {
      if (error instanceof SwarmError && error.category === 'unauthorized') {
        await this.#coordinator.markSessionUnavailable(binding.id);
        return this.#fail(run, 'swarm_unauthorized', 'swarm_unauthorized');
      }
      return this.#unknown(run, errorClass(error));
    }

    let request: string | MeetingSummaryPromptContext;
    try {
      request = await this.#loadRequest(run, binding);
    } catch (error) {
      return this.#fail(
        run,
        'request_message_unavailable',
        error instanceof SwarmError ? `swarm_${error.category}` : 'request_message_unavailable',
      );
    }

    try {
      const receipt = await this.#swarm.appendInput(
        binding.swarmLogicalId,
        this.#runInput(run, binding, request),
        `coordinator-input:${run.id}`,
      );
      if (!receipt.accepted) {
        return this.#fail(run, 'swarm_input_rejected', 'swarm_input_rejected');
      }
      const lastItemSeq = receipt.lastItemSeq ?? 0;
      await this.#coordinator.touchSession(binding.id, lastItemSeq);
      return await this.#transition(run, {
        status: 'running',
        swarmInputId: receipt.inputId,
        swarmTurnId: `turn_input_${receipt.inputId}`,
        lastItemSeq,
        lastConfirmedEvent: 'input_accepted',
        recovery: this.#recovery(binding, run, {
          inputId: receipt.inputId,
          turnId: `turn_input_${receipt.inputId}`,
          turnStatus: 'accepted',
        }),
      });
    } catch (error) {
      return this.#unknown(run, errorClass(error));
    }
  }

  /**
   * Creates the session with the capability token in the per-session MCP
   * transport. The token is never persisted; a restart reuses the existing
   * session, and only a missing session mints a replacement.
   */
  async #ensureSession(binding: CoordinatorBinding): Promise<CoordinatorBinding> {
    if (binding.swarmSessionStatus === 'active' && binding.swarmRootSessionId !== null) {
      try {
        const session = await this.#swarm.getSession(binding.swarmLogicalId);
        await this.#coordinator.touchSession(binding.id, session.lastItemSeq);
        return binding;
      } catch (error) {
        if (!(error instanceof SwarmError) || error.category !== 'not_found') throw error;
      }
    }

    const token = this.#coordinator.mintToken(binding);
    const tools = [
      {
        type: 'mcp' as const,
        server_label: 'webots_coordinator',
        transport: {
          type: 'http' as const,
          server_url: this.#mcpUrl,
          headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
        },
        allowed_tools: [...COORDINATOR_TOOL_NAMES],
        require_approval: 'never' as const,
      },
    ];
    let session: SwarmSessionStatus;
    try {
      session = await this.#swarm.createSession({
        logicalId: binding.swarmLogicalId,
        cwd: this.#workspace,
        model: this.#model,
        instructions: COORDINATOR_INSTRUCTIONS,
        metadata: {
          webots_binding: binding.id,
          webots_project: binding.projectId,
          webots_kind: 'coordinator',
        },
        tools,
      });
    } catch (error) {
      if (!(error instanceof SwarmError) || error.category !== 'conflict') throw error;
      session = await this.#swarm.getSession(binding.swarmLogicalId);
    }

    if (session.rootSessionId === null) {
      throw new AppError('UNAVAILABLE', 'Swarm session returned no rootSessionId');
    }
    const updated = await this.#coordinator.markSessionActive(
      binding.id,
      session.rootSessionId,
      session.lastItemSeq,
    );
    this.#logger.info('coordinator_session_ready', {
      binding_id: binding.id,
      root_session_id: session.rootSessionId,
      generation: updated.swarmSessionGeneration,
      model: this.#model,
      mcp_url: this.#mcpUrl,
      allowed_tools: COORDINATOR_TOOL_NAMES.length,
      environment: 'none',
    });
    return updated;
  }

  async #loadRequest(
    run: CoordinatorRun,
    binding: CoordinatorBinding,
  ): Promise<string | MeetingSummaryPromptContext> {
    if (run.sourceKind === 'meeting_summary') {
      if (this.#meetingSummaryContext === undefined || run.sourceMeetingId === null) {
        throw new AppError('INVALID_ARGUMENT', 'Meeting summary context is unavailable');
      }
      const context = await this.#meetingSummaryContext(run);
      if (context === null) throw new AppError('NOT_FOUND', 'Meeting summary context is unavailable');
      return context;
    }
    if (run.sourceKind === 'proactive') {
      return this.#coordinator.proactive.buildRequest(
        proactiveTargetOf(binding),
        run,
        binding.directRoomId,
      );
    }
    if (run.sourceMessageId === null || run.sourceRoomId === null) {
      throw new AppError('INVALID_ARGUMENT', 'Coordinator run has no source message');
    }
    const principal = representativeReader(binding);
    const message = await this.#network.messages.getMessage(
      principal,
      run.sourceRoomId,
      run.sourceMessageId,
    );
    return message.body;
  }

  #runInput(run: CoordinatorRun, binding: CoordinatorBinding, request: string | MeetingSummaryPromptContext): string {
    if (run.sourceKind === 'meeting_summary') {
      return buildMeetingSummaryRunInput(request as MeetingSummaryPromptContext);
    }
    // Proactive input is already fully built from the Board snapshot; it has no
    // source room and must never acquire a receipt-room instruction.
    if (run.sourceKind === 'proactive') return request as string;
    // A group invoke replies in the room where the request arrived. Direct
    // runs (including the panel path) keep the binding direct room.
    const sourceRoomId = run.sourceRoomId ?? binding.directRoomId;
    return buildCoordinatorRunInput({
      runId: run.id,
      bindingId: binding.id,
      projectId: binding.projectId,
      requesterUserId: binding.requestingUserId,
      directRoomId: binding.directRoomId,
      sourceRoomId,
      replyRoomId: sourceRoomId,
      request: request as string,
    });
  }

  async #observe(initial: CoordinatorRun): Promise<void> {
    let run = initial;
    while (!isTerminal(run)) {
      const current = await this.#coordinator.runs.getRun(run.id);
      run = current;
      if (isTerminal(run)) return;

      if (run.cancelRequestedAt !== null) {
        const cancelled = await this.#cancel(run);
        if (isTerminal(cancelled)) return;
        run = cancelled;
        await this.#sleep();
        continue;
      }

      const binding = await this.#coordinator.bindings.getBinding(run.bindingId);
      if (binding.status !== 'active') {
        await this.#fail(run, 'binding_unavailable', 'binding_not_active');
        return;
      }

      let session: SwarmSessionStatus;
      try {
        session = await this.#swarm.getSession(binding.swarmLogicalId);
      } catch (error) {
        if (error instanceof SwarmError && error.category === 'not_found') {
          await this.#fail(run, 'swarm_session_missing', 'swarm_session_missing');
          return;
        }
        const unknown = await this.#unknown(run, errorClass(error));
        if (isTerminal(unknown)) return;
        run = unknown;
        await this.#sleep();
        continue;
      }

      await this.#coordinator.touchSession(binding.id, session.lastItemSeq);

      if (session.requiredActions.length > 0) {
        const waiting = await this.#transition(run, {
          status: 'waiting',
          lastItemSeq: session.lastItemSeq,
          lastConfirmedEvent: 'requires_action',
          recovery: this.#recovery(binding, run, {
            requiredActionIds: session.requiredActions,
          }),
        });
        if (isTerminal(waiting)) return;
        run = waiting;
        await this.#sleep();
        continue;
      }

      let turns: readonly SwarmTurn[];
      try {
        turns = await this.#swarm.listTurns(binding.swarmLogicalId, 20);
      } catch (error) {
        const unknown = await this.#unknown(run, errorClass(error));
        if (isTerminal(unknown)) return;
        run = unknown;
        await this.#sleep();
        continue;
      }

      const turn = findTurn(turns, run);
      if (turn === null) {
        if (session.error !== null) {
          await this.#fail(run, 'swarm_session_failed', 'swarm_session_failed');
          return;
        }
        if (this.#reconcileTimedOut(run)) {
          await this.#fail(run, 'reconcile_timeout', 'reconcile_timeout');
          return;
        }
        run = await this.#transition(run, {
          status: 'unknown',
          lastItemSeq: session.lastItemSeq,
          lastConfirmedEvent: 'turn_not_found',
          recovery: this.#recovery(binding, run, { turnStatus: 'missing' }),
        });
        await this.#sleep();
        continue;
      }

      const turnStatus = turn.status ?? 'unknown';
      if (turnStatus === 'completed') {
        let items: readonly SwarmItem[] = [];
        try {
          items = await this.#swarm.listItems(binding.swarmLogicalId);
        } catch (error) {
          const unknown = await this.#unknown(run, errorClass(error));
          if (isTerminal(unknown)) return;
          run = unknown;
          await this.#sleep();
          continue;
        }
        await this.#transition(run, {
          status: 'succeeded',
          swarmTurnId: turn.id,
          lastItemSeq: session.lastItemSeq,
          lastConfirmedEvent: 'turn_completed',
          result: normalizeRunResult(run.id, turn, items),
          recovery: this.#recovery(binding, run, {
            turnId: turn.id,
            turnStatus,
          }),
        });
        return;
      }

      if (turnStatus === 'failed' || turnStatus === 'error') {
        await this.#fail(run, 'swarm_turn_failed', 'swarm_turn_failed', turn.id);
        return;
      }
      if (turnStatus === 'cancelled' || turnStatus === 'canceled') {
        await this.#transition(run, {
          status: 'cancelled',
          swarmTurnId: turn.id,
          lastItemSeq: session.lastItemSeq,
          lastConfirmedEvent: 'turn_cancelled',
          recovery: this.#recovery(binding, run, { turnId: turn.id, turnStatus }),
        });
        return;
      }
      if (turnStatus === 'requires_action') {
        const waiting = await this.#transition(run, {
          status: 'waiting',
          swarmTurnId: turn.id,
          lastItemSeq: session.lastItemSeq,
          lastConfirmedEvent: 'requires_action',
          recovery: this.#recovery(binding, run, { turnId: turn.id, turnStatus }),
        });
        if (isTerminal(waiting)) return;
        run = waiting;
        await this.#sleep();
        continue;
      }

      if (this.#reconcileTimedOut(run) && run.status === 'unknown') {
        await this.#fail(run, 'reconcile_timeout', 'reconcile_timeout', turn.id);
        return;
      }

      run = await this.#transition(run, {
        status: 'running',
        swarmTurnId: turn.id,
        lastItemSeq: session.lastItemSeq,
        lastConfirmedEvent: 'turn_running',
        recovery: this.#recovery(binding, run, { turnId: turn.id, turnStatus }),
      });
      await this.#sleep();
    }
  }

  async #cancel(run: CoordinatorRun): Promise<CoordinatorRun> {
    if (run.swarmInputId === null) {
      return this.#transition(run, {
        status: 'cancelled',
        lastConfirmedEvent: 'cancelled_before_dispatch',
      });
    }
    const binding = await this.#coordinator.bindings.getBinding(run.bindingId);
    const logicalId = run.swarmLogicalId ?? binding.swarmLogicalId;
    try {
      const receipt = await this.#swarm.cancel(logicalId, `coordinator-cancel:${run.id}`);
      if (!receipt.accepted) {
        return this.#cancelFailed(run, 'not_accepted');
      }
      return await this.#transition(run, {
        status: 'cancelled',
        lastItemSeq: receipt.lastItemSeq ?? 0,
        lastConfirmedEvent: 'cancel_accepted',
        recovery: { ...run.recovery, cancel_error: null },
        cancelAttemptsDelta: 1,
      });
    } catch (error) {
      if (error instanceof SwarmError && error.category === 'not_found') {
        return this.#transition(run, {
          status: 'cancelled',
          lastConfirmedEvent: 'session_missing',
        });
      }
      return this.#cancelFailed(run, errorClass(error));
    }
  }

  async #cancelFailed(run: CoordinatorRun, reason: string): Promise<CoordinatorRun> {
    const attempts = run.cancelAttempts + 1;
    if (attempts >= CANCEL_MAX_ATTEMPTS) {
      return this.#transition(run, {
        status: 'failed',
        errorCode: 'swarm_cancel_failed',
        errorClass: 'swarm_cancel_failed',
        recovery: { ...run.recovery, cancel_error: reason },
        cancelAttemptsDelta: 1,
      });
    }
    return this.#transition(run, {
      status: run.status === 'pending' || run.status === 'dispatching' ? 'unknown' : run.status,
      recovery: { ...run.recovery, cancel_error: reason },
      cancelAttemptsDelta: 1,
    });
  }

  async #unknown(run: CoordinatorRun, reason: string): Promise<CoordinatorRun> {
    if (this.#reconcileTimedOut(run)) {
      return this.#fail(run, 'reconcile_timeout', 'reconcile_timeout');
    }
    return this.#transition(run, {
      status: 'unknown',
      recovery: { ...run.recovery, last_error: reason, observed_at: new Date().toISOString() },
      lastConfirmedEvent: 'reconcile_pending',
    });
  }

  async #transition(
    run: CoordinatorRun,
    transition: RunTransition,
  ): Promise<CoordinatorRun> {
    const updated = await this.#coordinator.runs.transition(run.id, transition);
    if (isTerminal(updated) && updated.sourceDeliveryId !== null) {
      try {
        const binding = await this.#coordinator.getBinding(updated.bindingId);
        await this.#finalizeDelivery({
          deliveryId: updated.sourceDeliveryId,
          runId: updated.id,
          runStatus: updated.status as 'succeeded' | 'failed' | 'cancelled',
          coordinatorUserId: binding.coordinatorUserId,
          sourceMessageId: updated.sourceMessageId,
          reason: updated.errorCode ?? updated.errorClass,
        });
      } catch (error) {
        this.#logger.warn('coordinator_delivery_finalize_failed', {
          run_id: updated.id,
          delivery_id: updated.sourceDeliveryId,
          error_name: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
    return updated;
  }

  /**
   * Finalize through DeliveryService, never by mutating the row here. Returns
   * true only when this call moved a pending/claimed delivery to a terminal
   * state, so reconcile counts are stable.
   */
  async #finalizeDelivery(input: {
    readonly deliveryId: string;
    readonly runId: string;
    readonly runStatus: 'succeeded' | 'failed' | 'cancelled';
    readonly coordinatorUserId: string;
    readonly sourceMessageId: string | null;
    readonly reason: string | null;
  }): Promise<boolean> {
    try {
      const result = await this.#network.deliveries.finalizeFromRun({
        deliveryId: input.deliveryId,
        runId: input.runId,
        runStatus: input.runStatus,
        expectedRecipientUserId: input.coordinatorUserId,
        expectedSourceMessageId: input.sourceMessageId,
        reason: input.reason,
      });
      return result?.changed === true;
    } catch (error) {
      this.#logger.warn('coordinator_delivery_finalize_failed', {
        run_id: input.runId,
        delivery_id: input.deliveryId,
        error_code: error instanceof AppError ? error.code : null,
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
      return false;
    }
  }

  async #fail(
    run: CoordinatorRun,
    errorCode: string,
    errorClass: string,
    turnId?: string,
  ): Promise<CoordinatorRun> {
    this.#logger.warn('coordinator_run_failed', {
      run_id: run.id,
      binding_id: run.bindingId,
      error_class: errorClass,
    });
    return this.#transition(run, {
      status: 'failed',
      ...(turnId === undefined ? {} : { swarmTurnId: turnId }),
      errorCode,
      errorClass,
    });
  }

  #recovery(
    binding: CoordinatorBinding,
    run: CoordinatorRun,
    extra: {
      readonly inputId?: string;
      readonly turnId?: string;
      readonly turnStatus?: string;
      readonly requiredActionIds?: readonly string[];
    },
  ): Record<string, unknown> {
    return {
      ...run.recovery,
      logical_id: binding.swarmLogicalId,
      root_session_id: binding.swarmRootSessionId,
      input_id: extra.inputId ?? run.swarmInputId,
      last_turn_id: extra.turnId ?? run.swarmTurnId,
      last_turn_status: extra.turnStatus ?? run.lastConfirmedEvent,
      observed_at: new Date().toISOString(),
      ...(extra.requiredActionIds === undefined
        ? {}
        : { required_action_ids: [...extra.requiredActionIds] }),
    };
  }

  #reconcileTimedOut(run: CoordinatorRun): boolean {
    const started = Date.parse(run.startedAt ?? run.createdAt);
    if (!Number.isFinite(started)) return false;
    return this.#now() - started > this.#reconcileTimeoutMs;
  }

  #sleep(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.#pollIntervalMs));
  }
}

function findTurn(turns: readonly SwarmTurn[], run: CoordinatorRun): SwarmTurn | null {
  if (run.swarmTurnId !== null) {
    const exact = turns.find((turn) => turn.id === run.swarmTurnId);
    if (exact !== undefined) return exact;
  }
  if (run.swarmInputId !== null) {
    const byInput = turns.find((turn) => turn.id === `turn_input_${run.swarmInputId}`);
    return byInput ?? null;
  }
  // Only a run without a recorded input falls back to the newest turn; every
  // dispatched run must match its own input id, never a previous run's turn.
  return turns[0] ?? null;
}

function isTerminal(run: CoordinatorRun): boolean {
  return run.status === 'succeeded' || run.status === 'failed' || run.status === 'cancelled';
}

function errorClass(error: unknown): string {
  if (error instanceof SwarmError) return `swarm_${error.category}`;
  if (error instanceof AppError) return error.code.toLowerCase();
  return 'coordinator_unexpected';
}

function representativeReader(binding: CoordinatorBinding): NetworkPrincipal {
  return {
    userId: binding.coordinatorUserId,
    organizationId: binding.organizationId,
    kind: 'agent',
    scopes: ['network:read'],
    representative: {
      bindingId: binding.id,
      projectId: binding.projectId,
      requestingUserId: binding.requestingUserId,
      coordinatorUserId: binding.coordinatorUserId,
      organizationId: binding.organizationId,
      directRoomId: binding.directRoomId,
    },
  };
}

export function createCoordinatorController(
  options: CoordinatorControllerOptions,
): CoordinatorController {
  return new CoordinatorController(options);
}

function proactiveTargetOf(binding: CoordinatorBinding): ProactiveTarget {
  return {
    bindingId: binding.id,
    projectId: binding.projectId,
    requestingUserId: binding.requestingUserId,
    coordinatorUserId: binding.coordinatorUserId,
    bindingCreatedAt: binding.createdAt,
    swarmLogicalId: binding.swarmLogicalId,
    swarmSessionGeneration: binding.swarmSessionGeneration,
  };
}
