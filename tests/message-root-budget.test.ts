import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';

import { createD1 } from '../src/bun/d1';
import { migrate } from '../src/bun/migrate';
import { LIMITS } from '../src/contracts/limits';
import type { MessageSendInput } from '../src/contracts/schemas';
import { deliveryClaim } from '../src/domain/deliveries';
import { messageSend } from '../src/domain/messages/send';
import type { Principal } from '../src/domain/principal';
import { getActor, getMessage } from '../src/storage/queries';
import { GUARDS } from '../src/storage/guards';

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

async function fixture() {
  const sqlite = new Database(':memory:');
  databases.push(sqlite);
  sqlite.exec('PRAGMA foreign_keys = ON');
  migrate(sqlite, join(import.meta.dir, '../migrations'));
  const at = Date.now();
  for (const [id, kind] of [['human', 'human'], ['reader', 'human'], ['agent', 'agent'], ['worker', 'agent']] as const) {
    sqlite.prepare(`INSERT INTO actors (actor_id, kind, agent_session_id, name, metadata, created_at, updated_at)
      VALUES (?, ?, ?, ?, '{}', ?, ?)`).run(id, kind, kind === 'agent' ? `session_${id}` : null, id, at, at);
  }
  sqlite.prepare(`INSERT INTO rooms (room_id, kind, owner_id, title, created_at, updated_at)
    VALUES ('room', 'group', 'human', '预算回归', ?, ?)`).run(at, at);
  for (const id of ['human', 'reader', 'agent', 'worker']) {
    sqlite.prepare(`INSERT INTO room_members (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at)
      VALUES ('room', ?, ?, 'active', 0, 0, ?)`).run(id, id === 'human' ? 'owner' : 'member', at);
  }
  const db = createD1(sqlite);
  async function send(sender: string, overrides: Partial<MessageSendInput> = {}) {
    const principal: Principal = { actor: await getActor(db, sender), credential: null, credentialHash: '' };
    return messageSend(db, principal, {
      room_id: 'room', body: '预算回归消息', invoke: [],
      request_id: crypto.randomUUID(), client_message_id: crypto.randomUUID(), ...overrides,
    });
  }
  async function stored(id: string) {
    const row = await getMessage(db, id);
    if (!row) throw new Error('测试消息未落库');
    return row;
  }
  async function chain() {
    const root = await send('human');
    let parent = root;
    for (let hop = 1; hop <= LIMITS.cooperationDepthMax; hop += 1) {
      parent = await send('agent', { reply_to: parent.message.message_id });
      expect(parent.message.hop).toBe(hop);
      expect(parent.message.root_id).toBe(root.message.message_id);
    }
    return { root, parent };
  }
  async function fullRoot() {
    const root = await send('human');
    let parent = root;
    for (let count = 0; count < LIMITS.rootDeliveryMax; count += 1) {
      parent = await send('agent', { reply_to: root.message.message_id, invoke: ['worker'] });
    }
    expect((await stored(parent.message.message_id)).root_invocations_used).toBe(LIMITS.rootDeliveryMax);
    return { root, parent };
  }
  return { sqlite, db, send, stored, chain, fullRoot };
}

function expectNewRoot(row: Awaited<ReturnType<typeof getMessage>>, used: number) {
  expect(row).not.toBeNull();
  expect(row!.hop).toBe(0);
  expect(row!.root_id).toBeNull();
  expect(row!.root_id ?? row!.message_id).toBe(row!.message_id);
  expect(row!.root_invocations_used).toBe(used);
}

const budgetError = { code: 'CONFLICT', message: GUARDS.budgetExceeded.message };

test('human 回复 hop=4 开启新 root，Agent 从 hop=1 继续，再次 human 回复重置', async () => {
  const { send, stored, chain } = await fixture();
  const { parent } = await chain();
  const human = await send('human', { reply_to: parent.message.message_id, invoke: ['agent'] });
  expectNewRoot(await stored(human.message.message_id), 1);
  expect(human.message.reply_to).toBe(parent.message.message_id);
  const agent = await send('agent', { reply_to: human.message.message_id, invoke: ['worker'] });
  expect(agent.message.hop).toBe(1);
  expect(agent.message.root_id).toBe(human.message.message_id);
  expect((await stored(agent.message.message_id)).root_invocations_used).toBe(2);
  const again = await send('human', { reply_to: agent.message.message_id });
  expectNewRoot(await stored(again.message.message_id), 0);
  expect(again.message.reply_to).toBe(agent.message.message_id);
});

test('human 回复已用满的 root 重置预算，原 root 不变且新 root 仍限 32 条 delivery', async () => {
  const { sqlite, send, stored, fullRoot } = await fixture();
  const { root, parent } = await fullRoot();
  const human = await send('human', { reply_to: parent.message.message_id, invoke: ['agent'] });
  expectNewRoot(await stored(human.message.message_id), 1);
  expect((await stored(human.message.message_id)).reply_to).toBe(parent.message.message_id);
  for (let count = 1; count < LIMITS.rootDeliveryMax; count += 1) {
    await send('agent', { reply_to: human.message.message_id, invoke: ['worker'] });
  }
  const count = sqlite.prepare(`SELECT COUNT(*) AS n FROM deliveries d JOIN messages m USING (message_id)
    WHERE COALESCE(m.root_id, m.message_id) = ?`);
  expect(count.get(root.message.message_id)).toEqual({ n: LIMITS.rootDeliveryMax });
  expect(count.get(human.message.message_id)).toEqual({ n: LIMITS.rootDeliveryMax });
  await expect(send('agent', { reply_to: human.message.message_id, invoke: ['worker'] })).rejects.toMatchObject(budgetError);
});

test('Agent 在 hop 超过协作深度后仍可发送无 invoke 的纯消息与文件卡', async () => {
  const { send, stored, chain } = await fixture();
  const { parent } = await chain();
  const plain = await send('agent', { reply_to: parent.message.message_id, body: '阶段进度：仅同步状态' });
  expect(plain.message.hop).toBe(LIMITS.cooperationDepthMax + 1);
  expect(plain.message.root_id).toBe(parent.message.root_id);
  expect(plain.delivery_ids).toEqual([]);
  const fileCard = await send('agent', { reply_to: plain.message.message_id, body: '[文件](/f/file_acceptance)' });
  expect(fileCard.message.hop).toBe(LIMITS.cooperationDepthMax + 2);
  expect(fileCard.message.root_id).toBe(parent.message.root_id);
  expect(fileCard.delivery_ids).toEqual([]);
  expect((await stored(fileCard.message.message_id)).root_invocations_used).toBe(0);
  await expect(send('agent', { reply_to: fileCard.message.message_id, invoke: ['worker'] }))
    .rejects.toMatchObject(budgetError);
});

test('Agent 在 hop 超过协作深度时新 invoke 仍命中 budget guard，失败事务不留下消息、投递或 operation', async () => {
  const { sqlite, send, chain } = await fixture();
  const { parent } = await chain();
  const before = sqlite.query('SELECT COUNT(*) AS n FROM messages').get();
  const requestId = crypto.randomUUID();
  await expect(send('agent', { reply_to: parent.message.message_id, invoke: ['worker'], request_id: requestId }))
    .rejects.toMatchObject(budgetError);
  expect(sqlite.query('SELECT COUNT(*) AS n FROM messages').get()).toEqual(before);
  expect(sqlite.query('SELECT COUNT(*) AS n FROM deliveries').get()).toEqual({ n: 0 });
  expect(sqlite.prepare('SELECT 1 FROM operations WHERE request_id = ?').get(requestId)).toBeNull();
});

test('Agent 回复已用满 32 条 delivery 的 root 仍命中 budget guard', async () => {
  const { send, fullRoot } = await fixture();
  const { parent } = await fullRoot();
  await expect(send('agent', { reply_to: parent.message.message_id, invoke: ['worker'] })).rejects.toMatchObject(budgetError);
});

test('root 已用满 32 条 delivery 时，无 invoke 的纯消息与文件卡仍可发送', async () => {
  const { send, stored, fullRoot } = await fixture();
  const { parent } = await fullRoot();
  const plain = await send('agent', { reply_to: parent.message.message_id, body: 'root 已满，仅同步进度' });
  expect(plain.delivery_ids).toEqual([]);
  expect((await stored(plain.message.message_id)).root_invocations_used).toBe(LIMITS.rootDeliveryMax);
  const fileCard = await send('agent', { reply_to: plain.message.message_id, body: '[文件](/f/file_acceptance)' });
  expect(fileCard.delivery_ids).toEqual([]);
  expect((await stored(fileCard.message.message_id)).root_invocations_used).toBe(LIMITS.rootDeliveryMax);
  await expect(send('agent', { reply_to: fileCard.message.message_id, invoke: ['worker'] })).rejects.toMatchObject(budgetError);
});

test('普通 human 顶层与回复均为新 root，invoke、mentions、个人提醒和 pending 保持原语义', async () => {
  const { sqlite, send, stored } = await fixture();
  const top = await send('human', { invoke: ['agent'] });
  expectNewRoot(await stored(top.message.message_id), 1);
  expect(top.message.reply_to).toBeNull();
  const reply = await send('human', { reply_to: top.message.message_id, invoke: ['worker'], mentions: ['reader'] });
  expectNewRoot(await stored(reply.message.message_id), 1);
  expect(reply.message.reply_to).toBe(top.message.message_id);
  expect(reply.delivery_ids).toHaveLength(1);
  expect(reply.message.mentions).toEqual(expect.arrayContaining([
    { actor_id: 'worker', kind: 'agent', source: 'explicit' },
    { actor_id: 'reader', kind: 'human', source: 'explicit' },
  ]));
  expect(sqlite.prepare('SELECT recipient_id FROM deliveries WHERE message_id = ?').all(reply.message.message_id))
    .toEqual([{ recipient_id: 'worker' }]);
  expect(sqlite.query("SELECT actor_id, pending_count FROM actors WHERE actor_id IN ('worker', 'reader') ORDER BY actor_id").all())
    .toEqual([{ actor_id: 'reader', pending_count: 0 }, { actor_id: 'worker', pending_count: 1 }]);
  expect(sqlite.prepare("SELECT event_type FROM events WHERE scope_kind = 'inbox' AND scope_id = 'reader' AND ref_id = ?")
    .get(reply.message.message_id)).not.toBeNull();
  expect(sqlite.prepare("SELECT 1 FROM outbox o JOIN events e USING (event_seq) WHERE o.topic = 'inbox:worker' AND e.event_key = ?")
    .get(`inbox:worker:${reply.message.message_id}`)).not.toBeNull();
});

test('human 正文提及解析仍创建同一目标投递；幂等重放不重复写入', async () => {
  const { sqlite, send, stored } = await fixture();
  const parent = await send('agent');
  const input = { reply_to: parent.message.message_id, body: '@worker 请继续', invoke: undefined,
    request_id: crypto.randomUUID(), client_message_id: crypto.randomUUID() };
  const first = await send('human', input);
  const replay = await send('human', input);
  expect(replay.message.message_id).toBe(first.message.message_id);
  expectNewRoot(await stored(first.message.message_id), 1);
  expect(first.message.mentions).toContainEqual({ actor_id: 'worker', kind: 'agent', source: 'text' });
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM deliveries WHERE message_id = ?').get(first.message.message_id)).toEqual({ n: 1 });
});

test('Agent claimed 输出仍隐式继承 root，显式引用新的 human 消息仍优先', async () => {
  const { db, send, stored } = await fixture();
  const task = await send('human', { invoke: ['agent'] });
  const principal: Principal = { actor: await getActor(db, 'agent'), credential: null, credentialHash: '' };
  await deliveryClaim(db, principal, { request_id: crypto.randomUUID(), delivery_id: task.delivery_ids[0]! });
  const implicit = await send('agent');
  expect(implicit.message.reply_to).toBe(task.message.message_id);
  expect(implicit.message.root_id).toBe(task.message.message_id);
  expect(implicit.message.hop).toBe(1);
  const human = await send('human', { reply_to: implicit.message.message_id });
  expectNewRoot(await stored(human.message.message_id), 0);
  const explicit = await send('agent', { reply_to: human.message.message_id });
  expect(explicit.message.root_id).toBe(human.message.message_id);
  expect(explicit.message.hop).toBe(1);
});

test('human 新 root 不绕过 invokeMax 与引用可见性校验', async () => {
  const { send } = await fixture();
  await expect(send('human', { invoke: Array.from({ length: LIMITS.invokeMax + 1 }, (_, i) => `agent_${i}`) }))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  await expect(send('human', { reply_to: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
