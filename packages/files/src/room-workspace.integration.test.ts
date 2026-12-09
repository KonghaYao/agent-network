import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AppError, type ActorPrincipal } from '@webots/contracts';
import { createDb, runMigrations, type Db } from '@webots/db';
import { createLogger } from '@webots/kernel';
import { createNetworkService, type NetworkService } from '@webots/network';
import { createProjectService, type ProjectService } from '@webots/project';
import { createHash } from 'node:crypto';
import {
  AcdError,
  createFileService,
  assertTaskFileRefBelongsToProject,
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
  TEST_URL !== undefined && /\/webots_room_workspace_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;
const ORG_ID = 'room-workspace-test-org';

interface StoredVersion {
  readonly version: AcdVersion;
  readonly data: Uint8Array;
}

interface StoredFile {
  file: AcdFile;
  readonly versions: StoredVersion[];
}

class FakeAcd implements AcdPort {
  readonly spaces = new Map<string, AcdSpace>();
  readonly spaceRequests = new Map<string, AcdSpace>();
  readonly grantMap = new Map<string, { spaceId: string; userId: string; role: string }>();
  readonly files = new Map<string, StoredFile>();
  readonly writeRequests = new Map<string, AcdWriteResult>();
  readonly deleteCalls: string[] = [];
  failCreate = false;
  failGrants = false;
  failWrite = false;
  failDelete = false;

  async ready(): Promise<boolean> {
    return true;
  }

  async createSpace(input: {
    requestId: string;
    name: string;
    mode: 'free' | 'fixed';
    folders?: readonly string[];
  }): Promise<AcdSpace> {
    if (this.failCreate) throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    const replayed = this.spaceRequests.get(input.requestId);
    if (replayed !== undefined) return replayed;
    const space: AcdSpace = {
      id: crypto.randomUUID(),
      name: input.name,
      mode: input.mode,
      folders: [...(input.folders ?? [])],
      createdAt: new Date().toISOString(),
    };
    this.spaces.set(space.id, space);
    this.spaceRequests.set(input.requestId, space);
    return space;
  }

  async listServiceSpaces(): Promise<readonly AcdSpace[]> {
    return [...this.spaces.values()];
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
      }));
  }

  async grantRole(spaceId: string, userId: string, role: 'reader' | 'writer' | 'owner') {
    if (this.failGrants) throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    this.grantMap.set(`${spaceId}:${userId}`, { spaceId, userId, role });
  }

  async revokeGrant(spaceId: string, userId: string): Promise<void> {
    if (this.failGrants) throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    this.grantMap.delete(`${spaceId}:${userId}`);
  }

  roleFor(spaceId: string, userId: string): string | undefined {
    return this.grantMap.get(`${spaceId}:${userId}`)?.role;
  }

  async createShare(): Promise<AcdShareCreated> {
    throw new Error('not used');
  }

  async revokeShare(): Promise<void> {}

  async readShared(): Promise<never> {
    throw new Error('not used');
  }

  async getFile(_userId: string, _spaceId: string, fileId: string): Promise<AcdFile> {
    const stored = this.files.get(fileId);
    if (stored === undefined) throw new AcdError('not found', { kind: 'http', status: 404 });
    return stored.file;
  }

  async getFileForMaintenance(_spaceId: string, fileId: string): Promise<AcdFile> {
    return this.getFile('maintenance', _spaceId, fileId);
  }

  async deleteFile(_spaceId: string, fileId: string, revision: number): Promise<void> {
    if (this.failDelete) {
      throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    }
    const stored = this.files.get(fileId);
    if (stored === undefined) throw new AcdError('not found', { kind: 'http', status: 404 });
    if (stored.file.revision !== revision) {
      throw new AcdError('revision conflict', {
        kind: 'http',
        status: 409,
        code: 'version_conflict',
      });
    }
    this.deleteCalls.push(fileId);
    this.files.delete(fileId);
  }

  async getVersion(_userId: string, _spaceId: string, versionId: string): Promise<AcdVersion> {
    for (const stored of this.files.values()) {
      const version = stored.versions.find((item) => item.version.id === versionId);
      if (version !== undefined) return version.version;
    }
    throw new AcdError('not found', { kind: 'http', status: 404 });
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
    throw new AcdError('not found', { kind: 'http', status: 404 });
  }

  async write(
    userId: string,
    spaceId: string,
    input: AcdWriteInput,
  ): Promise<AcdWriteResult> {
    if (this.failWrite) throw new AcdError('ACD unavailable', { kind: 'unavailable' });
    const replayed = this.writeRequests.get(input.requestId);
    if (replayed !== undefined) return replayed;
    const existing = input.fileId === undefined ? undefined : this.files.get(input.fileId);
    let data = input.data ?? new Uint8Array();
    if (input.source !== undefined) {
      for (const stored of this.files.values()) {
        const version = stored.versions.find((item) => item.version.id === input.source?.versionId);
        if (version !== undefined) data = version.data;
      }
    }
    const hash = createHash('sha256').update(data).digest('hex');
    const fileId = existing?.file.id ?? crypto.randomUUID();
    const path =
      input.path ?? existing?.file.path ?? `/Chat/${String(input.requestId)}`;
    const name = path.split('/').filter(Boolean).at(-1) ?? fileId;
    const version: AcdVersion = {
      id: crypto.randomUUID(),
      spaceId,
      fileId,
      seq: (existing?.versions.length ?? 0) + 1,
      hash,
      size: data.byteLength,
      mediaType: name.endsWith('.md')
        ? 'text/markdown'
        : name.endsWith('.png')
          ? 'image/png'
          : 'text/plain',
      author: `wb_${userId}`,
      createdAt: new Date().toISOString(),
    };
    const file: AcdFile = {
      id: fileId,
      spaceId,
      parentId: null,
      name,
      path,
      revision: (existing?.file.revision ?? 0) + 1,
      metadata: input.metadata ?? {},
      expiresAt: null,
      createdAt: existing?.file.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      head: version,
      mediaType: version.mediaType,
      indexed: false,
      indexState: 'pending',
    };
    const versions = existing?.versions ?? [];
    versions.push({ version, data });
    this.files.set(fileId, { file, versions });
    const result: AcdWriteResult = {
      spaceId,
      fileId,
      versionId: version.id,
      path,
      seq: version.seq,
      hash,
      size: version.size,
    };
    this.writeRequests.set(input.requestId, result);
    return result;
  }

  async resolveEntry(_userId: string, _spaceId: string, path: string): Promise<AcdEntry> {
    for (const stored of this.files.values()) {
      if (stored.file.path === path) {
        return {
          id: stored.file.id,
          spaceId: stored.file.spaceId,
          parentId: null,
          kind: 'file',
          name: stored.file.name,
          path: stored.file.path,
          revision: stored.file.revision,
          createdAt: stored.file.createdAt,
          file: {
            versionId: stored.file.head.id,
            seq: stored.file.head.seq,
            hash: stored.file.head.hash,
            size: stored.file.head.size,
            mediaType: stored.file.head.mediaType,
            author: stored.file.head.author,
            createdAt: stored.file.head.createdAt,
            expiresAt: null,
          },
        };
      }
    }
    throw new AcdError('not found', { kind: 'http', status: 404 });
  }

  async listEntries(): Promise<AcdEntryPage> {
    throw new Error('not used');
  }

  async listVersions(): Promise<AcdVersionPage> {
    throw new Error('not used');
  }

  async search(): Promise<AcdSearchPage> {
    throw new Error('not used');
  }

  async patchFile(): Promise<AcdFile> {
    throw new Error('not used');
  }
}

let db: Db;
let acd: FakeAcd;
let files: FileService;
let network: NetworkService;
let project: ProjectService;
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

function principal(userId: string) {
  return actor(userId);
}

/** Isolates sweep tests from ledger rows created by earlier cases. */
async function resetCleanupState(): Promise<void> {
  await db`delete from attachment_uploads`;
  acd.deleteCalls.length = 0;
  acd.failDelete = false;
}

/** Avoids the Node/PostgreSQL clock ordering when TTL is zero. */
function futureNow(): Date {
  return new Date(Date.now() + 60_000);
}

async function createRoom(  creator: string,
  members: readonly { userId: string; role: 'owner' | 'admin' | 'member' }[],
): Promise<string> {
  const roomId = crypto.randomUUID();
  await db.begin(async (tx) => {
    await tx`
      insert into rooms (id, organization_id, kind, title, created_by)
      values (${roomId}, ${ORG_ID}, 'group', 'Room workspace', ${creator})
    `;
    for (const member of members) {
      await tx`
        insert into room_memberships (
          room_id, user_id, generation, role, readable_from_seq
        ) values (${roomId}, ${member.userId}, 1, ${member.role}, 1)
      `;
    }
  });
  return roomId;
}

async function acdSpaceIdForRoom(roomId: string): Promise<string> {
  const rows = (await db`
    select acd_space_id from file_spaces where room_id = ${roomId} and purpose = 'room'
  `) as unknown as { acd_space_id: string }[];
  const id = rows[0]?.acd_space_id;
  if (id === undefined) throw new Error('room workspace is not ready');
  return id;
}

async function expectAppError(
  promise: Promise<unknown>,
  code: AppError['code'],
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describeDb('room workspaces (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const bootstrap = createDb(TEST_URL, { max: 1, searchPath: 'public' });
    try {
      const rows = (await bootstrap`select current_database() as name`) as unknown as {
        name: string;
      }[];
      if (rows[0]?.name !== 'webots_room_workspace_test') {
        throw new Error('refusing to reset a database other than webots_room_workspace_test');
      }
      await bootstrap.unsafe('drop schema if exists webots cascade');
      await bootstrap.unsafe('create schema webots');
    } finally {
      await bootstrap.end({ timeout: 2 });
    }
    db = createDb(TEST_URL, { max: 10 });
    const migrated = await runMigrations(db);
    expect(migrated.applied).toContain('0010_room_workspace.sql');

    human1 = crypto.randomUUID();
    human2 = crypto.randomUUID();
    outsider = crypto.randomUUID();
    await db.begin(async (tx) => {
      await tx`
        insert into organizations (id, name, status, synced_at)
        values (${ORG_ID}, 'Room Workspace Test', 'active', now())
      `;
      await tx`
        insert into users (id, kind, display_name, status, default_organization_id)
        values
          (${human1}, 'human', 'Human One', 'active', ${ORG_ID}),
          (${human2}, 'human', 'Human Two', 'active', ${ORG_ID}),
          (${outsider}, 'human', 'Outsider', 'active', ${ORG_ID})
      `;
      await tx`
        insert into organization_members (organization_id, user_id, roles, status, synced_at)
        values
          (${ORG_ID}, ${human1}, array['Owner'], 'active', now()),
          (${ORG_ID}, ${human2}, array['Member'], 'active', now()),
          (${ORG_ID}, ${outsider}, array['Member'], 'active', now())
      `;
    });
    acd = new FakeAcd();
    files = createFileService(db, acd, {
      logger: createLogger({ service: 'room-workspace-test', sink: () => undefined }),
    });
    network = createNetworkService(db, {
      workspace: { reconcileRoom: (roomId) => files.roomWorkspaces.reconcile(roomId) },
      attachments: files.roomWorkspaces,
    });
    project = createProjectService(db, network, { library: files.spaces });
  });

  afterAll(async () => {
    await db?.end({ timeout: 4 });
  });

  test('first upload provisions one room space and writer grants', async () => {
    const roomId = await createRoom(human1, [
      { userId: human1, role: 'owner' },
      { userId: human2, role: 'member' },
    ]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'room-upload-one',
      fileName: 'notes.md',
      mimeType: 'text/markdown',
      data: new TextEncoder().encode('# hello'),
    });
    expect(uploaded.versionSeq).toBe(1);
    const spaces = (await db`
      select * from file_spaces where room_id = ${roomId} and purpose = 'room'
    `) as unknown as { id: string; status: string; acd_space_id: string }[];
    expect(spaces).toHaveLength(1);
    expect(spaces[0]?.status).toBe('ready');
    expect(acd.roleFor(spaces[0]!.acd_space_id, human1)).toBe('writer');
    expect(acd.roleFor(spaces[0]!.acd_space_id, human2)).toBe('writer');
    // Upload alone does not create a deliverable ref or attachment row.
    expect(
      (
        (await db`
          select count(*)::int as count from file_refs where space_id = ${spaces[0]!.id}
        `) as unknown as { count: number }[]
      )[0]?.count,
    ).toBe(0);
  });

  test('message send writes refs and attachments in the same message', async () => {
    const roomId = await createRoom(human1, [
      { userId: human1, role: 'owner' },
      { userId: human2, role: 'member' },
    ]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'room-send-attachment',
      fileName: 'report.md',
      mimeType: 'text/markdown',
      data: new TextEncoder().encode('fixed body'),
    });
    const sent = await network.messages.sendMessage(principal(human1), roomId, {
      clientMessageId: 'room-message-one',
      body: 'see attachment',
      attachments: [{ fileId: uploaded.fileId, versionId: uploaded.versionId }],
    });
    expect(sent.message.attachments).toHaveLength(1);
    const attachment = sent.message.attachments[0]!;
    expect(attachment.name).toBe('report.md');
    expect(attachment.versionSeq).toBe(1);
    expect(attachment.authorUserId).toBe(human1);
    const refs = (await db`
      select * from file_refs where id = ${attachment.fileRefId}
    `) as unknown as { space_id: string; metadata: Record<string, unknown> }[];
    expect(refs).toHaveLength(1);
    expect(refs[0]?.metadata).toMatchObject({
      kind: 'chat_attachment',
      attachment_name: 'report.md',
    });

    const read = await files.roomWorkspaces.read(actor(human2), roomId, attachment.fileRefId);
    expect(read.contentText).toBe('fixed body');
    const content = await files.roomWorkspaces.content(
      actor(human2),
      roomId,
      attachment.fileRefId,
    );
    expect(new TextDecoder().decode(content.data)).toBe('fixed body');
  });

  test('duplicate upload with the same request id returns the same version', async () => {
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const input = {
      requestId: 'room-duplicate-upload',
      fileName: 'same.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('same'),
    };
    const first = await files.roomWorkspaces.upload(actor(human1), roomId, input);
    const second = await files.roomWorkspaces.upload(actor(human1), roomId, input);
    expect(second.fileId).toBe(first.fileId);
    expect(second.versionId).toBe(first.versionId);
    const spaceId = await acdSpaceIdForRoom(roomId);
    const filesInSpace = [...acd.files.values()].filter(
      (stored) => stored.file.spaceId === spaceId,
    );
    expect(filesInSpace).toHaveLength(1);
  });

  test('cross-room refs and non-members cannot read attachments', async () => {
    const roomA = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const roomB = await createRoom(human2, [{ userId: human2, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomA, {
      requestId: 'room-cross-read',
      fileName: 'secret.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('secret'),
    });
    const sent = await network.messages.sendMessage(principal(human1), roomA, {
      clientMessageId: 'cross-read-message',
      body: '',
      attachments: [{ fileId: uploaded.fileId, versionId: uploaded.versionId }],
    });
    const fileRefId = sent.message.attachments[0]!.fileRefId;
    await expectAppError(
      files.roomWorkspaces.read(actor(human2), roomA, fileRefId),
      'NOT_FOUND',
    );
    await expectAppError(
      files.roomWorkspaces.read(actor(human1), roomB, fileRefId),
      'NOT_FOUND',
    );
    await expectAppError(
      files.roomWorkspaces.upload(actor(outsider), roomA, {
        requestId: 'outsider-upload',
        fileName: 'x.txt',
        mimeType: 'text/plain',
        data: new Uint8Array([1]),
      }),
      'NOT_FOUND',
    );
  });

  test('member removal revokes the grant and access; dissolve revokes all', async () => {
    const roomId = await createRoom(human1, [
      { userId: human1, role: 'owner' },
      { userId: human2, role: 'member' },
    ]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'room-removal-upload',
      fileName: 'shared.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('shared'),
    });
    const sent = await network.messages.sendMessage(principal(human1), roomId, {
      clientMessageId: 'removal-message',
      body: 'shared',
      attachments: [{ fileId: uploaded.fileId, versionId: uploaded.versionId }],
    });
    const fileRefId = sent.message.attachments[0]!.fileRefId;
    const acdSpaceId = await acdSpaceIdForRoom(roomId);
    await network.rooms.removeMember(principal(human1), roomId, human2);
    expect(acd.roleFor(acdSpaceId, human2)).toBeUndefined();
    await expectAppError(
      files.roomWorkspaces.read(actor(human2), roomId, fileRefId),
      'NOT_FOUND',
    );
    await network.governance.dissolve(principal(human1), roomId);
    expect(acd.roleFor(acdSpaceId, human1)).toBeUndefined();
    await expectAppError(
      files.roomWorkspaces.read(actor(human1), roomId, fileRefId),
      'NOT_FOUND',
    );
  });

  test('adding a member and changing a role reconciles grants', async () => {
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'room-add-member-upload',
      fileName: 'add.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('add'),
    });
    const acdSpaceId = await acdSpaceIdForRoom(roomId);
    await network.rooms.addMember(principal(human1), roomId, human2);
    expect(acd.roleFor(acdSpaceId, human2)).toBe('writer');
    await network.governance.setMemberRole(principal(human1), roomId, human2, 'admin');
    expect(acd.roleFor(acdSpaceId, human2)).toBe('writer');
    const read = await files.roomWorkspaces.read(
      actor(human2),
      roomId,
      (
        await network.messages.sendMessage(principal(human1), roomId, {
          clientMessageId: 'add-member-message',
          body: '',
          attachments: [{ fileId: uploaded.fileId, versionId: uploaded.versionId }],
        })
      ).message.attachments[0]!.fileRefId,
    );
    expect(read.contentText).toBe('add');
  });

  test('16 MiB boundary is accepted and one byte more is rejected', async () => {
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const exact = new Uint8Array(16 * 1024 * 1024);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'room-16m-exact',
      fileName: 'exact.bin',
      mimeType: 'application/octet-stream',
      data: exact,
    });
    expect(uploaded.sizeBytes).toBe(16 * 1024 * 1024);
    await expectAppError(
      files.roomWorkspaces.upload(actor(human1), roomId, {
        requestId: 'room-16m-plus-one',
        fileName: 'over.bin',
        mimeType: 'application/octet-stream',
        data: new Uint8Array(16 * 1024 * 1024 + 1),
      }),
      'INVALID_ARGUMENT',
    );
  });

  test('fixed ref survives a source update and copies to a project library', async () => {
    const created = await project.createProject(actor(human1), {
      name: 'Room Delivery',
      memberUserIds: [human2],
      requestId: 'room-copy-project',
    });
    const projectId = created.project.project.id;
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'room-fixed-source',
      fileName: 'delivery.md',
      mimeType: 'text/markdown',
      data: new TextEncoder().encode('version one'),
    });
    const sent = await network.messages.sendMessage(principal(human1), roomId, {
      clientMessageId: 'fixed-source-message',
      body: '',
      attachments: [{ fileId: uploaded.fileId, versionId: uploaded.versionId }],
    });
    const roomRefId = sent.message.attachments[0]!.fileRefId;

    const copied = await files.copyRoomAttachmentToProject(actor(human1), {
      projectId,
      roomId,
      fileRefId: roomRefId,
      requestId: 'room-copy-request',
    });
    expect(copied.fileRefId).not.toBe(roomRefId);

    // Update the room source to version two; both the message ref and the
    // copied library ref still read version one.
    await acd.write(human1, await acdSpaceIdForRoom(roomId), {
      requestId: 'room-source-v2',
      fileId: uploaded.fileId,
      data: new TextEncoder().encode('version two'),
    });
    const roomRead = await files.roomWorkspaces.read(actor(human1), roomId, roomRefId);
    expect(roomRead.contentText).toBe('version one');
    const libraryRead = await files.readRef(actor(human1), {
      projectId,
      fileRefId: copied.fileRefId,
    });
    expect(libraryRead.contentText).toBe('version one');
    const source = (await db`
      select source_file_ref_id from file_refs where id = ${copied.fileRefId}
    `) as unknown as { source_file_ref_id: string }[];
    expect(source[0]?.source_file_ref_id).toBe(roomRefId);

    // The copied ref is valid as a Board task result; the room ref is not,
    // because it lives outside the project library space.
    await db.begin((tx) =>
      assertTaskFileRefBelongsToProject(tx, {
        projectId,
        organizationId: ORG_ID,
        userId: human1,
        fileRefId: copied.fileRefId,
      }),
    );
    await expectAppError(
      db.begin((tx) =>
        assertTaskFileRefBelongsToProject(tx, {
          projectId,
          organizationId: ORG_ID,
          userId: human1,
          fileRefId: roomRefId,
        }),
      ),
      'TARGET_INVALID',
    );
  });

  test('ACD provisioning failure is not ready and retry reuses the row', async () => {
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    acd.failCreate = true;
    await expectAppError(
      files.roomWorkspaces.upload(actor(human1), roomId, {
        requestId: 'room-acd-down',
        fileName: 'down.txt',
        mimeType: 'text/plain',
        data: new TextEncoder().encode('down'),
      }),
      'UNAVAILABLE',
    );
    const failed = (await db`
      select status, acd_space_id from file_spaces where room_id = ${roomId}
    `) as unknown as { status: string; acd_space_id: string | null }[];
    expect(failed).toHaveLength(1);
    expect(failed[0]?.status).toBe('error');
    expect(failed[0]?.acd_space_id).toBeNull();
    acd.failCreate = false;
    const ready = await files.roomWorkspaces.retry(actor(human1), roomId);
    expect(ready.status).toBe('ready');
    expect(
      ((await db`
        select count(*)::int as count from file_spaces where room_id = ${roomId}
      `) as unknown as { count: number }[])[0]?.count,
    ).toBe(1);
  });

  test('an invalid attachment version does not create a message or attachment', async () => {
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'room-invalid-attachment',
      fileName: 'valid.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('valid'),
    });
    await expectAppError(
      network.messages.sendMessage(principal(human1), roomId, {
        clientMessageId: 'invalid-attachment-message',
        body: 'must fail',
        attachments: [{ fileId: crypto.randomUUID(), versionId: crypto.randomUUID() }],
      }),
      'NOT_FOUND',
    );
    const counts = (await db`
      select
        (select count(*)::int from messages where room_id = ${roomId}) as messages,
        (select count(*)::int from message_attachments ma
         join messages m on m.id = ma.message_id
         where m.room_id = ${roomId}) as attachments
    `) as unknown as { messages: number; attachments: number }[];
    expect(counts[0]?.messages).toBe(0);
    expect(counts[0]?.attachments).toBe(0);
  });

  test('uploads are recorded as unclaimed until a message claims them', async () => {
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'ledger-upload',
      fileName: 'ledger.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('ledger'),
    });
    const before = (await db`
      select * from attachment_uploads
      where acd_file_id = ${uploaded.fileId} and acd_version_id = ${uploaded.versionId}
    `) as unknown as { status: string; acd_revision: number; request_id: string }[];
    expect(before).toHaveLength(1);
    expect(before[0]?.status).toBe('uploaded');
    expect(Number(before[0]?.acd_revision)).toBeGreaterThanOrEqual(1);
    expect(before[0]?.request_id).toBe('ledger-upload');

    await network.messages.sendMessage(principal(human1), roomId, {
      clientMessageId: 'ledger-message',
      body: 'claim it',
      attachments: [{ fileId: uploaded.fileId, versionId: uploaded.versionId }],
    });
    const after = (await db`
      select status, message_id from attachment_uploads
      where acd_file_id = ${uploaded.fileId} and acd_version_id = ${uploaded.versionId}
    `) as unknown as { status: string; message_id: string }[];
    expect(after[0]?.status).toBe('claimed');
    expect(after[0]?.message_id).toBeTruthy();
    expect(acd.deleteCalls).toHaveLength(0);
  });

  test('sweep keeps a fresh orphan and deletes it after the TTL, idempotently', async () => {
    await resetCleanupState();
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'orphan-ttl',
      fileName: 'orphan.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('orphan'),
    });
    const fresh = await files.attachmentCleanup.sweep();
    expect(fresh.deleted).toBe(0);
    expect(acd.deleteCalls).toHaveLength(0);

    const sweepNow = futureNow();
    const first = await files.attachmentCleanup.sweep({ now: sweepNow, ttlMs: 0 });
    expect(first).toMatchObject({ scanned: 1, deleted: 1, failed: 0 });
    expect(acd.deleteCalls).toEqual([uploaded.fileId]);

    const second = await files.attachmentCleanup.sweep({ now: sweepNow, ttlMs: 0 });
    expect(second.scanned).toBe(0);
    expect(acd.deleteCalls).toHaveLength(1);

    const rows = (await db`
      select status, deleted_at from attachment_uploads where acd_file_id = ${uploaded.fileId}
    `) as unknown as { status: string; deleted_at: Date | null }[];
    expect(rows[0]?.status).toBe('deleted');
    expect(rows[0]?.deleted_at).not.toBeNull();
    const audit = (await db`
      select result, metadata from audit_log
      where action = 'attachment.orphan_cleanup' and object_id = ${uploaded.fileId}
    `) as unknown as { result: string; metadata: Record<string, unknown> }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]?.result).toBe('success');
  });

  test('sweep never deletes a version referenced by a message ref', async () => {
    await resetCleanupState();
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'orphan-referenced',
      fileName: 'referenced.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('referenced'),
    });
    const ledger = (await db`
      select space_id, path, attachment_name, mime_type, size_bytes, version_seq,
             sha256, uploader_user_id
      from attachment_uploads where acd_file_id = ${uploaded.fileId}
    `) as unknown as {
      space_id: string;
      path: string;
      attachment_name: string;
      mime_type: string;
      size_bytes: string;
      version_seq: string;
      sha256: string;
      uploader_user_id: string;
    }[];
    const row = ledger[0]!;
    await db`
      insert into file_refs (
        space_id, acd_file_id, acd_version_id, path, name, mime_type, size_bytes,
        author_user_id, version_seq, sha256, metadata
      ) values (
        ${row.space_id}, ${uploaded.fileId}, ${uploaded.versionId}, ${row.path},
        ${row.attachment_name}, ${row.mime_type}, ${row.size_bytes},
        ${row.uploader_user_id}, ${row.version_seq}, ${row.sha256}, '{}'::jsonb
      )
    `;
    const result = await files.attachmentCleanup.sweep({ now: futureNow(), ttlMs: 0 });
    expect(result).toMatchObject({ scanned: 1, deleted: 0, skipped: 1 });
    expect(acd.deleteCalls).toHaveLength(0);
    const status = (await db`
      select status, last_error from attachment_uploads where acd_file_id = ${uploaded.fileId}
    `) as unknown as { status: string; last_error: string | null }[];
    expect(status[0]?.status).toBe('skipped');
    expect(status[0]?.last_error).toBe('referenced');
  });

  test('a failed ACD delete is retried with backoff and then succeeds', async () => {
    await resetCleanupState();
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'orphan-retry',
      fileName: 'retry.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('retry'),
    });
    acd.failDelete = true;
    const now = futureNow();
    const failed = await files.attachmentCleanup.sweep({ now, ttlMs: 0 });
    expect(failed).toMatchObject({ scanned: 1, deleted: 0, failed: 1 });
    const pending = (await db`
      select status, cleanup_attempts, next_attempt_at, last_error
      from attachment_uploads where acd_file_id = ${uploaded.fileId}
    `) as unknown as {
      status: string;
      cleanup_attempts: number;
      next_attempt_at: Date | null;
      last_error: string | null;
    }[];
    expect(pending[0]?.status).toBe('uploaded');
    expect(pending[0]?.cleanup_attempts).toBe(1);
    expect(pending[0]?.next_attempt_at).not.toBeNull();
    expect(pending[0]?.last_error).toContain('cleanup_failed');

    acd.failDelete = false;
    const later = new Date(now.getTime() + 2 * 60 * 1000);
    const retried = await files.attachmentCleanup.sweep({ now: later, ttlMs: 0 });
    expect(retried).toMatchObject({ scanned: 1, deleted: 1 });
    expect(acd.deleteCalls).toEqual([uploaded.fileId]);
  });

  test('concurrent sweeps claim each orphan once', async () => {
    await resetCleanupState();
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'orphan-concurrent',
      fileName: 'concurrent.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('concurrent'),
    });
    const now = futureNow();
    const [left, right] = await Promise.all([
      files.attachmentCleanup.sweep({ now, ttlMs: 0 }),
      files.attachmentCleanup.sweep({ now, ttlMs: 0 }),
    ]);
    expect(left.deleted + right.deleted).toBe(1);
    expect(acd.deleteCalls).toEqual([uploaded.fileId]);
  });

  test('a stale deleting lease is recovered after a crash', async () => {
    await resetCleanupState();
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'orphan-stale-lease',
      fileName: 'lease.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('lease'),
    });
    await db`
      update attachment_uploads
      set status = 'deleting',
          cleanup_attempts = 1,
          updated_at = now() - interval '11 minutes'
      where acd_file_id = ${uploaded.fileId}
    `;
    const result = await files.attachmentCleanup.sweep({ now: futureNow(), ttlMs: 0 });
    expect(result.deleted).toBe(1);
    expect(acd.deleteCalls).toEqual([uploaded.fileId]);
  });

  test('a file whose head moved past the uploaded version is not deleted', async () => {
    await resetCleanupState();
    const roomId = await createRoom(human1, [{ userId: human1, role: 'owner' }]);
    const uploaded = await files.roomWorkspaces.upload(actor(human1), roomId, {
      requestId: 'orphan-head-changed',
      fileName: 'head.txt',
      mimeType: 'text/plain',
      data: new TextEncoder().encode('head'),
    });
    const stored = acd.files.get(uploaded.fileId)!;
    stored.file = {
      ...stored.file,
      revision: stored.file.revision + 1,
      head: { ...stored.file.head, id: 'newer-version' },
    };
    const result = await files.attachmentCleanup.sweep({ now: futureNow(), ttlMs: 0 });
    expect(result).toMatchObject({ scanned: 1, deleted: 0, skipped: 1 });
    expect(acd.deleteCalls).toHaveLength(0);
  });
});
