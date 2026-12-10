import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { runMigrations } from '@webots/db';
import {
  createServices,
  expectAppError,
  openTestDatabase,
  principal as actor,
  seedFixture,
  type Services,
} from '../../board/src/project-board.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_project_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let services: Services;

describeDb('project core (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const db = await openTestDatabase(TEST_URL, 'webots_project_test');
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
    await services.db.unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('creates a project with owner, members, activity and idempotent replay', async () => {
    const fixture = await seedFixture(services.db);
    const first = await services.project.createProject(actor(fixture.human1), {
      requestId: 'project-create-1',
      name: 'Alpha',
      description: 'First project',
      memberUserIds: [fixture.human2],
    });
    expect(first.replayed).toBe(false);
    expect(first.project.project.role).toBe('owner');
    expect(first.project.project.memberCount).toBe(2);
    expect(first.project.members.map((row) => row.userId)).toEqual([
      expect.any(String),
      expect.any(String),
    ]);

    const replay = await services.project.createProject(actor(fixture.human1), {
      requestId: 'project-create-1',
      name: 'Alpha',
      description: 'First project',
      memberUserIds: [fixture.human2],
    });
    expect(replay.replayed).toBe(true);
    expect(replay.project.project.id).toBe(first.project.project.id);

    await expectAppError(
      services.project.createProject(actor(fixture.human1), {
        requestId: 'project-create-1',
        name: 'Different name',
        memberUserIds: [fixture.human2],
      }),
      'CONFLICT',
    );

    const [concurrentA, concurrentB] = await Promise.all([
      services.project.createProject(actor(fixture.human1), {
        requestId: 'project-create-concurrent',
        name: 'Concurrent',
      }),
      services.project.createProject(actor(fixture.human1), {
        requestId: 'project-create-concurrent',
        name: 'Concurrent',
      }),
    ]);
    expect(concurrentA.project.project.id).toBe(concurrentB.project.project.id);

    const activity = await services.board.activity.listActivity(
      actor(fixture.human1),
      first.project.project.id,
    );
    expect(activity.some((row) => row.action === 'project.created')).toBe(true);

    const listed = await services.project.listProjects(actor(fixture.human2));
    expect(listed.map((row) => row.id)).toContain(first.project.project.id);
  });


  test('project group links a room and keeps members a subset of the project', async () => {
    const fixture = await seedFixture(services.db);
    const created = await services.project.createProject(actor(fixture.human1), {
      name: 'Group project',
      memberUserIds: [fixture.human2],
      createGroup: { title: 'Project room', memberUserIds: [fixture.human2] },
    });
    const projectId = created.project.project.id;
    expect(created.project.rooms).toHaveLength(1);
    const roomId = created.project.rooms[0]?.roomId;
    if (roomId === undefined) throw new Error('project room missing');

    const roomMembers = (await services.db`
      select user_id from room_memberships
      where room_id = ${roomId} and left_at is null order by user_id
    `) as unknown as { user_id: string }[];
    expect(roomMembers.map((row) => row.user_id).sort()).toEqual(
      [fixture.human1, fixture.human2].sort(),
    );

    await expectSqlError(
      services.db`
        insert into room_memberships (
          room_id, user_id, generation, role, readable_from_seq, readable_from_event_seq
        ) values (${roomId}, ${fixture.agentA}, 2, 'member', 0, 0)
      `,
      '23514',
      'project_room_member_not_project_member',
    );

    const direct = await services.network.rooms.createDirect(actor(fixture.human1), {
      peerUserId: fixture.agentA,
    });
    await expectSqlError(
      services.db`
        insert into project_rooms (project_id, room_id, linked_by)
        values (${projectId}, ${direct.id}, ${fixture.human1})
      `,
      '23514',
      'project_rooms_group_required',
    );

    const second = await services.project.createProject(actor(fixture.human1), {
      name: 'No members',
    });
    const secondId = second.project.project.id;
    const unlinked = await services.network.rooms.createGroup(actor(fixture.human1), {
      title: 'Existing group',
      memberUserIds: [fixture.human2],
    });
    await expectAppError(
      services.project.createProject(actor(fixture.human1), {
        name: 'Cannot link',
        linkRoomId: unlinked.id,
      }),
      'TARGET_INVALID',
    );
    await expectSqlError(
      services.db`
        insert into project_rooms (project_id, room_id, linked_by)
        values (${secondId}, ${unlinked.id}, ${fixture.human1})
      `,
      '23514',
      'project_room_members_not_subset',
    );
  });


  test('non-members get NOT_FOUND, viewers read but cannot write', async () => {
    const fixture = await seedFixture(services.db);
    const created = await services.project.createProject(actor(fixture.human1), {
      name: 'Guarded',
      memberUserIds: [fixture.human2],
    });
    const projectId = created.project.project.id;
    await expectAppError(
      services.project.getProject(actor(fixture.outsider), projectId),
      'NOT_FOUND',
    );
    await expectAppError(
      services.board.queries.listTasks(actor(fixture.outsider), projectId),
      'NOT_FOUND',
    );
    await expectAppError(
      services.board.activity.listActivity(actor(fixture.outsider), projectId),
      'NOT_FOUND',
    );
    await expectAppError(
      services.project.getProject(actor(fixture.agentA, 'agent'), projectId),
      'NOT_FOUND',
    );

    await services.project.changeMemberRole(actor(fixture.human1), projectId, fixture.human2, 'viewer');
    await expectAppError(
      services.board.tasks.createTask(actor(fixture.human2), projectId, { title: 'Nope' }),
      'FORBIDDEN',
    );
    const tasks = await services.board.queries.listTasks(actor(fixture.human2), projectId);
    expect(tasks).toEqual([]);
  });


  test('invites, accepts, rejects duplicates and outsider targets', async () => {
    const fixture = await seedFixture(services.db);
    const created = await services.project.createProject(actor(fixture.human1), {
      name: 'Invites',
    });
    const projectId = created.project.project.id;

    const invitation = await services.project.inviteMember(actor(fixture.human1), projectId, {
      inviteeUserId: fixture.human2,
      role: 'member',
    });
    expect(invitation.status).toBe('pending');
    await expectAppError(
      services.project.inviteMember(actor(fixture.human1), projectId, {
        inviteeUserId: fixture.human2,
      }),
      'CONFLICT',
    );
    await expectAppError(
      services.project.inviteMember(actor(fixture.human1), projectId, {
        inviteeUserId: fixture.outsider,
      }),
      'TARGET_INVALID',
    );

    const member = await services.project.acceptInvitation(
      actor(fixture.human2),
      projectId,
      invitation.id,
    );
    expect(member.role).toBe('member');
    await expectAppError(
      services.project.acceptInvitation(actor(fixture.human2), projectId, invitation.id),
      'CONFLICT',
    );

    const detail = await services.project.getProject(actor(fixture.human2), projectId);
    expect(detail.members.map((row) => row.userId)).toContain(fixture.human2);
    expect(detail.project.membershipGeneration).toBe('2');

    const activity = await services.board.activity.listActivity(
      actor(fixture.human1),
      projectId,
    );
    expect(activity.map((row) => row.action)).toEqual(
      expect.arrayContaining(['project.member.invited', 'project.member.added']),
    );
  });


  test('removing a member revokes project-room access and raw removal is rejected', async () => {
    const fixture = await seedFixture(services.db);
    const created = await services.project.createProject(actor(fixture.human1), {
      name: 'Removal',
      memberUserIds: [fixture.human2],
      createGroup: { title: 'Room', memberUserIds: [fixture.human2] },
    });
    const projectId = created.project.project.id;
    const roomId = created.project.rooms[0]?.roomId;
    if (roomId === undefined) throw new Error('room missing');

    await services.project.removeMember(actor(fixture.human1), projectId, fixture.human2);
    const rows = (await services.db`
      select left_at from room_memberships
      where room_id = ${roomId} and user_id = ${fixture.human2}
    `) as unknown as { left_at: Date | null }[];
    expect(rows[0]?.left_at).not.toBeNull();
    const rooms = (await services.db`
      select membership_generation from rooms where id = ${roomId}
    `) as unknown as { membership_generation: string | number }[];
    expect(Number(rooms[0]?.membership_generation)).toBeGreaterThanOrEqual(2);
    await expectAppError(
      services.project.getProject(actor(fixture.human2), projectId),
      'NOT_FOUND',
    );

    const raw = await services.project.createProject(actor(fixture.human1), {
      name: 'Raw removal',
      memberUserIds: [fixture.agentA],
      createGroup: { title: 'Raw room', memberUserIds: [fixture.agentA] },
    });
    const rawProjectId = raw.project.project.id;
    await expectSqlError(
      services.db.begin(async (tx) => {
        await tx`
          update project_members set removed_at = now()
          where project_id = ${rawProjectId} and user_id = ${fixture.agentA}
        `;
      }),
      '23514',
      'project_member_still_in_project_room',
    );
  });


  test('role changes protect the last owner and block admin escalation', async () => {
    const fixture = await seedFixture(services.db);
    const created = await services.project.createProject(actor(fixture.human1), {
      name: 'Roles',
      memberUserIds: [fixture.human2, fixture.agentA],
    });
    const projectId = created.project.project.id;

    await expectAppError(
      services.project.changeMemberRole(actor(fixture.human1), projectId, fixture.human1, 'member'),
      'CONFLICT',
    );
    await expectSqlError(
      services.db.begin(async (tx) => {
        await tx`
          update project_members set role = 'member'
          where project_id = ${projectId} and user_id = ${fixture.human1}
        `;
      }),
      '23514',
      'project_at_least_one_owner',
    );

    await services.project.changeMemberRole(actor(fixture.human1), projectId, fixture.human2, 'admin');
    await expectAppError(
      services.project.changeMemberRole(actor(fixture.human2), projectId, fixture.human1, 'member'),
      'FORBIDDEN',
    );
    await expectAppError(
      services.project.changeMemberRole(actor(fixture.human2), projectId, fixture.agentA, 'owner'),
      'FORBIDDEN',
    );
    const owner = await services.project.changeMemberRole(
      actor(fixture.human1),
      projectId,
      fixture.agentA,
      'admin',
    );
    expect(owner.role).toBe('admin');
  });

});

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
