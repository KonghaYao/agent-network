import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { createD1 } from '../src/bun/d1';
import { migrate } from '../src/bun/migrate';
import { LIMITS } from '../src/contracts/limits';
import { listInvitableAgents, planAgentAutoJoin } from '../src/domain/agent-resources';
import { messageSend } from '../src/domain/messages/send';
import { historyList } from '../src/domain/messages/history';
import type { Principal } from '../src/domain/principal';
import { roomGet } from '../src/domain/rooms/detail';
import { sortedPairKey } from '../src/storage/db';
import { getActor } from '../src/storage/queries';

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const HUMANS = ['owner', 'member', 'friendHuman'] as const;
const AGENTS = [
  'managed',
  'delegated',
  'friendAgent',
  'outsider',
  'archived',
  'disabled',
  'blocked',
  'lapsed',
  'noScope',
  'agentMember',
] as const;

let sqlite: Database;
let db: ReturnType<typeof createD1>;
let at = 0;

function actorRows(): void {
  for (const id of HUMANS) {
    sqlite
      .prepare(
        `INSERT INTO actors (actor_id, kind, agent_session_id, name, metadata, created_at, updated_at)
         VALUES (?, 'human', NULL, ?, '{}', ?, ?)`,
      )
      .run(id, id, at, at);
  }
  for (const id of AGENTS) {
    sqlite
      .prepare(
        `INSERT INTO actors
           (actor_id, kind, agent_session_id, name, metadata, created_at, updated_at, archived_at, disabled_at)
         VALUES (?, 'agent', ?, ?, '{}', ?, ?, ?, ?)`,
      )
      .run(
        id,
        `session_${id}`,
        id,
        at,
        at,
        id === 'archived' ? at : null,
        id === 'disabled' ? at : null,
      );
  }
}

function relation(id: string, managerId: string): void {
  sqlite
    .prepare(
      `INSERT INTO agent_managements
         (binding_id, agent_id, manager_id, status, grant_source, scopes_json,
          permission_version, initiated_by, created_at, updated_at)
       VALUES (?, ?, ?, 'active', 'created', '[]', 1, ?, ?, ?)`,
    )
    .run(`binding_${id}`, id, managerId, managerId, at, at);
}

function delegation(id: string, delegate: string, scopes: string, expiresAt: number | null): void {
  sqlite
    .prepare(
      `INSERT INTO agent_delegations
         (delegation_id, agent_id, delegate_actor_id, status, scopes_json,
          permission_version, created_by, created_at, updated_at, expires_at)
       VALUES (?, ?, ?, 'active', ?, 1, ?, ?, ?, ?)`,
    )
    .run(`delegation_${id}`, id, delegate, scopes, delegate, at, at, expiresAt);
}

function friendship(left: string, right: string): void {
  const [a, b] = left < right ? [left, right] : [right, left];
  sqlite
    .prepare(
      `INSERT INTO contact_relations
         (pair_key, actor_a, actor_b, status, source, created_at, updated_at)
       VALUES (?, ?, ?, 'active', 'request', ?, ?)`,
    )
    .run(sortedPairKey(left, right), a, b, at, at);
}

function block(left: string, right: string): void {
  sqlite
    .prepare(
      `INSERT INTO contact_blocks
         (block_id, blocker_actor_id, blocked_actor_id, reason, mute_mentions, created_at)
       VALUES (?, ?, ?, '', 1, ?)`,
    )
    .run(`block_${left}_${right}`, left, right, at);
}

function makeRoom(
  roomId: string,
  members: string[],
  options: { policy?: 'members' | 'owner_admin'; history?: 'full' | 'from_join' } = {},
): void {
  sqlite
    .prepare(
      `INSERT INTO rooms
         (room_id, kind, owner_id, title, created_at, updated_at,
          member_message_policy, member_history_policy)
       VALUES (?, 'group', 'owner', ?, ?, ?, ?, ?)`,
    )
    .run(
      roomId,
      roomId,
      at,
      at,
      options.policy ?? 'members',
      options.history ?? 'full',
    );
  const all = ['owner', ...members];
  for (const id of all) {
    sqlite
      .prepare(
        `INSERT INTO room_members
           (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at,
            member_generation, role_revision, updated_at)
         VALUES (?, ?, ?, 'active', 0, 0, ?, 1, 1, ?)`,
      )
      .run(roomId, id, id === 'owner' ? 'owner' : 'member', at, at);
  }
}

beforeEach(() => {
  sqlite = new Database(':memory:');
  databases.push(sqlite);
  sqlite.exec('PRAGMA foreign_keys = ON');
  migrate(sqlite, join(import.meta.dir, '../migrations'));
  at = Date.now();
  actorRows();
  relation('managed', 'owner');
  relation('blocked', 'owner');
  delegation('delegated', 'owner', JSON.stringify(['manage_agent']), null);
  delegation('lapsed', 'owner', JSON.stringify(['manage_agent']), at - 1_000);
  delegation('noScope', 'owner', JSON.stringify(['read_agent']), null);
  friendship('owner', 'friendAgent');
  friendship('owner', 'friendHuman');
  block('owner', 'blocked');
  makeRoom('room', ['member', 'agentMember']);
  db = createD1(sqlite);
});

async function principal(id: string): Promise<Principal> {
  return { actor: await getActor(db, id), credential: null, credentialHash: '' };
}

function sendAs(owner: Principal, roomId: string, body: string, invoke?: string[]) {
  return messageSend(db, owner, {
    room_id: roomId,
    body,
    ...(invoke === undefined ? {} : { invoke }),
    request_id: crypto.randomUUID(),
    client_message_id: crypto.randomUUID(),
  });
}

function count(sql: string, ...binds: unknown[]): number {
  const row = sqlite.prepare(sql).get(...(binds as never[])) as { count: number } | undefined;
  return row?.count ?? 0;
}

describe('可访问 Agent 列表', () => {
  test('只返回 manager、manage_agent 委托与好友，排除不可用目标', async () => {
    const items = await listInvitableAgents(db, 'room', 'owner', LIMITS.invitableAgentsMax, at);
    expect(items.map((item) => [item.actor_id, item.relation])).toEqual([
      ['managed', 'manager'],
      ['delegated', 'delegate'],
      ['friendAgent', 'friend'],
    ]);
    expect(items[0]?.manager_name).toBe('owner');
    expect(items[2]?.manager_name).toBeNull();
    const ids = items.map((item) => item.actor_id);
    for (const hidden of [
      'outsider',
      'archived',
      'disabled',
      'blocked',
      'lapsed',
      'noScope',
      'agentMember',
      'owner',
      'friendHuman',
    ]) {
      expect(ids).not.toContain(hidden);
    }
  });

  test('limit 截断且 room_get 只对可发言人类返回', async () => {
    const limited = await listInvitableAgents(db, 'room', 'owner', 1, at);
    expect(limited).toHaveLength(1);

    const ownerDetail = await roomGet(db, await principal('owner'), 'room');
    expect(ownerDetail.invitable_agents.map((item) => item.actor_id)).toEqual([
      'managed',
      'delegated',
      'friendAgent',
    ]);

    const agentDetail = await roomGet(db, await principal('agentMember'), 'room');
    expect(agentDetail.invitable_agents).toEqual([]);

    makeRoom('readonly_room', ['member'], { policy: 'owner_admin' });
    const memberDetail = await roomGet(db, await principal('member'), 'readonly_room');
    expect(memberDetail.invitable_agents).toEqual([]);
    const ownerReadonly = await roomGet(db, await principal('owner'), 'readonly_room');
    expect(ownerReadonly.invitable_agents.length).toBeGreaterThan(0);

    sqlite
      .prepare(`INSERT INTO rooms (room_id, kind, owner_id, title, direct_pair_key, created_at, updated_at)
                VALUES ('direct', 'direct', 'owner', '', ?, ?, ?)`)
      .run(sortedPairKey('owner', 'managed'), at, at);
    for (const id of ['owner', 'managed']) {
      sqlite
        .prepare(
          `INSERT INTO room_members
             (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at, member_generation, role_revision, updated_at)
           VALUES ('direct', ?, 'member', 'active', 0, 0, ?, 1, 1, ?)`,
        )
        .run(id, at, at);
    }
    const directDetail = await roomGet(db, await principal('owner'), 'direct');
    expect(directDetail.invitable_agents).toEqual([]);
  });
});

describe('发送时自动入群', () => {
  test('可访问非成员在同一事务加入、写事件与 inbox，并创建 delivery', async () => {
    const owner = await principal('owner');
    const result = await sendAs(owner, 'room', '@managed 请处理', ['managed']);
    const messageId = result.message.message_id;

    const member = sqlite
      .prepare(
        `SELECT role, status, joined_seq, last_read_seq, member_generation
           FROM room_members WHERE room_id = 'room' AND actor_id = 'managed'`,
      )
      .get() as {
      role: string;
      status: string;
      joined_seq: number;
      last_read_seq: number;
      member_generation: number;
    };
    expect(member).toMatchObject({ role: 'member', status: 'active', member_generation: 1 });
    expect(member.joined_seq).toBeGreaterThan(0);
    expect(member.last_read_seq).toBe(member.joined_seq);

    const joinEvent = sqlite
      .prepare(
        `SELECT event_seq, metadata FROM events
          WHERE scope_kind = 'room' AND scope_id = 'room' AND event_type = 'members_changed'`,
      )
      .get() as { event_seq: number; metadata: string };
    const metadata = JSON.parse(joinEvent.metadata) as {
      add: string[];
      auto_join: boolean;
      reason: string;
      changed_by: string;
    };
    expect(metadata).toMatchObject({
      add: ['managed'],
      auto_join: true,
      reason: 'agent_resource_mention',
      changed_by: 'owner',
    });

    expect(
      count(
        `SELECT COUNT(*) AS count FROM outbox o JOIN events e ON e.event_seq = o.event_seq
          WHERE o.topic = 'room:room' AND e.event_type = 'members_changed'`,
      ),
    ).toBe(1);
    expect(
      count(
        `SELECT COUNT(*) AS count FROM events
          WHERE scope_kind = 'inbox' AND scope_id = 'managed'
            AND event_type = 'room_members_changed'`,
      ),
    ).toBe(1);
    expect(
      count(
        `SELECT COUNT(*) AS count FROM deliveries
          WHERE recipient_id = 'managed' AND message_id = ? AND state = 'pending'`,
        messageId,
      ),
    ).toBe(1);
    const inbox = sqlite
      .prepare(`SELECT pending_count, inbox_head_seq FROM actors WHERE actor_id = 'managed'`)
      .get() as { pending_count: number; inbox_head_seq: number };
    expect(inbox.pending_count).toBe(1);
    expect(inbox.inbox_head_seq).toBeGreaterThan(0);

    const detail = await roomGet(db, owner, 'room');
    expect(detail.members.map((item) => item.actor_id)).toContain('managed');
    expect(detail.invitable_agents.map((item) => item.actor_id)).not.toContain('managed');

    const history = (await historyList(db, await principal('managed'), {
      room_id: 'room',
    })) as { items: { message_id: string; body?: string }[] };
    expect(history.items.map((item) => item.message_id)).toContain(messageId);
  });

  test('from_join 边界只让新成员看到触发消息及之后内容', async () => {
    makeRoom('join_boundary', ['member'], { history: 'from_join' });
    const owner = await principal('owner');
    await sendAs(owner, 'join_boundary', '加入前消息');
    const result = await sendAs(owner, 'join_boundary', '@managed 拉入', ['managed']);

    const history = (await historyList(db, await principal('managed'), {
      room_id: 'join_boundary',
    })) as { items: { message_id: string }[] };
    expect(history.items.map((item) => item.message_id)).toEqual([
      result.message.message_id,
    ]);
  });

  test('已是成员不重复添加，幂等重放不重复事件', async () => {
    const owner = await principal('owner');
    const first = await messageSend(db, owner, {
      room_id: 'room',
      body: '@friendAgent 第一次',
      invoke: ['friendAgent'],
      request_id: 'req_replay',
      client_message_id: 'cm_replay',
    });
    expect(first.delivery_ids).toHaveLength(1);
    expect(
      count(
        `SELECT COUNT(*) AS count FROM room_members
          WHERE room_id = 'room' AND actor_id = 'friendAgent'`,
      ),
    ).toBe(1);
    const generation = (
      sqlite
        .prepare(
          `SELECT member_generation FROM room_members WHERE room_id = 'room' AND actor_id = 'friendAgent'`,
        )
        .get() as { member_generation: number }
    ).member_generation;

    const replay = await messageSend(db, owner, {
      room_id: 'room',
      body: '@friendAgent 第一次',
      invoke: ['friendAgent'],
      request_id: 'req_replay',
      client_message_id: 'cm_replay',
    });
    expect(replay.message.message_id).toBe(first.message.message_id);
    expect(
      (
        sqlite
          .prepare(
            `SELECT member_generation FROM room_members WHERE room_id = 'room' AND actor_id = 'friendAgent'`,
          )
          .get() as { member_generation: number }
      ).member_generation,
    ).toBe(generation);
    expect(
      count(
        `SELECT COUNT(*) AS count FROM events
          WHERE scope_kind = 'room' AND scope_id = 'room'
            AND event_type = 'members_changed' AND json_extract(metadata, '$.auto_join') = 1`,
      ),
    ).toBe(1);

    await sendAs(owner, 'room', '@friendAgent 第二次', ['friendAgent']);
    expect(
      count(
        `SELECT COUNT(*) AS count FROM events
          WHERE scope_kind = 'room' AND scope_id = 'room'
            AND event_type = 'members_changed' AND json_extract(metadata, '$.auto_join') = 1`,
      ),
    ).toBe(1);
    expect(
      count(
        `SELECT COUNT(*) AS count FROM room_members
          WHERE room_id = 'room' AND actor_id = 'friendAgent'`,
      ),
    ).toBe(1);
  });

  test('不可访问、已移出、已归档/停用与人类目标整体拒绝', async () => {
    const owner = await principal('owner');
    for (const target of ['outsider', 'archived', 'disabled', 'blocked']) {
      await expect(
        sendAs(owner, 'room', `@${target} 试试`, [target]),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    await expect(sendAs(owner, 'room', '@member 试试', ['member'])).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });

    sqlite
      .prepare(
        `INSERT INTO room_members
           (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at, member_generation, role_revision, updated_at)
         VALUES ('room', 'managed', 'member', 'removed', 1, 1, ?, 1, 2, ?)`,
      )
      .run(at, at);
    await expect(
      sendAs(owner, 'room', '@managed 重新加入', ['managed']),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(count(`SELECT COUNT(*) AS count FROM messages`)).toBe(0);
    expect(
      count(
        `SELECT COUNT(*) AS count FROM room_members WHERE room_id = 'room' AND actor_id = 'outsider'`,
      ),
    ).toBe(0);
  });

  test('群成员达到上限返回 ROOM_FULL 且不写任何成员行', async () => {
    makeRoom('full_room', []);
    for (let index = 0; index < LIMITS.groupMembersMax - 1; index += 1) {
      const id = `filler_${index}`;
      sqlite
        .prepare(
          `INSERT INTO actors (actor_id, kind, agent_session_id, name, metadata, created_at, updated_at)
           VALUES (?, 'human', NULL, ?, '{}', ?, ?)`,
        )
        .run(id, id, at, at);
      sqlite
        .prepare(
          `INSERT INTO room_members
             (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at, member_generation, role_revision, updated_at)
           VALUES ('full_room', ?, 'member', 'active', 0, 0, ?, 1, 1, ?)`,
        )
        .run(id, at, at);
    }
    expect(
      count(`SELECT COUNT(*) AS count FROM room_members WHERE room_id = 'full_room' AND status = 'active'`),
    ).toBe(LIMITS.groupMembersMax);

    const owner = await principal('owner');
    await expect(
      sendAs(owner, 'full_room', '@managed 超限', ['managed']),
    ).rejects.toMatchObject({ code: 'ROOM_FULL' });
    expect(
      count(
        `SELECT COUNT(*) AS count FROM room_members WHERE room_id = 'full_room' AND actor_id = 'managed'`,
      ),
    ).toBe(0);
    expect(count(`SELECT COUNT(*) AS count FROM messages`)).toBe(0);
  });

  test('后续写入失败时成员、事件、outbox 与 delivery 全部回滚', async () => {
    sqlite.exec(
      `CREATE TRIGGER fail_message BEFORE INSERT ON messages
       BEGIN SELECT RAISE(ABORT, 'forced message failure'); END`,
    );
    const owner = await principal('owner');
    await expect(
      sendAs(owner, 'room', '@friendAgent 回滚', ['friendAgent']),
    ).rejects.toBeDefined();
    sqlite.exec('DROP TRIGGER fail_message');

    expect(
      count(
        `SELECT COUNT(*) AS count FROM room_members WHERE room_id = 'room' AND actor_id = 'friendAgent'`,
      ),
    ).toBe(0);
    expect(
      count(
        `SELECT COUNT(*) AS count FROM events
          WHERE scope_kind = 'room' AND scope_id = 'room' AND event_type = 'members_changed'`,
      ),
    ).toBe(0);
    expect(count(`SELECT COUNT(*) AS count FROM deliveries`)).toBe(0);
    expect(count(`SELECT COUNT(*) AS count FROM messages`)).toBe(0);
    expect(count(`SELECT COUNT(*) AS count FROM outbox`)).toBe(0);
  });

  test('正文纯文本 @ 不拉人；direct 不适用；Agent 发送者不扩大成员边界', async () => {
    const owner = await principal('owner');
    await sendAs(owner, 'room', '@friendAgent 只发文本');
    expect(
      count(
        `SELECT COUNT(*) AS count FROM room_members WHERE room_id = 'room' AND actor_id = 'friendAgent'`,
      ),
    ).toBe(0);
    expect(count(`SELECT COUNT(*) AS count FROM deliveries`)).toBe(0);

    sqlite
      .prepare(`INSERT INTO rooms (room_id, kind, owner_id, title, direct_pair_key, created_at, updated_at)
                VALUES ('direct2', 'direct', 'owner', '', ?, ?, ?)`)
      .run(sortedPairKey('owner', 'managed'), at, at);
    friendship('owner', 'managed');
    for (const id of ['owner', 'managed']) {
      sqlite
        .prepare(
          `INSERT INTO room_members
             (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at, member_generation, role_revision, updated_at)
           VALUES ('direct2', ?, 'member', 'active', 0, 0, ?, 1, 1, ?)`,
        )
        .run(id, at, at);
    }
    await expect(
      sendAs(owner, 'direct2', '单聊拉人', ['friendAgent']),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(
      count(
        `SELECT COUNT(*) AS count FROM room_members WHERE room_id = 'direct2' AND actor_id = 'friendAgent'`,
      ),
    ).toBe(0);

    // Agent 发送者不获得把可访问 Agent 拉进群的能力。
    await expect(
      sendAs(await principal('agentMember'), 'room', '@managed 由 Agent 拉人', ['managed']),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(
      count(
        `SELECT COUNT(*) AS count FROM room_members WHERE room_id = 'room' AND actor_id = 'managed'`,
      ),
    ).toBe(0);
  });

  test('planAgentAutoJoin 对可访问目标只返回非成员 Agent', async () => {
    const room = sqlite
      .prepare(`SELECT room_id, kind, owner_id, dissolved_at FROM rooms WHERE room_id = 'room'`)
      .get() as { room_id: string; kind: 'group'; owner_id: string; dissolved_at: null };
    const joins = await planAgentAutoJoin(
      db,
      room,
      'owner',
      ['managed', 'delegated', 'agentMember'],
      at,
    );
    expect(joins).toEqual(['managed', 'delegated']);
  });
});
