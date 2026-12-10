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
import { createCoordinatorController, type CoordinatorController } from './controller.ts';
import { MeetingService } from '@webots/meetings';
import { actor, createProject, createServices, openTestDatabase, seedFixture } from './coordinator.integration.support.ts';
import type { Services } from './coordinator.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_coordinator_invoke_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

interface CapturedInput {
  readonly logicalId: string;
  readonly text: string;
  readonly idempotencyKey: string;
}

/**
 * A structurally compatible Swarm client: it completes every input on the
 * next turn poll, so the controller's dispatch and observe loops run against
 * the real PostgreSQL state machine without a model.
 */
class FakeSwarm {
  readonly inputs: CapturedInput[] = [];
  readonly #turnStatus: 'completed' | 'failed' | 'cancelled';
  readonly turns: SwarmTurn[] = [];
  readonly createdSessions: CreateSessionInput[] = [];
  #lastItemSeq = 0;

  constructor(turnStatus: 'completed' | 'failed' | 'cancelled' = 'completed') {
    this.#turnStatus = turnStatus;
  }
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
      rootSessionId: 'root-session-invoke-test',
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
      status: this.#turnStatus,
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

interface Harness {
  readonly services: Services;
  readonly db: Db;
  readonly fixture: Awaited<ReturnType<typeof seedFixture>>;
  readonly projectId: string;
  readonly groupId: string;
  readonly directRoomId: string;
  readonly coordinatorUserId: string;
  readonly bindingId: string;
  readonly swarm: FakeSwarm;
  readonly controller: CoordinatorController;
}

let services: Services | undefined;

function requireServices(): Services {
  if (services === undefined) throw new Error('database is not initialized');
  return services;
}

async function makeHarness(
  turnStatus: 'completed' | 'failed' | 'cancelled' = 'completed',
): Promise<Harness> {
  const current = requireServices();
  const fixture = await seedFixture(current.db);
  const created = await createProject(current, fixture, {
    members: [fixture.human2, fixture.agentA],
    group: true,
  });
  if (created.roomId === null) throw new Error('project group missing');
  const binding = (
    await current.coordinator.ensureBinding(created.projectId, fixture.human1)
  ).binding;
  // ensureBinding already adds the Coordinator to the linked project group.
  await current.db`
    insert into agent_profiles (user_id, runtime_kind, runtime_ref, capabilities)
    values (${fixture.agentA}, 'logto_m2m', 'agent-a-test', '{}'::jsonb)
  `;

  const swarm = new FakeSwarm(turnStatus);
  const controller = createCoordinatorController({
    coordinator: current.coordinator,
    network: current.network,
    swarm: swarm as unknown as SwarmClient,
    logger: createLogger({
      service: 'coordinator-invoke-test',
      minimumLevel: 'error',
      sink: () => undefined,
    }),
    mcpUrl: 'http://app:18090/mcp/coordinator',
    now: Date.now,
  });
  return {
    services: current,
    db: current.db,
    fixture,
    projectId: created.projectId,
    groupId: created.roomId,
    directRoomId: binding.directRoomId,
    coordinatorUserId: binding.coordinatorUserId,
    bindingId: binding.id,
    swarm,
    controller,
  };
}

async function sendInvoke(
  harness: Harness,
  roomId: string,
  senderId: string,
  targetUserId: string,
  body: string,
): Promise<string> {
  const result = await harness.services.network.messages.sendMessage(
    actor(senderId),
    roomId,
    {
      clientMessageId: `invoke-${crypto.randomUUID()}`,
      body,
      bodyFormat: 'text',
      targets: [{ userId: targetUserId, invoke: true }],
    },
  );
  return result.message.id;
}

async function waitForTerminalRuns(db: Db, count: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = (await db`
      select
        (select count(*)::int from coordinator_runs
          where status in ('succeeded', 'failed', 'cancelled')) as terminal,
        (select count(*)::int from coordinator_runs cr
          join deliveries d on d.id = cr.source_delivery_id
          where cr.status in ('succeeded', 'failed', 'cancelled')
            and d.status in ('pending', 'claimed')) as open_deliveries
    `) as unknown as { terminal: number; open_deliveries: number }[];
    if ((rows[0]?.terminal ?? 0) >= count && (rows[0]?.open_deliveries ?? 0) === 0) return;
    await Bun.sleep(20);
  }
  throw new Error(`timed out waiting for ${count} terminal coordinator run(s)`);
}

interface RunRow {
  readonly id: string;
  readonly source_kind: string;
  readonly source_room_id: string;
  readonly source_message_id: string;
  readonly source_delivery_id: string;
  readonly status: string;
}

async function runsOf(db: Db): Promise<readonly RunRow[]> {
  return (await db`
    select id, source_kind, source_room_id, source_message_id, source_delivery_id, status
    from coordinator_runs order by created_at, id
  `) as unknown as RunRow[];
}

interface DeliveryRow {
  readonly id: string;
  readonly status: string;
  readonly attempt: number;
  readonly last_error: string | null;
}

async function deliveryOf(db: Db, deliveryId: string): Promise<DeliveryRow> {
  const rows = (await db`
    select id, status, attempt, last_error from deliveries where id = ${deliveryId}
  `) as unknown as DeliveryRow[];
  const row = rows[0];
  if (!row) throw new Error('delivery missing');
  return row;
}

describeDb('coordinator message invoke bridge (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const db = await openTestDatabase(TEST_URL, 'webots_coordinator_invoke_test');
    await runMigrations(db);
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

  test('plain text @Coordinator creates a delivery and a group run', async () => {
    const harness = await makeHarness();
    const names = (await harness.db`
      select display_name from users where id = ${harness.coordinatorUserId}
    `) as unknown as { display_name: string }[];
    const coordinatorName = names[0]?.display_name;
    if (coordinatorName === undefined) throw new Error('coordinator name missing');

    const sent = await harness.services.network.messages.sendMessage(
      actor(harness.fixture.human2),
      harness.groupId,
      {
        clientMessageId: 'text-invoke',
        body: `@${coordinatorName} please check the milestone`,
        bodyFormat: 'text',
      },
    );
    expect(sent.deliveries).toHaveLength(1);
    expect(sent.deliveries[0]?.recipientUserId).toBe(harness.coordinatorUserId);
    expect(sent.message.targets).toEqual([
      {
        userId: harness.coordinatorUserId,
        displayName: coordinatorName,
        kind: 'agent',
        mention: true,
        invoke: true,
      },
    ]);

    expect((await harness.controller.tickInvokes()).submitted).toBe(1);
    await waitForTerminalRuns(harness.db, 1);
    const runs = await runsOf(harness.db);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.source_kind).toBe('group_invoke');
    expect(runs[0]?.source_message_id).toBe(sent.message.id);
    expect(runs[0]?.source_room_id).toBe(harness.groupId);
  });

  test('group invoke creates one run and a receipt room in the same group', async () => {
    const harness = await makeHarness();
    const messageId = await sendInvoke(
      harness,
      harness.groupId,
      harness.fixture.human2,
      harness.coordinatorUserId,
      '@Coordinator please check the milestone',
    );

    const first = await harness.controller.tickInvokes();
    expect(first.submitted).toBe(1);
    await waitForTerminalRuns(harness.db, 1);

    const runs = await runsOf(harness.db);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.source_kind).toBe('group_invoke');
    expect(runs[0]?.source_room_id).toBe(harness.groupId);
    expect(runs[0]?.source_message_id).toBe(messageId);
    expect(typeof runs[0]?.source_delivery_id).toBe('string');
    expect(runs[0]?.status).toBe('succeeded');

    const binding = (await harness.db`
      select swarm_session_status, swarm_root_session_id
      from coordinator_bindings where id = ${harness.bindingId}
    `) as unknown as { swarm_session_status: string; swarm_root_session_id: string | null }[];
    expect(binding[0]?.swarm_session_status).toBe('active');
    expect(binding[0]?.swarm_root_session_id).toBe('root-session-invoke-test');

    const input = harness.swarm.inputs[0]?.text ?? '';
    expect(input).toContain(`Source room: ${harness.groupId}`);
    expect(input).toContain(`Reply room (post the receipt here): ${harness.groupId}`);
    expect(input).toContain(`network_send to room_id ${harness.groupId}`);
    expect(input).toContain('please check the milestone');

    const delivery = await deliveryOf(harness.db, runs[0]?.source_delivery_id ?? '');
    expect(delivery.status).toBe('completed');
    expect(delivery.attempt).toBe(1);
    const events = (await harness.db`
      select type, payload from events
      where stream_key = ${`room:${harness.groupId}`}
        and entity_id = ${delivery.id}
      order by stream_seq
    `) as unknown as { type: string; payload: Record<string, unknown> }[];
    expect(events.map((event) => event.type)).toEqual(['delivery.completed']);
    expect(events[0]?.payload.runId).toBe(runs[0]?.id);

    // A later tick must not finalize the delivery a second time.
    const second = await harness.controller.tickInvokes();
    expect(second.submitted).toBe(0);
    expect(await runsOf(harness.db)).toHaveLength(1);
    const after = (await harness.db`
      select count(*)::int as count from events
      where stream_key = ${`room:${harness.groupId}`}
        and entity_id = ${delivery.id}
    `) as unknown as { count: number }[];
    expect(after[0]?.count).toBe(1);
  });

  test('direct invoke uses the direct room as the receipt room', async () => {
    const harness = await makeHarness();
    const groupMessageId = await sendInvoke(
      harness,
      harness.groupId,
      harness.fixture.human2,
      harness.coordinatorUserId,
      'group request',
    );
    const directMessageId = await sendInvoke(
      harness,
      harness.directRoomId,
      harness.fixture.human1,
      harness.coordinatorUserId,
      'direct request',
    );

    expect((await harness.controller.tickInvokes()).submitted).toBe(1);
    await waitForTerminalRuns(harness.db, 1);
    expect((await harness.controller.tickInvokes()).submitted).toBe(1);
    await waitForTerminalRuns(harness.db, 2);

    const runs = await runsOf(harness.db);
    expect(runs).toHaveLength(2);
    const groupRun = runs.find((run) => run.source_room_id === harness.groupId);
    const directRun = runs.find((run) => run.source_room_id === harness.directRoomId);
    expect(groupRun?.source_kind).toBe('group_invoke');
    expect(groupRun?.source_message_id).toBe(groupMessageId);
    expect(directRun?.source_kind).toBe('direct');
    expect(directRun?.source_message_id).toBe(directMessageId);

    const prompts = harness.swarm.inputs.map((input) => input.text);
    const groupPrompt = prompts.find((prompt) => prompt.includes('group request')) ?? '';
    const directPrompt = prompts.find((prompt) => prompt.includes('direct request')) ?? '';
    expect(groupPrompt).toContain(`Reply room (post the receipt here): ${harness.groupId}`);
    expect(groupPrompt).not.toContain(
      `Reply room (post the receipt here): ${harness.directRoomId}`,
    );
    expect(directPrompt).toContain(
      `Reply room (post the receipt here): ${harness.directRoomId}`,
    );
    expect(directPrompt).not.toContain(
      `Reply room (post the receipt here): ${harness.groupId}`,
    );
  });

  test('a non-Coordinator Agent delivery is ignored', async () => {
    const harness = await makeHarness();
    await sendInvoke(
      harness,
      harness.groupId,
      harness.fixture.human2,
      harness.fixture.agentA,
      'agent A request',
    );
    const summary = await harness.controller.tickInvokes();
    expect(summary.submitted).toBe(0);
    expect(await runsOf(harness.db)).toHaveLength(0);
  });

  test('a paused binding is skipped until it is resumed', async () => {
    const harness = await makeHarness();
    await sendInvoke(
      harness,
      harness.groupId,
      harness.fixture.human2,
      harness.coordinatorUserId,
      'paused binding request',
    );
    await harness.services.coordinator.pauseBinding(harness.bindingId, harness.fixture.human1);
    expect((await harness.controller.tickInvokes()).submitted).toBe(0);
    expect(await runsOf(harness.db)).toHaveLength(0);

    await harness.services.coordinator.resumeBinding(harness.bindingId, harness.fixture.human1);
    expect((await harness.controller.tickInvokes()).submitted).toBe(1);
    await waitForTerminalRuns(harness.db, 1);
    expect(await runsOf(harness.db)).toHaveLength(1);
  });

  test('startup backfills deliveries committed before the process started', async () => {
    const harness = await makeHarness();
    await sendInvoke(
      harness,
      harness.groupId,
      harness.fixture.human2,
      harness.coordinatorUserId,
      'pending before boot',
    );

    await harness.controller.start();
    await waitForTerminalRuns(harness.db, 1);
    await harness.controller.stop();

    const runs = await runsOf(harness.db);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.source_kind).toBe('group_invoke');
    expect(runs[0]?.status).toBe('succeeded');
  });

  test('a failed run finalizes the source delivery as failed', async () => {
    const harness = await makeHarness('failed');
    const messageId = await sendInvoke(
      harness,
      harness.groupId,
      harness.fixture.human2,
      harness.coordinatorUserId,
      'force a failed run',
    );

    expect((await harness.controller.tickInvokes()).submitted).toBe(1);
    await waitForTerminalRuns(harness.db, 1);

    const runs = await runsOf(harness.db);
    expect(runs[0]?.status).toBe('failed');
    expect(runs[0]?.source_message_id).toBe(messageId);
    const delivery = await deliveryOf(harness.db, runs[0]?.source_delivery_id ?? '');
    expect(delivery.status).toBe('failed');
    expect(delivery.last_error).toBe('swarm_turn_failed');

    const events = (await harness.db`
      select type from events
      where stream_key = ${`room:${harness.groupId}`}
        and entity_id = ${delivery.id}
      order by stream_seq
    `) as unknown as { type: string }[];
    expect(events.map((event) => event.type)).toEqual(['delivery.failed']);
  });

  test('a cancelled run finalizes the source delivery as cancelled', async () => {
    const harness = await makeHarness('cancelled');
    await sendInvoke(
      harness,
      harness.groupId,
      harness.fixture.human2,
      harness.coordinatorUserId,
      'force a cancelled run',
    );

    expect((await harness.controller.tickInvokes()).submitted).toBe(1);
    await waitForTerminalRuns(harness.db, 1);

    const runs = await runsOf(harness.db);
    expect(runs[0]?.status).toBe('cancelled');
    const delivery = await deliveryOf(harness.db, runs[0]?.source_delivery_id ?? '');
    expect(delivery.status).toBe('cancelled');
    const events = (await harness.db`
      select type from events
      where stream_key = ${`room:${harness.groupId}`}
        and entity_id = ${delivery.id}
      order by stream_seq
    `) as unknown as { type: string }[];
    expect(events.map((event) => event.type)).toEqual(['delivery.cancelled']);
  });

  test('reconcile finalizes deliveries from terminal runs without a second event', async () => {
    const harness = await makeHarness();
    const sent = await harness.services.network.messages.sendMessage(
      actor(harness.fixture.human2),
      harness.groupId,
      {
        clientMessageId: 'reconcile-delivery',
        body: 'terminal run, pending delivery',
        bodyFormat: 'text',
        targets: [{ userId: harness.coordinatorUserId, invoke: true }],
      },
    );
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');

    const created = await harness.services.coordinator.runs.createRun({
      bindingId: harness.bindingId,
      requestKey: `invoke:${delivery.id}`,
      sourceKind: 'group_invoke',
      sourceRoomId: harness.groupId,
      sourceMessageId: sent.message.id,
      sourceDeliveryId: delivery.id,
    });
    await harness.services.coordinator.runs.transition(created.run.id, {
      status: 'succeeded',
    });
    expect((await deliveryOf(harness.db, delivery.id)).status).toBe('pending');

    expect(await harness.controller.reconcileInvokedDeliveries()).toBe(1);
    expect((await deliveryOf(harness.db, delivery.id)).status).toBe('completed');
    expect(await harness.controller.reconcileInvokedDeliveries()).toBe(0);
    const events = (await harness.db`
      select type from events
      where stream_key = ${`room:${harness.groupId}`}
        and entity_id = ${delivery.id}
      order by stream_seq
    `) as unknown as { type: string }[];
    expect(events.map((event) => event.type)).toEqual(['delivery.completed']);
  });

  test('meeting invoke runs when the meeting belongs to the bound project group', async () => {
    const harness = await makeHarness();
    const meetings = new MeetingService(harness.db, harness.services.network);
    const meeting = (await meetings.create(actor(harness.fixture.human1), {
      parentRoomId: harness.groupId,
      requestId: crypto.randomUUID(),
    })).meeting;

    const messageId = await sendInvoke(
      harness,
      meeting.roomId,
      harness.fixture.human1,
      harness.coordinatorUserId,
      '@Coordinator 会议里请回复',
    );

    expect((await harness.controller.tickInvokes()).submitted).toBe(1);
    await waitForTerminalRuns(harness.db, 1);
    const runs = await runsOf(harness.db);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.source_kind).toBe('group_invoke');
    expect(runs[0]?.source_room_id).toBe(meeting.roomId);
    expect(runs[0]?.source_message_id).toBe(messageId);
    expect(runs[0]?.status).toBe('succeeded');
    expect((await deliveryOf(harness.db, runs[0]?.source_delivery_id ?? '')).status).toBe('completed');
  });
});
