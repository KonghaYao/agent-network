import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ActorPrincipal } from '@webots/contracts';
import { createDb, runMigrations, type Db } from '@webots/db';
import { createLogger } from '@webots/kernel';
import { createNetworkService, type NetworkService } from '@webots/network';
import { createProjectService, type ProjectService } from '@webots/project';
import {
  AcdError,
  createFileService,
  type AcdEntry,
  type AcdEntryPage,
  type AcdFile,
  type AcdPort,
  type AcdSearchPage,
  type AcdShareCreated,
  type AcdSpace,
  type AcdVersion,
  type AcdVersionPage,
  type AcdWriteInput,
  type AcdWriteResult,
  type FileService,
} from './index.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_files_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;
const ORG_ID = 'files-test-org';

class FakeAcd implements AcdPort {
  readonly spaces = new Map<string, AcdSpace>();
  readonly requests = new Map<string, AcdSpace>();
  readonly grants: { spaceId: string; userId: string; role: string }[] = [];
  failCreate = false;

  async createSpace(input: {
    requestId: string;
    name: string;
    mode: 'free' | 'fixed';
    folders?: readonly string[];
  }): Promise<AcdSpace> {
    if (this.failCreate) throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    const replayed = this.requests.get(input.requestId);
    if (replayed !== undefined) return replayed;
    const space: AcdSpace = {
      id: crypto.randomUUID(),
      name: input.name,
      mode: input.mode,
      folders: [...(input.folders ?? [])],
      createdAt: new Date().toISOString(),
    };
    this.spaces.set(space.id, space);
    this.requests.set(input.requestId, space);
    return space;
  }

  async listServiceSpaces(): Promise<readonly AcdSpace[]> {
    return [...this.spaces.values()];
  }

  async grantRole(spaceId: string, userId: string, role: 'reader' | 'writer' | 'owner') {
    this.grants.push({ spaceId, userId, role });
  }

  async ready(): Promise<boolean> {
    return true;
  }

  async revokeGrant(): Promise<void> {
    throw new Error('not used');
  }
  async createShare(): Promise<AcdShareCreated> {
    throw new Error('not used');
  }
  async revokeShare(): Promise<void> {
    throw new Error('not used');
  }
  async readShared(): Promise<never> {
    throw new Error('not used');
  }
  async getFile(): Promise<AcdFile> {
    throw new Error('not used');
  }
  async getVersion(): Promise<AcdVersion> {
    throw new Error('not used');
  }
  async readVersion(): Promise<never> {
    throw new Error('not used');
  }
  async listEntries(): Promise<AcdEntryPage> {
    throw new Error('not used');
  }
  async resolveEntry(): Promise<AcdEntry> {
    throw new Error('not used');
  }
  async listVersions(): Promise<AcdVersionPage> {
    throw new Error('not used');
  }
  async search(): Promise<AcdSearchPage> {
    throw new Error('not used');
  }
  async write(_userId: string, _spaceId: string, _input: AcdWriteInput): Promise<AcdWriteResult> {
    throw new Error('not used');
  }
  async patchFile(): Promise<AcdFile> {
    throw new Error('not used');
  }
}

let db: Db;
let network: NetworkService;
let project: ProjectService;
let files: FileService;
let acd: FakeAcd;
let human1: string;
let human2: string;
let outsider: string;

function actor(userId: string): ActorPrincipal {
  return {
    userId,
    organizationId: ORG_ID,
    kind: 'human',
    scopes: ['file:read', 'file:write', 'network:read', 'network:write', 'task:read', 'task:write'],
  };
}

describeDb('project libraries (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const bootstrap = createDb(TEST_URL, { max: 1, searchPath: 'public' });
    try {
      const rows = (await bootstrap`select current_database() as name`) as unknown as {
        name: string;
      }[];
      if (rows[0]?.name !== 'webots_files_test') {
        throw new Error('refusing to reset a database other than webots_files_test');
      }
      await bootstrap.unsafe('drop schema if exists webots cascade');
      await bootstrap.unsafe('create schema webots');
    } finally {
      await bootstrap.end({ timeout: 2 });
    }
    db = createDb(TEST_URL, { max: 10 });
    const migrated = await runMigrations(db);
    expect(migrated.applied).toContain('0002_files.sql');
    expect(migrated.applied).toContain('0006_file_refs_foreign_keys.sql');

    human1 = crypto.randomUUID();
    human2 = crypto.randomUUID();
    outsider = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`
        insert into organizations (id, name, status, synced_at)
        values (${ORG_ID}, 'Files Test', 'active', now())
      `;
      await tx`
        insert into users (id, kind, display_name, status, default_organization_id)
        values
          (${human1}, 'human', 'Human One', 'active', ${ORG_ID}),
          (${human2}, 'human', 'Human Two', 'active', ${ORG_ID}),
          (${outsider}, 'human', 'Outsider', 'active', null)
      `;
      await tx`
        insert into organization_members (organization_id, user_id, roles, status, synced_at)
        values
          (${ORG_ID}, ${human1}, array['Owner'], 'active', now()),
          (${ORG_ID}, ${human2}, array['Member'], 'active', now())
      `;
    });
    network = createNetworkService(db);
    acd = new FakeAcd();
    files = createFileService(db, acd, {
      logger: createLogger({ service: 'files-test', sink: () => undefined }),
    });
    project = createProjectService(db, network, { library: files.spaces });
  });

  afterAll(async () => {
    await db?.end({ timeout: 4 });
  });

  test('project creation provisions one library, grants members and replays', async () => {
    const created = await project.createProject(actor(human1), {
      name: 'Alpha',
      memberUserIds: [human2],
      requestId: 'files-create-alpha',
    });
    const projectId = created.project.project.id;
    const rows = (await db`
      select id, status, acd_space_id, request_key, template from file_spaces
      where project_id = ${projectId}
    `) as unknown as {
      id: string;
      status: string;
      acd_space_id: string;
      request_key: string;
      template: string[];
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('ready');
    expect(rows[0]?.acd_space_id).toBeTruthy();
    expect(rows[0]?.template).toEqual(['/Research', '/Decisions', '/Deliverables']);
    expect(acd.spaces.size).toBe(1);
    expect(acd.grants.map((grant) => grant.userId).sort()).toEqual([human1, human2].sort());
    expect(acd.grants.every((grant) => grant.role === 'writer')).toBe(true);

    const replay = await project.createProject(actor(human1), {
      name: 'Alpha',
      memberUserIds: [human2],
      requestId: 'files-create-alpha',
    });
    expect(replay.replayed).toBe(true);
    expect(acd.spaces.size).toBe(1);
    const count = (await db`
      select count(*)::int as count from file_spaces where project_id = ${projectId}
    `) as unknown as { count: number }[];
    expect(count[0]?.count).toBe(1);
  });

  test('ACD failure leaves error, retry reuses the request key and becomes ready', async () => {
    acd.failCreate = true;
    const created = await project.createProject(actor(human1), {
      name: 'Beta',
      requestId: 'files-create-beta',
    });
    const projectId = created.project.project.id;
    const failed = (await db`
      select status, acd_space_id, last_error from file_spaces where project_id = ${projectId}
    `) as unknown as { status: string; acd_space_id: string | null; last_error: string | null }[];
    expect(failed[0]?.status).toBe('error');
    expect(failed[0]?.acd_space_id).toBeNull();
    expect(failed[0]?.last_error).not.toBeNull();
    expect(acd.spaces.size).toBe(1);

    acd.failCreate = false;
    const ready = await files.retryProvision(actor(human1), projectId);
    expect(ready.status).toBe('ready');
    expect(acd.spaces.size).toBe(2);
    expect(acd.requests.size).toBe(2);
  });

  test('non-members see nothing and duplicate library rows are rejected', async () => {
    const list = await files.listSpaces(actor(human1));
    expect(list.spaces).toHaveLength(2);
    await expect(files.listSpaces(actor(outsider))).resolves.toEqual({ spaces: [] });

    const projectId = list.spaces[0]?.projectId;
    expect(projectId).toBeTruthy();
    await expectCode(
      files.list(actor(outsider), { projectId: projectId as string }),
      'NOT_FOUND',
    );

    const library = list.spaces[0];
    await expectCode(
      db`
        insert into file_spaces (organization_id, project_id, purpose, template, status, request_key)
        values (${ORG_ID}, ${projectId as string}, 'library', array['/Research'], 'provisioning', ${crypto.randomUUID()})
      `,
      '23505',
    );
    if (library !== undefined) {
      const otherProject = list.spaces[1]?.projectId;
      expect(otherProject).toBeTruthy();
      const acdRows = (await db`
        select acd_space_id from file_spaces where project_id = ${library.projectId as string}
      `) as unknown as { acd_space_id: string }[];
      await expectCode(
        db`update file_spaces set acd_space_id = ${acdRows[0]?.acd_space_id as string} where project_id = ${otherProject as string}`,
        '23505',
      );
    }
  });

  test('file refs enforce the pinned version key and author FK', async () => {
    const rows = (await db`
      select id, acd_space_id from file_spaces where purpose = 'library' order by created_at limit 1
    `) as unknown as { id: string; acd_space_id: string }[];
    const space = rows[0];
    if (space === undefined) throw new Error('missing file space');
    const ref = {
      spaceId: space.id,
      fileId: 'file-1',
      versionId: 'version-1',
      sha: 'a'.repeat(64),
    };
    await db`
      insert into file_refs (
        space_id, acd_file_id, acd_version_id, path, name, mime_type, size_bytes,
        author_user_id, version_seq, sha256
      ) values (
        ${ref.spaceId}, ${ref.fileId}, ${ref.versionId}, '/Research/notes.md',
        'notes.md', 'text/markdown', 12, ${human1}, 1, ${ref.sha}
      )
    `;
    await expectCode(
      db`
        insert into file_refs (
          space_id, acd_file_id, acd_version_id, path, name, mime_type, size_bytes,
          author_user_id, version_seq, sha256
        ) values (
          ${ref.spaceId}, ${ref.fileId}, ${ref.versionId}, '/Research/other.md',
          'other.md', 'text/markdown', 12, ${human1}, 1, ${ref.sha}
        )
      `,
      '23505',
    );
    await expectCode(
      db`
        insert into file_refs (
          space_id, acd_file_id, acd_version_id, path, name, mime_type, size_bytes,
          author_user_id, version_seq, sha256
        ) values (
          ${ref.spaceId}, 'file-2', 'version-2', '/Research/notes.md',
          'notes.md', 'text/markdown', 12, ${crypto.randomUUID()}, 1, ${ref.sha}
        )
      `,
      '23503',
    );
  });

  test('file tools require the file scope', async () => {
    const withoutScope: ActorPrincipal = {
      userId: human1,
      organizationId: ORG_ID,
      kind: 'human',
      scopes: ['network:read'],
    };
    await expectCode(files.listSpaces(withoutScope), 'FORBIDDEN');
  });
});

async function expectCode(work: unknown, code: string): Promise<void> {
  try {
    await (work as Promise<unknown>);
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error(`expected failure code ${code}`);
}
