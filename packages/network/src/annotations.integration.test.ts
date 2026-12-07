import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { Db } from '@webots/db';
import { createDb, runMigrations } from '@webots/db';
import { createNetworkService, NETWORK_LIMITS, type NetworkService } from './index.ts';
import {
  buildTestApp,
  expectAppError,
  expectRejects,
  principal,
  seedFixture,
} from './network.integration.support.ts';

const TEST_URL = process.env.TEST_ANNOTATIONS_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_annotations_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let db: Db | undefined;
let network: NetworkService | undefined;

describeDb('private contact annotations (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_ANNOTATIONS_DATABASE_URL is required');
    const bootstrap = createDb(TEST_URL, { max: 1, searchPath: 'public' });
    try {
      const rows = (await bootstrap`select current_database() as name`) as unknown as {
        name: string;
      }[];
      if (rows[0]?.name !== 'webots_annotations_test') {
        throw new Error('refusing to reset a database other than webots_annotations_test');
      }
      await bootstrap.unsafe('drop schema if exists webots cascade');
      await bootstrap.unsafe('create schema webots');
    } finally {
      await bootstrap.end({ timeout: 2 });
    }
    db = createDb(TEST_URL, { max: 10 });
    const result = await runMigrations(db);
    expect(result.applied).toContain('0012_contact_annotations.sql');
    network = createNetworkService(db);
  });

  afterAll(async () => {
    await db?.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await requireDb().unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('creates, trims and replaces remarks and tags atomically', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const owner = principal(fixture.human1);

    const work = await requireNetwork().annotations.createTag(owner, { name: ' 工作 ' });
    const friend = await requireNetwork().annotations.createTag(owner, { name: '朋友' });
    expect(work.name).toBe('工作');

    const empty = await requireNetwork().annotations.list(owner, [fixture.human2]);
    expect(empty).toEqual([{ userId: fixture.human2, remark: null, tags: [] }]);

    const created = await requireNetwork().annotations.update(owner, fixture.human2, {
      remark: ' 重要客户 ',
      tagIds: [work.id, friend.id],
    });
    expect(created.remark).toBe('重要客户');
    expect(created.tags.map((tag) => tag.name).sort()).toEqual(['工作', '朋友'].sort());

    // Omitting tagIds leaves links intact; omitting remark leaves the text.
    const remarkOnly = await requireNetwork().annotations.update(owner, fixture.human2, {
      remark: '只改备注',
    });
    expect(remarkOnly.remark).toBe('只改备注');
    expect(remarkOnly.tags.length).toBe(2);

    const tagsOnly = await requireNetwork().annotations.update(owner, fixture.human2, {
      tagIds: [friend.id],
    });
    expect(tagsOnly.tags).toEqual([{ id: friend.id, name: '朋友' }]);

    const cleared = await requireNetwork().annotations.update(owner, fixture.human2, {
      remark: null,
      tagIds: [],
    });
    expect(cleared).toEqual({ userId: fixture.human2, remark: null, tags: [] });
    expect(await countRows('contact_remarks')).toBe(0);
    expect(await countRows('contact_tag_links')).toBe(0);
  });

  test('keeps every owner isolated from other users', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const owner = principal(fixture.human1);
    const other = principal(fixture.human2);

    const ownerTag = await requireNetwork().annotations.createTag(owner, { name: '甲方' });
    await requireNetwork().annotations.update(owner, fixture.agentA, {
      remark: '我的 Agent 备注',
      tagIds: [ownerTag.id],
    });

    const otherView = await requireNetwork().annotations.list(other, [fixture.agentA]);
    expect(otherView).toEqual([{ userId: fixture.agentA, remark: null, tags: [] }]);
    expect(await requireNetwork().annotations.listTags(other)).toEqual([]);

    await expectAppError(
      requireNetwork().annotations.update(other, fixture.agentA, {
        tagIds: [ownerTag.id],
      }),
      'FORBIDDEN',
    );
    await expectAppError(
      requireNetwork().annotations.deleteTag(other, ownerTag.id),
      'NOT_FOUND',
    );

    // The other user may reuse the same name; uniqueness is per owner.
    const otherTag = await requireNetwork().annotations.createTag(other, { name: '甲方' });
    expect(otherTag.id).not.toBe(ownerTag.id);
    expect(await requireNetwork().annotations.listTags(owner)).toEqual([
      { id: ownerTag.id, name: '甲方' },
    ]);
    expect(await countRows('contact_tags')).toBe(2);
  });

  test('preserves requested order, deduplicates ids and skips unknown users', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const owner = principal(fixture.human1);

    const annotations = await requireNetwork().annotations.list(owner, [
      fixture.agentB,
      fixture.human2,
      fixture.agentB,
      fixture.outsider,
      crypto.randomUUID(),
    ]);
    expect(annotations.map((item) => item.userId)).toEqual([
      fixture.agentB,
      fixture.human2,
    ]);
    expect(annotations.every((item) => item.remark === null && item.tags.length === 0)).toBe(
      true,
    );
  });

  test('rejects invalid arguments, unknown targets and limits', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const owner = principal(fixture.human1);

    await expectAppError(
      requireNetwork().annotations.list(
        owner,
        Array.from({ length: NETWORK_LIMITS.annotationTargetsMax + 1 }, () =>
          crypto.randomUUID(),
        ),
      ),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().annotations.list(owner, ['not-a-uuid']),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().annotations.update(owner, crypto.randomUUID(), { remark: 'x' }),
      'NOT_FOUND',
    );
    await expectAppError(
      requireNetwork().annotations.update(owner, fixture.outsider, { remark: 'x' }),
      'NOT_FOUND',
    );
    await expectAppError(
      requireNetwork().annotations.update(owner, fixture.human2, {}),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().annotations.update(owner, fixture.human2, {
        remark: 'x'.repeat(NETWORK_LIMITS.annotationRemarkMax + 1),
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().annotations.update(owner, fixture.human2, { remark: '   ' }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().annotations.update(owner, fixture.human2, {
        tagIds: Array.from(
          { length: NETWORK_LIMITS.annotationTagsPerTargetMax + 1 },
          () => crypto.randomUUID(),
        ),
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().annotations.createTag(owner, {
        name: '标'.repeat(NETWORK_LIMITS.contactTagNameMax + 1),
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().annotations.createTag(owner, { name: '  ' }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().annotations.deleteTag(owner, crypto.randomUUID()),
      'NOT_FOUND',
    );
  });

  test('caps the owner at fifty tags', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const owner = principal(fixture.human1);

    for (let index = 0; index < NETWORK_LIMITS.contactTagCountMax; index += 1) {
      await requireNetwork().annotations.createTag(owner, { name: `标签-${index}` });
    }
    await expectAppError(
      requireNetwork().annotations.createTag(owner, { name: '超出上限' }),
      'INVALID_ARGUMENT',
    );
    expect(await requireNetwork().annotations.listTags(owner)).toHaveLength(
      NETWORK_LIMITS.contactTagCountMax,
    );
  });

  test('rejects duplicate tag names per owner', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const owner = principal(fixture.human1);

    await requireNetwork().annotations.createTag(owner, { name: '同事' });
    await expectAppError(
      requireNetwork().annotations.createTag(owner, { name: '同事' }),
      'CONFLICT',
    );
    await expectAppError(
      requireNetwork().annotations.createTag(owner, { name: ' 同事 ' }),
      'CONFLICT',
    );
  });

  test('deleting a tag removes all of its links', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const owner = principal(fixture.human1);

    const tag = await requireNetwork().annotations.createTag(owner, { name: '外包' });
    await requireNetwork().annotations.update(owner, fixture.human2, { tagIds: [tag.id] });
    await requireNetwork().annotations.update(owner, fixture.agentA, { tagIds: [tag.id] });
    expect(await countRows('contact_tag_links')).toBe(2);

    await requireNetwork().annotations.deleteTag(owner, tag.id);
    expect(await countRows('contact_tags')).toBe(0);
    expect(await countRows('contact_tag_links')).toBe(0);

    const annotations = await requireNetwork().annotations.list(owner, [
      fixture.human2,
      fixture.agentA,
    ]);
    expect(annotations.every((item) => item.tags.length === 0)).toBe(true);
  });

  test('the schema rejects cross-owner links and untrimmed or oversized text', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const tag = await requireNetwork().annotations.createTag(principal(fixture.human1), {
      name: '甲方',
    });

    // The composite foreign key keeps a link inside the tag owner's namespace.
    await expectRejects(requireDb()`
      insert into contact_tag_links (owner_user_id, tag_id, target_user_id)
      values (${fixture.human2}, ${tag.id}, ${fixture.human1})
    `);
    await expectRejects(requireDb()`
      insert into contact_remarks (owner_user_id, target_user_id, remark)
      values (${fixture.human1}, ${fixture.human2}, ${'x'.repeat(65)})
    `);
    await expectRejects(requireDb()`
      insert into contact_remarks (owner_user_id, target_user_id, remark)
      values (${fixture.human1}, ${fixture.human2}, ' padded ')
    `);
    await expectRejects(requireDb()`
      insert into contact_tags (owner_user_id, name)
      values (${fixture.human1}, ' padded ')
    `);
  });

  test('HTTP routes enforce auth, CSRF and the error envelope', async () => {
    const fixture = await seedFixture(requireDb(), true);
    const app = buildTestApp(requireDb(), requireNetwork());
    const cookie = `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`;
    const json = { 'content-type': 'application/json' };
    const annotationsPath = `/api/network/annotations?userIds=${fixture.human2}`;

    const anonymous = await app.request(annotationsPath);
    expect(anonymous.status).toBe(401);

    const read = await app.request(annotationsPath, { headers: { cookie } });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      annotations: [{ userId: fixture.human2, remark: null, tags: [] }],
    });

    const missingQuery = await app.request('/api/network/annotations', {
      headers: { cookie },
    });
    expect(missingQuery.status).toBe(400);
    expect(errorCode(await missingQuery.json())).toBe('INVALID_ARGUMENT');

    const noCsrf = await app.request(`/api/network/annotations/${fixture.human2}`, {
      method: 'PUT',
      headers: { ...json, cookie },
      body: JSON.stringify({ remark: '备注' }),
    });
    expect(noCsrf.status).toBe(403);
    expect(errorCode(await noCsrf.json())).toBe('FORBIDDEN');

    const noCsrfTag = await app.request('/api/network/tags', {
      method: 'POST',
      headers: { ...json, cookie },
      body: JSON.stringify({ name: '同事' }),
    });
    expect(noCsrfTag.status).toBe(403);

    const createdTag = await app.request('/api/network/tags', {
      method: 'POST',
      headers: { ...json, cookie, 'x-csrf-token': fixture.csrf },
      body: JSON.stringify({ name: ' 同事 ' }),
    });
    expect(createdTag.status).toBe(200);
    const tagBody = (await createdTag.json()) as { tag: { id: string; name: string } };
    expect(tagBody.tag.name).toBe('同事');

    const duplicate = await app.request('/api/network/tags', {
      method: 'POST',
      headers: { ...json, cookie, 'x-csrf-token': fixture.csrf },
      body: JSON.stringify({ name: '同事' }),
    });
    expect(duplicate.status).toBe(409);
    expect(errorCode(await duplicate.json())).toBe('CONFLICT');

    const put = await app.request(`/api/network/annotations/${fixture.human2}`, {
      method: 'PUT',
      headers: { ...json, cookie, 'x-csrf-token': fixture.csrf },
      body: JSON.stringify({ remark: '重要客户', tagIds: [tagBody.tag.id] }),
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({
      annotation: {
        userId: fixture.human2,
        remark: '重要客户',
        tags: [{ id: tagBody.tag.id, name: '同事' }],
      },
    });

    const limited = await app.request(
      `/api/network/annotations?userIds=${Array.from(
        { length: NETWORK_LIMITS.annotationTargetsMax + 1 },
        () => crypto.randomUUID(),
      ).join(',')}`,
      { headers: { cookie } },
    );
    expect(limited.status).toBe(400);
    expect(errorCode(await limited.json())).toBe('INVALID_ARGUMENT');

    const tags = await app.request('/api/network/tags', { headers: { cookie } });
    expect(tags.status).toBe(200);
    expect(await tags.json()).toEqual({
      tags: [{ id: tagBody.tag.id, name: '同事' }],
    });

    const removed = await app.request(`/api/network/tags/${tagBody.tag.id}`, {
      method: 'DELETE',
      headers: { cookie, 'x-csrf-token': fixture.csrf },
    });
    expect(removed.status).toBe(204);

    const removedAgain = await app.request(`/api/network/tags/${tagBody.tag.id}`, {
      method: 'DELETE',
      headers: { cookie, 'x-csrf-token': fixture.csrf },
    });
    expect(removedAgain.status).toBe(404);
    expect(errorCode(await removedAgain.json())).toBe('NOT_FOUND');
  });
});

function requireDb(): Db {
  if (db === undefined) throw new Error('database not initialized');
  return db;
}

function requireNetwork(): NetworkService {
  if (network === undefined) throw new Error('network service not initialized');
  return network;
}

async function countRows(
  table: 'contact_remarks' | 'contact_tags' | 'contact_tag_links',
): Promise<number> {
  const rows = (await requireDb().unsafe(
    `select count(*)::int as count from ${table}`,
  )) as unknown as { count: number }[];
  return rows[0]?.count ?? 0;
}

function errorCode(body: unknown): string | undefined {
  const error = (body as { error?: { code?: string } }).error;
  return error?.code;
}
