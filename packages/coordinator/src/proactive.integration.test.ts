import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { runMigrations, type Db } from '@webots/db';
import { createLogger } from '@webots/kernel';
import type {
  AppendInputResult,
  CreateSessionInput,
  SwarmClient,
  SwarmItem,
  SwarmSessionStatus,
  SwarmTurn,
} from '@webots/peri-swarm';
import { createCoordinatorController } from './controller.ts';
import type { ProactiveTarget } from './proactive.ts';
import { PROACTIVE_LIMITS } from './limits.ts';
import {
  actor,
  createProject,
  createServices,
  openTestDatabase,
  seedFixture,
  type Services,
} from './coordinator.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_coordinator_proactive_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let services: Services | undefined;

describeDb('coordinator proactive board triage (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const db = await openTestDatabase(TEST_URL, 'webots_coordinator_proactive_test');
    const result = await runMigrations(db);
    expect(result.applied).toContain('0013_coordinator_proactive.sql');
    services = createServices(db);
  });

  afterAll(async () => {
    await services?.db.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await requireServices().db.unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('task create and status move enqueue once, wait for the window and replay idempotently', async () => {
    const { db, board, coordinator } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
    });
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const target = await oneTarget(coordinator, projectId);

    const created = await board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Prepare launch checklist',
      description: 'Human Two owns launch readiness.',
    });
    await board.tasks.updateTask(actor(fixture.human1), created.task.id, {
      revision: 1,
      status: 'running',
    });

    const scan = await coordinator.proactive.enqueueNewEvents(target);
    expect(scan.inserted).toBe(2);
    expect(await coordinator.proactive.readyBatch(target, Date.now())).toHaveLength(0);

    const later = Date.now() + PROACTIVE_LIMITS.windowMs + 1_000;
    const ready = await coordinator.proactive.readyBatch(target, later);
    expect(ready).toHaveLength(2);
    expect(ready.map((event) => event.eventType).sort()).toEqual([
      'board.task.created',
      'board.task.updated',
    ]);

    const requestKey = coordinator.proactive.requestKeyFor(projectId, ready);
    const run = await coordinator.runs.createProactiveRun(
      {
        bindingId: binding.id,
        requestKey,
        sourceKind: 'proactive',
        swarmLogicalId: binding.swarmLogicalId,
        swarmSessionGeneration: binding.swarmSessionGeneration,
      },
      ready.map((event) => event.id),
    );
    expect(run.run.sourceKind).toBe('proactive');
    expect(run.run.sourceRoomId).toBeNull();
    expect(run.replayed).toBe(false);

    const rows = (await db`
      select run_id, processed_at, ignored_reason
      from coordinator_proactive_events
      where binding_id = ${binding.id}
      order by enqueued_at, id
    `) as unknown as { run_id: string; processed_at: Date; ignored_reason: string | null }[];
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.run_id === run.run.id)).toBe(true);
    expect(rows.every((row) => row.processed_at !== null)).toBe(true);
    expect(rows.every((row) => row.ignored_reason === null)).toBe(true);

    const replay = await coordinator.runs.createProactiveRun(
      {
        bindingId: binding.id,
        requestKey,
        sourceKind: 'proactive',
        swarmLogicalId: binding.swarmLogicalId,
        swarmSessionGeneration: binding.swarmSessionGeneration,
      },
      ready.map((event) => event.id),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.run.id).toBe(run.run.id);
    expect(await coordinator.runs.listRuns(binding.id)).toHaveLength(1);
    expect(await coordinator.proactive.readyBatch(target, later)).toHaveLength(0);
  });

  test('the Coordinator own Board writes never enqueue, even though it is a project member', async () => {
    const { db, board, coordinator } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
    });
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const target = await oneTarget(coordinator, projectId);

    await coordinator.proactive.enqueueNewEvents(target);
    const ownTask = await board.tasks.createTask(
      actor(binding.coordinatorUserId, 'agent'),
      projectId,
      { title: 'Coordinator self-created task' },
    );
    await board.tasks.updateTask(
      actor(binding.coordinatorUserId, 'agent'),
      ownTask.task.id,
      { revision: 1, status: 'running' },
    );
    expect((await coordinator.proactive.enqueueNewEvents(target)).inserted).toBe(0);

    await board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Human-created task',
    });
    expect((await coordinator.proactive.enqueueNewEvents(target)).inserted).toBe(1);
  });

  test('disabling drops pending events and a re-enable starts a fresh cursor', async () => {
    const { db, board, coordinator } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
    });
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);

    expect(await coordinator.proactive.listTargets()).toHaveLength(1);
    const target = await oneTarget(coordinator, projectId);
    await board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Pending before disable',
    });
    expect((await coordinator.proactive.enqueueNewEvents(target)).inserted).toBe(1);

    const disabled = await coordinator.proactive.setEnabled(
      binding.id,
      fixture.human1,
      false,
    );
    expect(disabled.proactiveEnabled).toBe(false);
    expect(await coordinator.proactive.listTargets()).toHaveLength(0);
    expect(await coordinator.proactive.readyBatch(target, Date.now() + 60_000)).toHaveLength(0);

    const enabled = await coordinator.proactive.setEnabled(
      binding.id,
      fixture.human1,
      true,
    );
    expect(enabled.proactiveEnabled).toBe(true);
    expect(await coordinator.proactive.listTargets()).toHaveLength(1);

    await board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'After re-enable',
    });
    const freshTarget = await oneTarget(coordinator, projectId);
    const scan = await coordinator.proactive.enqueueNewEvents(freshTarget);
    expect(scan.inserted).toBe(1);
  });

  test('board context names members and tasks; the prompt forbids messages', async () => {
    const { db, board, coordinator } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture, {
      name: 'Proactive Prompt Project',
      members: [fixture.human2],
    });
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const target = await oneTarget(coordinator, projectId);

    const task = await board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Assign release owner',
      description: 'Human Two should own release readiness.',
      todos: [{ title: 'Confirm launch date' }],
    });
    await coordinator.proactive.enqueueNewEvents(target);
    const ready = await coordinator.proactive.readyBatch(
      target,
      Date.now() + PROACTIVE_LIMITS.windowMs + 1_000,
    );
    const run = await coordinator.runs.createProactiveRun(
      {
        bindingId: binding.id,
        requestKey: coordinator.proactive.requestKeyFor(projectId, ready),
        sourceKind: 'proactive',
        swarmLogicalId: binding.swarmLogicalId,
        swarmSessionGeneration: binding.swarmSessionGeneration,
      },
      ready.map((event) => event.id),
    );

    const prompt = await coordinator.proactive.buildRequest(
      target,
      run.run,
      binding.directRoomId,
    );
    expect(prompt).toContain('PROACTIVE BOARD TRIAGE');
    expect(prompt).toContain('Human Two');
    expect(prompt).toContain('Assign release owner');
    expect(prompt).toContain('Human Two should own release readiness.');
    expect(prompt).toContain('Confirm launch date');
    expect(prompt).toContain('Do NOT call network_send at all');
    expect(prompt).toContain('create exactly one follow-up task');
    expect(prompt).toContain('Coordinator user:');
    expect(prompt).not.toContain(TEST_URL ?? '');
    expect(prompt).not.toContain('wbc1');
    expect(prompt).toContain(task.task.id);
  });

  test('controller submits one automatic run, injects Board context and ignores self events', async () => {
    const { db, board, coordinator, network } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
    });
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const swarm = new FakeSwarm();
    const controller = createCoordinatorController({
      coordinator,
      network,
      swarm: swarm as unknown as SwarmClient,
      logger: createLogger({
        service: 'coordinator-proactive-test',
        minimumLevel: 'error',
        sink: () => undefined,
      }),
      mcpUrl: 'http://app:18090/mcp/coordinator',
      pollIntervalMs: 5,
      now: () => Date.now() + PROACTIVE_LIMITS.windowMs + 1_000,
    });

    await board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Unassigned release task',
      description: 'Human Two is the release owner.',
    });

    const first = await controller.tickProactive();
    expect(first.submitted).toBe(1);
    await waitForTerminalRuns(db, 1);
    expect(swarm.inputs).toHaveLength(1);
    expect(swarm.inputs[0]?.text).toContain('PROACTIVE BOARD TRIAGE');
    expect(swarm.inputs[0]?.text).toContain('Unassigned release task');
    expect(swarm.inputs[0]?.text).toContain('Do NOT call network_send at all');

    // The run's own Board writes use the Coordinator actor and are excluded at
    // the event scan, so they cannot feed another proactive run.
    await board.tasks.createTask(
      actor(binding.coordinatorUserId, 'agent'),
      projectId,
      { title: 'Coordinator follow-up task' },
    );
    const second = await controller.tickProactive();
    expect(second.enqueued).toBe(0);
    expect(second.submitted).toBe(0);
    expect(swarm.inputs).toHaveLength(1);
  });

  test('per-project concurrency one, hourly budget and disable stop new runs', async () => {
    const { db, board, coordinator, network } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
    });
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const target = await oneTarget(coordinator, projectId);
    await board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Budget source task',
    });
    await coordinator.proactive.enqueueNewEvents(target);

    await insertRun(db, binding.id, 'active-run', 'pending', null);
    expect(await coordinator.proactive.projectHasActiveProactiveRun(projectId)).toBe(true);
    const swarm = new FakeSwarm();
    const controller = createCoordinatorController({
      coordinator,
      network,
      swarm: swarm as unknown as SwarmClient,
      logger: createLogger({
        service: 'coordinator-proactive-budget-test',
        minimumLevel: 'error',
        sink: () => undefined,
      }),
      mcpUrl: 'http://app:18090/mcp/coordinator',
      pollIntervalMs: 5,
      now: () => Date.now() + PROACTIVE_LIMITS.windowMs + 1_000,
    });
    expect((await controller.tickProactive()).submitted).toBe(0);
    expect(swarm.inputs).toHaveLength(0);

    await db`update coordinator_runs set status = 'succeeded', completed_at = now()
      where request_key = 'active-run'`;
    for (let index = 0; index < PROACTIVE_LIMITS.runsPerHour; index += 1) {
      await insertRun(db, binding.id, `budget-${index}`, 'succeeded', new Date());
    }
    expect(
      await coordinator.proactive.runsLastHour(projectId, Date.now() + 60_000),
    ).toBeGreaterThanOrEqual(PROACTIVE_LIMITS.runsPerHour);
    const budgetTick = await controller.tickProactive();
    expect(budgetTick.submitted).toBe(0);
    expect(budgetTick.skipped).toBeGreaterThanOrEqual(1);
    expect(
      (await db`
        select ignored_reason from coordinator_proactive_events
        where binding_id = ${binding.id} and processed_at is not null
      `) as unknown as { ignored_reason: string | null }[],
    ).toContainEqual({ ignored_reason: 'budget_exhausted' });

    await coordinator.proactive.setEnabled(binding.id, fixture.human1, false);
    expect(await coordinator.proactive.listTargets()).toHaveLength(0);
  });

  test('oldest active binding owns the project so one window creates one run', async () => {
    const { db, coordinator } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2, fixture.human3],
    });
    const first = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const second = await coordinator.bindings.ensureBinding(projectId, fixture.human3);

    const targets = await coordinator.proactive.listTargets();
    expect(targets).toHaveLength(1);
    expect(targets[0]?.bindingId).toBe(first.binding.id);
    expect(targets[0]?.bindingId).not.toBe(second.binding.id);
  });
});

class FakeSwarm {
  readonly inputs: { logicalId: string; text: string; idempotencyKey: string }[] = [];
  readonly createdSessions: CreateSessionInput[] = [];
  readonly turns: SwarmTurn[] = [];
  #lastItemSeq = 0;
  #session: SwarmSessionStatus = {
    logicalId: '',
    rootSessionId: null,
    status: 'idle',
    state: 'idle',
    lastItemSeq: 0,
    error: null,
    requiredActions: [],
    usage: null,
  };

  async createSession(input: CreateSessionInput): Promise<SwarmSessionStatus> {
    this.createdSessions.push(input);
    this.#session = {
      logicalId: input.logicalId,
      rootSessionId: 'root-session-proactive-test',
      status: 'running',
      state: 'running',
      lastItemSeq: this.#lastItemSeq,
      error: null,
      requiredActions: [],
      usage: null,
    };
    return this.#session;
  }

  async getSession(logicalId: string): Promise<SwarmSessionStatus> {
    return { ...this.#session, logicalId };
  }

  async appendInput(
    logicalId: string,
    text: string,
    idempotencyKey: string,
  ): Promise<AppendInputResult> {
    const inputId = `input-${this.inputs.length + 1}`;
    this.inputs.push({ logicalId, text, idempotencyKey });
    this.#lastItemSeq += 1;
    this.turns.unshift({
      id: `turn_input_${inputId}`,
      status: 'completed',
      error: null,
      createdAt: Date.now(),
      completedAt: Date.now(),
      usage: null,
    });
    this.#session = { ...this.#session, lastItemSeq: this.#lastItemSeq };
    return {
      inputId,
      accepted: true,
      disposition: 'queued',
      mode: null,
      lastItemSeq: this.#lastItemSeq,
    };
  }

  async listTurns(): Promise<readonly SwarmTurn[]> {
    return this.turns;
  }

  async listItems(): Promise<readonly SwarmItem[]> {
    return [];
  }

  async cancel(): Promise<AppendInputResult> {
    return {
      inputId: 'cancel-1',
      accepted: true,
      disposition: 'cancelled',
      mode: null,
      lastItemSeq: this.#lastItemSeq,
    };
  }
}

function requireServices(): Services {
  if (services === undefined) throw new Error('database is not initialized');
  return services;
}

async function oneTarget(
  coordinator: Services['coordinator'],
  projectId: string,
): Promise<ProactiveTarget> {
  const targets = await coordinator.proactive.listTargets();
  const target = targets.find((candidate) => candidate.projectId === projectId);
  if (target === undefined) throw new Error('proactive target missing');
  return target;
}

async function insertRun(
  db: Db,
  bindingId: string,
  requestKey: string,
  status: 'pending' | 'succeeded',
  createdAt: Date | null,
): Promise<void> {
  await db`
    insert into coordinator_runs (
      binding_id, request_key, request_hash, source_kind, status,
      created_at, completed_at
    ) values (
      ${bindingId}, ${requestKey}, ${'a'.repeat(64)}, 'proactive', ${status},
      ${createdAt ?? new Date()}, ${status === 'succeeded' ? new Date() : null}
    )
  `;
}

async function waitForTerminalRuns(db: Db, count: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = (await db`
      select count(*)::int as terminal from coordinator_runs
      where status in ('succeeded', 'failed', 'cancelled')
    `) as unknown as { terminal: number }[];
    if ((rows[0]?.terminal ?? 0) >= count) return;
    await Bun.sleep(20);
  }
  throw new Error('proactive run did not reach a terminal state');
}

