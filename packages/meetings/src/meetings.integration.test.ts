import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createDb, loadMigrations, runMigrations, type Db } from '@webots/db';
import { createNetworkService, type NetworkService, type NetworkPrincipal } from '@webots/network';
import { AppError } from '@webots/contracts';
import { MeetingService } from './service.ts';

const url = process.env.TEST_DATABASE_URL;
const enabled = url !== undefined && /\/webots_meetings_test(\?|$)/.test(url);
const describeDb = enabled ? describe : describe.skip;
let db: Db;
let network: NetworkService;
let meetings: MeetingService;
const orgId = `meetings-${crypto.randomUUID()}`;
const human = crypto.randomUUID();
const observer = crypto.randomUUID();
const agentA = crypto.randomUUID();
const agentB = crypto.randomUUID();
const coordinator = crypto.randomUUID();
const outsider = crypto.randomUUID();
const actor = (userId = human, kind: 'human' | 'agent' = 'human'): NetworkPrincipal => ({ userId, organizationId: orgId, kind, scopes: ['network:read', 'network:write'] });
let parentId: string;

async function error(promise: Promise<unknown>, code: AppError['code']) {
  const caught = await promise.then(() => null, (value: unknown) => value);
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe(code);
}
async function create(title = '会议') {
  return meetings.create(actor(), { parentRoomId: parentId, title, participantUserIds: [agentA, agentB], requestId: crypto.randomUUID() });
}

describeDb('会议生命周期（隔离 PostgreSQL）', () => {
  beforeAll(async () => {
    db = createDb(url!, { onnotice: false });
    const [name] = await db`select current_database() as name`;
    if (name?.name !== 'webots_meetings_test') throw new Error('拒绝使用非会议测试库');
    await runMigrations(db);
    network = createNetworkService(db);
    meetings = new MeetingService(db, network);
    await db`insert into organizations (id, name, status, synced_at) values (${orgId}, '会议测试', 'active', now())`;
    for (const [id, kind, name] of [[human, 'human', '创建者'], [observer, 'human', '旁观者'], [agentA, 'agent', 'Agent A'], [agentB, 'agent', 'Agent B'], [coordinator, 'agent', 'Coordinator'], [outsider, 'agent', '外部 Agent']]) {
      await db`insert into users (id, kind, display_name, status) values (${id!}, ${kind!}, ${name!}, 'active')`;
      await db`insert into organization_members (organization_id, user_id, roles, status, synced_at) values (${orgId}, ${id!}, array['Member'], 'active', now())`;
    }
    await db`insert into agent_profiles (user_id, runtime_kind) values (${coordinator}, 'coordinator_swarm')`;
    parentId = (await network.rooms.createGroup(actor(), { title: '主群', memberUserIds: [observer, agentA, agentB, coordinator] })).id;
  });
  afterAll(async () => { await db?.end({ timeout: 3 }); });

  test('创建幂等、成员正确、父群 head 不变，权限和 Agent 边界生效', async () => {
    const input = { parentRoomId: parentId, title: '架构会议', participantUserIds: [agentB, agentA, agentA], requestId: crypto.randomUUID() };
    const before = await network.rooms.getRoom(actor(), parentId);
    const first = await meetings.create(actor(), input);
    const replay = await meetings.create(actor(), input);
    expect(replay.replayed).toBe(true);
    expect(replay.meeting.id).toBe(first.meeting.id);
    const room = await network.rooms.getRoom(actor(), first.meeting.roomId);
    expect(room.kind).toBe('meeting');
    expect(room.meeting?.meetingId).toBe(first.meeting.id);
    expect(room.members.map((member) => member.userId).sort()).toEqual([human, agentA, agentB].sort());
    expect(room.policies.memberHistory).toBe('full');
    expect((await network.rooms.getRoom(actor(), parentId)).headSeq).toBe(before.headSeq);
    expect((await meetings.get(actor(observer), first.meeting.id)).capabilities.canReadTranscript).toBe(false);
    await error(meetings.transcript(actor(observer), first.meeting.id), 'FORBIDDEN');
    await error(network.messages.listMessages(actor(observer), room.id), 'NOT_FOUND');
    await error(meetings.end(actor(observer), first.meeting.id), 'FORBIDDEN');
    await error(meetings.create(actor(agentA, 'agent'), input), 'FORBIDDEN');
    await error(meetings.create(actor(), { ...input, requestId: crypto.randomUUID(), participantUserIds: [coordinator] }), 'TARGET_INVALID');
    await error(meetings.create(actor(), { ...input, requestId: crypto.randomUUID(), participantUserIds: [observer] }), 'TARGET_INVALID');
    await error(meetings.create(actor(), { ...input, requestId: crypto.randomUUID(), participantUserIds: [outsider] }), 'TARGET_INVALID');
    const solo = await meetings.create(actor(), {
      ...input,
      requestId: crypto.randomUUID(),
      participantUserIds: [],
    });
    expect(solo.meeting.participantCount).toBe(1);
    expect(solo.meeting.participants.map((person) => person.userId)).toEqual([human]);
    await meetings.end(actor(), solo.meeting.id);
    await error(meetings.create(actor(), { ...input, title: '不同标题' }), 'CONFLICT');
    expect((await meetings.eligibleAgents(actor(), parentId)).map((agent) => agent.userId)).not.toContain(coordinator);
    await meetings.end(actor(), first.meeting.id);
  });

  test('群策略、上限及并发创建由父群行锁串行化', async () => {
    await db`update rooms set member_message_policy = 'owner_admin' where id = ${parentId}`;
    await error(meetings.create(actor(observer), { parentRoomId: parentId, participantUserIds: [agentA], requestId: crypto.randomUUID() }), 'FORBIDDEN');
    await db`update rooms set member_message_policy = 'members' where id = ${parentId}`;
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => create()));
    const successes = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    expect(successes).toHaveLength(5);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' ? rejected.reason.code : null).toBe('LIMIT');
    const page = await meetings.list(actor(observer), { parentRoomId: parentId, status: 'active', limit: 2 });
    expect(page.meetings).toHaveLength(2);
    expect(page.hasMore).toBe(true);
    const next = await meetings.list(actor(), { parentRoomId: parentId, status: 'active', limit: 2, cursor: page.nextCursor });
    expect(next.meetings.every((meeting) => page.meetings.every((prior) => prior.id !== meeting.id))).toBe(true);
    for (const item of successes) await meetings.end(actor(), item.meeting.id);
  });

  test('参与者管理复用 membership，取消未完成投递，归档名单冻结', async () => {
    const { meeting } = await create();
    const sent = await network.messages.sendMessage(actor(), meeting.roomId, { clientMessageId: crypto.randomUUID(), body: '讨论', targets: [{ userId: agentB, invoke: true }] });
    await meetings.removeParticipant(actor(), meeting.id, agentB);
    expect((await network.deliveries.getDelivery(actor(agentB, 'agent'), sent.deliveries[0]!.id)).status).toBe('cancelled');
    await error(network.rooms.getRoom(actor(agentB, 'agent'), meeting.roomId), 'NOT_FOUND');
    const added = await meetings.addParticipant(actor(), meeting.id, agentB);
    expect(added.participantCount).toBe(3);
    const room = await network.rooms.getRoom(actor(agentB, 'agent'), meeting.roomId);
    expect(room.readableFromSeq).toBe('0');
    await error(network.rooms.removeMember(actor(), meeting.roomId, agentB), 'INVALID_ARGUMENT');
    await error(network.governance.leave(actor(), meeting.roomId), 'INVALID_ARGUMENT');
    await error(network.governance.leave(actor(agentB, 'agent'), meeting.roomId), 'FORBIDDEN');
    await meetings.end(actor(), meeting.id);
    await error(meetings.addParticipant(actor(), meeting.id, agentB), 'MEETING_ARCHIVED');
    await error(meetings.removeParticipant(actor(), meeting.id, agentB), 'MEETING_ARCHIVED');
    await error(network.rooms.removeMember(actor(), meeting.roomId, agentB), 'MEETING_ARCHIVED');
    await error(network.governance.leave(actor(agentB, 'agent'), meeting.roomId), 'MEETING_ARCHIVED');
  });

  test('0018 升级保留已有 group/direct/message 行', async () => {
    const schema = `meeting_upgrade_${crypto.randomUUID().replaceAll('-', '')}`;
    const upgradeDb = createDb(url!, { searchPath: `${schema}, webots, public`, onnotice: false });
    try {
      await upgradeDb.unsafe(`create schema ${schema}`);
      const migrations = await loadMigrations();
      for (const migration of migrations.filter((item) => item.version < '0018')) {
        await upgradeDb.begin(async (tx) => { await tx.unsafe(migration.sql); });
      }
      const id = crypto.randomUUID();
      const peer = crypto.randomUUID();
      const groupId = crypto.randomUUID();
      const directId = crypto.randomUUID();
      const messageId = crypto.randomUUID();
      await upgradeDb`insert into organizations (id, name, status, synced_at) values ('upgrade', '升级测试', 'active', now())`;
      await upgradeDb`insert into users (id, kind, display_name, status) values (${id}, 'human', '创建者', 'active'), (${peer}, 'human', '同事', 'active')`;
      await upgradeDb`insert into rooms (id, organization_id, kind, title, created_by) values (${groupId}, 'upgrade', 'group', '已有群', ${id})`;
      const [low, high] = [id, peer].sort();
      await upgradeDb`insert into rooms (id, organization_id, kind, created_by, direct_user_low, direct_user_high) values (${directId}, 'upgrade', 'direct', ${id}, ${low!}, ${high!})`;
      await upgradeDb`insert into messages (id, room_id, sender_user_id, room_seq, client_message_id, content_hash, body, body_format) values (${messageId}, ${groupId}, ${id}, 1, 'old', ${'a'.repeat(64)}, '已有记录', 'text')`;
      const migration = migrations.find((item) => item.version === '0018_meetings.sql')!;
      await upgradeDb.begin(async (tx) => { await tx.unsafe(migration.sql); });
      expect((await upgradeDb`select kind from rooms order by kind`).map((row) => row.kind)).toEqual(['direct', 'group']);
      const [message] = await upgradeDb`select body, system_kind, meeting_id from messages where id = ${messageId}`;
      expect(message).toMatchObject({ body: '已有记录', system_kind: null, meeting_id: null });
    } finally {
      // schema 名仅由本测试生成；不触及 webots 或其他数据库。
      await upgradeDb.unsafe(`drop schema if exists ${schema} cascade`);
      await upgradeDb.end({ timeout: 3 });
    }
  });

  test('0018 的列、FK、约束和唯一索引存在，旧群与消息仍可写', async () => {
    const columns = await db`select table_name, column_name from information_schema.columns where table_schema = 'webots' and column_name in ('system_kind', 'meeting_id', 'source_meeting_id')`;
    expect(columns.map((row) => `${row.table_name}.${row.column_name}`)).toEqual(expect.arrayContaining(['messages.system_kind', 'messages.meeting_id', 'coordinator_runs.source_meeting_id']));
    const indexes = await db`select indexname from pg_indexes where schemaname = 'webots'`;
    expect(indexes.map((row) => row.indexname)).toContain('messages_meeting_summary_key');
    const sent = await network.messages.sendMessage(actor(), parentId, { body: '旧群兼容', clientMessageId: crypto.randomUUID(), targets: [] });
    expect(sent.message.systemKind).toBeNull();
    const { meeting } = await create();
    const shapeError = await db`update messages set meeting_id = ${meeting.id} where id = ${sent.message.id}`.catch((value) => value);
    expect(shapeError.code).toBe('23514');
    const parentError = await db`update messages set meeting_id = ${meeting.id}, system_kind = 'meeting_summary', room_id = ${meeting.roomId} where id = ${sent.message.id}`.catch((value) => value);
    expect(parentError.code).toBe('23503');
    await meetings.end(actor(), meeting.id);
  });
});
