import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ActorPrincipal } from '@webots/contracts';
import { createDb, runMigrations, type Db } from '@webots/db';
import { createLogger } from '@webots/kernel';
import { createNetworkService, type NetworkService } from '@webots/network';
import { createProjectService, type ProjectService } from '@webots/project';
import { createHash } from 'node:crypto';
import {
  AcdError,
  assertTaskFileRefBelongsToProject,
  createFileService,
  type AcdEntry,
  type AcdEntryPage,
  type AcdFile,
  type AcdGrant,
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

interface StoredVersion {
  readonly fileId: string;
  readonly version: AcdVersion;
  readonly data: Uint8Array;
}

interface StoredFile {
  file: AcdFile;
  readonly versions: StoredVersion[];
}

class FakeAcd implements AcdPort {
  readonly spaces = new Map<string, AcdSpace>();
  readonly requests = new Map<string, AcdSpace>();
  readonly grants: { spaceId: string; userId: string; role: string }[] = [];
  readonly grantMap = new Map<string, { spaceId: string; userId: string; role: string }>();
  readonly files = new Map<string, StoredFile>();
  failCreate = false;
  failGrants = false;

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
    if (this.failGrants) throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    const grant = { spaceId, userId, role };
    this.grants.push(grant);
    this.grantMap.set(`${spaceId}:${userId}`, grant);
  }

  async listGrants(spaceId: string): Promise<readonly AcdGrant[]> {
    if (this.failGrants) throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    return [...this.grantMap.values()]
      .filter((grant) => grant.spaceId === spaceId)
      .map((grant) => ({
        actorId: `wb_${grant.userId}`,
        spaceId,
        role: grant.role as 'reader' | 'writer' | 'owner',
        createdAt: new Date().toISOString(),
      }))
      .sort((left, right) => left.actorId.localeCompare(right.actorId));
  }

  roleFor(spaceId: string, userId: string): string | undefined {
    return this.grantMap.get(`${spaceId}:${userId}`)?.role;
  }

  async ready(): Promise<boolean> {
    return true;
  }

  async revokeGrant(spaceId: string, userId: string): Promise<void> {
    if (this.failGrants) throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    this.grantMap.delete(`${spaceId}:${userId}`);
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
  async getFile(_userId: string, _spaceId: string, fileId: string): Promise<AcdFile> {
    const stored = this.files.get(fileId);
    if (stored === undefined) throw new AcdError('file not found', { kind: 'http', status: 404 });
    return stored.file;
  }

  async getFileForMaintenance(_spaceId: string, fileId: string): Promise<AcdFile> {
    return this.getFile('maintenance', _spaceId, fileId);
  }

  async deleteFile(_spaceId: string, fileId: string, revision: number): Promise<void> {
    const stored = this.files.get(fileId);
    if (stored === undefined) throw new AcdError('file not found', { kind: 'http', status: 404 });
    if (stored.file.revision !== revision) {
      throw new AcdError('revision conflict', {
        kind: 'http',
        status: 409,
        code: 'version_conflict',
      });
    }
    this.files.delete(fileId);
  }

  async getVersion(
    _userId: string,
    _spaceId: string,
    versionId: string,
  ): Promise<AcdVersion> {
    for (const stored of this.files.values()) {
      const version = stored.versions.find((item) => item.version.id === versionId);
      if (version !== undefined) return version.version;
    }
    throw new AcdError('version not found', { kind: 'http', status: 404 });
  }

  async readVersion(
    _userId: string,
    _spaceId: string,
    versionId: string,
  ): Promise<{ readonly data: Uint8Array; readonly etag: string | null }> {
    for (const stored of this.files.values()) {
      const version = stored.versions.find((item) => item.version.id === versionId);
      if (version !== undefined) return { data: version.data, etag: version.version.hash };
    }
    throw new AcdError('version not found', { kind: 'http', status: 404 });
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
  async write(
    userId: string,
    spaceId: string,
    input: AcdWriteInput,
  ): Promise<AcdWriteResult> {
    const existing = input.fileId === undefined ? undefined : this.files.get(input.fileId);
    if (input.fileId !== undefined && existing === undefined) {
      throw new AcdError('file not found', { kind: 'http', status: 404 });
    }
    if (existing !== undefined && input.baseVersion !== existing.file.head.id) {
      throw new AcdError('version conflict', {
        kind: 'http',
        status: 409,
        code: 'version_conflict',
      });
    }
    const data = input.data ?? new Uint8Array();
    const hash = createHash('sha256').update(data).digest('hex');
    const fileId = existing?.file.id ?? input.fileId ?? crypto.randomUUID();
    const path = input.path ?? existing?.file.path ?? `/${fileId}`;
    const name = path.split('/').filter(Boolean).at(-1) ?? fileId;
    const version: AcdVersion = {
      id: crypto.randomUUID(),
      spaceId,
      fileId,
      seq: (existing?.versions.length ?? 0) + 1,
      hash,
      size: data.byteLength,
      mediaType: name.endsWith('.md') ? 'text/markdown' : 'text/plain',
      author: `wb_${userId}`,
      createdAt: new Date().toISOString(),
    };
    const createdAt = existing?.file.createdAt ?? new Date().toISOString();
    const file: AcdFile = {
      id: fileId,
      spaceId,
      parentId: null,
      name,
      path,
      revision: (existing?.file.revision ?? 0) + 1,
      metadata: input.metadata ?? {},
      expiresAt: null,
      createdAt,
      updatedAt: new Date().toISOString(),
      head: version,
      mediaType: version.mediaType,
      indexed: false,
      indexState: 'pending',
    };
    const versions = existing?.versions ?? [];
    versions.push({ fileId, version, data });
    this.files.set(fileId, { file, versions });
    return {
      spaceId,
      fileId,
      versionId: version.id,
      path,
      seq: version.seq,
      hash,
      size: version.size,
    };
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
let agent1: string;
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
    agent1 = crypto.randomUUID();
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
          (${agent1}, 'agent', 'Agent One', 'active', ${ORG_ID}),
          (${outsider}, 'human', 'Outsider', 'active', null)
      `;
      await tx`
        insert into organization_members (organization_id, user_id, roles, status, synced_at)
        values
          (${ORG_ID}, ${human1}, array['Owner'], 'active', now()),
          (${ORG_ID}, ${human2}, array['Member'], 'active', now()),
          (${ORG_ID}, ${agent1}, array['Agent'], 'active', now())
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

  test('file_write text returns a stable ref and the pinned version survives updates', async () => {
    const created = await project.createProject(actor(human1), {
      name: 'Refs',
      memberUserIds: [human2],
      requestId: 'files-create-refs',
    });
    const projectId = created.project.project.id;
    const written = await files.write(actor(human1), {
      projectId,
      requestId: 'files-refs-write-1',
      path: '/Deliverables/report.md',
      text: '第一版',
    });
    expect(written.created).toBe(true);
    expect(written.fileRefId).toMatch(/^[0-9a-f-]{36}$/);
    const fileId = written.entry.fileId;
    const versionId = written.entry.versionId;
    if (fileId === null || versionId === null) throw new Error('written entry is not a file');

    const pinnedFirst = await files.read(actor(human1), {
      projectId,
      fileRefId: written.fileRefId,
    });
    expect(pinnedFirst.encoding).toBe('utf8');
    expect(pinnedFirst.contentText).toBe('第一版');
    expect(pinnedFirst.versionId).toBe(versionId);
    expect(pinnedFirst.hash).toBe(written.entry.hash as string);

    const updated = await files.write(actor(human1), {
      projectId,
      requestId: 'files-refs-write-2',
      fileId,
      baseVersion: versionId,
      text: '第二版',
    });
    expect(updated.fileRefId).not.toBe(written.fileRefId);

    const pinnedAfterUpdate = await files.readRef(actor(human1), {
      projectId,
      fileRefId: written.fileRefId,
    });
    expect(pinnedAfterUpdate.contentText).toBe('第一版');
    expect(pinnedAfterUpdate.versionId).toBe(versionId);
    const head = await files.read(actor(human1), {
      projectId,
      fileId,
    });
    expect(head.contentText).toBe('第二版');
    expect(head.versionId).toBe(updated.entry.versionId as string);

    const described = await files.describeRef(actor(human1), {
      projectId,
      fileRefId: written.fileRefId,
    });
    expect(described).toMatchObject({
      versionId,
      name: 'report.md',
      path: '/Deliverables/report.md',
      sizeBytes: Buffer.byteLength('第一版'),
    });

    const other = await project.createProject(actor(human1), {
      name: 'Refs Other',
      requestId: 'files-create-refs-other',
    });
    const otherProjectId = other.project.project.id;
    await expectCode(
      files.readRef(actor(human1), { projectId: otherProjectId, fileRefId: written.fileRefId }),
      'NOT_FOUND',
    );
    await expectCode(
      db.begin((tx) =>
        assertTaskFileRefBelongsToProject(tx, {
          projectId: otherProjectId,
          organizationId: ORG_ID,
          userId: human1,
          fileRefId: written.fileRefId,
        }),
      ),
      'TARGET_INVALID',
    );
    await expect(
      db.begin((tx) =>
        assertTaskFileRefBelongsToProject(tx, {
          projectId,
          organizationId: ORG_ID,
          userId: human1,
          fileRefId: written.fileRefId,
        }),
      ),
    ).resolves.toBeUndefined();
  });

  test('post-ready membership changes reconcile ACD grants and revoke on removal', async () => {
    const created = await project.createProject(actor(human1), {
      name: 'Grant lifecycle',
      requestId: 'files-grants-lifecycle',
    });
    const projectId = created.project.project.id;
    const space = await spaceFor(projectId);
    expect(acd.roleFor(space.acd_space_id, human1)).toBe('writer');
    expect(acd.roleFor(space.acd_space_id, human2)).toBeUndefined();

    const invitation = await project.inviteMember(actor(human1), projectId, {
      inviteeUserId: human2,
      role: 'member',
    });
    await project.acceptInvitation(actor(human2), projectId, invitation.id);
    expect(acd.roleFor(space.acd_space_id, human2)).toBe('writer');

    await project.changeMemberRole(actor(human1), projectId, human2, 'viewer');
    expect(acd.roleFor(space.acd_space_id, human2)).toBe('reader');

    await project.removeMember(actor(human1), projectId, human2);
    expect(acd.roleFor(space.acd_space_id, human2)).toBeUndefined();
    await expectCode(files.list(actor(human2), { projectId }), 'NOT_FOUND');
  });

  test('revoked Coordinator binding is excluded while active and paused bindings stay', async () => {
    const created = await project.createProject(actor(human1), {
      name: 'Coordinator grants',
      memberUserIds: [agent1],
      requestId: 'files-grants-coordinator',
    });
    const projectId = created.project.project.id;
    const space = await spaceFor(projectId);
    const bindingId = crypto.randomUUID();
    await db.begin(async (tx) => {
      const room = await network.rooms.createDirectInTransaction(
        tx,
        { userId: human1, organizationId: ORG_ID, kind: 'human', scopes: [] },
        { peerUserId: agent1 },
      );
      await tx`
        insert into coordinator_bindings (
          id, organization_id, project_id, requesting_user_id, coordinator_user_id,
          status, direct_room_id, swarm_logical_id, swarm_model
        ) values (
          ${bindingId}, ${ORG_ID}, ${projectId}, ${human1}, ${agent1}, 'active',
          ${room.id}, ${`coordinator-${bindingId}`}, 'deepseek-v4-flash'
        )
      `;
    });
    await files.spaces.ensureProjectLibraryGrants(projectId);
    expect(acd.roleFor(space.acd_space_id, agent1)).toBe('writer');

    await db`
      update coordinator_bindings
      set status = 'revoked', revoked_at = now()
      where id = ${bindingId}
    `;
    const result = await files.spaces.ensureProjectLibraryGrants(projectId);
    expect(result.status).toBe('applied');
    expect(result.revoked).toBe(1);
    expect(acd.roleFor(space.acd_space_id, agent1)).toBeUndefined();
  });

  test('grant reconciliation is idempotent, persists ACD failures and retries', async () => {
    const created = await project.createProject(actor(human1), {
      name: 'Grant retry',
      memberUserIds: [human2],
      requestId: 'files-grants-retry',
    });
    const projectId = created.project.project.id;
    const space = await spaceFor(projectId);
    const before = acd.grants.length;
    const first = await files.spaces.ensureProjectLibraryGrants(projectId);
    const second = await files.spaces.ensureProjectLibraryGrants(projectId);
    expect(first.status).toBe('applied');
    expect(second.status).toBe('applied');
    expect(first.granted + first.updated + first.revoked).toBe(0);
    expect(second.granted + second.updated + second.revoked).toBe(0);
    expect(acd.grants.length).toBe(before);
    expect(acd.roleFor(space.acd_space_id, human2)).toBe('writer');

    acd.failGrants = true;
    const failed = await files.spaces.ensureProjectLibraryGrants(projectId);
    expect(failed.status).toBe('failed');
    expect(failed.reason).toContain('ACD grant sync failed');
    const afterFailure = await spaceFor(projectId);
    expect(afterFailure.status).toBe('ready');
    expect(afterFailure.last_error).toContain('ACD grant sync failed');

    acd.failGrants = false;
    const recovered = await files.spaces.ensureProjectLibraryGrants(projectId);
    expect(recovered.status).toBe('applied');
    const afterRecovery = await spaceFor(projectId);
    expect(afterRecovery.status).toBe('ready');
    expect(afterRecovery.last_error).toBeNull();
  });

  test('an archived project revokes all managed grants without changing ready', async () => {
    const created = await project.createProject(actor(human1), {
      name: 'Grant archive',
      memberUserIds: [human2],
      requestId: 'files-grants-archive',
    });
    const projectId = created.project.project.id;
    const space = await spaceFor(projectId);
    await db`update projects set status = 'archived' where id = ${projectId}`;
    const result = await files.spaces.ensureProjectLibraryGrants(projectId);
    expect(result.status).toBe('applied');
    expect(result.revoked).toBe(2);
    expect(acd.roleFor(space.acd_space_id, human1)).toBeUndefined();
    expect(acd.roleFor(space.acd_space_id, human2)).toBeUndefined();
    expect((await spaceFor(projectId)).status).toBe('ready');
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

async function spaceFor(projectId: string): Promise<{
  id: string;
  status: string;
  acd_space_id: string;
  last_error: string | null;
}> {
  const rows = (await db`
    select id, status, acd_space_id, last_error
    from file_spaces
    where project_id = ${projectId} and purpose = 'library'
  `) as unknown as {
    id: string;
    status: string;
    acd_space_id: string;
    last_error: string | null;
  }[];
  const row = rows[0];
  if (row === undefined) throw new Error('file space missing');
  return row;
}

async function expectCode(work: unknown, code: string): Promise<void> {
  try {
    await (work as Promise<unknown>);
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error(`expected failure code ${code}`);
}
