import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { join } from 'node:path';

import { createD1 } from '../src/bun/d1';
import { migrate } from '../src/bun/migrate';
import { LIMITS } from '../src/contracts/limits';
import { messageSend } from '../src/domain/messages/send';
import type { Principal } from '../src/domain/principal';
import { roomGet } from '../src/domain/rooms/detail';
import { getActor } from '../src/storage/queries';
import { listRoomMentionSuggestions } from '../src/storage/queries/messages';

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const ACTORS = [
  ['sender', 'human'],
  ['human1', 'human'],
  ['human2', 'human'],
  ['agent1', 'agent'],
  ['agent2', 'agent'],
  ['agent3', 'agent'],
  ['left', 'human'],
  ['outsider', 'human'],
  ['archived', 'agent'],
] as const;

let sqlite: Database;
let db: ReturnType<typeof createD1>;
let seq = 0;

beforeEach(() => {
  sqlite = new Database(':memory:');
  databases.push(sqlite);
  sqlite.exec('PRAGMA foreign_keys = ON');
  migrate(sqlite, join(import.meta.dir, '../migrations'));
  const at = Date.now();
  for (const [id, kind] of ACTORS) {
    sqlite
      .prepare(
        `INSERT INTO actors (actor_id, kind, agent_session_id, name, metadata, archived_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, '{}', ?, ?, ?)`,
      )
      .run(
        id,
        kind,
        kind === 'agent' ? `session_${id}` : null,
        id,
        id === 'archived' ? at : null,
        at,
        at,
      );
  }
  sqlite
    .prepare(
      `INSERT INTO rooms (room_id, kind, owner_id, title, created_at, updated_at)
       VALUES ('room', 'group', 'sender', '常 @ 测试', ?, ?)`,
    )
    .run(at, at);
  sqlite
    .prepare(
      `INSERT INTO rooms (room_id, kind, owner_id, title, created_at, updated_at)
       VALUES ('other_room', 'group', 'sender', '别的群', ?, ?)`,
    )
    .run(at, at);
  for (const id of ['sender', 'human1', 'human2', 'agent1', 'agent2', 'agent3', 'archived']) {
    sqlite
      .prepare(
        `INSERT INTO room_members (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at)
         VALUES ('room', ?, ?, 'active', 0, 0, ?)`,
      )
      .run(id, id === 'sender' ? 'owner' : 'member', at);
  }
  sqlite
    .prepare(
      `INSERT INTO room_members (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at)
       VALUES ('room', 'left', 'member', 'left', 0, 0, ?)`,
    )
    .run(at);
  for (const id of ['sender', 'agent1', 'agent2']) {
    sqlite
      .prepare(
        `INSERT INTO room_members (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at)
         VALUES ('other_room', ?, 'member', 'active', 0, 0, ?)`,
      )
      .run(id, at);
  }
  db = createD1(sqlite);
});

/** 直接落消息与提及行，精确控制次数/时间，不受发送事务的时间抖动影响。 */
function seedMention({
  roomId = 'room',
  senderId = 'sender',
  targetId,
  targetKind = 'human',
  source = 'explicit',
  createdAt,
}: {
  roomId?: string;
  senderId?: string;
  targetId: string;
  targetKind?: 'human' | 'agent';
  source?: 'explicit' | 'text' | 'all';
  createdAt: number;
}): void {
  seq += 1;
  const messageId = `msg_${seq}`;
  sqlite
    .prepare(
      `INSERT INTO messages (message_id, room_id, sender_id, client_message_id, created_seq,
         body, body_bytes, preview, reply_to, root_id, hop, root_invocations_used, created_at)
       VALUES (?, ?, ?, ?, ?, 'x', 1, 'x', NULL, NULL, 0, 0, ?)`,
    )
    .run(messageId, roomId, senderId, `client_${seq}`, seq, createdAt);
  sqlite
    .prepare(
      `INSERT INTO message_mentions (message_id, actor_id, actor_kind, source, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(messageId, targetId, targetKind, source, createdAt);
}

async function principal(id: string): Promise<Principal> {
  return { actor: await getActor(db, id), credential: null, credentialHash: '' };
}

test('按次数、最近时间排序，并排除自己、非成员、已退出、已归档与 @所有人', async () => {
  seedMention({ targetId: 'agent1', targetKind: 'agent', createdAt: 100 });
  seedMention({ targetId: 'agent1', targetKind: 'agent', createdAt: 200 });
  seedMention({ targetId: 'agent1', targetKind: 'agent', createdAt: 300 });
  seedMention({ targetId: 'human1', createdAt: 400 });
  seedMention({ targetId: 'human1', createdAt: 500 });
  seedMention({ targetId: 'agent2', targetKind: 'agent', createdAt: 600 });
  seedMention({ targetId: 'agent2', targetKind: 'agent', createdAt: 700 });
  // 自己：即使历史数据里有自提及行也不能出现。
  for (let index = 0; index < 5; index += 1) {
    seedMention({ targetId: 'sender', createdAt: 800 + index });
  }
  // @所有人 不是“常 @ 的人”。
  seedMention({ targetId: 'agent3', targetKind: 'agent', source: 'all', createdAt: 900 });
  seedMention({ targetId: 'agent3', targetKind: 'agent', source: 'all', createdAt: 901 });
  // 非成员/已退出/已归档 Agent。
  seedMention({ targetId: 'outsider', createdAt: 950 });
  seedMention({ targetId: 'left', createdAt: 951 });
  seedMention({ targetId: 'archived', targetKind: 'agent', createdAt: 952 });

  const rows = await listRoomMentionSuggestions(db, {
    roomId: 'room',
    senderId: 'sender',
    fromSeq: 0,
    limit: LIMITS.mentionSuggestionsMax,
  });
  expect(rows.map((row) => row.actor_id)).toEqual(['agent1', 'agent2', 'human1']);
  expect(rows.map((row) => row.mention_count)).toEqual([3, 2, 2]);
  expect(rows[1]!.last_mentioned_at).toBe(700);

  const detail = await roomGet(db, await principal('sender'), 'room');
  expect(detail.mention_suggestions.map((item) => item.actor_id)).toEqual([
    'agent1',
    'agent2',
    'human1',
  ]);
  expect(detail.mention_suggestions.every((item) => item.actor_id !== 'outsider')).toBe(true);
});

test('只统计当前发送者、当前房间，且无历史时为空数组', async () => {
  seedMention({ targetId: 'agent1', targetKind: 'agent', roomId: 'other_room', createdAt: 100 });
  seedMention({ targetId: 'agent2', targetKind: 'agent', senderId: 'human1', createdAt: 200 });

  const rows = await listRoomMentionSuggestions(db, {
    roomId: 'room',
    senderId: 'sender',
    fromSeq: 0,
    limit: LIMITS.mentionSuggestionsMax,
  });
  expect(rows).toEqual([]);
  expect((await roomGet(db, await principal('sender'), 'room')).mention_suggestions).toEqual([]);
});

test('最多返回 LIMITS.mentionSuggestionsMax 条，同次数按最近提及排序', async () => {
  const targets = ['human1', 'agent1', 'agent2', 'agent3', 'human2', 'outsider', 'left'];
  // 前五个是 active 成员，outsider/left 会被权限条件排除；同等次数用时间区分。
  for (const [index, target] of targets.entries()) {
    for (let count = 0; count < index + 1; count += 1) {
      seedMention({
        targetId: target,
        targetKind: target.startsWith('agent') ? 'agent' : 'human',
        createdAt: 100 + index * 100 + count,
      });
    }
  }

  const rows = await listRoomMentionSuggestions(db, {
    roomId: 'room',
    senderId: 'sender',
    fromSeq: 0,
    limit: LIMITS.mentionSuggestionsMax,
  });
  expect(rows).toHaveLength(LIMITS.mentionSuggestionsMax);
  expect(rows.map((row) => row.mention_count)).toEqual([5, 4, 3, 2, 1]);
  expect(rows.map((row) => row.actor_id)).toEqual([
    'human2',
    'agent3',
    'agent2',
    'agent1',
    'human1',
  ]);
  expect(rows.map((row) => row.actor_id)).not.toContain('outsider');
  expect(rows.map((row) => row.actor_id)).not.toContain('left');
});

test('非成员读取房间被拒绝，且真实发送的提及会进入房间详情', async () => {
  await expect(roomGet(db, await principal('outsider'), 'room')).rejects.toMatchObject({
    code: 'NOT_MEMBER',
  });

  const agent = await principal('sender');
  await messageSend(db, agent, {
    room_id: 'room',
    body: '派活一',
    invoke: ['agent1'],
    request_id: crypto.randomUUID(),
    client_message_id: crypto.randomUUID(),
  });
  await messageSend(db, agent, {
    room_id: 'room',
    body: '派活二',
    invoke: ['agent1'],
    request_id: crypto.randomUUID(),
    client_message_id: crypto.randomUUID(),
  });
  await messageSend(db, agent, {
    room_id: 'room',
    body: '提醒 human1',
    mentions: ['human1'],
    request_id: crypto.randomUUID(),
    client_message_id: crypto.randomUUID(),
  });

  const [top] = await listRoomMentionSuggestions(db, {
    roomId: 'room',
    senderId: 'sender',
    fromSeq: 0,
    limit: LIMITS.mentionSuggestionsMax,
  });
  expect(top?.actor_id).toBe('agent1');
  expect(top?.mention_count).toBe(2);
  expect(top?.kind).toBe('agent');

  const detail = await roomGet(db, agent, 'room');
  expect(detail.mention_suggestions[0]).toMatchObject({
    actor_id: 'agent1',
    kind: 'agent',
    name: 'agent1',
    mention_count: 2,
  });
});
