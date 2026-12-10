import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { runMigrations, type Db } from '@webots/db';
import { fixedClock } from '@webots/kernel';
import {
  COORDINATOR_TOKEN_ENV,
  TokenService,
  loadCoordinatorTokenSecret,
} from './token.ts';
import { createCoordinatorService } from './service.ts';
import {
  createProject,
  createServices,
  expectAppError,
  expectSqlError,
  openTestDatabase,
  ORG_ID,
  OTHER_TOKEN_SECRET,
  seedFixture,
  TOKEN_SECRET,
  actor,
  addUser,
  type Fixture,
  type Services,
} from './coordinator.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_coordinator_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let services: Services | undefined;

describeDb('coordinator bindings and tokens (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const db = await openTestDatabase(TEST_URL, 'webots_coordinator_test');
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
  });

  afterAll(async () => {
    await services?.db.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await requireServices().db.unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('0007 installs tables, unique indexes and scope triggers', async () => {
    const { db } = requireServices();
    const tables = (await db`
      select table_name from information_schema.tables
      where table_schema = 'webots' and table_name like 'coordinator%'
      order by table_name
    `) as unknown as { table_name: string }[];
    expect(tables.map((row) => row.table_name)).toEqual([
      'coordinator_bindings',
      'coordinator_proactive_cursors',
      'coordinator_proactive_events',
      'coordinator_runs',
      'coordinator_watches',
    ]);

    const indexes = (await db`
      select indexname from pg_indexes
      where schemaname = 'webots' and tablename like 'coordinator%'
    `) as unknown as { indexname: string }[];
    const indexNames = indexes.map((row) => row.indexname);
    for (const name of [
      'coordinator_bindings_logical_id_key',
      'coordinator_bindings_direct_room_key',
      'coordinator_bindings_active_requester_key',
      'coordinator_bindings_active_coordinator_key',
      'coordinator_runs_request_key',
      'coordinator_runs_one_active_per_binding',
      'coordinator_runs_swarm_turn_key',
      'coordinator_watches_enabled_idx',
    ]) {
      expect(indexNames).toContain(name);
    }

    const triggers = (await db`
      select tgname from pg_trigger where not tgisinternal
    `) as unknown as { tgname: string }[];
    const triggerNames = triggers.map((row) => row.tgname);
    expect(triggerNames).toContain('coordinator_bindings_revoked_terminal_guard');
    expect(triggerNames).toContain('coordinator_watches_scope_guard');
  });

  test('ten concurrent ensureBinding calls create one Agent, room and binding', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture);

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        coordinator.bindings.ensureBinding(projectId, fixture.human1),
      ),
    );
    const binding = results[0]?.binding;
    if (binding === undefined) throw new Error('binding missing');
    expect(results.every((row) => row.binding.id === binding.id)).toBe(true);
    expect(results.filter((row) => !row.replayed)).toHaveLength(1);

    const counts = (await db`
      select
        (select count(*)::int from coordinator_bindings
          where project_id = ${projectId}
            and requesting_user_id = ${fixture.human1}
            and status <> 'revoked') as bindings,
        (select count(*)::int from users
          where id = ${binding.coordinatorUserId} and kind = 'agent') as coordinator_users,
        (select count(*)::int from agent_profiles
          where user_id = ${binding.coordinatorUserId}
            and runtime_kind = 'coordinator_swarm'
            and runtime_ref = ${binding.id}) as profiles,
        (select count(*)::int from agent_managements
          where agent_user_id = ${binding.coordinatorUserId}
            and manager_user_id = ${fixture.human1}
            and role = 'owner' and status = 'active') as managers,
        (select count(*)::int from organization_members
          where organization_id = ${ORG_ID}
            and user_id = ${binding.coordinatorUserId}
            and status = 'active'
            and roles @> array['Agent']) as organization_roles,
        (select count(*)::int from project_members
          where project_id = ${projectId}
            and user_id = ${binding.coordinatorUserId}
            and role = 'member' and removed_at is null) as project_roles,
        (select count(*)::int from rooms
          where id = ${binding.directRoomId} and kind = 'direct') as direct_rooms,
        (select count(*)::int from room_memberships
          where room_id = ${binding.directRoomId}
            and left_at is null
            and user_id = any(${[fixture.human1, binding.coordinatorUserId]}::uuid[])) as room_members,
        (select count(*)::int from events
          where stream_key = ${`project:${projectId}`}
            and type = 'coordinator.binding.created') as binding_events,
        (select count(*)::int from activity
          where project_id = ${projectId}
            and action = 'coordinator.binding.created') as binding_activity
    `) as unknown as Record<string, number>[];
    expect(counts[0]).toMatchObject({
      bindings: 1,
      coordinator_users: 1,
      profiles: 1,
      managers: 1,
      organization_roles: 1,
      project_roles: 1,
      direct_rooms: 1,
      room_members: 2,
      binding_events: 1,
      binding_activity: 1,
    });

    const rooms = (await db`
      select direct_user_low, direct_user_high
      from rooms where id = ${binding.directRoomId}
    `) as unknown as { direct_user_low: string; direct_user_high: string }[];
    const pair = [fixture.human1, binding.coordinatorUserId].sort();
    expect(rooms[0]?.direct_user_low).toBe(pair[0]);
    expect(rooms[0]?.direct_user_high).toBe(pair[1]);
  });

  test('adds the Coordinator to the default project group and repairs a missing membership', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId, roomId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
      group: true,
    });
    if (roomId === null) throw new Error('project group missing');

    const created = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const coordinatorUserId = created.binding.coordinatorUserId;

    const membership = (await db`
      select role, left_at
      from room_memberships
      where room_id = ${roomId} and user_id = ${coordinatorUserId}
    `) as unknown as { role: string; left_at: Date | null }[];
    expect(membership).toHaveLength(1);
    expect(membership[0]?.role).toBe('member');
    expect(membership[0]?.left_at).toBeNull();

    const membershipEventCount = async () => {
      const rows = (await db`
        select count(*)::int as count
        from events
        where stream_key = ${`room:${roomId}`}
          and type = 'room.membership.added'
          and payload->>'userId' = ${coordinatorUserId}
      `) as unknown as { count: number }[];
      return rows[0]?.count ?? -1;
    };
    expect(await membershipEventCount()).toBe(1);
    const outboxCount = (await db`
      select count(*)::int as count
      from outbox o
      join events e on e.id = o.event_id
      where e.stream_key = ${`room:${roomId}`}
        and e.type = 'room.membership.added'
        and e.payload->>'userId' = ${coordinatorUserId}
    `) as unknown as { count: number }[];
    expect(outboxCount[0]?.count).toBe(1);

    // A replay must not add a second row or a second membership event.
    const replay = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    expect(replay.replayed).toBe(true);
    const replayMembership = (await db`
      select count(*)::int as count from room_memberships
      where room_id = ${roomId} and user_id = ${coordinatorUserId} and left_at is null
    `) as unknown as { count: number }[];
    expect(replayMembership[0]?.count).toBe(1);
    expect(await membershipEventCount()).toBe(1);

    // Existing active bindings created before this fix are repaired on enable.
    await db`
      delete from room_memberships
      where room_id = ${roomId} and user_id = ${coordinatorUserId}
    `;
    const repaired = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    expect(repaired.replayed).toBe(true);
    const repairedMembership = (await db`
      select count(*)::int as count from room_memberships
      where room_id = ${roomId} and user_id = ${coordinatorUserId} and left_at is null
    `) as unknown as { count: number }[];
    expect(repairedMembership[0]?.count).toBe(1);
    expect(await membershipEventCount()).toBe(2);
  });

  test('replays one binding per project/requester and isolates projects and users', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);
    const first = await createProject(requireServices(), fixture);
    const second = await createProject(requireServices(), fixture, { name: 'Second' });
    const third = await createProject(requireServices(), fixture, {
      name: 'Third',
      members: [fixture.human2],
    });

    const created = await coordinator.bindings.ensureBinding(first.projectId, fixture.human1);
    const replay = await coordinator.bindings.ensureBinding(first.projectId, fixture.human1);
    expect(replay.replayed).toBe(true);
    expect(replay.binding.id).toBe(created.binding.id);

    const otherProject = await coordinator.bindings.ensureBinding(
      second.projectId,
      fixture.human1,
    );
    expect(otherProject.replayed).toBe(false);
    expect(otherProject.binding.id).not.toBe(created.binding.id);
    expect(otherProject.binding.coordinatorUserId).not.toBe(created.binding.coordinatorUserId);
    expect(otherProject.binding.directRoomId).not.toBe(created.binding.directRoomId);

    const sameProjectOtherUser = await coordinator.bindings.ensureBinding(
      third.projectId,
      fixture.human2,
    );
    const sameProjectOwner = await coordinator.bindings.ensureBinding(
      third.projectId,
      fixture.human1,
    );
    expect(sameProjectOtherUser.binding.id).not.toBe(sameProjectOwner.binding.id);
    expect(sameProjectOtherUser.binding.coordinatorUserId).not.toBe(
      sameProjectOwner.binding.coordinatorUserId,
    );
  });

  test('rejects agent requesters, non-members and missing projects', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2, fixture.agentA],
    });

    await expectAppError(
      coordinator.bindings.ensureBinding(projectId, fixture.agentA),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      coordinator.bindings.ensureBinding(projectId, fixture.human3),
      'NOT_FOUND',
    );
    await expectAppError(
      coordinator.bindings.ensureBinding(projectId, fixture.outsider),
      'FORBIDDEN',
    );
    await expectAppError(
      coordinator.bindings.ensureBinding(crypto.randomUUID(), fixture.human1),
      'NOT_FOUND',
    );
  });

  test('mints and verifies a capability token; tampering and expiry fail', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture);
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);

    const token = coordinator.mintToken(binding);
    expect(token.startsWith('wbc1.')).toBe(true);
    expect(token.split('.')).toHaveLength(3);

    const context = await coordinator.verifyToken(token);
    expect(context.binding.id).toBe(binding.id);
    expect(context.claims.b).toBe(binding.id);
    expect(context.claims.c).toBe(binding.coordinatorUserId);
    expect(context.claims.p).toBe(projectId);
    expect(context.claims.r).toBe(fixture.human1);
    expect(context.claims.o).toBe(ORG_ID);
    expect(context.claims.exp - context.claims.iat).toBe(30 * 24 * 60 * 60);
    expect(context.representative).toEqual({
      bindingId: binding.id,
      projectId,
      requestingUserId: fixture.human1,
      coordinatorUserId: binding.coordinatorUserId,
      organizationId: ORG_ID,
      directRoomId: binding.directRoomId,
    });
    expect(context.effectiveRole).toBe('member');
    expect(context.scopes).toEqual([
      'network:read',
      'task:read',
      'file:read',
      'network:write',
      'task:write',
      'file:write',
    ]);

    const parts = token.split('.');
    const payload = parts[1];
    const signature = parts[2];
    if (payload === undefined || signature === undefined) throw new Error('bad token');
    const tamperedPayload = `${parts[0]}.${payload[0] === 'A' ? 'B' : 'A'}${payload.slice(1)}.${signature}`;
    await expectAppError(
      coordinator.token.verifyToken(tamperedPayload),
      'UNAUTHORIZED',
    );
    const tamperedSignature = `${parts[0]}.${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    await expectAppError(
      coordinator.token.verifyToken(tamperedSignature),
      'UNAUTHORIZED',
    );
    for (const invalid of ['', 'wbc1', 'wbc1.payload', 'wbc1..', 'not-a-token']) {
      await expectAppError(coordinator.token.verifyToken(invalid), 'UNAUTHORIZED');
    }

    const wrongSecret = new TokenService({ db, secret: OTHER_TOKEN_SECRET });
    await expectAppError(wrongSecret.verifyToken(token), 'UNAUTHORIZED');

    const future = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString();
    const expired = new TokenService({
      db,
      secret: TOKEN_SECRET,
      clock: fixedClock(future),
    });
    await expectAppError(expired.verifyToken(token), 'UNAUTHORIZED');
  });

  test('loadCoordinatorTokenSecret enforces the 32-byte minimum', () => {
    expect(() => loadCoordinatorTokenSecret({})).toThrow();
    expect(() =>
      loadCoordinatorTokenSecret({ [COORDINATOR_TOKEN_ENV]: 'short-secret' }),
    ).toThrow();
    expect(loadCoordinatorTokenSecret({ [COORDINATOR_TOKEN_ENV]: TOKEN_SECRET })).toBe(
      TOKEN_SECRET,
    );
  });

  test('pause, resume and revoke are immediate and revocation is terminal', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture);
    const created = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const token = coordinator.token.mintToken(created.binding);

    const paused = await coordinator.bindings.pauseBinding(
      created.binding.id,
      fixture.human1,
      'operator pause',
    );
    expect(paused.status).toBe('paused');
    expect(paused.pausedAt).not.toBeNull();
    expect(paused.pausedReason).toBe('operator pause');
    await expectAppError(coordinator.token.verifyToken(token), 'FORBIDDEN');
    const replayWhilePaused = await coordinator.bindings.ensureBinding(
      projectId,
      fixture.human1,
    );
    expect(replayWhilePaused.replayed).toBe(true);
    expect(replayWhilePaused.binding.status).toBe('paused');
    const pausedAgain = await coordinator.bindings.pauseBinding(
      created.binding.id,
      fixture.human1,
    );
    expect(pausedAgain.status).toBe('paused');

    const resumed = await coordinator.bindings.resumeBinding(
      created.binding.id,
      fixture.human1,
    );
    expect(resumed.status).toBe('active');
    expect(resumed.pausedAt).toBeNull();
    expect((await coordinator.token.verifyToken(token)).binding.id).toBe(created.binding.id);

    await coordinator.bindings.pauseBinding(created.binding.id, fixture.human1, 'pause again');
    const revoked = await coordinator.bindings.revokeBinding(
      created.binding.id,
      fixture.human1,
      'operator revoke',
    );
    expect(revoked.status).toBe('revoked');
    expect(revoked.revokedAt).not.toBeNull();
    expect(revoked.revokedReason).toBe('operator revoke');
    expect(revoked.pausedAt).toBeNull();
    await expectAppError(coordinator.token.verifyToken(token), 'FORBIDDEN');
    await expectAppError(
      coordinator.bindings.resumeBinding(created.binding.id, fixture.human1),
      'CONFLICT',
    );
    await expectAppError(
      coordinator.bindings.pauseBinding(created.binding.id, fixture.human1),
      'CONFLICT',
    );
    const revokedAgain = await coordinator.bindings.revokeBinding(
      created.binding.id,
      fixture.human1,
    );
    expect(revokedAgain.revokedAt).toBe(revoked.revokedAt);

    await expectSqlError(
      db`
        update coordinator_bindings
        set status = 'active', revoked_at = null
        where id = ${created.binding.id}
      `,
      '23514',
      'coordinator_bindings_revoked_terminal',
    );

    const management = (await db`
      select status from agent_managements
      where agent_user_id = ${created.binding.coordinatorUserId}
    `) as unknown as { status: string }[];
    expect(management[0]?.status).toBe('revoked');

    const replacement = await coordinator.bindings.ensureBinding(
      projectId,
      fixture.human1,
    );
    expect(replacement.replayed).toBe(false);
    expect(replacement.binding.id).not.toBe(created.binding.id);
    expect(replacement.binding.coordinatorUserId).not.toBe(
      created.binding.coordinatorUserId,
    );
    expect(replacement.binding.directRoomId).not.toBe(created.binding.directRoomId);
    const replacementToken = coordinator.token.mintToken(replacement.binding);
    expect((await coordinator.token.verifyToken(replacementToken)).binding.id).toBe(
      replacement.binding.id,
    );
  });

  test('requester or coordinator removal makes the token fail closed', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);

    const requesterProject = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
    });
    await requireServices().project.changeMemberRole(
      actor(fixture.human1),
      requesterProject.projectId,
      fixture.human2,
      'owner',
    );
    const requesterBinding = await coordinator.bindings.ensureBinding(
      requesterProject.projectId,
      fixture.human1,
    );
    const requesterToken = coordinator.token.mintToken(requesterBinding.binding);
    await requireServices().project.removeMember(
      actor(fixture.human2),
      requesterProject.projectId,
      fixture.human1,
    );
    await expectAppError(coordinator.token.verifyToken(requesterToken), 'FORBIDDEN');

    const coordinatorProject = await createProject(requireServices(), fixture);
    const coordinatorBinding = await coordinator.bindings.ensureBinding(
      coordinatorProject.projectId,
      fixture.human1,
    );
    const coordinatorToken = coordinator.token.mintToken(coordinatorBinding.binding);
    await requireServices().project.removeMember(
      actor(fixture.human1),
      coordinatorProject.projectId,
      coordinatorBinding.binding.coordinatorUserId,
    );
    await expectAppError(coordinator.token.verifyToken(coordinatorToken), 'FORBIDDEN');
  });

  test('archived project, disabled user, dissolved room and suspended org fail closed', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);

    const projectArchive = await createProject(requireServices(), fixture);
    const archiveBinding = await coordinator.bindings.ensureBinding(
      projectArchive.projectId,
      fixture.human1,
    );
    const archiveToken = coordinator.token.mintToken(archiveBinding.binding);
    await db`update projects set status = 'archived' where id = ${projectArchive.projectId}`;
    await expectAppError(coordinator.token.verifyToken(archiveToken), 'FORBIDDEN');

    const userProject = await createProject(requireServices(), fixture);
    const userBinding = await coordinator.bindings.ensureBinding(
      userProject.projectId,
      fixture.human1,
    );
    const userToken = coordinator.token.mintToken(userBinding.binding);
    await db`update users set status = 'disabled' where id = ${userBinding.binding.coordinatorUserId}`;
    await expectAppError(coordinator.token.verifyToken(userToken), 'FORBIDDEN');

    const roomProject = await createProject(requireServices(), fixture);
    const roomBinding = await coordinator.bindings.ensureBinding(
      roomProject.projectId,
      fixture.human1,
    );
    const roomToken = coordinator.token.mintToken(roomBinding.binding);
    await db`update rooms set status = 'dissolved' where id = ${roomBinding.binding.directRoomId}`;
    await expectAppError(coordinator.token.verifyToken(roomToken), 'FORBIDDEN');

    const orgProject = await createProject(requireServices(), fixture);
    const orgBinding = await coordinator.bindings.ensureBinding(
      orgProject.projectId,
      fixture.human1,
    );
    const orgToken = coordinator.token.mintToken(orgBinding.binding);
    await db`update organizations set status = 'suspended' where id = ${ORG_ID}`;
    await expectAppError(coordinator.token.verifyToken(orgToken), 'FORBIDDEN');
  });

  test('binding constraints reject duplicates and invalid shapes', async () => {
    const { coordinator, db, network } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture);
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const spareRoom = await network.rooms.createGroup(actor(fixture.human1), {
      title: 'Spare room',
      memberUserIds: [fixture.human2],
    });
    const otherRequester = await addUser(db, 'human', 'Other requester');
    const otherCoordinator = await addUser(db, 'agent', 'Other coordinator');

    await expectSqlError(
      insertBinding(db, {
        projectId,
        requestingUserId: otherRequester,
        coordinatorUserId: otherCoordinator,
        directRoomId: binding.directRoomId,
        swarmLogicalId: `coordinator-${crypto.randomUUID()}`,
      }),
      '23505',
      'coordinator_bindings_direct_room_key',
    );
    await expectSqlError(
      insertBinding(db, {
        projectId,
        requestingUserId: otherRequester,
        coordinatorUserId: otherCoordinator,
        directRoomId: spareRoom.id,
        swarmLogicalId: binding.swarmLogicalId,
      }),
      '23505',
      'coordinator_bindings_logical_id_key',
    );
    await expectSqlError(
      insertBinding(db, {
        projectId,
        requestingUserId: fixture.human1,
        coordinatorUserId: otherCoordinator,
        directRoomId: spareRoom.id,
        swarmLogicalId: `coordinator-${crypto.randomUUID()}`,
      }),
      '23505',
      'coordinator_bindings_active_requester_key',
    );
    await expectSqlError(
      insertBinding(db, {
        projectId,
        requestingUserId: otherRequester,
        coordinatorUserId: binding.coordinatorUserId,
        directRoomId: spareRoom.id,
        swarmLogicalId: `coordinator-${crypto.randomUUID()}`,
      }),
      '23505',
      'coordinator_bindings_active_coordinator_key',
    );
    await expectSqlError(
      insertBinding(db, {
        projectId,
        requestingUserId: otherRequester,
        coordinatorUserId: otherRequester,
        directRoomId: spareRoom.id,
        swarmLogicalId: `coordinator-${crypto.randomUUID()}`,
      }),
      '23514',
      'coordinator_bindings_distinct_users_check',
    );
    await expectSqlError(
      insertBinding(db, {
        projectId,
        requestingUserId: otherRequester,
        coordinatorUserId: otherCoordinator,
        directRoomId: spareRoom.id,
        swarmLogicalId: 'not-a-logical-id',
      }),
      '23514',
      'coordinator_bindings_logical_id_format_check',
    );
    await expectSqlError(
      insertBinding(db, {
        projectId,
        requestingUserId: otherRequester,
        coordinatorUserId: otherCoordinator,
        directRoomId: spareRoom.id,
        swarmLogicalId: `coordinator-${crypto.randomUUID()}`,
        status: 'paused',
      }),
      '23514',
      'coordinator_bindings_paused_shape_check',
    );
  });

  test('runs replay by request key, allow one non-terminal run and unique turns', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId } = await createProject(requireServices(), fixture);
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);
    const runs = coordinator.runs;
    const messageId = crypto.randomUUID();
    const firstInput = {
      bindingId: binding.id,
      requestKey: 'message:first',
      sourceKind: 'direct' as const,
      sourceRoomId: binding.directRoomId,
      sourceMessageId: messageId,
    };

    const first = await runs.createRun(firstInput);
    expect(first.replayed).toBe(false);
    expect(first.run.status).toBe('pending');
    expect(first.run.requestHash).toMatch(/^[0-9a-f]{64}$/);
    const replay = await runs.createRun(firstInput);
    expect(replay.replayed).toBe(true);
    expect(replay.run.id).toBe(first.run.id);
    await expectAppError(
      runs.createRun({ ...firstInput, sourceMessageId: crypto.randomUUID() }),
      'CONFLICT',
    );
    await expectAppError(
      runs.createRun({
        bindingId: binding.id,
        requestKey: 'message:second',
        sourceKind: 'direct',
        sourceRoomId: binding.directRoomId,
      }),
      'CONFLICT',
    );

    await db`
      update coordinator_runs
      set status = 'succeeded', completed_at = now(), updated_at = now()
      where id = ${first.run.id}
    `;
    const second = await runs.createRun({
      bindingId: binding.id,
      requestKey: 'message:second',
      sourceKind: 'direct',
      sourceRoomId: binding.directRoomId,
    });
    expect(second.replayed).toBe(false);

    await db`
      update coordinator_runs
      set status = 'unknown', completed_at = null, updated_at = now()
      where id = ${second.run.id}
    `;
    await expectAppError(
      runs.createRun({
        bindingId: binding.id,
        requestKey: 'message:third',
        sourceKind: 'direct',
        sourceRoomId: binding.directRoomId,
      }),
      'CONFLICT',
    );

    await db`
      update coordinator_runs
      set status = 'succeeded', completed_at = now(), updated_at = now()
      where id = ${second.run.id}
    `;
    const third = await runs.createRun({
      bindingId: binding.id,
      requestKey: 'message:third',
      sourceKind: 'direct',
      sourceRoomId: binding.directRoomId,
    });
    await db`
      update coordinator_runs set swarm_turn_id = 'turn-one'
      where id = ${third.run.id}
    `;
    await expectSqlError(
      db`
        update coordinator_runs set swarm_turn_id = 'turn-one'
        where id = ${second.run.id}
      `,
      '23505',
      'coordinator_runs_swarm_turn_key',
    );
    await expectSqlError(
      db`
        update coordinator_runs set status = 'failed'
        where id = ${third.run.id}
      `,
      '23514',
      'coordinator_runs_terminal_time_check',
    );
    await expectSqlError(
      db`
        update coordinator_runs set request_key = repeat('x', 201)
        where id = ${first.run.id}
      `,
      '23514',
      'coordinator_runs_request_key_length_check',
    );
    await expectAppError(
      runs.createRun({
        bindingId: binding.id,
        requestKey: '',
        sourceKind: 'direct',
      }),
      'INVALID_ARGUMENT',
    );

    expect(await runs.findRunByRequestKey(binding.id, 'message:first')).toMatchObject({
      id: first.run.id,
    });
    expect(await runs.listRuns(binding.id)).toHaveLength(3);
    expect((await runs.getRun(second.run.id)).id).toBe(second.run.id);
  });

  test('watches start at head, keep cursors, re-enable at head and reject direct rooms', async () => {
    const { coordinator, db, network } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId, roomId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
      group: true,
    });
    if (roomId === null) throw new Error('project room missing');
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);

    const stream = `room:${roomId}`;
    await db`
      insert into event_streams (stream_key, head_seq) values (${stream}, 7)
      on conflict (stream_key) do update set head_seq = 7
    `;
    // rooms.head_seq counts messages only; the watch cursor must follow the
    // room event stream so enabling never replays older events.
    await db`update rooms set head_seq = 99 where id = ${roomId}`;
    const created = await coordinator.watches.ensureWatch(binding.id, roomId);
    expect(created.lastEventSeq).toBe('7');
    expect(created.enabled).toBe(true);

    await db`update event_streams set head_seq = 9 where stream_key = ${stream}`;
    const repeated = await coordinator.watches.ensureWatch(binding.id, roomId, 'digest');
    expect(repeated.lastEventSeq).toBe('7');
    expect(repeated.mode).toBe('digest');

    const disabled = await coordinator.watches.disableWatch(binding.id, roomId);
    expect(disabled.enabled).toBe(false);
    await db`update event_streams set head_seq = 12 where stream_key = ${stream}`;
    const reenabled = await coordinator.watches.ensureWatch(binding.id, roomId, 'mentions');
    expect(reenabled.enabled).toBe(true);
    expect(reenabled.lastEventSeq).toBe('12');

    expect((await coordinator.watches.observeWatch(binding.id, roomId, '15')).lastEventSeq).toBe(
      '15',
    );
    expect((await coordinator.watches.observeWatch(binding.id, roomId, '10')).lastEventSeq).toBe(
      '15',
    );
    expect(await coordinator.watches.listWatches(binding.id)).toHaveLength(1);
    expect(await coordinator.watches.listEnabledWatches(binding.id)).toHaveLength(1);

    await expectSqlError(
      coordinator.watches.ensureWatch(binding.id, binding.directRoomId),
      '23514',
      'coordinator_watches_group_room_required',
    );

    const unlinkedRoom = await network.rooms.createGroup(actor(fixture.human1), {
      title: 'Unlinked',
      memberUserIds: [fixture.human2],
    });
    await expectSqlError(
      coordinator.watches.ensureWatch(binding.id, unlinkedRoom.id),
      '23514',
      'coordinator_watches_project_room_required',
    );
  });

  test('watch pending ranges are mention-only or digest and never self-trigger', async () => {
    const { coordinator, db, network } = requireServices();
    const fixture = await seedFixture(db);
    const { projectId, roomId } = await createProject(requireServices(), fixture, {
      members: [fixture.human2],
      group: true,
    });
    if (roomId === null) throw new Error('project room missing');
    const { binding } = await coordinator.bindings.ensureBinding(projectId, fixture.human1);

    // The binding adds the Coordinator to the project group automatically.
    await coordinator.watches.assertWatchable(binding.id, roomId);

    const watch = await coordinator.watches.ensureWatch(binding.id, roomId, 'mentions');
    const target = async () => {
      const rows = await coordinator.watches.listActiveWatches();
      const row = rows.find(
        (candidate) => candidate.bindingId === binding.id && candidate.roomId === roomId,
      );
      if (row === undefined) throw new Error('active watch missing');
      return row;
    };
    expect(await coordinator.watches.pendingMessages(await target())).toBeNull();

    await network.messages.sendMessage(actor(fixture.human2), roomId, {
      clientMessageId: 'plain-message',
      body: 'no mention here',
    });
    expect(await coordinator.watches.pendingMessages(await target())).toBeNull();

    const mentioned = await network.messages.sendMessage(actor(fixture.human2), roomId, {
      clientMessageId: 'mention-message',
      body: '@coordinator please summarize',
      targets: [{ userId: binding.coordinatorUserId, mention: true }],
    });
    const range = await coordinator.watches.pendingMessages(await target());
    expect(range).toMatchObject({ fromSeq: watch.lastEventSeq, messageId: mentioned.message.id });
    if (range === null) throw new Error('pending range missing');
    await coordinator.watches.observeWatch(binding.id, roomId, range.toSeq);
    expect(await coordinator.watches.pendingMessages(await target())).toBeNull();

    // Mentions mode ignores an ordinary message after the cursor advanced.
    await network.messages.sendMessage(actor(fixture.human2), roomId, {
      clientMessageId: 'second-plain',
      body: 'still no mention',
    });
    expect(await coordinator.watches.pendingMessages(await target())).toBeNull();

    await coordinator.watches.disableWatch(binding.id, roomId);
    await coordinator.watches.ensureWatch(binding.id, roomId, 'digest');
    const digest = await target();
    await network.messages.sendMessage(actor(fixture.human2), roomId, {
      clientMessageId: 'digest-plain',
      body: 'digest source',
    });
    expect(await coordinator.watches.pendingMessages(digest)).not.toBeNull();

    // The Coordinator's own receipt is not a digest trigger.
    const afterDigest = await coordinator.watches.pendingMessages(digest);
    if (afterDigest === null) throw new Error('digest range missing');
    await coordinator.watches.observeWatch(binding.id, roomId, afterDigest.toSeq);
    await network.messages.sendMessage(
      actor(binding.coordinatorUserId, 'agent'),
      roomId,
      { clientMessageId: 'coordinator-receipt', body: 'receipt only' },
    );
    expect(await coordinator.watches.pendingMessages(await target())).toBeNull();

    await expectAppError(
      coordinator.watches.assertWatchable(binding.id, binding.directRoomId),
      'FORBIDDEN',
    );
    const unlinked = await network.rooms.createGroup(actor(fixture.human1), {
      title: 'Not a project room',
      memberUserIds: [fixture.human2],
    });
    await expectAppError(
      coordinator.watches.assertWatchable(binding.id, unlinked.id),
      'NOT_FOUND',
    );
  });

  test('watches require both users in the project and the room', async () => {
    const { coordinator, db } = requireServices();
    const fixture = await seedFixture(db);

    const noCoordinator = await createProject(requireServices(), fixture, {
      name: 'No coordinator',
      members: [fixture.human2],
      group: true,
    });
    if (noCoordinator.roomId === null) throw new Error('project room missing');
    const noCoordinatorBinding = await coordinator.bindings.ensureBinding(
      noCoordinator.projectId,
      fixture.human1,
    );
    // The binding normally adds the Coordinator to the group; remove that row
    // explicitly to exercise the database guard for a missing room member.
    await coordinator.watches.ensureWatch(
      noCoordinatorBinding.binding.id,
      noCoordinator.roomId,
    );
    await db`
      delete from room_memberships
      where room_id = ${noCoordinator.roomId}
        and user_id = ${noCoordinatorBinding.binding.coordinatorUserId}
    `;
    await expectSqlError(
      coordinator.watches.ensureWatch(
        noCoordinatorBinding.binding.id,
        noCoordinator.roomId,
      ),
      '23514',
      'coordinator_watches_room_member_required',
    );

    const removedRequester = await createProject(requireServices(), fixture, {
      name: 'Removed requester',
      members: [fixture.human2],
      group: true,
    });
    if (removedRequester.roomId === null) throw new Error('project room missing');
    const removedBinding = await coordinator.bindings.ensureBinding(
      removedRequester.projectId,
      fixture.human1,
    );
    await coordinator.watches.ensureWatch(
      removedBinding.binding.id,
      removedRequester.roomId,
    );
    await db`
      delete from room_memberships
      where room_id = ${removedRequester.roomId} and user_id = ${fixture.human1}
    `;
    await db`
      delete from coordinator_watches
      where binding_id = ${removedBinding.binding.id}
        and room_id = ${removedRequester.roomId}
    `;
    await expectSqlError(
      coordinator.watches.ensureWatch(
        removedBinding.binding.id,
        removedRequester.roomId,
      ),
      '23514',
      'coordinator_watches_room_member_required',
    );

    await requireServices().project.changeMemberRole(
      actor(fixture.human1),
      removedRequester.projectId,
      fixture.human2,
      'owner',
    );
    await db`
      update project_members set removed_at = now()
      where project_id = ${removedRequester.projectId} and user_id = ${fixture.human1}
    `;
    await expectSqlError(
      coordinator.watches.ensureWatch(
        removedBinding.binding.id,
        removedRequester.roomId,
      ),
      '23514',
      'coordinator_watches_project_member_required',
    );
  });

  test('binding create, resume and revoke trigger project grant reconciliation', async () => {
    const { db, network } = requireServices();
    const fixture = await seedFixture(db);
    const project = await createProject(requireServices(), fixture, {
      name: 'Grant trigger project',
    });
    const calls: string[] = [];
    const coordinator = createCoordinatorService(db, network, {
      tokenSecret: TOKEN_SECRET,
      libraryGrants: {
        ensureProjectLibraryGrants: async (projectId) => {
          calls.push(projectId);
        },
      },
    });

    const first = await coordinator.ensureBinding(project.projectId, fixture.human1);
    expect(calls).toEqual([project.projectId]);
    const replay = await coordinator.ensureBinding(project.projectId, fixture.human1);
    expect(replay.replayed).toBe(true);
    expect(calls).toEqual([project.projectId, project.projectId]);

    await coordinator.pauseBinding(first.binding.id, fixture.human1);
    expect(calls).toEqual([project.projectId, project.projectId]);
    await coordinator.resumeBinding(first.binding.id, fixture.human1);
    expect(calls).toEqual([project.projectId, project.projectId, project.projectId]);
    await coordinator.revokeBinding(first.binding.id, fixture.human1, 'test revoke');
    expect(calls).toEqual([
      project.projectId,
      project.projectId,
      project.projectId,
      project.projectId,
    ]);

    const tolerant = createCoordinatorService(db, network, {
      tokenSecret: TOKEN_SECRET,
      libraryGrants: {
        ensureProjectLibraryGrants: async () => {
          throw new Error('ACD unavailable');
        },
      },
    });
    const other = await createProject(requireServices(), fixture, {
      name: 'Grant failure project',
    });
    await expect(
      tolerant.ensureBinding(other.projectId, fixture.human1),
    ).resolves.toMatchObject({ replayed: false });
  });
});

function requireServices(): Services {
  if (services === undefined) throw new Error('coordinator test services are not ready');
  return services;
}

async function insertBinding(
  db: Db,
  input: {
    readonly projectId: string;
    readonly requestingUserId: string;
    readonly coordinatorUserId: string;
    readonly directRoomId: string;
    readonly swarmLogicalId: string;
    readonly status?: 'active' | 'paused';
  },
): Promise<unknown> {
  return db`
    insert into coordinator_bindings (
      organization_id, project_id, requesting_user_id, coordinator_user_id,
      status, direct_room_id, swarm_logical_id, swarm_model
    ) values (
      ${ORG_ID}, ${input.projectId}, ${input.requestingUserId},
      ${input.coordinatorUserId}, ${input.status ?? 'active'},
      ${input.directRoomId}, ${input.swarmLogicalId}, 'deepseek-v4-flash'
    )
  `;
}
