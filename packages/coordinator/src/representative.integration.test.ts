import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { ActorPrincipal } from '@webots/contracts';
import { runMigrations, type Db } from '@webots/db';
import { createBoardService, type BoardService } from '../../board/src/index.ts';
import { createTaskAssignmentPort } from '@webots/network';
import {
  listAccessibleLibraries,
  loadProjectLibrary,
  requireLibraryWriter,
} from '../../files/src/access.ts';
import { coordinatorPrincipal } from './token.ts';
import {
  actor,
  createProject,
  createServices,
  expectAppError,
  openTestDatabase,
  ORG_ID,
  seedFixture,
  type Fixture,
  type Services,
} from './coordinator.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_representative_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

interface Harness {
  readonly services: Services;
  readonly board: BoardService;
  readonly fixture: Fixture;
  readonly projectA: string;
  readonly groupA: string;
  readonly projectB: string;
  readonly groupB: string;
  readonly binding: Awaited<ReturnType<Services['coordinator']['ensureBinding']>>['binding'];
  readonly token: string;
}

let services: Services | undefined;
let board: BoardService | undefined;

function requireServices(): Services {
  if (services === undefined) throw new Error('database is not initialized');
  return services;
}

function requireBoard(): BoardService {
  if (board === undefined) throw new Error('board is not initialized');
  return board;
}

async function makeHarness(): Promise<Harness> {
  const current = requireServices();
  const fixture = await seedFixture(current.db);
  const projectA = await createProject(current, fixture, {
    name: 'Representative A',
    members: [fixture.human2],
    group: true,
  });
  const projectB = await createProject(current, fixture, {
    name: 'Representative B',
    members: [fixture.human2],
    group: true,
  });
  if (projectA.roomId === null || projectB.roomId === null) {
    throw new Error('project groups missing');
  }

  const binding = (
    await current.coordinator.ensureBinding(projectA.projectId, fixture.human1)
  ).binding;
  // ensureBinding already adds the Coordinator to the linked project A group.
  // The Coordinator is deliberately a member of the other project's group; the
  // binding project scope still has to hide it.
  await current.db`
    insert into project_members (project_id, user_id, role)
    values (${projectB.projectId}, ${binding.coordinatorUserId}, 'member')
  `;
  await current.network.rooms.addMember(
    actor(fixture.human1),
    projectB.roomId,
    binding.coordinatorUserId,
  );

  const token = current.coordinator.mintToken(binding);
  return {
    services: current,
    board: requireBoard(),
    fixture,
    projectA: projectA.projectId,
    groupA: projectA.roomId,
    projectB: projectB.projectId,
    groupB: projectB.roomId,
    binding,
    token,
  };
}

async function representative(
  harness: Harness,
): Promise<{ principal: ActorPrincipal; readOnlyScopes: boolean }> {
  const context = await harness.services.coordinator.verifyToken(harness.token);
  return {
    principal: coordinatorPrincipal(context),
    readOnlyScopes: context.effectiveRole === 'viewer',
  };
}

async function promoteSecondOwner(harness: Harness): Promise<void> {
  await harness.services.db`
    update project_members set role = 'owner'
    where project_id = ${harness.projectA} and user_id = ${harness.fixture.human2}
  `;
}

async function createLibrary(
  db: Db,
  projectId: string,
): Promise<string> {  const rows = (await db`
    insert into file_spaces (
      organization_id, project_id, purpose, acd_space_id, template,
      status, request_key, ready_at
    ) values (
      ${ORG_ID}, ${projectId}, 'library', ${`acd-${crypto.randomUUID()}`},
      ${['Research']}, 'ready', ${crypto.randomUUID()}, now()
    )
    returning id
  `) as unknown as { id: string }[];
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('library insert failed');
  return id;
}

describeDb('representative scope (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const db = await openTestDatabase(TEST_URL, 'webots_representative_test');
    await runMigrations(db);
    services = createServices(db);
    board = createBoardService(db, {
      assignments: createTaskAssignmentPort(),
    });
  });

  afterAll(async () => {
    await services?.db.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await requireServices().db.unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('project role is the lower of Coordinator and requester, with viewer scopes', async () => {
    const harness = await makeHarness();
    const { principal, readOnlyScopes } = await representative(harness);
    expect(principal.representative?.bindingId).toBe(harness.binding.id);

    const { loadProjectAccess } = await import('@webots/project');
    const memberAccess = await harness.services.db.begin((tx) =>
      loadProjectAccess(
        tx,
        harness.binding.coordinatorUserId,
        ORG_ID,
        harness.projectA,
        false,
        principal.representative ?? null,
      ),
    );
    expect(memberAccess.role).toBe('member');
    expect(readOnlyScopes).toBe(false);

    await promoteSecondOwner(harness);
    await harness.services.db`
      update project_members set role = 'viewer'
      where project_id = ${harness.projectA} and user_id = ${harness.fixture.human1}
    `;
    const viewer = await representative(harness);
    expect(viewer.readOnlyScopes).toBe(true);
    expect(viewer.principal.scopes).toEqual(['network:read', 'task:read', 'file:read']);
    const viewerAccess = await harness.services.db.begin((tx) =>
      loadProjectAccess(
        tx,
        harness.binding.coordinatorUserId,
        ORG_ID,
        harness.projectA,
        false,
        viewer.principal.representative ?? null,
      ),
    );
    expect(viewerAccess.role).toBe('viewer');
  });

  test('cross-project project reads are FORBIDDEN and listProjects is narrowed', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    await expectAppError(
      harness.services.project.getProject(principal, harness.projectB),
      'FORBIDDEN',
    );
    await expectAppError(
      harness.services.project.createProject(principal, { name: 'Escalation project' }),
      'FORBIDDEN',
    );
    const projects = await harness.services.project.listProjects(principal);
    expect(projects.map((project) => project.id)).toEqual([harness.projectA]);
  });

  test('own binding direct room is readable; another direct chat is NOT_FOUND', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    const own = await harness.services.network.rooms.getRoom(
      principal,
      harness.binding.directRoomId,
    );
    expect(own.id).toBe(harness.binding.directRoomId);

    const privateRoom = await harness.services.network.rooms.createDirect(
      actor(harness.fixture.human1),
      { peerUserId: harness.fixture.human2 },
    );
    await expectAppError(
      harness.services.network.rooms.getRoom(principal, privateRoom.id),
      'NOT_FOUND',
    );
    const rooms = await harness.services.network.rooms.listRooms(principal, {});
    expect(rooms.map((room) => room.id)).not.toContain(privateRoom.id);
  });

  test('group rooms require both requester membership and the binding project link', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);

    const linked = await harness.services.network.rooms.getRoom(principal, harness.groupA);
    expect(linked.id).toBe(harness.groupA);

    const unlinked = await harness.services.network.rooms.createGroup(
      actor(harness.fixture.human1),
      {
        title: 'Unlinked project room',
        memberUserIds: [
          harness.fixture.human2,
          harness.binding.coordinatorUserId,
        ],
      },
    );
    await expectAppError(
      harness.services.network.rooms.getRoom(principal, unlinked.id),
      'NOT_FOUND',
    );

    const requesterAbsent = await harness.services.network.rooms.createGroup(
      actor(harness.fixture.human2),
      { title: 'Requester absent', memberUserIds: [harness.binding.coordinatorUserId] },
    );
    await harness.services.db`
      insert into project_rooms (project_id, room_id, linked_by)
      values (${harness.projectA}, ${requesterAbsent.id}, ${harness.fixture.human1})
    `;
    await expectAppError(
      harness.services.network.rooms.getRoom(principal, requesterAbsent.id),
      'NOT_FOUND',
    );

    await expectAppError(
      harness.services.network.rooms.getRoom(principal, harness.groupB),
      'NOT_FOUND',
    );
  });

  test('room list follows requester unread and history boundaries', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    await harness.services.network.messages.sendMessage(
      actor(harness.fixture.human1),
      harness.groupA,
      { clientMessageId: crypto.randomUUID(), body: 'boundary-one' },
    );
    await harness.services.network.messages.sendMessage(
      actor(harness.fixture.human1),
      harness.groupA,
      { clientMessageId: crypto.randomUUID(), body: 'boundary-two' },
    );
    const sequences = (await harness.services.db`
      select room_seq from messages
      where room_id = ${harness.groupA}
      order by room_seq
    `) as unknown as { room_seq: string }[];
    expect(sequences).toHaveLength(2);
    await harness.services.db`
      update room_memberships set readable_from_seq = 2
      where room_id = ${harness.groupA} and user_id = ${harness.fixture.human1}
    `;

    const page = await harness.services.network.messages.listMessages(
      principal,
      harness.groupA,
      {},
    );
    expect(page.messages.map((message) => message.body)).toEqual(['boundary-two']);
  });

  test('search uses requester contacts and never reads unrelated rooms', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    const privateRoom = await harness.services.network.rooms.createDirect(
      actor(harness.fixture.human1),
      { peerUserId: harness.fixture.human2 },
    );
    await harness.services.network.messages.sendMessage(
      actor(harness.fixture.human1),
      privateRoom.id,
      { clientMessageId: crypto.randomUUID(), body: 'private-secret-X' },
    );
    await harness.services.db`
      insert into contact_links (owner_user_id, contact_user_id)
      values
        (${harness.fixture.human1}, ${harness.fixture.human2}),
        (${harness.fixture.human1}, ${harness.fixture.outsider}),
        (${harness.fixture.human2}, ${harness.fixture.human3})
    `;

    const contacts = await harness.services.network.search.search(principal, {
      query: 'Human',
      scopes: ['contacts'],
    });
    expect(contacts.contacts.map((hit) => hit.userId)).toEqual([harness.fixture.human2]);

    const rooms = await harness.services.network.search.search(principal, {
      query: 'Project',
      scopes: ['rooms'],
    });
    const roomIds = rooms.rooms.map((hit) => hit.roomId);
    expect(roomIds).toContain(harness.groupA);
    expect(roomIds).not.toContain(privateRoom.id);
    expect(roomIds).not.toContain(harness.groupB);

    const messages = await harness.services.network.search.search(principal, {
      query: 'private-secret-X',
      scopes: ['messages'],
    });
    expect(messages.messages).toEqual([]);

    // The new server-side search uses the same representative boundary.
    const serverSearch = await harness.services.network.messageSearch.search(
      principal,
      harness.groupA,
      { query: 'private-secret-X', scope: 'all' },
    );
    expect(serverSearch.hits).toEqual([]);
    await expectAppError(
      harness.services.network.messageSearch.search(principal, privateRoom.id, {
        query: 'private-secret-X',
        scope: 'room',
      }),
      'NOT_FOUND',
    );
  });

  test('representative message and task writes keep Coordinator authorship and on_behalf', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    const sent = await harness.services.network.messages.sendMessage(
      principal,
      harness.groupA,
      { clientMessageId: crypto.randomUUID(), body: 'on behalf group message' },
    );
    const message = sent.message;
    expect(message?.senderUserId).toBe(harness.binding.coordinatorUserId);

    const messageEvents = (await harness.services.db`
      select actor_user_id, on_behalf_of_user_id
      from events
      where type = 'room.message.created' and entity_id = ${message?.id}
      limit 1
    `) as unknown as {
      actor_user_id: string;
      on_behalf_of_user_id: string | null;
    }[];
    expect(messageEvents[0]).toEqual({
      actor_user_id: harness.binding.coordinatorUserId,
      on_behalf_of_user_id: harness.fixture.human1,
    });

    const created = await harness.board.tasks.createTask(principal, harness.projectA, {
      title: 'Representative task',
    });
    expect(created.task.createdBy).toBe(harness.binding.coordinatorUserId);
    const taskEvents = (await harness.services.db`
      select actor_user_id, on_behalf_of_user_id
      from events
      where type = 'board.task.created' and entity_id = ${created.task.id}
      limit 1
    `) as unknown as {
      actor_user_id: string;
      on_behalf_of_user_id: string | null;
    }[];
    expect(taskEvents[0]).toEqual({
      actor_user_id: harness.binding.coordinatorUserId,
      on_behalf_of_user_id: harness.fixture.human1,
    });
    const activity = (await harness.services.db`
      select actor_user_id, ref from activity
      where task_id = ${created.task.id} and action = 'board.task.created'
      limit 1
    `) as unknown as {
      actor_user_id: string;
      ref: { onBehalfOfUserId?: string };
    }[];
    expect(activity[0]?.actor_user_id).toBe(harness.binding.coordinatorUserId);
    expect(activity[0]?.ref.onBehalfOfUserId).toBe(harness.fixture.human1);

    const direct = await harness.services.network.messages.sendMessage(
      principal,
      harness.binding.directRoomId,
      { clientMessageId: crypto.randomUUID(), body: 'on behalf direct message' },
    );
    const directEvents = (await harness.services.db`
      select actor_user_id, on_behalf_of_user_id
      from events
      where type = 'room.message.created' and entity_id = ${direct.message?.id}
      limit 1
    `) as unknown as {
      actor_user_id: string;
      on_behalf_of_user_id: string | null;
    }[];
    expect(directEvents[0]?.on_behalf_of_user_id).toBe(harness.fixture.human1);
  });

  test('tasks from another project are NOT_FOUND; project tasks are visible', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    const ownTask = await harness.board.tasks.createTask(
      actor(harness.fixture.human1),
      harness.projectA,
      { title: 'A task' },
    );
    const otherTask = await harness.board.tasks.createTask(
      actor(harness.fixture.human1),
      harness.projectB,
      { title: 'B task' },
    );

    const visible = await harness.board.queries.getTask(principal, ownTask.task.id);
    expect(visible.id).toBe(ownTask.task.id);
    await expectAppError(
      harness.board.queries.getTask(principal, otherTask.task.id),
      'NOT_FOUND',
    );
  });

  test('file libraries are narrowed to the binding project and requester membership', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    const libraryA = await createLibrary(harness.services.db, harness.projectA);
    await createLibrary(harness.services.db, harness.projectB);

    const listed = await harness.services.db.begin((tx) =>
      listAccessibleLibraries(
        tx,
        harness.binding.coordinatorUserId,
        ORG_ID,
        principal.representative ?? null,
      ),
    );
    expect(listed.map((item) => item.space.id)).toEqual([libraryA]);

    await expectAppError(
      harness.services.db.begin((tx) =>
        loadProjectLibrary(
          tx,
          harness.binding.coordinatorUserId,
          ORG_ID,
          harness.projectB,
          false,
          principal.representative ?? null,
        ),
      ),
      'FORBIDDEN',
    );

    await promoteSecondOwner(harness);
    await harness.services.db`
      update room_memberships set left_at = now()
      where room_id = ${harness.groupA} and user_id = ${harness.fixture.human1}
    `;
    await harness.services.db`
      update project_members set removed_at = now()
      where project_id = ${harness.projectA}
        and user_id = ${harness.fixture.human1}
    `;
    await expectAppError(
      harness.services.db.begin((tx) =>
        loadProjectLibrary(
          tx,
          harness.binding.coordinatorUserId,
          ORG_ID,
          harness.projectA,
          false,
          principal.representative ?? null,
        ),
      ),
      'NOT_FOUND',
    );
  });

  test('viewer effective role rejects task, message and file writes', async () => {
    const harness = await makeHarness();
    await createLibrary(harness.services.db, harness.projectA);
    const seededTask = await harness.board.tasks.createTask(
      actor(harness.fixture.human1),
      harness.projectA,
      { title: 'Readable task' },
    );
    await promoteSecondOwner(harness);
    await harness.services.db`
      update project_members set role = 'viewer'
      where project_id = ${harness.projectA} and user_id = ${harness.fixture.human1}
    `;
    const { principal, readOnlyScopes } = await representative(harness);
    expect(readOnlyScopes).toBe(true);

    const readable = await harness.board.queries.getTask(principal, seededTask.task.id);
    expect(readable.id).toBe(seededTask.task.id);

    await expectAppError(
      harness.board.tasks.createTask(principal, harness.projectA, {
        title: 'Viewer write',
      }),
      'FORBIDDEN',
    );
    await expectAppError(
      harness.services.network.messages.sendMessage(principal, harness.groupA, {
        clientMessageId: crypto.randomUUID(),
        body: 'viewer write',
      }),
      'FORBIDDEN',
    );
    await expectAppError(
      harness.services.network.rooms.addMember(
        principal,
        harness.groupA,
        harness.fixture.human3,
      ),
      'FORBIDDEN',
    );

    const library = await harness.services.db.begin((tx) =>
      loadProjectLibrary(
        tx,
        harness.binding.coordinatorUserId,
        ORG_ID,
        harness.projectA,
        false,
        principal.representative ?? null,
      ),
    );
    expect(library.role).toBe('viewer');
    expect(() => requireLibraryWriter(library)).toThrow();
  });

  test('requester removal fails closed on the next token verification and stale principal', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    await promoteSecondOwner(harness);
    await harness.services.db`
      update room_memberships set left_at = now()
      where room_id = ${harness.groupA} and user_id = ${harness.fixture.human1}
    `;
    await harness.services.db`
      update project_members set removed_at = now()
      where project_id = ${harness.projectA} and user_id = ${harness.fixture.human1}
    `;

    await expectAppError(
      harness.services.coordinator.verifyToken(harness.token),
      'FORBIDDEN',
    );
    await expectAppError(
      harness.services.project.getProject(principal, harness.projectA),
      'NOT_FOUND',
    );
  });

  test('requester organization removal and project archiving fail closed', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);

    await harness.services.db`
      update organization_members set status = 'revoked'
      where organization_id = ${ORG_ID} and user_id = ${harness.fixture.human1}
    `;
    await expectAppError(
      harness.services.coordinator.verifyToken(harness.token),
      'FORBIDDEN',
    );

    await harness.services.db`
      update organization_members set status = 'active'
      where organization_id = ${ORG_ID} and user_id = ${harness.fixture.human1}
    `;
    await harness.services.db`
      update projects set status = 'archived' where id = ${harness.projectA}
    `;
    await expectAppError(
      harness.services.coordinator.verifyToken(harness.token),
      'FORBIDDEN',
    );
    await expectAppError(
      harness.services.project.getProject(principal, harness.projectA),
      'NOT_FOUND',
    );
  });

  test('Coordinator project removal fails closed', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    await harness.services.db`
      update room_memberships set left_at = now()
      where room_id = ${harness.groupA}
        and user_id = ${harness.binding.coordinatorUserId}
    `;
    await harness.services.db`
      update project_members set removed_at = now()
      where project_id = ${harness.projectA}
        and user_id = ${harness.binding.coordinatorUserId}
    `;

    await expectAppError(
      harness.services.coordinator.verifyToken(harness.token),
      'FORBIDDEN',
    );
    await expectAppError(
      harness.services.project.getProject(principal, harness.projectA),
      'NOT_FOUND',
    );
  });

  test('paused and revoked bindings are rejected immediately', async () => {
    const harness = await makeHarness();
    await harness.services.coordinator.pauseBinding(
      harness.binding.id,
      harness.fixture.human1,
      'test pause',
    );
    await expectAppError(
      harness.services.coordinator.verifyToken(harness.token),
      'FORBIDDEN',
    );

    await harness.services.coordinator.resumeBinding(
      harness.binding.id,
      harness.fixture.human1,
    );
    const resumed = await harness.services.coordinator.verifyToken(harness.token);
    expect(resumed.binding.status).toBe('active');

    await harness.services.coordinator.revokeBinding(
      harness.binding.id,
      harness.fixture.human1,
      'test revoke',
    );
    await expectAppError(
      harness.services.coordinator.verifyToken(harness.token),
      'FORBIDDEN',
    );
  });

  test('search and room list return no direct chats for the requester other than the binding room', async () => {
    const harness = await makeHarness();
    const { principal } = await representative(harness);
    const other = await harness.services.network.rooms.createDirect(
      actor(harness.fixture.human1),
      { peerUserId: harness.fixture.human2 },
    );
    await harness.services.network.messages.sendMessage(
      actor(harness.fixture.human1),
      other.id,
      { clientMessageId: crypto.randomUUID(), body: 'other direct secret' },
    );
    const listing = await harness.services.network.rooms.listRoomsPage(principal, {
      limit: 50,
    });
    expect(listing.rooms.map((room) => room.id)).not.toContain(other.id);
    expect(listing.rooms.map((room) => room.id)).toContain(
      harness.binding.directRoomId,
    );

    const search = await harness.services.network.search.search(principal, {
      query: 'other direct secret',
      scopes: ['messages'],
    });
    expect(search.messages).toEqual([]);
  });
});
