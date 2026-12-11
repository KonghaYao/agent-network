import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from '../src/bun/migrate';
import { createD1 } from '../src/bun/d1';
import { getActor } from '../src/storage/queries';
import type { Principal } from '../src/domain/principal';
import { messageSend } from '../src/domain/messages/send';
import { messageCoreStatements, type MessageCore } from '../src/domain/messages/view';
import { roomBoardCommit, roomBoardContext, roomBoardGet } from '../src/domain/room-board';
import { roomBoardCommitSchema, type RoomBoardCommitInput } from '../src/contracts/room-board';
import { FOCUS_SERVICE_ACTOR_ID } from '../src/focus/service';
import { dispatchRoomBoardJob, tickRoomBoardJobs, stopRoomBoardJobs } from '../src/focus/room-board-jobs';
import { roomBoardEnqueueStatements, type RoomBoardJob } from '../src/focus/room-board-queue';
import { createFocusSwarmClient, type FocusObservation, type FocusSwarmClient } from '../src/focus/swarm-client';
import type { Env } from '../src/env';
import { startFocusFakeSwarm } from '../scripts/lib/focus-fake-swarm';
import { LIMITS } from '../src/contracts/limits';

const migrations = join(import.meta.dir, '../migrations');
let db: Database;
let d1: D1Database;
let seq = 0;
function seed(database: Database) {
  database.exec(`INSERT INTO actors(actor_id, kind, name, metadata, created_at, updated_at)
    VALUES ('owner','human','群主','{}',1,1),('other','human','其他','{}',1,1),
    ('secretary','agent','秘书','{}',1,1),('${FOCUS_SERVICE_ACTOR_ID}','agent','服务','{}',1,1);
    INSERT INTO rooms(room_id, kind, owner_id, created_at, updated_at)
    VALUES ('group','group','owner',1,1),('direct','direct',NULL,1,1),('short','group','owner',1,1);
    INSERT INTO room_members(room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at, updated_at)
    VALUES ('group','owner','owner','active',0,0,1,1),('group','secretary','member','active',0,0,1,1),
    ('direct','owner','member','active',0,0,1,1),('short','owner','owner','active',0,0,1,1);`);
}
async function principal(id: string): Promise<Principal> {
  return { actor: await getActor(d1, id), credentialHash: '', credential: null };
}
async function message(roomId = 'group', senderId = 'owner', body = '整理群任务') {
  seq++;
  const core: MessageCore = { messageId: `m${seq}`, roomId, senderId, clientMessageId: `c${seq}`,
    body, preview: body, bodyBytes: new TextEncoder().encode(body).length, replyTo: null, rootId: null, rootKey: `m${seq}`,
    hop: 0, invoke: [], mentionAll: false, mentions: [], reminders: [], deliveries: [], eventKey: `msg${seq}`, at: Date.now() };
  await d1.batch(messageCoreStatements(d1, core));
  return core;
}
async function job() {
  for (let i = 0; i < 10; i++) await message();
  const at = Date.now();
  db.prepare(`UPDATE room_board_jobs SET attempt_ref='attempt', status='running', lease_until=?,
    event_to_seq=999, pending_to_seq=999, generation=generation+1 WHERE room_id='group'`).run(at + 60000);
}
async function nextAttempt() {
  db.prepare(`UPDATE room_board_jobs SET status='running', attempt_ref='attempt', lease_until=?, generation=generation+1`).run(Date.now() + 60000);
}
const input = (): RoomBoardCommitInput => ({ room_id: 'group', attempt_ref: 'attempt', request_id: crypto.randomUUID(), items: [{
  title: '群工作', column_key: 'tracking', evidence: ['m1'], todos: [{ text: '执行', state: 'doing' }, { text: '检查', state: 'done' }],
}] });

beforeEach(() => { db = new Database(':memory:'); db.exec('PRAGMA foreign_keys=ON'); migrate(db, migrations); d1 = createD1(db); seq = 0; seed(db); });
afterEach(() => db.close());

describe('群看板', () => {
  test('第十条开启，后续计数；direct 不开启；空态与成员权限', async () => {
    const owner = await principal('owner');
    for (let i = 0; i < 9; i++) await message();
    expect((await roomBoardGet(d1, owner, 'group')).room_board).toBeNull();
    await message();
    expect((await roomBoardGet(d1, owner, 'group')).room_board?.message_count).toBe(10);
    await message();
    expect((await roomBoardGet(d1, owner, 'group')).room_board?.message_count).toBe(11);
    for (let i = 0; i < 11; i++) await message('direct');
    expect(db.query('SELECT * FROM room_boards WHERE room_id = ?').get('direct')).toBeNull();
    expect((await roomBoardGet(d1, owner, 'short')).items).toEqual([]);
    await expect(roomBoardGet(d1, await principal('other'), 'group')).rejects.toMatchObject({ code: 'NOT_MEMBER' });
    await expect(roomBoardGet(d1, owner, 'direct')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'actor_room_monitors'").get()).toBeNull();
    expect(db.query("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_room_board_%'").all()).toHaveLength(5);
  });
  test('people 取来源消息发送者、按 actor 去重，附每人最新可见来源', async () => {
    await job();
    await message('group', 'secretary');
    await message('group', 'other');
    const newest = await message('group', 'owner', '最新来源');
    const service = await principal(FOCUS_SERVICE_ACTOR_ID);
    const draft = input();
    draft.items = [
      { ...draft.items[0]!, title: '群工作', evidence: ['m1', 'm11', newest.messageId] },
      { title: '外部来源', column_key: 'tracking', evidence: ['m12'] },
    ];
    await roomBoardCommit(d1, service, draft);
    const owner = await principal('owner');
    const board = await roomBoardGet(d1, owner, 'group');
    const deduped = board.items.find((item) => item.title === '群工作')!;
    expect(deduped.people.map((person) => person.actor_id).sort()).toEqual(['owner', 'secretary']);
    expect(deduped.people.find((person) => person.actor_id === 'owner')).toMatchObject({
      name: '群主', kind: 'human',
      latest_source: { message_id: newest.messageId, preview: '最新来源' },
    });
    expect(deduped.people.find((person) => person.actor_id === 'secretary')?.latest_source)
      .toEqual({ message_id: 'm11', preview: '整理群任务' });
    expect(board.items.find((item) => item.title === '外部来源')?.people).toEqual([]);
    await nextAttempt();
    const contextBoard = await roomBoardContext(d1, service, 'group', 'attempt');
    expect(contextBoard.items.find((item) => item.title === '群工作')?.people).toEqual(deduped.people);
    // 人员离开后从相关人员中移除，卡片本身仍按来源可见性保留。
    db.exec("UPDATE room_members SET status='left' WHERE room_id='group' AND actor_id='secretary'");
    expect((await roomBoardGet(d1, owner, 'group')).items.find((item) => item.title === '群工作')?.people
      .map((person) => person.actor_id)).toEqual(['owner']);
    // 最新来源撤回后整卡按现有可见性规则隐藏，不会回退暴露已撤回消息。
    db.exec(`UPDATE messages SET body='', body_bytes=0 WHERE message_id='${newest.messageId}'`);
    expect((await roomBoardGet(d1, owner, 'group')).items.find((item) => item.title === '群工作')).toBeUndefined();
    await expect(roomBoardGet(d1, await principal('other'), 'group')).rejects.toMatchObject({ code: 'NOT_MEMBER' });
  });
  test('秘书写、进度、版本、幂等、来源失权及不改个人作业', async () => {
    await job();
    const service = await principal(FOCUS_SERVICE_ACTOR_ID);
    const owner = await principal('owner');
    const draft = input();
    await expect(roomBoardCommit(d1, owner, draft)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    const result = await roomBoardCommit(d1, service, draft);
    expect(await roomBoardCommit(d1, service, draft)).toEqual(result);
    await expect(roomBoardCommit(d1, service, { ...draft, items: [{ ...draft.items[0]!, title: '变更' }] })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    let card = (await roomBoardGet(d1, owner, 'group')).items[0]!;
    expect(card.progress).toBe(50);
    expect(card.todos[0]?.id).toBeTruthy();
    expect((await roomBoardGet(d1, await principal('secretary'), 'group')).items).toHaveLength(1);
    await nextAttempt();
    expect((await roomBoardContext(d1, service, 'group', 'attempt')).messages).toHaveLength(10);
    const update: RoomBoardCommitInput = { ...input(), items: [{ ...draft.items[0]!, item_id: card.item_id, expected_version: 1,
      todos: undefined, todo_states: [{ id: card.todos[0]!.id, state: 'done' }] }] };
    await roomBoardCommit(d1, service, update);
    card = (await roomBoardGet(d1, owner, 'group')).items[0]!;
    expect(card.progress).toBe(100); expect(card.version).toBe(2);
    await nextAttempt();
    await expect(roomBoardCommit(d1, service, { ...update, request_id: crypto.randomUUID() })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await message('direct');
    await expect(roomBoardCommit(d1, service, { ...input(), items: [{ ...draft.items[0]!, evidence: ['m11'] }] })).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    db.exec("UPDATE rooms SET member_history_policy='from_join' WHERE room_id='group'; UPDATE room_members SET joined_seq=5 WHERE actor_id='owner' AND room_id='group'");
    expect((await roomBoardGet(d1, owner, 'group')).items).toHaveLength(0);
    await expect(roomBoardCommit(d1, service, input())).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    expect(db.query('SELECT count(*) n FROM room_board_items').get()).toEqual({ n: 1 });
    db.exec("UPDATE room_members SET status='left' WHERE actor_id='owner' AND room_id='group'");
    await expect(roomBoardCommit(d1, service, input())).rejects.toMatchObject({ code: 'NOT_MEMBER' });
    db.exec('UPDATE room_board_jobs SET lease_until=1');
    await expect(roomBoardCommit(d1, service, input())).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    expect(db.query('SELECT count(*) n FROM focus_jobs').get()).toEqual({ n: 0 });
    expect(db.query('SELECT count(*) n FROM focus_bindings').get()).toEqual({ n: 0 });
    expect(db.query('SELECT count(*) n FROM focus_items').get()).toEqual({ n: 0 });
    expect(db.query("SELECT count(*) n FROM events WHERE event_type='room_board_updated'").get()).toEqual({ n: 2 });
  });
  test('并发版本只有一方成功，旧租约/跨群 context/撤回证据拒绝', async () => {
    await job();
    const service = await principal(FOCUS_SERVICE_ACTOR_ID);
    const initial = await roomBoardCommit(d1, service, input());
    await nextAttempt();
    const change = () => ({ ...input(), items: [{ ...input().items[0]!, item_id: initial.items[0]!.item_id, expected_version: 1 }] });
    const results = await Promise.allSettled([roomBoardCommit(d1, service, change()), roomBoardCommit(d1, service, change())]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    await expect(roomBoardContext(d1, service, 'short', 'attempt')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await nextAttempt();
    db.exec("UPDATE messages SET body='',body_bytes=0 WHERE message_id='m1'");
    expect((await roomBoardGet(d1, await principal('owner'), 'group')).items).toHaveLength(0);
    await expect(roomBoardCommit(d1, service, input())).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    expect(db.query('SELECT count(*) n FROM room_board_items').get()).toEqual({ n: 1 });
    db.exec('UPDATE room_board_jobs SET lease_until=1');
    await expect(roomBoardCommit(d1, service, input())).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
  });
  test('消息幂等重放不重复开启或计数', async () => {
    for (let i = 0; i < 9; i++) await message();
    const owner = await principal('owner');
    const send = { room_id: 'group', request_id: 'tenth', client_message_id: 'tenth', body: '第十条', invoke: [] };
    const first = await messageSend(d1, owner, send);
    expect(await messageSend(d1, owner, send)).toEqual(first);
    expect((await roomBoardGet(d1, owner, 'group')).room_board?.message_count).toBe(10);
    expect(db.query('SELECT count(*) n FROM room_boards').get()).toEqual({ n: 1 });
  });
  test('todo 40 字与无项数上限、严格拒绝 owner/progress/archived', () => {
    const draft = input();
    draft.items[0]!.todos = Array.from({ length: 150 }, () => ({ text: '字'.repeat(40) }));
    expect(roomBoardCommitSchema.safeParse(draft).success).toBe(true);
    draft.items[0]!.todos![0]!.text += '字';
    expect(roomBoardCommitSchema.safeParse(draft).success).toBe(false);
    expect(roomBoardCommitSchema.safeParse({ ...input(), owner: 'owner' }).success).toBe(false);
    for (const field of ['progress', 'archived']) expect(roomBoardCommitSchema.safeParse({ ...input(), items: [{ ...input().items[0], [field]: true }] }).success).toBe(false);
  });
  test('队列合并/并发、运行窗口冻结、完成后新消息接续', async () => {
    for (let i = 0; i < 10; i++) await message();
    const first = db.query('SELECT * FROM room_board_jobs').get() as RoomBoardJob;
    await Promise.all([d1.batch(roomBoardEnqueueStatements(d1, 'group', Date.now())), message(), message()]);
    expect(db.query('SELECT COUNT(*) n FROM room_board_jobs').get()).toEqual({ n: 1 });
    let current = db.query('SELECT * FROM room_board_jobs').get() as RoomBoardJob;
    expect(current.event_to_seq).toBeGreaterThan(first.event_to_seq);
    expect(current.retry_at).toBe(first.retry_at);
    db.exec("UPDATE room_board_jobs SET status='running',lease_until=9999999999999");
    await message();
    const running = db.query('SELECT * FROM room_board_jobs').get() as RoomBoardJob;
    expect(running.event_to_seq).toBe(current.event_to_seq);
    expect(running.pending_to_seq).toBeGreaterThan(running.event_to_seq);
    db.exec("UPDATE room_board_jobs SET status='completed',lease_until=NULL");
    const env = { DB: d1, FOCUS: { baseUrl: 'http://127.0.0.1', apiKey: crypto.randomUUID(),
      model: 'test', mcpUrl: 'http://127.0.0.1/mcp', serviceToken: crypto.randomUUID() } } as Env;
    await tickRoomBoardJobs(env, { dispatch: false });
    expect(db.query("SELECT COUNT(*) n FROM room_board_jobs WHERE status='queued'").get()).toEqual({ n: 1 });
    current = db.query("SELECT * FROM room_board_jobs WHERE status='queued'").get() as RoomBoardJob;
    expect(current.event_from_seq).toBe(running.event_to_seq);
    for (let i = 0; i < 11; i++) await message('direct');
    expect(db.query("SELECT COUNT(*) n FROM room_board_jobs WHERE room_id='direct'").get()).toEqual({ n: 0 });
  });
  test('独立 worker 不需要个人 Focus，工具回调先于输入收据也能写卡/todo/progress', async () => {
    for (let i = 0; i < 10; i++) await message();
    db.exec('UPDATE room_board_jobs SET retry_at=0');
    const queued = db.query('SELECT * FROM room_board_jobs').get() as RoomBoardJob;
    const service = await principal(FOCUS_SERVICE_ACTOR_ID);
    const owner = await principal('owner');
    let submissions = 0;
    const client: FocusSwarmClient = {
      async ensureSession(binding) { expect(binding.role).toBe('room_board'); return { sessionId: 'room-session', rootSessionId: 'room-root' }; },
      async refreshSession() {}, async observe() { throw new Error('test_no_stream'); },
      async submitInput(_session, text, key) {
        submissions++;
        expect(text).toContain(queued.attempt_ref); expect(key).toBe(queued.submission_key);
        expect((await roomBoardContext(d1, service, 'group', queued.attempt_ref)).messages).toHaveLength(10);
        await roomBoardCommit(d1, service, { ...input(), attempt_ref: queued.attempt_ref });
        return { inputId: 'room-input', accepted: true, disposition: null, mode: null, lastItemSeq: null };
      },
      async cancelActive() { throw new Error('unused'); }, async listItems() { return { items: [], nextCursor: null }; },
      async retrieveTurn() { return { turnId: 'unused', status: null, error: null }; },
    };
    const env = { DB: d1 } as Env;
    await Promise.all([dispatchRoomBoardJob(env, queued.job_id, client), dispatchRoomBoardJob(env, queued.job_id, client)]);
    expect(submissions).toBe(1);
    expect(db.query('SELECT status FROM room_board_jobs').get()).toEqual({ status: 'completed' });
    expect((await roomBoardGet(d1, owner, 'group')).items[0]?.progress).toBe(50);
    expect(db.query('SELECT COUNT(*) n FROM focus_bindings').get()).toEqual({ n: 0 });
    expect(db.query('SELECT COUNT(*) n FROM focus_jobs').get()).toEqual({ n: 0 });
    expect(db.query('SELECT COUNT(*) n FROM focus_items').get()).toEqual({ n: 0 });
  });
  test('真实 SDK 的 409/429 延后重放同键；未知/租约/启动失效旧尝试且有界退出', async () => {
    for (let i = 0; i < 10; i++) await message();
    const fake = startFocusFakeSwarm({ submitStatus: 409 });
    fake.behavior.streamEvent = { type: 'test.keepalive' };
    const config = { baseUrl: fake.url, apiKey: crypto.randomUUID(), model: 'same-focus-model',
      mcpUrl: 'http://127.0.0.1/mcp', serviceToken: crypto.randomUUID() };
    const env = { DB: d1, FOCUS: config } as Env;
    const client = createFocusSwarmClient(config);
    const read = () => db.query('SELECT * FROM room_board_jobs ORDER BY created_at LIMIT 1').get() as RoomBoardJob;
    try {
      db.exec('UPDATE room_board_jobs SET retry_at=0');
      const initial = read();
      await dispatchRoomBoardJob(env, initial.job_id, client);
      expect(read().status).toBe('waiting'); expect(read().lease_until).toBeNull();
      expect(read().attempt_ref).toBe(initial.attempt_ref);
      expect(read().retry_at).toBeGreaterThan(Date.now());
      expect(read().last_error).toBe('focus_swarm_unavailable');
      const create = fake.requests.find((r) => r.path === '/agents/sessions')!;
      expect((create.body as { agent: { instructions: string; model: string } }).agent.instructions).toContain('独立房间级秘书');
      expect((create.body as { agent: { model: string } }).agent.model).toBe(config.model);
      db.exec('UPDATE room_board_jobs SET retry_at=0');
      await tickRoomBoardJobs(env, { dispatch: false });
      fake.behavior.submitStatus = 429;
      await dispatchRoomBoardJob(env, initial.job_id, client);
      expect(read().submission_key).toBe(initial.submission_key);
      expect(fake.requests.filter((r) => r.path.endsWith('/events') && r.method === 'POST').every((r) =>
        r.idempotencyKey === initial.submission_key || JSON.stringify(r.body).includes(initial.submission_key))).toBe(true);
      db.exec('UPDATE room_board_jobs SET retry_at=0');
      await tickRoomBoardJobs(env, { dispatch: false });
      fake.behavior.submitStatus = 503;
      await dispatchRoomBoardJob(env, initial.job_id, client);
      expect(read().status).toBe('failed'); expect(read().attempt_ref).not.toBe(initial.attempt_ref);
      expect(read().last_error).not.toContain(fake.behavior.errorBody);
      await expect(roomBoardContext(d1, await principal(FOCUS_SERVICE_ACTOR_ID), 'group', initial.attempt_ref)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      await message();
      expect(db.query("SELECT COUNT(*) n FROM room_board_jobs WHERE status='queued'").get()).toEqual({ n: 1 });
      db.exec("UPDATE room_board_jobs SET status='running', lease_until=1 WHERE status='queued'");
      await tickRoomBoardJobs(env, { dispatch: false });
      let next = db.query("SELECT * FROM room_board_jobs WHERE status='waiting'").get() as RoomBoardJob;
      expect(next.last_error).toBe('room_board_lease_expired');
      expect(next.generation).toBe(2);
      db.exec(`UPDATE room_board_jobs SET status='running', lease_until=${Date.now() + LIMITS.focusJobLeaseMs},retry_at=0 WHERE status='waiting'`);
      await tickRoomBoardJobs(env, { startup: true, dispatch: false });
      next = db.query("SELECT * FROM room_board_jobs WHERE status='waiting'").get() as RoomBoardJob;
      expect(next.generation).toBe(3);
      expect(db.query("SELECT COUNT(*) n FROM room_board_jobs WHERE status IN ('queued','running','waiting','submitted')").get()).toEqual({ n: 1 });
    } finally { stopRoomBoardJobs(env); await fake.close(); }
  });
  test('blocked/失败不阻塞其他群，权限换代与旧 attempt 不能写回', async () => {
    for (let i = 0; i < 10; i++) { await message(); await message('short'); }
    db.exec('UPDATE room_board_jobs SET retry_at=0');
    const env = { DB: d1 } as Env;
    const service = await principal(FOCUS_SERVICE_ACTOR_ID);
    const jobs = db.query('SELECT * FROM room_board_jobs ORDER BY room_id').all() as RoomBoardJob[];
    const client: FocusSwarmClient = {
      async ensureSession(binding) { return { sessionId: binding.provisioningKey, rootSessionId: binding.provisioningKey }; },
      async refreshSession() {}, async observe() { throw new Error('test_no_stream'); },
      async submitInput(_session, text) {
        const job = jobs.find((j) => text.includes(j.attempt_ref))!;
        if (job.room_id === 'short') await roomBoardCommit(d1, service, { room_id: 'short', attempt_ref: job.attempt_ref,
          request_id: crypto.randomUUID(), items: [] });
        return { inputId: 'test-input', accepted: true, disposition: job.room_id === 'group' ? 'blocked' : null,
          mode: null, lastItemSeq: null };
      },
      async cancelActive() { throw new Error('unused'); }, async listItems() { return { items: [], nextCursor: null }; },
      async retrieveTurn() { return { turnId: 'unused', status: null, error: null }; },
    };
    await Promise.all(jobs.map((j) => dispatchRoomBoardJob(env, j.job_id, client)));
    expect(db.query("SELECT status FROM room_board_jobs WHERE room_id='group'").get()).toEqual({ status: 'waiting' });
    expect(db.query("SELECT status,input_id FROM room_board_jobs WHERE room_id='short'").get()).toEqual({ status: 'completed', input_id: 'test-input' });
    const old = jobs.find((j) => j.room_id === 'group')!;
    await expect(roomBoardContext(d1, service, 'group', old.attempt_ref)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    const waiting = db.query("SELECT * FROM room_board_jobs WHERE room_id='group'").get() as RoomBoardJob;
    db.exec("UPDATE room_board_jobs SET status='running',lease_until=9999999999999 WHERE room_id='group'; UPDATE rooms SET policy_revision=policy_revision+1 WHERE room_id='group'");
    await expect(roomBoardCommit(d1, service, { ...input(), attempt_ref: waiting.attempt_ref })).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    expect(db.query('SELECT COUNT(*) n FROM room_board_items').get()).toEqual({ n: 0 });
    expect(() => db.exec("UPDATE room_board_jobs SET submission_key='changed' WHERE room_id='group'")).toThrow('room_board_attempt_immutable');
  });
  test('ensureSession 超时按未知结果延后，且同一 jobId 可再次派发', async () => {
    for (let i = 0; i < 10; i++) await message();
    db.exec('UPDATE room_board_jobs SET retry_at=0');
    const before = db.query('SELECT * FROM room_board_jobs').get() as RoomBoardJob;
    const env = { DB: d1 } as Env;
    const timeouts = { ensureSessionMs: 20, observeMs: 20, submitMs: 20 };
    const hung: FocusSwarmClient = {
      async ensureSession() { return new Promise<never>(() => {}); },
      async refreshSession() {},
      async observe() { throw new Error('test_no_stream'); },
      async submitInput() { throw new Error('test_unexpected_submit'); },
      async cancelActive() { throw new Error('unused'); },
      async listItems() { return { items: [], nextCursor: null }; },
      async retrieveTurn() { return { turnId: 'unused', status: null, error: null }; },
    };
    await dispatchRoomBoardJob(env, before.job_id, hung, timeouts);
    const deferred = db.query('SELECT * FROM room_board_jobs WHERE job_id = ?').get(before.job_id) as RoomBoardJob;
    expect(deferred.status).toBe('waiting');
    expect(deferred.lease_until).toBeNull();
    expect(deferred.input_id).toBeNull();
    expect(deferred.attempt_ref).not.toBe(before.attempt_ref);
    expect(deferred.generation).toBe(before.generation + 1);
    expect(deferred.last_error).toBe('focus_swarm_timeout');

    // 超时后 flights 必须已释放：把作业放回 queued，同一 jobId 能再次取得租约并执行。
    db.prepare("UPDATE room_board_jobs SET status='queued', retry_at=0 WHERE job_id = ?").run(before.job_id);
    let sessions = 0;
    const healthy: FocusSwarmClient = {
      async ensureSession() { sessions++; return { sessionId: 'retry-session', rootSessionId: 'retry-root' }; },
      async refreshSession() {},
      async observe() { throw new Error('test_no_stream'); },
      async submitInput() {
        return { inputId: 'retry-input', accepted: true, disposition: null, mode: null, lastItemSeq: null };
      },
      async cancelActive() { throw new Error('unused'); },
      async listItems() { return { items: [], nextCursor: null }; },
      async retrieveTurn() { return { turnId: 'unused', status: null, error: null }; },
    };
    await dispatchRoomBoardJob(env, before.job_id, healthy, timeouts);
    expect(sessions).toBe(1);
    expect(db.query('SELECT status, input_id FROM room_board_jobs WHERE job_id = ?').get(before.job_id))
      .toEqual({ status: 'running', input_id: 'retry-input' });
  });
  test('submitInput 超时按未知结果延后，并关闭已建立的事件流', async () => {
    for (let i = 0; i < 10; i++) await message();
    db.exec('UPDATE room_board_jobs SET retry_at=0');
    const before = db.query('SELECT * FROM room_board_jobs').get() as RoomBoardJob;
    const env = { DB: d1 } as Env;
    let closes = 0;
    let submits = 0;
    const client: FocusSwarmClient = {
      async ensureSession() { return { sessionId: 'submit-session', rootSessionId: 'submit-root' }; },
      async refreshSession() {},
      async observe() {
        return { after: null, events: (async function* () {})(), close() { closes++; } };
      },
      async submitInput() { submits++; return new Promise<never>(() => {}); },
      async cancelActive() { throw new Error('unused'); },
      async listItems() { return { items: [], nextCursor: null }; },
      async retrieveTurn() { return { turnId: 'unused', status: null, error: null }; },
    };
    await dispatchRoomBoardJob(env, before.job_id, client, { ensureSessionMs: 20, observeMs: 20, submitMs: 20 });
    const deferred = db.query('SELECT * FROM room_board_jobs WHERE job_id = ?').get(before.job_id) as RoomBoardJob;
    expect(submits).toBe(1);
    expect(closes).toBe(1);
    expect(deferred.status).toBe('waiting');
    expect(deferred.last_error).toBe('focus_swarm_timeout');
    expect(deferred.input_id).toBeNull();
    expect(deferred.session_id).toBeNull();
    expect(deferred.attempt_ref).not.toBe(before.attempt_ref);
    expect(deferred.generation).toBe(before.generation + 1);
  });
  test('observe 建流超时不吞掉，延后作业并在迟到时关闭事件流', async () => {
    for (let i = 0; i < 10; i++) await message();
    db.exec('UPDATE room_board_jobs SET retry_at=0');
    const before = db.query('SELECT * FROM room_board_jobs').get() as RoomBoardJob;
    const env = { DB: d1 } as Env;
    let closes = 0;
    let submits = 0;
    let release!: (observation: FocusObservation) => void;
    const late = new Promise<FocusObservation>((resolve) => { release = resolve; });
    const client: FocusSwarmClient = {
      async ensureSession() { return { sessionId: 'observe-session', rootSessionId: 'observe-root' }; },
      async refreshSession() {},
      async observe() { return late; },
      async submitInput() {
        submits++;
        return { inputId: 'unused', accepted: true, disposition: null, mode: null, lastItemSeq: null };
      },
      async cancelActive() { throw new Error('unused'); },
      async listItems() { return { items: [], nextCursor: null }; },
      async retrieveTurn() { return { turnId: 'unused', status: null, error: null }; },
    };
    await dispatchRoomBoardJob(env, before.job_id, client, { ensureSessionMs: 20, observeMs: 20, submitMs: 20 });
    const deferred = db.query('SELECT * FROM room_board_jobs WHERE job_id = ?').get(before.job_id) as RoomBoardJob;
    expect(submits).toBe(0);
    expect(deferred.status).toBe('waiting');
    expect(deferred.last_error).toBe('focus_swarm_timeout');
    expect(deferred.attempt_ref).not.toBe(before.attempt_ref);
    release({ after: null, events: (async function* () {})(), close() { closes++; } });
    await Bun.sleep(5);
    expect(closes).toBe(1);
  });
  test('0058 兼容旧配置并补开达到阈值的群，重复迁移无变化', () => {
    const old = new Database(':memory:');
    try {
      old.exec('PRAGMA foreign_keys=ON');
      const files = readdirSync(migrations).filter((file) => file.endsWith('.sql')).sort();
      for (const file of files.filter((file) => !file.startsWith('0058'))) old.exec(readFileSync(join(migrations, file), 'utf8'));
      seed(old);
      old.exec("INSERT INTO actor_room_monitors VALUES ('owner','group','http://localhost',1,1)");
      for (const room of ['group', 'direct', 'short']) for (let i = 0; i < (room === 'short' ? 9 : 11); i++) {
        old.prepare(`INSERT INTO messages(message_id,room_id,sender_id,client_message_id,created_seq,body,body_bytes,preview,created_at)
          VALUES (?,?,'owner',?,?,'旧消息',9,'旧消息',1)`).run(`${room}${i}`, room, `${room}${i}`, i + 1);
      }
      old.exec(readFileSync(join(migrations, '0058_room_boards.sql'), 'utf8'));
      expect(old.query('SELECT room_id,message_count FROM room_boards').all()).toEqual([{ room_id: 'group', message_count: 11 }]);
      expect(old.query('SELECT room_id,status,event_to_seq FROM room_board_jobs').all()).toEqual([{ room_id: 'group', status: 'queued', event_to_seq: 11 }]);
      expect(old.query('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(old.query("SELECT * FROM sqlite_master WHERE sql LIKE '%REFERENCES actor_room_monitors%'").all()).toEqual([]);
    } finally { old.close(); }
    expect(migrate(db, migrations)).toEqual([]);
  });
});
