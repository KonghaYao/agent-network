import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { createDb, runMigrations, type Db } from '@webots/db';
import { createNetworkService, type NetworkService, type NetworkPrincipal } from './index.ts';
import { MeetingService } from '@webots/meetings';

const url = process.env.TEST_DATABASE_URL;
const describeDb = url && /\/webots_meetings_test(\?|$)/.test(url) ? describe : describe.skip;
let db: Db;
let network: NetworkService;
let meetings: MeetingService;
const orgId = `meeting-room-${crypto.randomUUID()}`;
const human = crypto.randomUUID();
const agentA = crypto.randomUUID();
const agentB = crypto.randomUUID();
const humanB = crypto.randomUUID();
const actor = (userId = human, kind: 'human' | 'agent' = 'human'): NetworkPrincipal => ({ userId, organizationId: orgId, kind, scopes: ['network:read', 'network:write'] });
let parentId: string;
async function create() {
  return (await meetings.create(actor(), { parentRoomId: parentId, title: '隐藏议题', participantUserIds: [agentA, agentB], requestId: crypto.randomUUID() })).meeting;
}
async function error(promise: Promise<unknown>, code: AppError['code']) {
  const caught = await promise.then(() => null, (value: unknown) => value);
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe(code);
}

describeDb('meeting room 投递与归档（隔离 PostgreSQL）', () => {
  beforeAll(async () => {
    db = createDb(url!, { onnotice: false });
    const [name] = await db`select current_database() as name`;
    if (name?.name !== 'webots_meetings_test') throw new Error('拒绝使用非会议测试库');
    await runMigrations(db);
    network = createNetworkService(db);
    meetings = new MeetingService(db, network);
    await db`insert into organizations (id, name, status, synced_at) values (${orgId}, '投递测试', 'active', now())`;
    for (const [id, kind, name] of [[human, 'human', '人类'], [humanB, 'human', '人类 B'], [agentA, 'agent', 'Agent A'], [agentB, 'agent', 'Agent B']]) {
      await db`insert into users (id, kind, display_name, status) values (${id!}, ${kind!}, ${name!}, 'active')`;
      await db`insert into organization_members (organization_id, user_id, roles, status, synced_at) values (${orgId}, ${id!}, array['Member'], 'active', now())`;
    }
    parentId = (await network.rooms.createGroup(actor(), { title: '主群', memberUserIds: [agentA, agentB, humanB] })).id;
  });
  afterAll(async () => { await db?.end({ timeout: 3 }); });

  test('默认仅创建者，@ 主群人类/Agent 时自动入会并投递', async () => {
    const meeting = (await meetings.create(actor(), {
      parentRoomId: parentId,
      requestId: crypto.randomUUID(),
    })).meeting;
    expect(meeting.participantCount).toBe(1);
    expect(meeting.participants.map((person) => person.userId)).toEqual([human]);

    const sent = await network.messages.sendMessage(actor(), meeting.roomId, {
      body: '@人类 B @Agent A 请进会',
      clientMessageId: crypto.randomUUID(),
      targets: [
        { userId: humanB, mention: true, invoke: false },
        { userId: agentA, mention: true, invoke: true },
      ],
    });
    expect(sent.deliveries).toHaveLength(1);
    expect(sent.deliveries[0]?.recipientUserId).toBe(agentA);
    const detail = await meetings.get(actor(), meeting.id);
    expect(detail.participantCount).toBe(3);
    expect(new Set(detail.participants.map((person) => person.userId))).toEqual(
      new Set([human, humanB, agentA]),
    );
    const room = await network.rooms.getRoom(actor(), meeting.roomId);
    expect(room.memberCount).toBe(3);
    const memberships = await db`
      select user_id, invited_by from room_memberships
      where room_id = ${meeting.roomId} and left_at is null
    `;
    expect(memberships).toHaveLength(3);
    expect(memberships.filter((row) => row.user_id === human)[0]?.invited_by).toBeNull();
    expect(
      memberships
        .filter((row) => row.user_id !== human)
        .every((row) => row.invited_by === human),
    ).toBe(true);
    const delivery = sent.deliveries[0]!;
    const claim = await network.deliveries.claim(actor(agentA, 'agent'), delivery.id, {});
    await network.deliveries.finish(actor(agentA, 'agent'), delivery.id, {
      attempt: claim.attempt,
      claimId: claim.claimId!,
      finalBody: '已入会',
    });
  });

  test('invoke 两个 Agent、claim/send/final reply 均在会议内，Agent @正文不级联', async () => {
    const meeting = await create();
    const sent = await network.messages.sendMessage(actor(), meeting.roomId, { body: '隐藏议题 @Agent A @Agent B', clientMessageId: crypto.randomUUID(),
      targets: [{ userId: agentA, invoke: true }, { userId: agentB, invoke: true }] });
    expect(sent.deliveries).toHaveLength(2);
    const event = await db`select payload from events where type = 'delivery.created' and entity_id = ${sent.deliveries[0]!.id}`;
    expect(event[0]?.payload.meetingId).toBe(meeting.id);
    expect(event[0]?.payload.parentRoomId).toBe(parentId);
    expect((await network.rooms.getRoom(actor(), parentId)).headSeq).toBe('0');
    expect((await network.rooms.getRoom(actor(agentA, 'agent'), parentId)).unreadCount).toBe(0);
    const deliveryA = sent.deliveries.find((delivery) => delivery.recipientUserId === agentA)!;
    const claim = await network.deliveries.claim(actor(agentA, 'agent'), deliveryA.id, {});
    const reply = await network.messages.sendMessage(actor(agentA, 'agent'), meeting.roomId, { body: '@Agent B 已处理', clientMessageId: crypto.randomUUID(),
      claim: { deliveryId: claim.id, attempt: claim.attempt, claimId: claim.claimId! } });
    expect(reply.deliveries).toHaveLength(0);
    expect(reply.message.replyToMessageId).toBe(sent.message.id);
    const deliveryB = sent.deliveries.find((delivery) => delivery.recipientUserId === agentB)!;
    const claimB = await network.deliveries.claim(actor(agentB, 'agent'), deliveryB.id, {});
    await network.deliveries.finish(actor(agentB, 'agent'), deliveryB.id, { attempt: claimB.attempt, claimId: claimB.claimId!, finalBody: '@Agent A 最终回复' });
    const messages = await network.messages.listMessages(actor(), meeting.roomId);
    expect(messages.messages.map((message) => message.body)).toContain('@Agent A 最终回复');
    expect((await network.messages.listMessages(actor(), parentId)).messages).toHaveLength(0);
    expect((await db`select id from deliveries where room_id = ${meeting.roomId}`).length).toBe(2);
    const state = await db`select payload from events where type = 'delivery.completed' and entity_id = ${deliveryB.id}`;
    expect(state.every((row) => row.payload.meetingId === meeting.id)).toBe(true);
    await meetings.end(actor(), meeting.id);
  });

  test('结束原子取消 pending/claimed、计数和 attempt；归档后可读不可写', async () => {
    const meeting = await create();
    const sent = await network.messages.sendMessage(actor(), meeting.roomId, { body: '待处理', clientMessageId: crypto.randomUUID(), targets: [{ userId: agentA, invoke: true }, { userId: agentB, invoke: true }] });
    const delivery = sent.deliveries.find((row) => row.recipientUserId === agentA)!;
    const claim = await network.deliveries.claim(actor(agentA, 'agent'), delivery.id, {});
    const ended = await meetings.end(actor(), meeting.id);
    expect(ended.meeting.status).toBe('archived');
    expect((await meetings.end(actor(), meeting.id)).replayed).toBe(true);
    expect((await db`select status from deliveries where room_id = ${meeting.roomId}`).every((row) => row.status === 'cancelled')).toBe(true);
    const counts = await db`select user_id, pending_count from inbox_state where user_id = any(${[agentA, agentB]}::uuid[])`;
    expect(counts.every((row) => row.pending_count === 0)).toBe(true);
    const attempts = await db`select outcome from delivery_attempts where delivery_id = ${delivery.id}`;
    expect(attempts[0]?.outcome).toBe('cancelled');
    await error(network.messages.sendMessage(actor(), meeting.roomId, { body: '迟到', clientMessageId: crypto.randomUUID() }), 'MEETING_ARCHIVED');
    await error(network.messages.recallMessage(actor(), sent.message.id), 'MEETING_ARCHIVED');
    await error(network.deliveries.claim(actor(agentA, 'agent'), delivery.id, {}), 'CLAIM_CONFLICT');
    await error(network.deliveries.finish(actor(agentA, 'agent'), delivery.id, { attempt: claim.attempt, claimId: claim.claimId!, finalBody: '迟到回复' }), 'MEETING_ARCHIVED');
    await error(network.deliveries.retry(actor(), delivery.id, { attempt: claim.attempt }), 'MEETING_ARCHIVED');
    expect((await network.messages.listMessages(actor(agentA, 'agent'), meeting.roomId)).messages).toHaveLength(1);
    await network.messages.markRead(actor(agentA, 'agent'), meeting.roomId, { lastReadSeq: sent.message.roomSeq });
    expect((await network.rooms.getRoom(actor(), meeting.roomId)).meeting?.status).toBe('archived');
  });

  test('列表及所有全局搜索隐藏会议，房间搜索保留 exact/fuzzy', async () => {
    const meeting = await create();
    await network.messages.sendMessage(actor(), meeting.roomId, { body: '唯一隐藏议题', clientMessageId: crypto.randomUUID(), targets: [] });
    expect((await network.rooms.listRooms(actor())).some((room) => room.id === meeting.roomId)).toBe(false);
    expect((await network.rooms.listRoomsPage(actor())).rooms.some((room) => room.id === meeting.roomId)).toBe(false);
    const search = await network.search.search(actor(), { query: '隐藏议题', scopes: ['rooms', 'messages'] });
    expect(search.rooms).toHaveLength(0);
    expect(search.messages).toHaveLength(0);
    for (const mode of ['exact', 'fuzzy'] as const) {
      expect((await network.messageSearch.search(actor(), meeting.roomId, { query: '隐藏议题', mode, scope: 'all' })).hits).toHaveLength(0);
      expect((await network.messageSearch.search(actor(), meeting.roomId, { query: '隐藏议题', mode, scope: 'room' })).hits).toHaveLength(1);
    }
    await error(network.messages.sendMessage(actor(), meeting.roomId, { body: '附件', clientMessageId: crypto.randomUUID(), attachments: [{ fileId: 'not-used', versionId: 'not-used' }] }), 'INVALID_ARGUMENT');
    await meetings.end(actor(), meeting.id);
  });

  test('并发 send/end、finish/end、claim/end 不死锁，归档提交后不追加消息', async () => {
    for (const operation of ['send', 'finish', 'claim'] as const) {
      const meeting = await create();
      const sent = await network.messages.sendMessage(actor(), meeting.roomId, { body: '并发', clientMessageId: crypto.randomUUID(), targets: [{ userId: agentA, invoke: true }] });
      const delivery = sent.deliveries[0]!;
      const claim = operation === 'finish' ? await network.deliveries.claim(actor(agentA, 'agent'), delivery.id, {}) : null;
      const action = () => operation === 'send'
        ? network.messages.sendMessage(actor(), meeting.roomId, { body: '并发发送', clientMessageId: crypto.randomUUID(), targets: [] })
        : operation === 'claim' ? network.deliveries.claim(actor(agentA, 'agent'), delivery.id, {})
        : network.deliveries.finish(actor(agentA, 'agent'), delivery.id, { attempt: claim!.attempt, claimId: claim!.claimId!, finalBody: '并发回复' });
      const results = await Promise.allSettled([action(), meetings.end(actor(), meeting.id)]);
      expect(results[1]?.status).toBe('fulfilled');
      if (results[0]?.status === 'rejected') expect(['MEETING_ARCHIVED', 'CLAIM_CONFLICT']).toContain(results[0].reason.code);
      const [late] = await db`select count(*)::int as count from messages msg join meetings m on m.room_id = msg.room_id where m.id = ${meeting.id} and msg.created_at > m.ended_at`;
      expect(late?.count).toBe(0);
      expect((await network.deliveries.getDelivery(actor(agentA, 'agent'), delivery.id)).status).not.toBe('pending');
    }
  }, 15_000);
});
