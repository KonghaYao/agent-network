import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createBoardService, type BoardService } from '@webots/board';
import type { ActorPrincipal } from '@webots/contracts';
import { createDb, runMigrations, type Db } from '@webots/db';
import type { FileService } from '@webots/files';
import { createLogger } from '@webots/kernel';
import {
  createNetworkService,
  createTaskAssignmentPort,
  type NetworkPrincipal,
  type NetworkService,
} from '@webots/network';
import { createProjectService, type ProjectService } from '@webots/project';
import type { AgentPrincipal } from './agent-identity.ts';
import { createMcpService, type McpService } from './service.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_task_tools_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

const ORG_ID = 'task-tools-test-org';
const SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
] as const;

let db: Db;
let network: NetworkService;
let projectService: ProjectService;
let board: BoardService;
let service: McpService;
let projectId: string;
let roomId: string;
let agentA: string;
let agentB: string;
let agentC: string;

// Task tools only call Files for a non-null result ref; this test never sets one.
const FILES_STUB = {} as FileService;

function actor(userId: string, scopes: readonly string[] = SCOPES): ActorPrincipal {
  return { userId, organizationId: ORG_ID, kind: 'agent', scopes };
}

function networkPrincipal(userId: string): NetworkPrincipal {
  return { userId, organizationId: ORG_ID, kind: 'agent', scopes: [...SCOPES] };
}

function agentPrincipal(
  userId: string,
  scopes: readonly string[] = SCOPES,
): AgentPrincipal {
  return {
    userId,
    kind: 'agent',
    name: `Agent ${userId.slice(0, 4)}`,
    organization: { id: ORG_ID, name: 'Task Tools Test' },
    roles: ['Agent'],
    scopes: [...scopes],
    agentProfile: null,
    agentSession: null,
    device: null,
  };
}

function authInfo(principal: AgentPrincipal) {
  return {
    token: 'test-token-not-used',
    clientId: principal.userId,
    scopes: [...principal.scopes],
    expiresAt: 1_900_000_000,
    extra: { agentPrincipal: principal },
  };
}

async function withClient<T>(
  userId: string,
  work: (client: Client) => Promise<T>,
  scopes: readonly string[] = SCOPES,
): Promise<T> {
  const principal = agentPrincipal(userId, scopes);
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => service.handle(request, authInfo(principal)),
  });
  const client = new Client(
    { name: 'task-tools-test', version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  try {
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${server.port}/mcp`),
        { requestInit: { headers: { authorization: 'Bearer test-token' } } },
      ),
    );
    return await work(client);
  } finally {
    await client.close();
    server.stop(true);
  }
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  const item = result.content.find((content) => content.type === 'text');
  if (item?.type !== 'text') throw new Error('tool result has no text');
  return item.text;
}

async function call(
  userId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return withClient(userId, async (client) => {
    const result = await client.callTool({ name, arguments: args });
    const text = textOf(result);
    if (result.isError) {
      const body = JSON.parse(text) as { error: { code: string; message: string } };
      throw new Error(`${body.error.code}: ${body.error.message}`);
    }
    return JSON.parse(text) as Record<string, unknown>;
  });
}

async function callError(
  userId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  try {
    await call(userId, name, args);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.split(':')[0] ?? message;
  }
  throw new Error(`expected ${name} to fail`);
}

describeDb('Task MCP tools (real PostgreSQL, real MCP server)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const bootstrap = createDb(TEST_URL, { max: 1, searchPath: 'public' });
    try {
      const rows = (await bootstrap`select current_database() as name`) as unknown as {
        name: string;
      }[];
      if (rows[0]?.name !== 'webots_task_tools_test') {
        throw new Error('refusing to reset a database other than webots_task_tools_test');
      }
      await bootstrap.unsafe('drop schema if exists webots cascade');
      await bootstrap.unsafe('create schema webots');
    } finally {
      await bootstrap.end({ timeout: 2 });
    }
    db = createDb(TEST_URL, { max: 10 });
    await runMigrations(db);

    agentA = crypto.randomUUID();
    agentB = crypto.randomUUID();
    agentC = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`
        insert into organizations (id, name, status, synced_at)
        values (${ORG_ID}, 'Task Tools Test', 'active', now())
      `;
      await tx`
        insert into users (id, kind, display_name, status, default_organization_id)
        values
          (${agentA}, 'agent', 'Agent A', 'active', ${ORG_ID}),
          (${agentB}, 'agent', 'Agent B', 'active', ${ORG_ID}),
          (${agentC}, 'agent', 'Agent C', 'active', ${ORG_ID})
      `;
      await tx`
        insert into organization_members (organization_id, user_id, roles, status, synced_at)
        values
          (${ORG_ID}, ${agentA}, array['Agent'], 'active', now()),
          (${ORG_ID}, ${agentB}, array['Agent'], 'active', now()),
          (${ORG_ID}, ${agentC}, array['Agent'], 'active', now())
      `;
    });

    network = createNetworkService(db);
    projectService = createProjectService(db, network);
    board = createBoardService(db, { assignments: createTaskAssignmentPort() });
    service = createMcpService({
      name: 'task-tools-test-mcp',
      version: '0.1.0',
      logger: createLogger({ service: 'task-tools-test', sink: () => undefined }),
      network,
      board,
      files: FILES_STUB,
    });

    const project = await projectService.createProject(actor(agentA), {
      name: 'Task tools',
      requestId: 'task-tools-project-1',
      memberUserIds: [agentB],
      createGroup: { title: 'Task tools room', memberUserIds: [agentB] },
    });
    projectId = project.project.project.id;
    const room = project.project.rooms[0]?.roomId;
    if (room === undefined) throw new Error('project room missing');
    roomId = room;
  });

  afterAll(async () => {
    await service?.close();
    await db?.end({ timeout: 4 });
  });

  test('write token sees 17 tools and read-only token sees 11', async () => {
    const full = await withClient(agentA, async (client) =>
      (await client.listTools()).tools.map((tool) => tool.name),
    );
    expect(full).toEqual([
      'network_me',
      'network_rooms',
      'network_search',
      'network_read',
      'network_send',
      'network_inbox',
      'task_list',
      'task_read',
      'task_create',
      'task_update',
      'todo_update',
      'file_list',
      'file_search',
      'file_read',
      'file_write',
      'file_move',
      'file_history',
    ]);
    const readonly = await withClient(
      agentA,
      async (client) => (await client.listTools()).tools.map((tool) => tool.name),
      ['network:read', 'task:read', 'file:read'],
    );
    expect(readonly).toEqual([
      'network_me',
      'network_rooms',
      'network_search',
      'network_read',
      'network_inbox',
      'task_list',
      'task_read',
      'file_list',
      'file_search',
      'file_read',
      'file_history',
    ]);
  });

  test('task_create with an assignee dispatches once and My Tasks share the id', async () => {
    const source = await network.messages.sendMessage(
      networkPrincipal(agentA),
      roomId,
      {
        clientMessageId: crypto.randomUUID(),
        body: 'please look at this',
        targets: [{ userId: agentB, mention: true }],
      },
    );
    const created = await call(agentA, 'task_create', {
      project_id: projectId,
      request_id: 'task-tools-create-1',
      title: 'Assigned from MCP',
      description: 'created through task_create',
      assignee_user_id: agentB,
      source_room_id: roomId,
      source_message_id: source.message.id,
      todos: [{ title: 'First step' }],
    });
    const task = created.task as Record<string, unknown>;
    const taskId = task.id as string;
    expect(created.replayed).toBe(false);
    expect(task.assignment_revision).toBe('1');
    const deliveries = (await db`
      select origin_kind, origin_revision, recipient_user_id, status, dedupe_key
      from deliveries where origin_id = ${taskId}
    `) as unknown as {
      origin_kind: string;
      origin_revision: string;
      recipient_user_id: string;
      status: string;
      dedupe_key: string;
    }[];
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      origin_kind: 'task_assignment',
      origin_revision: '1',
      recipient_user_id: agentB,
      status: 'pending',
      dedupe_key: `task:${taskId}:1:${agentB}`,
    });

    const replay = await call(agentA, 'task_create', {
      project_id: projectId,
      request_id: 'task-tools-create-1',
      title: 'Assigned from MCP',
      description: 'created through task_create',
      assignee_user_id: agentB,
      source_room_id: roomId,
      source_message_id: source.message.id,
      todos: [{ title: 'First step' }],
    });
    expect(replay.replayed).toBe(true);
    expect((replay.task as Record<string, unknown>).id).toBe(taskId);
    const afterReplay = (await db`
      select count(*)::int as count from deliveries where origin_id = ${taskId}
    `) as unknown as { count: number }[];
    expect(afterReplay[0]?.count).toBe(1);

    const listed = await call(agentA, 'task_list', { project_id: projectId });
    expect(
      (listed.tasks as Record<string, unknown>[]).some((row) => row.id === taskId),
    ).toBe(true);
    const mine = await call(agentA, 'task_list', { filter: 'created' });
    expect((mine.tasks as Record<string, unknown>[]).some((row) => row.id === taskId)).toBe(
      true,
    );
    const read = await call(agentA, 'task_read', { task_id: taskId });
    const detail = read.task as Record<string, unknown>;
    expect(detail.id).toBe(taskId);
    expect(detail.source_room_id).toBe(roomId);
    expect(detail.source_message_id).toBe(source.message.id);
    expect((detail.todos as unknown[]).length).toBe(1);
    expect(detail.result_file_ref_id).toBeNull();
    expect(detail.result_file_ref).toBeNull();

    // A mention-only source without an assignee never dispatches.
    const unassigned = await call(agentA, 'task_create', {
      project_id: projectId,
      request_id: 'task-tools-create-2',
      title: 'Mention only',
      source_room_id: roomId,
      source_message_id: source.message.id,
    });
    const unassignedDeliveries = (await db`
      select id from deliveries where origin_id = ${(unassigned.task as Record<string, unknown>).id as string}
    `) as unknown as { id: string }[];
    expect(unassignedDeliveries).toHaveLength(0);

    const pageOne = await call(agentA, 'task_list', { project_id: projectId, limit: 1 });
    expect((pageOne.tasks as unknown[]).length).toBe(1);
    expect(pageOne.next_cursor).toBe('1');
    const pageTwo = await call(agentA, 'task_list', {
      project_id: projectId,
      limit: 1,
      cursor: pageOne.next_cursor as string,
    });
    expect((pageTwo.tasks as Record<string, unknown>[])[0]?.id).not.toBe(
      (pageOne.tasks as Record<string, unknown>[])[0]?.id,
    );
  });

  test('a source message that already invoked the assignee skips task_assignment', async () => {
    const source = await network.messages.sendMessage(
      networkPrincipal(agentA),
      roomId,
      {
        clientMessageId: crypto.randomUUID(),
        body: 'do this now',
        targets: [{ userId: agentB, invoke: true }],
      },
    );
    const created = await call(agentA, 'task_create', {
      project_id: projectId,
      request_id: 'task-tools-create-3',
      title: 'Invoked once',
      assignee_user_id: agentB,
      source_room_id: roomId,
      source_message_id: source.message.id,
    });
    const taskId = (created.task as Record<string, unknown>).id as string;
    const taskDeliveries = (await db`
      select id from deliveries
      where origin_id = ${taskId} and origin_kind = 'task_assignment'
    `) as unknown as { id: string }[];
    expect(taskDeliveries).toHaveLength(0);
    const messageDeliveries = (await db`
      select origin_kind from deliveries where source_message_id = ${source.message.id}
    `) as unknown as { origin_kind: string }[];
    expect(messageDeliveries).toEqual([{ origin_kind: 'message' }]);
  });

  test('reassign, stale worker, close, reopen and todo lifecycle through tools', async () => {
    const created = await call(agentA, 'task_create', {
      project_id: projectId,
      request_id: 'task-tools-create-4',
      title: 'Lifecycle',
      assignee_user_id: agentB,
    });
    const taskId = (created.task as Record<string, unknown>).id as string;

    const reassigned = await call(agentA, 'task_update', {
      task_id: taskId,
      revision: 1,
      expected_assignment_revision: 1,
      assignee_user_id: agentA,
    });
    expect((reassigned.task as Record<string, unknown>).assignment_revision).toBe('2');
    expect(
      await callError(agentB, 'task_update', {
        task_id: taskId,
        revision: 2,
        expected_assignment_revision: 1,
        status: 'running',
      }),
    ).toBe('STALE_REVISION');

    const closed = await call(agentA, 'task_update', {
      task_id: taskId,
      revision: 2,
      expected_assignment_revision: 2,
      status: 'closed',
      closed_reason: 'cancelled by requester',
    });
    expect((closed.task as Record<string, unknown>).assignment_revision).toBe('3');
    const oldOpen = (await db`
      select id from deliveries
      where origin_id = ${taskId} and status in ('pending', 'claimed')
    `) as unknown as { id: string }[];
    expect(oldOpen).toHaveLength(0);

    const reopened = await call(agentA, 'task_update', {
      task_id: taskId,
      revision: 3,
      status: 'pending',
    });
    expect((reopened.task as Record<string, unknown>).assignment_revision).toBe('4');
    const reopenedDelivery = (await db`
      select origin_revision, recipient_user_id, status
      from deliveries where origin_id = ${taskId} and origin_revision = 4
    `) as unknown as {
      origin_revision: string;
      recipient_user_id: string;
      status: string;
    }[];
    expect(reopenedDelivery).toEqual([
      { origin_revision: '4', recipient_user_id: agentA, status: 'pending' },
    ]);

    const todo = await call(agentA, 'todo_update', {
      operation: 'create',
      task_id: taskId,
      title: 'Todo through MCP',
    });
    const todoRow = todo.todo as Record<string, unknown>;
    const todoId = todoRow.id as string;
    expect(todoRow.revision).toBe('1');
    const todoDone = await call(agentA, 'todo_update', {
      operation: 'update',
      task_id: taskId,
      todo_id: todoId,
      revision: 1,
      status: 'done',
    });
    expect((todoDone.todo as Record<string, unknown>).status).toBe('done');
    const deleted = await call(agentA, 'todo_update', {
      operation: 'delete',
      task_id: taskId,
      todo_id: todoId,
      revision: 2,
    });
    expect(deleted.deleted).toBe(true);
    expect(
      await callError(agentA, 'todo_update', {
        operation: 'delete',
        task_id: taskId,
        todo_id: todoId,
        revision: 2,
      }),
    ).toBe('NOT_FOUND');
  });

  test('non-members cannot read a task and project lists stay inside the project', async () => {
    const created = await call(agentA, 'task_create', {
      project_id: projectId,
      request_id: 'task-tools-create-5',
      title: 'Private task',
    });
    const taskId = (created.task as Record<string, unknown>).id as string;
    expect(await callError(agentC, 'task_read', { task_id: taskId })).toBe('NOT_FOUND');

    const other = await projectService.createProject(actor(agentA), {
      name: 'Other task tools',
      requestId: 'task-tools-project-2',
    });
    const otherTask = await call(agentA, 'task_create', {
      project_id: other.project.project.id,
      request_id: 'task-tools-create-6',
      title: 'Other project task',
    });
    const otherTaskId = (otherTask.task as Record<string, unknown>).id as string;
    const listed = await call(agentA, 'task_list', { project_id: projectId });
    expect(
      (listed.tasks as Record<string, unknown>[]).some((row) => row.id === otherTaskId),
    ).toBe(false);
    expect(await callError(agentB, 'task_read', { task_id: otherTaskId })).toBe('NOT_FOUND');
  });
});
