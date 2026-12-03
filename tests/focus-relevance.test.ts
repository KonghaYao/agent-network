import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createD1 } from '../src/bun/d1';
import { migrate } from '../src/bun/migrate';
import { focusEnable } from '../src/domain/focus/bindings';
import { resolveFocusRelevance } from '../src/domain/focus/relevance';
import type { Env } from '../src/env';
import { scanFocusEvents } from '../src/focus/watch';
import { getActor } from '../src/storage/queries';
import { cleanupFocusRelevance } from '../scripts/focus-relevance-cleanup';
import { focusRuntimeSeed } from '../scripts/lib/focus-runtime-seed';

const ids = { AT: 1760000000000, H1: 'usr_owner', H2: 'usr_other', A1: 'agt_owned',
  G1: 'rm_other_group', G2: 'rm_owned_group', DM: 'rm_direct' };
let sqlite: Database;
let db: D1Database;
let directory: string;
let path: string;
let seeds: ReturnType<typeof focusRuntimeSeed>;
let secretary: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'focus-relevance-'));
  path = join(directory, 'test.sqlite');
  sqlite = new Database(path);
  sqlite.exec('PRAGMA foreign_keys = ON');
  migrate(sqlite, join(import.meta.dir, '../migrations'));
  db = createD1(sqlite);
  seeds = focusRuntimeSeed(sqlite, ids);
  seeds.seedBase();
  // owner 在 G1 仅为成员，在 G2 才是房主。
  sqlite.prepare('UPDATE rooms SET owner_id = ? WHERE room_id = ?').run(ids.H2, ids.G1);
  sqlite.prepare("UPDATE room_members SET role = 'member' WHERE room_id = ? AND actor_id = ?").run(ids.G1, ids.H1);
  sqlite.prepare("UPDATE room_members SET role = 'owner' WHERE room_id = ? AND actor_id = ?").run(ids.G1, ids.H2);
  sqlite.prepare(`INSERT INTO agent_managements
    (binding_id, agent_id, manager_id, status, grant_source, initiated_by, created_at, updated_at)
    VALUES ('management', ?, ?, 'active', 'created', ?, ?, ?)`)
    .run(ids.A1, ids.H1, ids.H1, ids.AT, ids.AT);
  const actor = await getActor(db, ids.H1);
  const enabled = await focusEnable(db, { actor, credential: null, credentialHash: '' }, { request_id: 'enable' });
  secretary = enabled.secretary_actor_id!;
});

afterEach(async () => {
  sqlite.close();
  await rm(directory, { recursive: true, force: true });
});

function mention(messageId: string, actor: string, kind: 'human' | 'agent', source = 'explicit') {
  sqlite.prepare(`INSERT INTO message_mentions (message_id, actor_id, actor_kind, source, created_at)
    VALUES (?, ?, ?, ?, ?)`).run(messageId, actor, kind, source, ids.AT);
}

function fixtureMessages() {
  const unrelated = seeds.seedMessage(ids.G1, ids.H2, '维护员发布通知');
  const own = seeds.seedMessage(ids.G1, ids.H1, '新增在线预览');
  const atOwner = seeds.seedMessage(ids.G1, ids.H2, '@owner 看板 bug');
  mention(atOwner.messageId, ids.H1, 'human', 'text');
  const atAgent = seeds.seedMessage(ids.G1, ids.H2, '@owned 请处理');
  mention(atAgent.messageId, ids.A1, 'agent');
  const direct = seeds.seedMessage(ids.DM, ids.H2, '直聊');
  const agent = seeds.seedMessage(ids.G1, ids.A1, '我的 Agent 回复');
  const ownedRoom = seeds.seedMessage(ids.G2, ids.H2, '房主房间');
  const invoke = seeds.seedMessage(ids.G1, ids.H2, '仅 invoke 的历史消息');
  const delivery = seeds.seedDeliveryClaimEvent(ids.G1, invoke, ids.A1, ids.A1);
  return { unrelated, own, atOwner, atAgent, direct, agent, ownedRoom, invoke, delivery };
}

test('watch：仅群成员不入队；本人、提及、invoke、直聊、Agent 发送与房主均入队', async () => {
  const messages = fixtureMessages();
  // 无关源消息的 delivery 操作者即使是 owner，也不能改变 relevance。
  const unrelatedDelivery = seeds.seedDeliveryClaimEvent(ids.G1, messages.unrelated, ids.H2, ids.H1);
  // 故意给 delivery 事件错误 metadata，必须以持久 delivery 的源消息为准。
  sqlite.prepare(`UPDATE events SET metadata = ? WHERE ref_id = ? AND event_type = 'delivery_claimed'`)
    .run(JSON.stringify({ message_id: messages.own.messageId }), unrelatedDelivery);
  const result = await scanFocusEvents({ DB: db } as Env);
  const rows = sqlite.prepare('SELECT message_id, source_kind FROM focus_candidates WHERE owner_actor_id = ?')
    .all(ids.H1) as Array<{ message_id: string; source_kind: string }>;
  expect(rows.filter((row) => row.message_id === messages.unrelated.messageId)).toEqual([]);
  for (const key of ['own', 'atOwner', 'atAgent', 'direct', 'agent', 'ownedRoom', 'invoke'] as const) {
    expect(rows.some((row) => row.message_id === messages[key].messageId && row.source_kind === 'message')).toBe(true);
  }
  expect(rows.filter((row) => row.source_kind === 'delivery').map((row) => row.message_id)).toEqual([messages.invoke.messageId]);
  expect(result.candidates).toBe(8);
  sqlite.prepare("UPDATE focus_bindings SET status = 'active' WHERE owner_actor_id = ?").run(ids.H1);
  expect((await scanFocusEvents({ DB: db } as Env)).candidates).toBe(0);
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM focus_jobs').get()).toEqual({ n: 1 });
  const activeUnrelated = seeds.seedMessage(ids.G1, ids.H2, 'active 时也只是普通群消息');
  expect((await scanFocusEvents({ DB: db } as Env)).candidates).toBe(0);
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM focus_candidates WHERE message_id = ?').get(activeUnrelated.messageId)).toEqual({ n: 0 });
});

test('relevance 排除已归档 Agent、撤销管理、非 direct 成员；watch 仍校验历史边界', async () => {
  const source = seeds.seedMessage(ids.G1, ids.A1, 'Agent 消息');
  const atAgent = seeds.seedMessage(ids.G1, ids.H2, '@Agent');
  mention(atAgent.messageId, ids.A1, 'agent');
  const sources = [source, atAgent].map((row) => ({ message_id: row.messageId, room_id: ids.G1 }));
  expect([...(await resolveFocusRelevance(db, ids.H1, sources)).values()]).toEqual([true, true]);
  sqlite.prepare('UPDATE actors SET archived_at = ? WHERE actor_id = ?').run(ids.AT, ids.A1);
  expect([...(await resolveFocusRelevance(db, ids.H1, sources)).values()]).toEqual([false, false]);
  sqlite.prepare('UPDATE actors SET archived_at = NULL WHERE actor_id = ?').run(ids.A1);
  sqlite.exec("UPDATE agent_managements SET status = 'revoked'");
  expect([...(await resolveFocusRelevance(db, ids.H1, sources)).values()]).toEqual([false, false]);
  const direct = seeds.seedMessage(ids.DM, ids.H2, '直聊');
  sqlite.prepare("UPDATE room_members SET status = 'left' WHERE room_id = ? AND actor_id = ?").run(ids.DM, ids.H1);
  expect((await resolveFocusRelevance(db, ids.H1, [{ message_id: direct.messageId, room_id: ids.DM }])).get(direct.messageId)).toBe(false);
  const own = seeds.seedMessage(ids.G1, ids.H1, '旧消息');
  sqlite.prepare("UPDATE rooms SET member_history_policy = 'from_join' WHERE room_id = ?").run(ids.G1);
  sqlite.prepare('UPDATE room_members SET joined_seq = ? WHERE room_id = ? AND actor_id = ?').run(own.seq + 1, ids.G1, ids.H1);
  await scanFocusEvents({ DB: db } as Env);
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM focus_candidates').get()).toEqual({ n: 0 });
});

function item(id: string, sources: Array<{ messageId: string; roomId: string; deliveryId?: string }>) {
  sqlite.prepare(`INSERT INTO focus_items
    (item_id, owner_actor_id, secretary_actor_id, title, column_key, next_step, summary, created_at, updated_at)
    VALUES (?, ?, ?, '卡片', 'tracking', '', '', ?, ?)`).run(id, ids.H1, secretary, ids.AT, ids.AT);
  for (const [index, source] of sources.entries()) {
    sqlite.prepare(`INSERT INTO focus_evidence
      (evidence_id, item_id, owner_actor_id, source_kind, source_key, room_id, message_id, delivery_id,
       source_revision, purpose, occurred_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'source', ?, ?)`)
      .run(`${id}_${index}`, id, ids.H1, source.deliveryId ? 'delivery' : 'message',
        source.deliveryId ? `delivery:${source.deliveryId}` : `message:${source.messageId}`,
        source.roomId, source.messageId, source.deliveryId ?? null, ids.AT, ids.AT);
  }
}

test('清理 CLI 默认只读 dry-run；apply 归档无关卡并保留相关、多来源与未知卡，版本/事件正确', async () => {
  const messages = fixtureMessages();
  const source = (key: Exclude<keyof typeof messages, 'delivery'>, roomId = ids.G1) => ({ messageId: messages[key].messageId, roomId });
  item('unrelated', [source('unrelated')]);
  const unrelatedDelivery = seeds.seedDeliveryClaimEvent(ids.G1, messages.unrelated, ids.H2, ids.H1);
  item('unrelated_delivery', [{ ...source('unrelated'), deliveryId: unrelatedDelivery }]);
  for (const key of ['own', 'atOwner', 'atAgent', 'agent', 'invoke'] as const) item(key, [source(key)]);
  item('direct', [source('direct', ids.DM)]);
  item('ownedRoom', [source('ownedRoom', ids.G2)]);
  item('related_delivery', [{ ...source('invoke'), deliveryId: messages.delivery }]);
  item('mixed', [source('unrelated'), source('own')]);
  item('unknown', []);
  item('missing', [{ messageId: 'missing_message', roomId: ids.G1 }]);
  const before = sqlite.serialize();
  const command = [process.execPath, join(import.meta.dir, '../scripts/focus-relevance-cleanup.ts'), '--db', path, '--owner', ids.H1];
  const dry = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' });
  const output = await new Response(dry.stdout).text();
  const error = await new Response(dry.stderr).text();
  expect(await dry.exited).toBe(0);
  expect(error).toBe('');
  expect(output).toContain('DRY-RUN owner=usr_owner');
  expect(output).toContain('WOULD_ARCHIVE item_id=unrelated version=1');
  expect(output).toContain('SKIP_UNKNOWN item_id=missing');
  expect(sqlite.serialize()).toEqual(before);
  const apply = Bun.spawn([...command, '--apply'], { stdout: 'pipe', stderr: 'pipe' });
  const applied = await new Response(apply.stdout).text();
  const applyError = await new Response(apply.stderr).text();
  expect(applyError).toBe('');
  expect(await apply.exited).toBe(0);
  expect(applied).toContain('ARCHIVED item_id=unrelated version=1 -> 2');
  expect(applied).toContain(JSON.stringify({ scanned: 13, unrelated: 2, archived: 2, kept: 9, skipped: 2 }));
  const archived = sqlite.prepare('SELECT item_id, version, archived_by FROM focus_items WHERE archived_at IS NOT NULL ORDER BY item_id').all();
  expect(archived).toEqual(['unrelated', 'unrelated_delivery'].map((item_id) => ({ item_id, version: 2, archived_by: ids.H1 })));
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM focus_items WHERE archived_at IS NULL AND version = 1').get()).toEqual({ n: 11 });
  const events = sqlite.prepare("SELECT scope_kind, scope_id, metadata FROM events WHERE event_type = 'focus_updated' AND ref_id IS NOT NULL").all() as Array<{ scope_kind: string; scope_id: string; metadata: string }>;
  expect(events).toHaveLength(2);
  for (const event of events) {
    expect(event.scope_kind).toBe('actor');
    expect(event.scope_id).toBe(ids.H1);
    expect(JSON.parse(event.metadata)).toMatchObject({ change: 'archived', version: 2 });
  }
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM outbox JOIN events USING(event_seq) WHERE event_key LIKE 'focus_updated:%:archived'").get()).toEqual({ n: 2 });
  expect(sqlite.prepare('SELECT pending_count FROM actors WHERE actor_id = ?').get(ids.H1)).toEqual({ pending_count: 0 });
  expect((await cleanupFocusRelevance(sqlite, ids.H1, true, () => {})).archived).toBe(0);
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'focus_updated' AND ref_id IS NOT NULL").get()).toEqual({ n: 2 });
});

test('清理归档事务失败：卡版本、归档标记、operations 与通知整卡回滚', async () => {
  const message = seeds.seedMessage(ids.G1, ids.H2, '无关消息');
  item('rollback', [{ messageId: message.messageId, roomId: ids.G1 }]);
  const operations = sqlite.prepare('SELECT COUNT(*) AS n FROM operations').get();
  sqlite.exec(`CREATE TRIGGER reject_cleanup_outbox BEFORE INSERT ON outbox
    BEGIN SELECT RAISE(ABORT, 'cleanup_test_failure'); END`);
  await expect(cleanupFocusRelevance(sqlite, ids.H1, true, () => {})).rejects.toThrow('cleanup_test_failure');
  expect(sqlite.inTransaction).toBe(false);
  expect(sqlite.prepare("SELECT version, archived_at FROM focus_items WHERE item_id = 'rollback'").get())
    .toEqual({ version: 1, archived_at: null });
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM operations').get()).toEqual(operations);
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'focus_updated' AND ref_id = 'rollback'").get()).toEqual({ n: 0 });
});
