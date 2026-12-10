import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createBoardService } from '@webots/board';
import { AppError } from '@webots/contracts';
import { runMigrations } from '@webots/db';
import { createTaskAssignmentPort } from '@webots/network';
import {
  buildTestApp,
  createServices,
  expectAppError,
  fetchAgentToken,
  HAS_LOGTO_TOKEN,
  openTestDatabase,
  ORG_ID,
  principal as actor,
  seedFixture,
  sessionHeaders,
  type Services,
} from './project-board.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_project_board_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let services: Services;
let app: ReturnType<typeof buildTestApp>;

describeDb('project and board (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const db = await openTestDatabase(TEST_URL, 'webots_project_board_test');
    const first = await runMigrations(db);
    expect(first.applied).toEqual([
      '0001_identity_project.sql',
      '0002_files.sql',
      '0003_network_core.sql',
      '0004_device_connections.sql',
      '0005_project_board.sql',
      '0006_file_refs_foreign_keys.sql',
      '0007_coordinator.sql',
      '0008_agent_management.sql',
      '0009_social_governance.sql',
      '0010_room_workspace.sql',
      '0011_task_personal_hides.sql',
      '0012_contact_annotations.sql',
      '0013_coordinator_proactive.sql',
      '0014_message_thread_quote.sql',
      '0015_message_search.sql',
      '0016_room_policies.sql',
      '0017_attachment_cleanup.sql',
      '0018_meetings.sql',
    ]);
    const second = await runMigrations(db);
    expect(second.applied).toEqual([]);
    services = createServices(db);
    app = buildTestApp(services);
  });

  afterAll(async () => {
    await services?.db.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await services.db.unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('0005 installs Board tables, constraints and no-op rerun', async () => {
    const tables = (await services.db`
      select table_name from information_schema.tables
      where table_schema = 'webots'
      order by table_name
    `) as unknown as { table_name: string }[];
    const names = tables.map((row) => row.table_name);
    for (const table of ['project_rooms', 'tasks', 'todos', 'task_dependencies', 'activity']) {
      expect(names).toContain(table);
    }

    const todoColumns = (await services.db`
      select column_name from information_schema.columns
      where table_schema = 'webots' and table_name = 'todos'
    `) as unknown as { column_name: string }[];
    expect(todoColumns.map((row) => row.column_name)).not.toContain('parent_todo_id');

    const constraints = (await services.db`
      select conname from pg_constraint c
      join pg_namespace n on n.oid = c.connamespace
      where n.nspname = 'webots'
    `) as unknown as { conname: string }[];
    const constraintNames = constraints.map((row) => row.conname);
    for (const name of [
      'project_rooms_room_key',
      'tasks_status_check',
      'tasks_revision_check',
      'tasks_assignment_revision_check',
      'tasks_blocked_reason_check',
      'tasks_closed_reason_check',
      'task_dependencies_not_self_check',
      'todos_revision_check',
    ]) {
      expect(constraintNames).toContain(name);
    }

    const indexes = (await services.db`
      select indexname from pg_indexes where schemaname = 'webots'
    `) as unknown as { indexname: string }[];
    for (const name of [
      'tasks_project_status_sort_idx',
      'tasks_assignee_status_idx',
      'todos_task_sort_idx',
      'activity_project_created_idx',
    ]) {
      expect(indexes.map((row) => row.indexname)).toContain(name);
    }

    const migrations = (await services.db`
      select version, checksum from schema_migrations order by version
    `) as unknown as { version: string; checksum: string }[];
    expect(migrations.map((row) => row.version)).toEqual([
      '0001_identity_project.sql',
      '0002_files.sql',
      '0003_network_core.sql',
      '0004_device_connections.sql',
      '0005_project_board.sql',
      '0006_file_refs_foreign_keys.sql',
      '0007_coordinator.sql',
      '0008_agent_management.sql',
      '0009_social_governance.sql',
      '0010_room_workspace.sql',
      '0011_task_personal_hides.sql',
      '0012_contact_annotations.sql',
      '0013_coordinator_proactive.sql',
      '0014_message_thread_quote.sql',
      '0015_message_search.sql',
      '0016_room_policies.sql',
      '0017_attachment_cleanup.sql',
      '0018_meetings.sql',
    ]);
    expect(migrations.every((row) => /^[0-9a-f]{64}$/.test(row.checksum))).toBe(true);
  });

  test('task source is permission-filtered and assignees must be project members', async () => {
    const fixture = await seedFixture(services.db);
    const created = await services.project.createProject(actor(fixture.human1), {
      name: 'Sources',
      memberUserIds: [fixture.human2, fixture.agentA],
      createGroup: { title: 'Hidden room', memberUserIds: [fixture.agentA] },
    });
    const projectId = created.project.project.id;
    const roomId = created.project.rooms[0]?.roomId;
    if (roomId === undefined) throw new Error('room missing');

    const sent = await services.network.messages.sendMessage(actor(fixture.human1), roomId, {
      clientMessageId: crypto.randomUUID(),
      body: 'source discussion',
    });
    const task = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'From discussion',
      assigneeUserId: fixture.agentA,
      sourceRoomId: roomId,
      sourceMessageId: sent.message.id,
    });
    expect(task.task.sourceRoomId).toBe(roomId);
    expect(task.task.sourceMessageId).toBe(sent.message.id);

    const hidden = await services.board.queries.getTask(actor(fixture.human2), task.task.id);
    expect(hidden.sourceHidden).toBe(true);
    expect(hidden.sourceRoomId).toBeNull();
    expect(hidden.sourceMessageId).toBeNull();

    await expectAppError(
      services.board.tasks.createTask(actor(fixture.human1), projectId, {
        title: 'Bad assignee',
        assigneeUserId: fixture.outsider,
      }),
      'TARGET_INVALID',
    );
    const other = await services.project.createProject(actor(fixture.human1), {
      name: 'Other',
    });
    const unlinkedRoom = await services.network.rooms.createGroup(actor(fixture.human1), {
      title: 'Unlinked',
      memberUserIds: [fixture.agentA],
    });
    await expectAppError(
      services.board.tasks.createTask(actor(fixture.human1), projectId, {
        title: 'Bad source',
        sourceRoomId: unlinkedRoom.id,
      }),
      'INVALID_ARGUMENT',
    );
    expect(other.project.project.id).not.toBe(projectId);
  });

  test('task assignment dispatch dedupes, reassigns, cancels and reopens', async () => {
    const fixture = await seedFixture(services.db);
    const created = await services.project.createProject(actor(fixture.human1), {
      name: 'Dispatch',
      memberUserIds: [fixture.human2, fixture.agentA],
      createGroup: { title: 'Dispatch room', memberUserIds: [fixture.agentA, fixture.human2] },
    });
    const projectId = created.project.project.id;
    const roomId = created.project.rooms[0]?.roomId;
    if (roomId === undefined) throw new Error('room missing');

    const mentioned = await services.network.messages.sendMessage(
      actor(fixture.human1),
      roomId,
      {
        clientMessageId: crypto.randomUUID(),
        body: 'mention only',
        targets: [{ userId: fixture.agentA, mention: true }],
      },
    );
    const task = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      requestId: 'dispatch-task-1',
      title: 'Dispatch me',
      assigneeUserId: fixture.agentA,
      sourceRoomId: roomId,
      sourceMessageId: mentioned.message.id,
    });
    const taskId = task.task.id;

    const first = (await services.db`
      select id, origin_kind, origin_revision, recipient_user_id, status, dedupe_key,
             room_id, source_message_id, recipient_project_generation
      from deliveries where origin_id = ${taskId}
    `) as unknown as {
      id: string;
      origin_kind: string;
      origin_revision: string;
      recipient_user_id: string;
      status: string;
      dedupe_key: string;
      room_id: string | null;
      source_message_id: string | null;
      recipient_project_generation: string | null;
    }[];
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      origin_kind: 'task_assignment',
      origin_revision: '1',
      recipient_user_id: fixture.agentA,
      status: 'pending',
      room_id: null,
      source_message_id: null,
    });
    expect(first[0]?.dedupe_key).toBe(`task:${taskId}:1:${fixture.agentA}`);
    expect(first[0]?.recipient_project_generation).not.toBeNull();
    const inbox = (await services.db`
      select payload from events
      where stream_key = ${`inbox:${fixture.agentA}`} and type = 'delivery.created'
      order by stream_seq desc limit 1
    `) as unknown as { payload: Record<string, unknown> }[];
    expect(inbox[0]?.payload).toEqual({
      taskId,
      projectId,
      assignmentRevision: '1',
      sourceRoomId: roomId,
      sourceMessageId: mentioned.message.id,
    });
    expect(JSON.stringify(inbox[0]?.payload)).not.toContain('Dispatch me');
    const pending = (await services.db`
      select pending_count from inbox_state where user_id = ${fixture.agentA}
    `) as unknown as { pending_count: number }[];
    expect(pending[0]?.pending_count).toBe(1);

    // Reassignment cancels the old generation and dispatches the new one.
    const reassigned = await services.board.tasks.updateTask(
      actor(fixture.human1),
      taskId,
      {
        revision: 1,
        expectedAssignmentRevision: 1,
        assigneeUserId: fixture.human2,
      },
    );
    expect(reassigned.assignmentRevision).toBe('2');
    const afterReassign = (await services.db`
      select id, origin_revision, recipient_user_id, status, last_error
      from deliveries where origin_id = ${taskId} order by origin_revision
    `) as unknown as {
      id: string;
      origin_revision: string;
      recipient_user_id: string;
      status: string;
      last_error: string | null;
    }[];
    expect(afterReassign).toHaveLength(2);
    expect(afterReassign[0]).toMatchObject({
      origin_revision: '1',
      recipient_user_id: fixture.agentA,
      status: 'cancelled',
      last_error: 'task_reassigned',
    });
    expect(afterReassign[1]).toMatchObject({
      origin_revision: '2',
      recipient_user_id: fixture.human2,
      status: 'pending',
    });
    const pendingAfterReassign = (await services.db`
      select user_id, pending_count from inbox_state
      where user_id in (${fixture.agentA}, ${fixture.human2})
      order by user_id
    `) as unknown as { user_id: string; pending_count: number }[];
    expect(pendingAfterReassign.find((row) => row.user_id === fixture.agentA)?.pending_count).toBe(0);
    expect(pendingAfterReassign.find((row) => row.user_id === fixture.human2)?.pending_count).toBe(1);

    // An old Worker cannot update using the previous dispatch generation.
    await expectAppError(
      services.board.tasks.updateTask(actor(fixture.agentA), taskId, {
        revision: 2,
        expectedAssignmentRevision: 1,
        status: 'running',
      }),
      'STALE_REVISION',
    );

    const closed = await services.board.tasks.updateTask(actor(fixture.human1), taskId, {
      revision: 2,
      expectedAssignmentRevision: 2,
      status: 'closed',
      closedReason: 'cancelled by requester',
    });
    expect(closed.assignmentRevision).toBe('3');
    expect(closed.status).toBe('closed');
    const openAfterClose = (await services.db`
      select status, last_error from deliveries
      where origin_id = ${taskId} and status in ('pending', 'claimed')
    `) as unknown as { status: string; last_error: string | null }[];
    expect(openAfterClose).toHaveLength(0);
    const closedRow = (await services.db`
      select status, last_error from deliveries
      where origin_id = ${taskId} and origin_revision = 2
    `) as unknown as { status: string; last_error: string | null }[];
    expect(closedRow[0]).toMatchObject({ status: 'cancelled', last_error: 'task_terminal' });

    const reopened = await services.board.tasks.updateTask(actor(fixture.human1), taskId, {
      revision: 3,
      status: 'pending',
    });
    expect(reopened.assignmentRevision).toBe('4');
    const reopenedRows = (await services.db`
      select status, recipient_user_id from deliveries
      where origin_id = ${taskId} and origin_revision = 4
    `) as unknown as { status: string; recipient_user_id: string }[];
    expect(reopenedRows).toEqual([
      { status: 'pending', recipient_user_id: fixture.human2 },
    ]);

    // A source message that already invoked the assignee wins; no second dispatch.
    const invoked = await services.network.messages.sendMessage(
      actor(fixture.human1),
      roomId,
      {
        clientMessageId: crypto.randomUUID(),
        body: 'invoke once',
        targets: [{ userId: fixture.agentA, invoke: true }],
      },
    );
    const invokedTask = await services.board.tasks.createTask(
      actor(fixture.human1),
      projectId,
      {
        title: 'No double dispatch',
        assigneeUserId: fixture.agentA,
        sourceRoomId: roomId,
        sourceMessageId: invoked.message.id,
      },
    );
    const duplicated = (await services.db`
      select id from deliveries
      where origin_id = ${invokedTask.task.id} and origin_kind = 'task_assignment'
    `) as unknown as { id: string }[];
    expect(duplicated).toHaveLength(0);
    const invokeDeliveries = (await services.db`
      select origin_kind from deliveries
      where source_message_id = ${invoked.message.id}
    `) as unknown as { origin_kind: string }[];
    expect(invokeDeliveries).toEqual([{ origin_kind: 'message' }]);

    // Project removal cancels task assignments even though room_id is NULL.
    await services.project.removeMember(actor(fixture.human1), projectId, fixture.human2);
    const removed = (await services.db`
      select status, last_error from deliveries
      where origin_id = ${taskId} and status = 'cancelled'
      order by origin_revision desc limit 1
    `) as unknown as { status: string; last_error: string | null }[];
    expect(removed[0]).toMatchObject({
      status: 'cancelled',
      last_error: 'project_member_removed',
    });
  });

  test('task_assignment claim rejects a stale project membership generation', async () => {
    const fixture = await seedFixture(services.db);
    const created = await services.project.createProject(actor(fixture.human1), {
      name: 'Claim guard',
      requestId: 'board-claim-guard',
      memberUserIds: [fixture.agentA],
    });
    const projectId = created.project.project.id;
    const task = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Claim guard task',
      assigneeUserId: fixture.agentA,
    });
    const deliveries = (await services.db`
      select id from deliveries
      where origin_id = ${task.task.id} and origin_kind = 'task_assignment'
    `) as unknown as { id: string }[];
    const deliveryId = deliveries[0]?.id;
    if (deliveryId === undefined) throw new Error('task assignment missing');

    await services.project.changeMemberRole(
      actor(fixture.human1),
      projectId,
      fixture.agentA,
      'viewer',
    );
    await expectAppError(
      services.network.deliveries.claim(
        {
          userId: fixture.agentA,
          organizationId: ORG_ID,
          kind: 'agent',
          scopes: ['network:read', 'network:write'],
        },
        deliveryId,
        {},
      ),
      'MEMBERSHIP_GENERATION_STALE',
    );
  });

  test('task result_file_ref_id must belong to the same project library', async () => {
    const fixture = await seedFixture(services.db);
    const projectA = await services.project.createProject(actor(fixture.human1), {
      name: 'Refs A',
      requestId: 'board-refs-a',
    });
    const projectB = await services.project.createProject(actor(fixture.human1), {
      name: 'Refs B',
      requestId: 'board-refs-b',
    });
    const allowedRef = await insertFileRef(
      projectA.project.project.id,
      '/Deliverables/a.md',
      fixture.human1,
    );
    const foreignRef = await insertFileRef(
      projectB.project.project.id,
      '/Deliverables/b.md',
      fixture.human1,
    );
    const board = createBoardService(services.db, {
      assignments: createTaskAssignmentPort(),
      fileRefs: {
        assertBelongsToProject: async (_tx, input) => {
          if (input.fileRefId !== allowedRef) {
            throw new AppError('TARGET_INVALID', 'File reference is outside the project');
          }
        },
      },
    });
    const task = await board.tasks.createTask(actor(fixture.human1), projectA.project.project.id, {
      title: 'Deliverable',
    });
    await expectAppError(
      board.tasks.updateTask(actor(fixture.human1), task.task.id, {
        revision: 1,
        resultFileRefId: foreignRef,
      }),
      'TARGET_INVALID',
    );
    const updated = await board.tasks.updateTask(actor(fixture.human1), task.task.id, {
      revision: 1,
      resultFileRefId: allowedRef,
    });
    expect(updated.resultFileRefId).toBe(allowedRef);
    const read = await board.queries.getTask(actor(fixture.human1), task.task.id);
    expect(read.resultFileRefId).toBe(allowedRef);
    const cleared = await board.tasks.updateTask(actor(fixture.human1), task.task.id, {
      revision: 2,
      resultFileRefId: null,
    });
    expect(cleared.resultFileRefId).toBeNull();
  });

  test('task five states, completion gates, close and reopen', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'States',
      memberUserIds: [fixture.human2],
    });
    const projectId = project.project.project.id;
    const task = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Stateful',
      assigneeUserId: fixture.human2,
      todos: [{ title: 'First' }],
    });
    const taskId = task.task.id;
    const todoId = task.task.todos[0]?.id;
    if (todoId === undefined) throw new Error('todo missing');

    const claimed = await services.board.tasks.updateTask(actor(fixture.human2), taskId, {
      revision: 1,
      status: 'running',
    });
    expect(claimed.status).toBe('running');
    const activity = await services.board.activity.listActivity(actor(fixture.human1), projectId, {
      taskId,
    });
    expect(activity.map((row) => row.action)).toContain('board.task.claimed');

    await expectAppError(
      services.board.tasks.updateTask(actor(fixture.human2), taskId, {
        revision: 2,
        status: 'blocked',
      }),
      'INVALID_ARGUMENT',
    );
    const blocked = await services.board.tasks.updateTask(actor(fixture.human2), taskId, {
      revision: 2,
      status: 'blocked',
      blockedReason: 'waiting on access',
    });
    expect(blocked.blockedReason).toBe('waiting on access');
    const running = await services.board.tasks.updateTask(actor(fixture.human2), taskId, {
      revision: 3,
      status: 'running',
    });
    expect(running.blockedReason).toBeNull();

    await expectAppError(
      services.board.tasks.updateTask(actor(fixture.human2), taskId, {
        revision: 4,
        status: 'done',
      }),
      'CONFLICT',
    );

    await services.board.todos.updateTodo(actor(fixture.human2), taskId, todoId, {
      revision: 1,
      status: 'done',
    });

    const blocker = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Blocker',
    });
    await services.board.tasks.addDependency(actor(fixture.human1), taskId, blocker.task.id);
    await expectAppError(
      services.board.tasks.updateTask(actor(fixture.human2), taskId, {
        revision: 4,
        status: 'done',
      }),
      'CONFLICT',
    );
    await services.board.tasks.updateTask(actor(fixture.human1), blocker.task.id, {
      revision: 1,
      status: 'done',
    });
    const done = await services.board.tasks.updateTask(actor(fixture.human2), taskId, {
      revision: 4,
      status: 'done',
    });
    expect(done.status).toBe('done');
    expect(done.closedAt).not.toBeNull();

    await expectAppError(
      services.board.tasks.updateTask(actor(fixture.human2), taskId, {
        revision: 5,
        status: 'closed',
      }),
      'INVALID_ARGUMENT',
    );
    const closed = await services.board.tasks.updateTask(actor(fixture.human2), taskId, {
      revision: 5,
      status: 'closed',
      closedReason: 'cancelled after review',
    });
    expect(closed.closedReason).toBe('cancelled after review');

    await expectAppError(
      services.board.tasks.updateTask(actor(fixture.human2), taskId, {
        revision: 6,
        status: 'blocked',
        blockedReason: 'again',
      }),
      'CONFLICT',
    );

    const reopened = await services.board.tasks.updateTask(actor(fixture.human2), taskId, {
      revision: 6,
      status: 'pending',
    });
    expect(reopened.status).toBe('pending');
    expect(reopened.closedAt).toBeNull();
    expect(reopened.closedReason).toBeNull();

    const reopenDone = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Reopen done',
    });
    await services.board.tasks.updateTask(actor(fixture.human1), reopenDone.task.id, {
      revision: 1,
      status: 'done',
    });
    const backToRunning = await services.board.tasks.updateTask(
      actor(fixture.human1),
      reopenDone.task.id,
      { revision: 2, status: 'running' },
    );
    expect(backToRunning.status).toBe('running');
    expect(backToRunning.closedAt).toBeNull();
    const reopenedActivity = await services.board.activity.listActivity(
      actor(fixture.human1),
      projectId,
      { taskId: reopenDone.task.id },
    );
    expect(reopenedActivity.map((row) => row.action)).toContain('board.task.reopened');
  });

  test('revision and assignment revision reject stale writers deterministically', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Revisions',
      memberUserIds: [fixture.human2, fixture.agentA],
    });
    const projectId = project.project.project.id;
    const task = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Versioned',
      assigneeUserId: fixture.human2,
    });
    const taskId = task.task.id;

    await expectAppError(
      services.board.tasks.updateTask(actor(fixture.human1), taskId, {
        revision: 99,
        title: 'stale',
      }),
      'STALE_REVISION',
    );
    const updated = await services.board.tasks.updateTask(actor(fixture.human1), taskId, {
      revision: 1,
      title: 'Versioned v2',
    });
    expect(updated.revision).toBe('2');
    expect(updated.assignmentRevision).toBe('1');

    const assigned = await services.board.tasks.updateTask(actor(fixture.human1), taskId, {
      revision: 2,
      assigneeUserId: fixture.agentA,
    });
    expect(assigned.revision).toBe('3');
    expect(assigned.assignmentRevision).toBe('2');

    await expectAppError(
      services.board.tasks.updateTask(actor(fixture.human1), taskId, {
        revision: 3,
        expectedAssignmentRevision: 1,
        title: 'Old worker',
      }),
      'STALE_REVISION',
    );

    const concurrent = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Concurrent',
    });
    const results = await Promise.allSettled([
      services.board.tasks.updateTask(actor(fixture.human1), concurrent.task.id, {
        revision: 1,
        title: 'First',
      }),
      services.board.tasks.updateTask(actor(fixture.human1), concurrent.task.id, {
        revision: 1,
        title: 'Second',
      }),
    ]);
    const fulfilled = results.filter((row) => row.status === 'fulfilled');
    const rejected = results.filter((row) => row.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const error = (rejected[0] as PromiseRejectedResult).reason;
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('STALE_REVISION');
  });

  test('todos stay one level, compute progress and cascade with the task', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Todos',
      memberUserIds: [fixture.human2],
    });
    const projectId = project.project.project.id;
    const task = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Todo task',
      assigneeUserId: fixture.human2,
      todos: [{ title: 'One' }, { title: 'Two', assigneeUserId: fixture.human2 }],
    });
    expect(task.task.progress).toEqual({ total: 2, done: 0, percent: 0 });
    const [firstTodo, secondTodo] = task.task.todos;
    if (!firstTodo || !secondTodo) throw new Error('todos missing');

    const empty = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Empty progress',
    });
    expect(empty.task.progress).toBeNull();

    const done = await services.board.todos.updateTodo(
      actor(fixture.human2),
      task.task.id,
      firstTodo.id,
      { revision: 1, status: 'done' },
    );
    expect(done.status).toBe('done');
    const withProgress = await services.board.queries.getTask(
      actor(fixture.human1),
      task.task.id,
    );
    expect(withProgress.progress).toEqual({ total: 2, done: 1, percent: 50 });
    expect(withProgress.status).toBe('pending');

    await expectAppError(
      services.board.todos.updateTodo(actor(fixture.human2), task.task.id, firstTodo.id, {
        revision: 1,
        title: 'stale',
      }),
      'STALE_REVISION',
    );
    await expectAppError(
      services.board.todos.createTodo(actor(fixture.human1), task.task.id, {
        title: 'Bad',
        assigneeUserId: fixture.outsider,
      }),
      'TARGET_INVALID',
    );
    await expectSqlError(
      services.db`
        insert into todos (task_id, title, assignee_user_id, created_by, sort_key)
        values (${task.task.id}, 'raw', ${fixture.outsider}, ${fixture.human1}, '00000000000000009000')
      `,
      '23514',
      'todo_assignee_project_member',
    );

    await services.board.todos.deleteTodo(actor(fixture.human1), task.task.id, secondTodo.id);
    const afterDelete = await services.board.queries.getTask(actor(fixture.human1), task.task.id);
    expect(afterDelete.progress).toEqual({ total: 1, done: 1, percent: 100 });

    const cascade = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Cascade',
      todos: [{ title: 'Gone' }],
    });
    await services.db`delete from tasks where id = ${cascade.task.id}`;
    const remaining = (await services.db`
      select count(*)::int as count from todos where task_id = ${cascade.task.id}
    `) as unknown as { count: number }[];
    expect(remaining[0]?.count).toBe(0);
  });

  test('dependencies reject self, cross-project, duplicates and cycles', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Dependencies',
      memberUserIds: [fixture.human2],
    });
    const projectId = project.project.project.id;
    const taskA = await services.board.tasks.createTask(actor(fixture.human1), projectId, { title: 'A' });
    const taskB = await services.board.tasks.createTask(actor(fixture.human1), projectId, { title: 'B' });
    const taskC = await services.board.tasks.createTask(actor(fixture.human1), projectId, { title: 'C' });

    await expectAppError(
      services.board.tasks.addDependency(actor(fixture.human1), taskA.task.id, taskA.task.id),
      'INVALID_ARGUMENT',
    );
    await services.board.tasks.addDependency(actor(fixture.human1), taskA.task.id, taskB.task.id);
    await expectAppError(
      services.board.tasks.addDependency(actor(fixture.human1), taskA.task.id, taskB.task.id),
      'CONFLICT',
    );
    await services.board.tasks.addDependency(actor(fixture.human1), taskB.task.id, taskC.task.id);
    await expectAppError(
      services.board.tasks.addDependency(actor(fixture.human1), taskC.task.id, taskA.task.id),
      'INVALID_ARGUMENT',
    );

    const other = await services.project.createProject(actor(fixture.human1), {
      name: 'Other dependencies',
    });
    const otherTask = await services.board.tasks.createTask(
      actor(fixture.human1),
      other.project.project.id,
      { title: 'Other' },
    );
    await expectAppError(
      services.board.tasks.addDependency(actor(fixture.human1), taskA.task.id, otherTask.task.id),
      'NOT_FOUND',
    );

    await expectSqlError(
      services.db`
        insert into task_dependencies (project_id, task_id, depends_on_task_id, created_by)
        values (${projectId}, ${taskA.task.id}, ${taskA.task.id}, ${fixture.human1})
      `,
      '23514',
      'task_dependencies_not_self_check',
    );

    await expectSqlError(
      services.db.begin(async (tx) => {
        await tx`
          insert into task_dependencies (project_id, task_id, depends_on_task_id, created_by)
          values (${projectId}, ${taskC.task.id}, ${taskA.task.id}, ${fixture.human1})
        `;
      }),
      '23514',
      'task_dependencies_no_cycle',
    );

    await services.board.tasks.removeDependency(actor(fixture.human1), taskA.task.id, taskB.task.id);
    await expectAppError(
      services.board.tasks.removeDependency(actor(fixture.human1), taskA.task.id, taskB.task.id),
      'NOT_FOUND',
    );
  });

  test('board filters, room access and My Tasks share the same task ids', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Board',
      memberUserIds: [fixture.human2, fixture.agentA],
      createGroup: { title: 'Board room', memberUserIds: [fixture.agentA] },
    });
    const projectId = project.project.project.id;
    const roomId = project.project.rooms[0]?.roomId;
    if (roomId === undefined) throw new Error('room missing');

    const running = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Running',
      assigneeUserId: fixture.human2,
      sourceRoomId: roomId,
    });
    const done = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Done',
      assigneeUserId: fixture.human2,
    });
    await services.board.tasks.updateTask(actor(fixture.human1), done.task.id, {
      revision: 1,
      status: 'done',
    });
    const agentTask = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Agent',
      assigneeUserId: fixture.agentA,
    });
    const createdByHuman2 = await services.board.tasks.createTask(
      actor(fixture.human2),
      projectId,
      { title: 'Created by human two', assigneeUserId: fixture.agentA },
    );
    await services.board.tasks.updateTask(actor(fixture.human1), running.task.id, {
      revision: 1,
      status: 'running',
    });

    const other = await services.project.createProject(actor(fixture.human1), {
      name: 'Other board',
      memberUserIds: [fixture.human2],
    });
    const otherTask = await services.board.tasks.createTask(
      actor(fixture.human1),
      other.project.project.id,
      { title: 'Elsewhere', assigneeUserId: fixture.human2 },
    );

    const byStatus = await services.board.queries.listTasks(actor(fixture.human1), projectId, {
      status: 'running',
    });
    expect(byStatus.map((row) => row.id)).toEqual([running.task.id]);
    const byAssignee = await services.board.queries.listTasks(actor(fixture.human1), projectId, {
      assigneeUserId: fixture.human2,
    });
    expect(byAssignee.map((row) => row.id).sort()).toEqual(
      [running.task.id, done.task.id].sort(),
    );
    const byRoom = await services.board.queries.listTasks(actor(fixture.human1), projectId, {
      roomId,
    });
    expect(byRoom.map((row) => row.id)).toEqual([running.task.id]);
    await expectAppError(
      services.board.queries.listTasks(actor(fixture.human2), projectId, { roomId }),
      'FORBIDDEN',
    );

    const mine = await services.board.queries.myTasks(actor(fixture.human2));
    const mineIds = mine.map((row) => row.id);
    expect(mineIds).toContain(running.task.id);
    expect(mineIds).toContain(done.task.id);
    expect(mineIds).toContain(otherTask.task.id);
    expect(mine.find((row) => row.id === otherTask.task.id)?.projectId).toBe(
      other.project.project.id,
    );
    const myDone = await services.board.queries.myTasks(actor(fixture.human2), {
      status: 'done',
    });
    expect(myDone.map((row) => row.id)).toEqual([done.task.id]);
    const agentMine = await services.board.queries.myTasks(actor(fixture.agentA, 'agent'));
    expect(agentMine.map((row) => row.id).sort()).toEqual(
      [agentTask.task.id, createdByHuman2.task.id].sort(),
    );
    const createdMine = await services.board.queries.myTasks(actor(fixture.human2), {
      filter: 'created',
    });
    expect(createdMine.map((row) => row.id)).toEqual([createdByHuman2.task.id]);
  });

  test('listTasks returns todos per task with assignees, permissions and the 200 cap', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Board with todos',
      memberUserIds: [fixture.human2],
    });
    const projectId = project.project.project.id;

    const withTodos = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'With todos',
      assigneeUserId: fixture.human2,
      todos: [
        { title: 'First step', assigneeUserId: fixture.human2 },
        { title: 'Second step' },
      ],
    });
    const withoutTodos = await services.board.tasks.createTask(
      actor(fixture.human1),
      projectId,
      { title: 'Without todos' },
    );

    const listed = await services.board.queries.listTasks(actor(fixture.human2), projectId, {
      limit: 200,
    });
    const todoRow = listed.find((row) => row.id === withTodos.task.id);
    expect(todoRow?.todos.map((todo) => todo.title)).toEqual(['First step', 'Second step']);
    expect(todoRow?.todos[0]?.assigneeUserId).toBe(fixture.human2);
    expect(todoRow?.todos[0]?.assigneeDisplayName).toBe('Human Two');
    expect(todoRow?.todos[0]?.status).toBe('pending');
    expect(todoRow?.todos[1]?.assigneeUserId).toBeNull();
    expect(todoRow?.todoCount).toBe(2);
    expect(todoRow?.doneTodoCount).toBe(0);
    expect(listed.find((row) => row.id === withoutTodos.task.id)?.todos).toEqual([]);

    // Detail keeps the same projection and can still be read on its own.
    const detail = await services.board.queries.getTask(actor(fixture.human2), withTodos.task.id);
    expect(detail.todos.map((todo) => todo.id)).toEqual(
      todoRow?.todos.map((todo) => todo.id) ?? [],
    );
    expect(detail.projectRole).toBe('member');

    // A non-member cannot list, and an empty project returns an empty array.
    await expectAppError(
      services.board.queries.listTasks(actor(fixture.outsider), projectId),
      'NOT_FOUND',
    );
    const emptyProject = await services.project.createProject(actor(fixture.human1), {
      name: 'Empty board',
      memberUserIds: [fixture.human2],
    });
    expect(
      await services.board.queries.listTasks(
        actor(fixture.human2),
        emptyProject.project.project.id,
      ),
    ).toEqual([]);

    // The public list limit is still capped at 200.
    await expectAppError(
      services.board.queries.listTasks(actor(fixture.human2), projectId, { limit: 201 }),
      'INVALID_ARGUMENT',
    );
  });

  test('listTasks caps at 200 rows while still returning todos for every row', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Board cap',
      memberUserIds: [fixture.human2],
    });
    const projectId = project.project.project.id;

    await services.db`
      insert into tasks (project_id, title, created_by, sort_key)
      select ${projectId}, 'Task ' || lpad(i::text, 3, '0'), ${fixture.human1},
        lpad(i::text, 20, '0')
      from generate_series(1, 201) as i
    `;
    await services.db`
      insert into todos (task_id, title, assignee_user_id, created_by, sort_key)
      select id, 'Todo ' || title, ${fixture.human2}, ${fixture.human1}, lpad('1', 20, '0')
      from tasks
      where project_id = ${projectId}
    `;

    const listed = await services.board.queries.listTasks(actor(fixture.human2), projectId, {
      limit: 200,
    });
    expect(listed).toHaveLength(200);
    expect(listed.every((row) => row.todos.length === 1)).toBe(true);
    expect(listed[0]?.todos[0]?.assigneeDisplayName).toBe('Human Two');
  });

  test('personal task hide is per user and leaves the shared task untouched', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Personal hide',
      memberUserIds: [fixture.human2],
      createGroup: { title: 'Hide room', memberUserIds: [fixture.human2] },
    });
    const projectId = project.project.project.id;
    const roomId = project.project.rooms[0]?.roomId;
    if (roomId === undefined) throw new Error('room missing');
    const created = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Shared task',
      assigneeUserId: fixture.human2,
      sourceRoomId: roomId,
    });
    const taskId = created.task.id;

    const deliveries = (await services.db`
      select id, status from deliveries
      where origin_id = ${taskId} and origin_kind = 'task_assignment'
    `) as unknown as { id: string; status: string }[];
    expect(deliveries).toHaveLength(1);
    const delivery = deliveries[0];
    if (delivery === undefined) throw new Error('assignment delivery missing');
    const claimed = await services.network.deliveries.claim(actor(fixture.human2), delivery.id, {});
    const finished = await services.network.deliveries.finish(
      actor(fixture.human2),
      delivery.id,
      { attempt: claimed.attempt, claimId: claimed.claimId ?? '', report: 'delivered only' },
    );
    expect(finished.status).toBe('completed');
    const afterDelivery = await services.board.queries.getTask(actor(fixture.human1), taskId);
    expect(afterDelivery.status).toBe('pending');
    expect(afterDelivery.closedAt).toBeNull();

    const activityBefore = await services.board.activity.listActivity(
      actor(fixture.human1),
      projectId,
      { taskId },
    );
    const hidden = await services.board.tasks.hideTask(actor(fixture.human2), taskId);
    expect(hidden.personalHidden).toBe(true);
    expect(hidden.revision).toBe(created.task.revision);
    expect(hidden.status).toBe('pending');

    // The hiding user loses the row in every view; nobody else does.
    const hiddenBoard = await services.board.queries.listTasks(
      actor(fixture.human2),
      projectId,
    );
    expect(hiddenBoard.map((row) => row.id)).not.toContain(taskId);
    const hiddenRoomBoard = await services.board.queries.listTasks(
      actor(fixture.human2),
      projectId,
      { roomId },
    );
    expect(hiddenRoomBoard.map((row) => row.id)).not.toContain(taskId);
    const hiddenMine = await services.board.queries.myTasks(actor(fixture.human2));
    expect(hiddenMine.map((row) => row.id)).not.toContain(taskId);

    const otherBoard = await services.board.queries.listTasks(
      actor(fixture.human1),
      projectId,
    );
    expect(otherBoard.map((row) => row.id)).toContain(taskId);
    const otherMine = await services.board.queries.myTasks(actor(fixture.human1), {
      filter: 'created',
    });
    expect(otherMine.map((row) => row.id)).toContain(taskId);
    const otherDetail = await services.board.queries.getTask(actor(fixture.human1), taskId);
    expect(otherDetail.personalHidden).toBe(false);
    expect(otherDetail.revision).toBe(created.task.revision);

    const activityAfter = await services.board.activity.listActivity(
      actor(fixture.human1),
      projectId,
      { taskId },
    );
    expect(activityAfter.map((row) => row.id)).toEqual(activityBefore.map((row) => row.id));
    const deliveryAfter = (await services.db`
      select status from deliveries where id = ${delivery.id}
    `) as unknown as { status: string }[];
    expect(deliveryAfter[0]?.status).toBe('completed');

    // Hide is idempotent and stores exactly one personal row.
    await services.board.tasks.hideTask(actor(fixture.human2), taskId);
    const rows = (await services.db`
      select count(*)::int as total from task_personal_hides
      where task_id = ${taskId} and user_id = ${fixture.human2}
    `) as unknown as { total: number }[];
    expect(rows[0]?.total).toBe(1);

    const unhidden = await services.board.tasks.unhideTask(actor(fixture.human2), taskId);
    expect(unhidden.personalHidden).toBe(false);
    const visibleAgain = await services.board.queries.myTasks(actor(fixture.human2));
    expect(visibleAgain.map((row) => row.id)).toContain(taskId);

    // An outsider cannot hide a task they cannot read.
    await expectAppError(
      services.board.tasks.hideTask(actor(fixture.outsider), taskId),
      'NOT_FOUND',
    );
  });

  test('activity filters source references by room membership', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Activity',
      memberUserIds: [fixture.human2, fixture.agentA],
      createGroup: { title: 'Private room', memberUserIds: [fixture.agentA] },
    });
    const projectId = project.project.project.id;
    const roomId = project.project.rooms[0]?.roomId;
    if (roomId === undefined) throw new Error('room missing');
    const sent = await services.network.messages.sendMessage(actor(fixture.human1), roomId, {
      clientMessageId: crypto.randomUUID(),
      body: 'activity source',
    });
    await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Activity task',
      assigneeUserId: fixture.agentA,
      sourceRoomId: roomId,
      sourceMessageId: sent.message.id,
    });

    const visible = await services.board.activity.listActivity(actor(fixture.human1), projectId);
    const created = visible.find((row) => row.action === 'board.task.created');
    expect(created?.ref.sourceRoomId).toBe(roomId);
    expect(created?.ref.sourceMessageId).toBe(sent.message.id);

    const hidden = await services.board.activity.listActivity(actor(fixture.human2), projectId);
    const hiddenCreated = hidden.find((row) => row.action === 'board.task.created');
    expect(hiddenCreated?.ref.sourceHidden).toBe(true);
    expect(hiddenCreated?.ref.sourceRoomId).toBeUndefined();
    expect(hiddenCreated?.ref.sourceMessageId).toBeUndefined();
    const linked = hidden.find((row) => row.action === 'project.room.linked');
    expect(linked?.ref.roomId).toBeUndefined();
  });

  test('task create is idempotent and rejects reused keys with different payloads', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Task idempotency',
      memberUserIds: [fixture.human2],
    });
    const projectId = project.project.project.id;
    const first = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      requestId: 'task-create-1',
      title: 'Idempotent',
    });
    const replay = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      requestId: 'task-create-1',
      title: 'Idempotent',
    });
    expect(replay.replayed).toBe(true);
    expect(replay.task.id).toBe(first.task.id);
    await expectAppError(
      services.board.tasks.createTask(actor(fixture.human1), projectId, {
        requestId: 'task-create-1',
        title: 'Different',
      }),
      'CONFLICT',
    );

    const [a, b] = await Promise.all([
      services.board.tasks.createTask(actor(fixture.human1), projectId, {
        requestId: 'task-create-concurrent',
        title: 'Concurrent create',
      }),
      services.board.tasks.createTask(actor(fixture.human1), projectId, {
        requestId: 'task-create-concurrent',
        title: 'Concurrent create',
      }),
    ]);
    expect(a.task.id).toBe(b.task.id);
  });

  test('HTTP project and task routes return 201, 409 and 403 with session auth', async () => {
    const fixture = await seedFixture(services.db);
    const noCsrf = await app.request('/api/projects', {
      method: 'POST',
      headers: { ...sessionHeaders(fixture), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'HTTP project' }),
    });
    expect(noCsrf.status).toBe(403);

    const created = await app.request('/api/projects', {
      method: 'POST',
      headers: { ...sessionHeaders(fixture, true), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'http-project-1', name: 'HTTP project' }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      project: { project: { id: string } };
    };
    const projectId = createdBody.project.project.id;

    const replay = await app.request('/api/projects', {
      method: 'POST',
      headers: { ...sessionHeaders(fixture, true), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'http-project-1', name: 'HTTP project' }),
    });
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as {
      project: { project: { id: string } };
    };
    expect(replayBody.project.project.id).toBe(projectId);

    const list = await app.request('/api/projects', {
      headers: sessionHeaders(fixture),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { projects: { id: string }[] };
    expect(listBody.projects.map((row) => row.id)).toContain(projectId);

    const task = await app.request(`/api/projects/${projectId}/tasks`, {
      method: 'POST',
      headers: { ...sessionHeaders(fixture, true), 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'HTTP task', assigneeUserId: fixture.human1 }),
    });
    expect(task.status).toBe(201);
    const taskBody = (await task.json()) as { task: { id: string; revision: string } };

    const stale = await app.request(`/api/tasks/${taskBody.task.id}`, {
      method: 'PATCH',
      headers: { ...sessionHeaders(fixture, true), 'content-type': 'application/json' },
      body: JSON.stringify({ revision: 9, title: 'Stale' }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: 'STALE_REVISION' } });

    const session2 = crypto.randomUUID();
    await services.db`
      insert into web_sessions (
        id, user_id, active_organization_id, refresh_token_enc,
        scopes, last_seen_at, expires_at
      ) values (
        ${session2}, ${fixture.human2}, ${ORG_ID}, decode('00', 'hex'),
        array['task:read', 'task:write'], now(), now() + interval '1 hour'
      )
    `;
    const denied = await app.request(`/api/projects/${projectId}`, {
      headers: { cookie: `webots_session=${session2}` },
    });
    expect(denied.status).toBe(404);

    const noOrgSession = crypto.randomUUID();
    await services.db`
      insert into web_sessions (
        id, user_id, active_organization_id, refresh_token_enc,
        scopes, last_seen_at, expires_at
      ) values (
        ${noOrgSession}, ${fixture.outsider}, null, decode('00', 'hex'),
        array['task:read', 'task:write'], now(), now() + interval '1 hour'
      )
    `;
    const noOrg = await app.request('/api/projects', {
      headers: { cookie: `webots_session=${noOrgSession}` },
    });
    expect(noOrg.status).toBe(200);
    expect(await noOrg.json()).toEqual({ organizationId: null, projects: [] });

    const detail = await app.request(`/api/tasks/${taskBody.task.id}`, {
      headers: sessionHeaders(fixture),
    });
    expect(detail.status).toBe(200);
  });

  test('HTTP agent bearer can list projects and update an assigned task', async () => {
    if (!HAS_LOGTO_TOKEN) return;
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Agent project',
      memberUserIds: [fixture.agentA],
    });
    const projectId = project.project.project.id;
    const task = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Agent task',
      assigneeUserId: fixture.agentA,
    });

    const tokenA = await fetchAgentToken('A');
    const tokenB = await fetchAgentToken('B');
    const list = await app.request('/api/projects', {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { projects: { id: string }[] };
    expect(listBody.projects.map((row) => row.id)).toContain(projectId);

    const started = await app.request(`/api/tasks/${task.task.id}`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ revision: 1, status: 'running' }),
    });
    expect(started.status).toBe(200);
    const startedBody = (await started.json()) as { task: { status: string } };
    expect(startedBody.task.status).toBe('running');

    const created = await app.request(`/api/projects/${projectId}/tasks`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ title: 'Agent created' }),
    });
    expect(created.status).toBe(201);

    const denied = await app.request(`/api/projects/${projectId}`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(denied.status).toBe(404);
  });

  test('database guards reject invalid task, todo and project-room shapes', async () => {
    const fixture = await seedFixture(services.db);
    const project = await services.project.createProject(actor(fixture.human1), {
      name: 'Database guards',
      memberUserIds: [fixture.human2],
      createGroup: { title: 'Guard room', memberUserIds: [fixture.human2] },
    });
    const projectId = project.project.project.id;
    const roomId = project.project.rooms[0]?.roomId;
    if (roomId === undefined) throw new Error('room missing');

    await expectSqlError(
      services.db`
        insert into tasks (project_id, title, status, created_by, sort_key)
        values (${projectId}, 'bad', 'unknown', ${fixture.human1}, '00000000000000001000')
      `,
      '23514',
      'tasks_status_check',
    );
    await expectSqlError(
      services.db`
        insert into tasks (project_id, title, status, created_by, sort_key)
        values (${projectId}, 'blocked', 'blocked', ${fixture.human1}, '00000000000000001000')
      `,
      '23514',
      'tasks_blocked_reason_check',
    );
    await expectSqlError(
      services.db`
        insert into tasks (
          project_id, title, status, created_by, sort_key, closed_at
        ) values (
          ${projectId}, 'closed', 'closed', ${fixture.human1},
          '00000000000000001000', now()
        )
      `,
      '23514',
      'tasks_closed_reason_check',
    );
    await expectSqlError(
      services.db`
        insert into tasks (
          project_id, title, status, created_by, sort_key, closed_reason
        ) values (
          ${projectId}, 'stale reason', 'pending', ${fixture.human1},
          '00000000000000001000', 'not closed'
        )
      `,
      '23514',
      'tasks_closed_reason_clear_check',
    );
    await expectSqlError(
      services.db`
        insert into tasks (project_id, title, created_by, sort_key, revision)
        values (${projectId}, 'revision', ${fixture.human1}, '00000000000000001000', 0)
      `,
      '23514',
      'tasks_revision_check',
    );
    await expectSqlError(
      services.db`
        insert into tasks (project_id, title, created_by, sort_key, assignment_revision)
        values (${projectId}, 'assignment', ${fixture.human1}, '00000000000000001000', 0)
      `,
      '23514',
      'tasks_assignment_revision_check',
    );
    await expectSqlError(
      services.db`
        insert into tasks (
          project_id, title, created_by, sort_key, assignee_user_id
        ) values (
          ${projectId}, 'assignee', ${fixture.human1}, '00000000000000001000', ${fixture.outsider}
        )
      `,
      '23514',
      'task_assignee_project_member',
    );

    const unlinkedRoom = await services.network.rooms.createGroup(actor(fixture.human1), {
      title: 'Unlinked guard',
      memberUserIds: [fixture.human2],
    });
    await expectSqlError(
      services.db`
        insert into tasks (
          project_id, title, created_by, sort_key, source_room_id
        ) values (
          ${projectId}, 'source', ${fixture.human1}, '00000000000000001000', ${unlinkedRoom.id}
        )
      `,
      '23514',
      'task_source_room_not_in_project',
    );

    const task = await services.board.tasks.createTask(actor(fixture.human1), projectId, {
      title: 'Guard task',
    });
    await expectSqlError(
      services.db`
        insert into todos (task_id, title, status, created_by, sort_key)
        values (${task.task.id}, 'bad todo', 'unknown', ${fixture.human1},
                '00000000000000001000')
      `,
      '23514',
      'todos_status_check',
    );
    await expectSqlError(
      services.db`
        insert into todos (task_id, title, created_by, sort_key, revision)
        values (${task.task.id}, 'bad revision', ${fixture.human1},
                '00000000000000001000', 0)
      `,
      '23514',
      'todos_revision_check',
    );

    const secondProject = await services.project.createProject(actor(fixture.human1), {
      name: 'Second guard project',
      memberUserIds: [fixture.human2],
    });
    await expectSqlError(
      services.db`
        insert into project_rooms (project_id, room_id, linked_by)
        values (${secondProject.project.project.id}, ${roomId}, ${fixture.human1})
      `,
      '23505',
      'project_rooms_room_key',
    );
    await expectSqlError(
      services.db`
        insert into project_rooms (project_id, room_id, linked_by)
        values (${projectId}, ${roomId}, ${fixture.human1})
      `,
      '23505',
      'project_rooms_pkey',
    );
  });
});

async function insertFileRef(
  projectId: string,
  path: string,
  authorUserId: string,
): Promise<string> {
  const spaces = (await services.db`
    insert into file_spaces (
      organization_id, project_id, purpose, acd_space_id, template,
      status, request_key, ready_at
    ) values (
      ${ORG_ID}, ${projectId}, 'library', ${`acd-${crypto.randomUUID()}`},
      ${['/Deliverables']}, 'ready', ${crypto.randomUUID()}, now()
    )
    returning id
  `) as unknown as { id: string }[];
  const spaceId = spaces[0]?.id;
  if (spaceId === undefined) throw new Error('file space insert failed');
  const name = path.split('/').filter(Boolean).at(-1) ?? 'file';
  const refs = (await services.db`
    insert into file_refs (
      space_id, acd_file_id, acd_version_id, path, name, mime_type, size_bytes,
      author_user_id, version_seq, sha256
    ) values (
      ${spaceId}, ${`file-${crypto.randomUUID()}`}, ${`version-${crypto.randomUUID()}`},
      ${path}, ${name}, 'text/markdown', 1, ${authorUserId}, 1, ${'a'.repeat(64)}
    )
    returning id
  `) as unknown as { id: string }[];
  const refId = refs[0]?.id;
  if (refId === undefined) throw new Error('file ref insert failed');
  return refId;
}

async function expectSqlError(
  promise: Promise<unknown>,
  code: string,
  constraint: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const candidate = error as { code?: string; constraint_name?: string };
    expect(candidate.code).toBe(code);
    expect(candidate.constraint_name).toBe(constraint);
    return;
  }
  throw new Error(`expected SQL error ${code} ${constraint}`);
}
