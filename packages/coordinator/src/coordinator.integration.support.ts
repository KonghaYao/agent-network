import { AppError, type ActorPrincipal, type ErrorCode } from '@webots/contracts';
import { createDb, type Db } from '@webots/db';
import { createNetworkService, createTaskAssignmentPort, type NetworkService } from '@webots/network';
import { createBoardService, type BoardService } from '@webots/board';
import { createProjectService, type ProjectService } from '@webots/project';
import { createCoordinatorService, type CoordinatorService } from './service.ts';

export const ORG_ID = 'mbprd6p0bkvy';
export const TOKEN_SECRET = 'test-coordinator-secret-0123456789abcdef';
export const OTHER_TOKEN_SECRET = 'other-coordinator-secret-0123456789abcdef';

export interface Fixture {
  readonly human1: string;
  readonly human2: string;
  readonly human3: string;
  readonly outsider: string;
  readonly agentA: string;
}

export interface Services {
  readonly db: Db;
  readonly network: NetworkService;
  readonly project: ProjectService;
  readonly board: BoardService;
  readonly coordinator: CoordinatorService;
}

export function createServices(db: Db): Services {
  const network = createNetworkService(db);
  return {
    db,
    network,
    project: createProjectService(db, network),
    board: createBoardService(db, { assignments: createTaskAssignmentPort() }),
    coordinator: createCoordinatorService(db, network, { tokenSecret: TOKEN_SECRET }),
  };
}

export function actor(userId: string, kind: 'human' | 'agent' = 'human'): ActorPrincipal {
  return {
    userId,
    organizationId: ORG_ID,
    kind,
    scopes: ['network:read', 'network:write', 'task:read', 'task:write'],
  };
}

export async function openTestDatabase(url: string, expectedName: string): Promise<Db> {
  const bootstrap = createDb(url, { max: 1, searchPath: 'public' });
  try {
    const rows = (await bootstrap`select current_database() as name`) as unknown as {
      name: string;
    }[];
    if (rows[0]?.name !== expectedName) {
      throw new Error(`refusing to reset a database other than ${expectedName}`);
    }
    await bootstrap.unsafe('drop schema if exists webots cascade');
    await bootstrap.unsafe('create schema webots');
  } finally {
    await bootstrap.end({ timeout: 2 });
  }
  return createDb(url, { max: 12 });
}

export async function seedFixture(db: Db): Promise<Fixture> {
  const human1 = crypto.randomUUID();
  const human2 = crypto.randomUUID();
  const human3 = crypto.randomUUID();
  const outsider = crypto.randomUUID();
  const agentA = crypto.randomUUID();

  await db.begin(async (tx) => {
    await tx`
      insert into organizations (id, name, status, synced_at)
      values (${ORG_ID}, 'Coordinator Test', 'active', now())
    `;
    await tx`
      insert into users (id, kind, display_name, status, default_organization_id)
      values
        (${human1}, 'human', 'Human One', 'active', ${ORG_ID}),
        (${human2}, 'human', 'Human Two', 'active', ${ORG_ID}),
        (${human3}, 'human', 'Human Three', 'active', ${ORG_ID}),
        (${outsider}, 'human', 'Outsider', 'active', null),
        (${agentA}, 'agent', 'Agent A', 'active', ${ORG_ID})
    `;
    await tx`
      insert into organization_members (organization_id, user_id, roles, status, synced_at)
      values
        (${ORG_ID}, ${human1}, array['Owner'], 'active', now()),
        (${ORG_ID}, ${human2}, array['Member'], 'active', now()),
        (${ORG_ID}, ${human3}, array['Member'], 'active', now()),
        (${ORG_ID}, ${agentA}, array['Agent'], 'active', now())
    `;
  });

  return { human1, human2, human3, outsider, agentA };
}

export interface ProjectResult {
  readonly projectId: string;
  readonly roomId: string | null;
}

export async function createProject(
  services: Services,
  fixture: Fixture,
  options: {
    readonly name?: string;
    readonly members?: readonly string[];
    readonly group?: boolean;
    readonly linkRoomId?: string;
  } = {},
): Promise<ProjectResult> {
  const members = options.members ?? [];
  const created = await services.project.createProject(actor(fixture.human1), {
    name: options.name ?? 'Coordinator project',
    memberUserIds: [...members],
    ...(options.group === true
      ? { createGroup: { title: 'Project room', memberUserIds: [...members] } }
      : {}),
    ...(options.linkRoomId === undefined ? {} : { linkRoomId: options.linkRoomId }),
  });
  return {
    projectId: created.project.project.id,
    roomId: created.project.rooms[0]?.roomId ?? null,
  };
}

export async function addUser(
  db: Db,
  kind: 'human' | 'agent',
  name: string,
): Promise<string> {
  const id = crypto.randomUUID();
  await db`
    insert into users (id, kind, display_name, status, default_organization_id)
    values (${id}, ${kind}, ${name}, 'active', ${ORG_ID})
  `;
  return id;
}

export async function expectAppError(
  promise: Promise<unknown>,
  code: ErrorCode,
): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.code !== code) {
      throw new Error(`expected AppError ${code}, received ${error.code}`);
    }
    return error;
  }
  throw new Error(`expected AppError ${code}`);
}

export async function expectSqlError(
  promise: Promise<unknown>,
  code: string,
  constraint: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const candidate = error as { code?: string; constraint_name?: string };
    if (candidate.code !== code) {
      throw new Error(`expected SQL error ${code}, received ${candidate.code ?? 'none'}`);
    }
    if (candidate.constraint_name !== constraint) {
      throw new Error(
        `expected constraint ${constraint}, received ${candidate.constraint_name ?? 'none'}`,
      );
    }
    return;
  }
  throw new Error(`expected SQL error ${code} ${constraint}`);
}
