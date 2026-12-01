/**
 * 自我介绍专项验收。
 *
 * 1. 进程内：真实 migrations + Drizzle 兼容 D1，覆盖读取公开性、写权限矩阵、
 *    字段校验、幂等与事务不变量；夹具直接写入权威表，不绕过 domain 的权限判断。
 * 2. 服务端：临时 Bun 实例 + 真实 MCP 工具，验证工具注册、owner/owned 投影、
 *    陌生注册用户读他人 intro 成功与 agent 自助更新。
 *
 * 运行：bun run test:intro
 */
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createD1 } from '../src/bun/d1';
import { migrate } from '../src/bun/migrate';
import { BusinessError } from '../src/contracts/errors';
import { introGet, introUpdate, type IntroProfileView } from '../src/domain/actor-intro';
import { contactBlock } from '../src/domain/contact-blocks';
import { contactRemove } from '../src/domain/contacts';
import type { Principal } from '../src/domain/principal';
import { roomGet } from '../src/domain/rooms';
import { getActor } from '../src/storage/queries';
import { check, checkEqual, checksPassed, newRequestId, newToken } from './lib/harness';
import { runServerIntroPermissionChecks } from './lib/intro-permission-matrix';
import { Q05Server, q05Tool, q05ToolOutcome } from './lib/q05-harness';

const MIGRATIONS = resolve(import.meta.dir, '../migrations');
const AT = Date.now();

interface SeedActor {
  actor_id: string;
  kind: 'human' | 'agent';
  name: string;
  archived?: boolean;
}

function insertActor(sqlite: Database, seed: SeedActor): void {
  sqlite
    .prepare(
      `INSERT INTO actors
         (actor_id, kind, agent_session_id, name, metadata, inbox_head_seq, inbox_min_seq,
          pending_count, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, '{}', 0, 0, 0, ?, ?, ?)`,
    )
    .run(
      seed.actor_id,
      seed.kind,
      seed.kind === 'agent' ? `sess_${seed.actor_id}` : null,
      seed.name,
      AT,
      AT,
      seed.archived ? AT : null,
    );
}

function addFriend(sqlite: Database, left: string, right: string, status = 'active'): void {
  const [a, b] = left < right ? [left, right] : [right, left];
  sqlite
    .prepare(
      `INSERT INTO contact_relations
         (pair_key, actor_a, actor_b, status, source, created_at, updated_at, ended_at)
       VALUES (?, ?, ?, ?, 'request', ?, ?, ?)`,
    )
    .run(`${a}|${b}`, a, b, status, AT, AT, status === 'ended' ? AT : null);
}

function addRoomMember(
  sqlite: Database,
  roomId: string,
  actorId: string,
  role: 'owner' | 'member' = 'member',
  status: 'active' | 'left' = 'active',
): void {
  sqlite
    .prepare(
      `INSERT INTO room_members
         (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at,
          role_revision, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, 1, ?)`,
    )
    .run(roomId, actorId, role, status, AT, AT);
}

function addRoom(
  sqlite: Database,
  roomId: string,
  kind: 'direct' | 'group',
  ownerId: string | null = null,
): void {
  sqlite
    .prepare(
      `INSERT INTO rooms (room_id, kind, owner_id, title, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, ?)`,
    )
    .run(roomId, kind, ownerId, AT, AT);
}

function addManagement(sqlite: Database, agentId: string, managerId: string): void {
  sqlite
    .prepare(
      `INSERT INTO agent_managements
         (binding_id, agent_id, manager_id, status, grant_source, scopes_json,
          permission_version, initiated_by, created_at, confirmed_at, updated_at)
       VALUES (?, ?, ?, 'active', 'created', '[]', 1, ?, ?, ?, ?)`,
    )
    .run(`bind_${agentId}`, agentId, managerId, managerId, AT, AT, AT);
}

function addDelegation(sqlite: Database, agentId: string, delegateId: string): void {
  sqlite
    .prepare(
      `INSERT INTO agent_delegations
         (delegation_id, agent_id, delegate_actor_id, status, scopes_json,
          permission_version, created_by, created_at, expires_at, updated_at)
       VALUES (?, ?, ?, 'active', '["manage_agent"]', 1, ?, ?, ?, ?)`,
    )
    .run(`del_${agentId}_${delegateId}`, agentId, delegateId, delegateId, AT, AT + 86_400_000, AT);
}

async function principalFor(db: D1Database, actorId: string): Promise<Principal> {
  const actor = await getActor(db, actorId);
  if (!actor) throw new Error(`missing seeded actor ${actorId}`);
  return { credentialHash: 'probe', actor, credential: null };
}

async function expectCode(
  label: string,
  run: () => Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    const actual =
      error instanceof BusinessError
        ? error.code
        : typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : String(error);
    checkEqual(label, actual, code);
    return;
  }
  throw new Error(`${label} 未按预期失败`);
}

function scalar(sqlite: Database, sql: string, ...params: string[]): number {
  const row = sqlite.prepare(sql).get(...params) as { n: number } | null;
  return row?.n ?? 0;
}

async function domainChecks(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'agentnet-intro-'));
  const sqlite = new Database(join(root, 'intro.sqlite'), { create: true });
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  migrate(sqlite, MIGRATIONS);
  const db = createD1(sqlite);

  try {
    for (const seed of [
      { actor_id: 'usr_intro_owner', kind: 'human', name: 'Owner' },
      { actor_id: 'usr_intro_friend', kind: 'human', name: 'Friend' },
      { actor_id: 'usr_intro_roommate', kind: 'human', name: 'Roommate' },
      { actor_id: 'usr_intro_stranger', kind: 'human', name: 'Stranger' },
      { actor_id: 'agt_intro_owned', kind: 'agent', name: 'Owned Agent' },
      { actor_id: 'agt_intro_room', kind: 'agent', name: 'Room Agent' },
      { actor_id: 'agt_intro_hidden', kind: 'agent', name: 'Hidden Agent' },
      { actor_id: 'agt_intro_archived', kind: 'agent', name: 'Archived Agent', archived: true },
      { actor_id: 'agt_intro_other', kind: 'agent', name: 'Other Agent' },
      { actor_id: 'agt_intro_delegated', kind: 'agent', name: 'Delegated Agent' },
      { actor_id: 'agt_intro_unclaimed', kind: 'agent', name: 'Unclaimed Agent' },
      { actor_id: 'agt_intro_self', kind: 'agent', name: 'Self Agent' },
    ] as SeedActor[]) {
      insertActor(sqlite, seed);
    }

    addFriend(sqlite, 'usr_intro_owner', 'usr_intro_friend');
    addFriend(sqlite, 'usr_intro_friend', 'agt_intro_owned');
    sqlite
      .prepare(
        `INSERT INTO rooms (room_id, kind, owner_id, title, created_at, updated_at)
         VALUES ('rm_intro_shared', 'group', 'usr_intro_owner', 'Intro Room', ?, ?)`,
      )
      .run(AT, AT);
    addRoomMember(sqlite, 'rm_intro_shared', 'usr_intro_owner', 'owner');
    addRoomMember(sqlite, 'rm_intro_shared', 'usr_intro_roommate');
    addRoomMember(sqlite, 'rm_intro_shared', 'agt_intro_room');
    addRoomMember(sqlite, 'rm_intro_shared', 'agt_intro_unclaimed');

    addManagement(sqlite, 'agt_intro_owned', 'usr_intro_owner');
    addManagement(sqlite, 'agt_intro_room', 'usr_intro_owner');
    addManagement(sqlite, 'agt_intro_hidden', 'usr_intro_owner');
    addManagement(sqlite, 'agt_intro_archived', 'usr_intro_owner');
    addManagement(sqlite, 'agt_intro_other', 'usr_intro_friend');
    addManagement(sqlite, 'agt_intro_delegated', 'usr_intro_friend');
    addDelegation(sqlite, 'agt_intro_delegated', 'usr_intro_owner');
    addManagement(sqlite, 'agt_intro_self', 'usr_intro_owner');

    const owner = await principalFor(db, 'usr_intro_owner');
    const friend = await principalFor(db, 'usr_intro_friend');
    const roommate = await principalFor(db, 'usr_intro_roommate');
    const stranger = await principalFor(db, 'usr_intro_stranger');
    const agentSelf = await principalFor(db, 'agt_intro_owned');
    const unclaimedSelf = await principalFor(db, 'agt_intro_unclaimed');

    // ---- 读取公开性：任何已注册 principal 都能读取全部字段 ----------------
    const ownerView = await introGet(db, owner, {});
    checkEqual('本人读取自己的资料', ownerView.actor_id, 'usr_intro_owner');
    checkEqual('本人资料可编辑', ownerView.can_edit, true);
    checkEqual('未填写时 department 为空串', ownerView.department, '');
    checkEqual('未填写时 updated_at 为 null', ownerView.updated_at, null);

    const friendView = await introGet(db, friend, { actor_id: 'usr_intro_owner' });
    checkEqual('双向好友可读', friendView.actor_id, 'usr_intro_owner');
    checkEqual('好友只读', friendView.can_edit, false);

    const roommateView = await introGet(db, roommate, { actor_id: 'usr_intro_owner' });
    checkEqual('同活跃房间成员可读', roommateView.actor_id, 'usr_intro_owner');
    checkEqual('同房成员只读', roommateView.can_edit, false);

    const strangerView = await introGet(db, stranger, { actor_id: 'usr_intro_owner' });
    checkEqual('陌生人可读已知 actor', strangerView.actor_id, 'usr_intro_owner');
    checkEqual('陌生人读取到完整部门字段', strangerView.department, '');
    checkEqual('陌生人只读', strangerView.can_edit, false);
    checkEqual(
      '陌生人读取到 human 全部 owned Agent 名称',
      strangerView.owned_agents.map((agent) => agent.name).join(','),
      'Hidden Agent,Owned Agent,Room Agent,Self Agent',
    );
    await expectCode(
      '未知 actor 返回 NOT_FOUND',
      () => introGet(db, stranger, { actor_id: 'usr_intro_missing' }),
      'NOT_FOUND',
    );

    const managerAgentView = await introGet(db, owner, { actor_id: 'agt_intro_owned' });
    checkEqual('active manager 可读自己的 Agent', managerAgentView.kind, 'agent');
    checkEqual('manager 可编辑自己的 Agent', managerAgentView.can_edit, true);
    checkEqual('Agent owner 返回 manager 名称', managerAgentView.owner?.name, 'Owner');
    checkEqual('Agent owner 返回 manager actor_id', managerAgentView.owner?.actor_id, 'usr_intro_owner');

    const delegateAgentView = await introGet(db, owner, { actor_id: 'agt_intro_delegated' });
    checkEqual('delegate 可读受托 Agent', delegateAgentView.actor_id, 'agt_intro_delegated');
    checkEqual('delegate 不可编辑受托 Agent', delegateAgentView.can_edit, false);

    const friendAgentView = await introGet(db, friend, { actor_id: 'agt_intro_owned' });
    checkEqual('Agent 好友可读', friendAgentView.actor_id, 'agt_intro_owned');
    checkEqual('Agent 好友不可编辑', friendAgentView.can_edit, false);
    checkEqual('Agent 好友可读 owner 名称', friendAgentView.owner?.name, 'Owner');
    checkEqual('Agent 好友可读 owner actor_id', friendAgentView.owner?.actor_id, 'usr_intro_owner');

    const strangerAgentView = await introGet(db, stranger, { actor_id: 'agt_intro_owned' });
    checkEqual('陌生 Agent 可读', strangerAgentView.actor_id, 'agt_intro_owned');
    checkEqual('陌生 Agent 只读', strangerAgentView.can_edit, false);
    const unrelatedAgentView = await introGet(db, owner, { actor_id: 'agt_intro_other' });
    checkEqual('无管理关系的 Agent 可读', unrelatedAgentView.actor_id, 'agt_intro_other');
    checkEqual('无管理关系的 Agent 只读', unrelatedAgentView.can_edit, false);

    const unclaimedView = await introGet(db, owner, { actor_id: 'agt_intro_unclaimed' });
    checkEqual('未认领 Agent 的 owner 为 null', unclaimedView.owner, null);
    checkEqual('未认领 Agent 不可被任意 human 编辑', unclaimedView.can_edit, false);
    const unclaimedSelfView = await introGet(db, unclaimedSelf, {});
    checkEqual('未认领 Agent 可编辑自己', unclaimedSelfView.can_edit, true);

    const archivedView = await introGet(db, owner, { actor_id: 'agt_intro_archived' });
    checkEqual('归档 Agent 的 owner 仍可读', archivedView.actor_id, 'agt_intro_archived');
    checkEqual('归档 Agent 的 owner 仍可编辑', archivedView.can_edit, true);

    // ---- human 的 owned_agents：读范围内名称全量可见 ----------------------
    const ownerOwned = await introGet(db, owner, {});
    checkEqual('本人看到全部未归档 owned Agent', ownerOwned.owned_agent_count, 4);
    checkEqual(
      '本人 owned Agent 按名称排序',
      ownerOwned.owned_agents.map((agent) => agent.name).join(','),
      'Hidden Agent,Owned Agent,Room Agent,Self Agent',
    );
    checkEqual('本人 owned 列表未截断', ownerOwned.owned_agents_truncated, false);
    check(
      '归档 Agent 不出现在 owned 列表',
      !ownerOwned.owned_agents.some((agent) => agent.actor_id === 'agt_intro_archived'),
    );

    const friendOwned = await introGet(db, friend, { actor_id: 'usr_intro_owner' });
    checkEqual('好友看到 human 名下全部 owned Agent 名称', friendOwned.owned_agents.length, 4);
    checkEqual(
      '好友看到的 owned Agent 名称',
      friendOwned.owned_agents.map((agent) => agent.name).join(','),
      'Hidden Agent,Owned Agent,Room Agent,Self Agent',
    );
    check(
      '好友能看到原本无好友/同群关系的 owned Agent',
      friendOwned.owned_agents.some((agent) => agent.actor_id === 'agt_intro_hidden'),
    );
    checkEqual('好友看到的名称数量等于总数', friendOwned.owned_agent_count, 4);
    checkEqual('好友没有 payload 截断', friendOwned.owned_agents_truncated, false);

    const roommateOwned = await introGet(db, roommate, { actor_id: 'usr_intro_owner' });
    checkEqual('同群成员看到 human 名下全部 owned Agent 名称', roommateOwned.owned_agents.length, 4);
    checkEqual(
      '同群成员看到的 owned Agent 名称',
      roommateOwned.owned_agents.map((agent) => agent.name).join(','),
      'Hidden Agent,Owned Agent,Room Agent,Self Agent',
    );
    check(
      '同群成员能看到原本无好友/同群关系的 owned Agent',
      roommateOwned.owned_agents.some((agent) => agent.actor_id === 'agt_intro_hidden'),
    );
    checkEqual('同群成员看到的总数仍是全部未归档 Agent', roommateOwned.owned_agent_count, 4);
    checkEqual('同群成员没有 payload 截断', roommateOwned.owned_agents_truncated, false);

    // ---- room_get 成员行 intro 摘要 ---------------------------------------
    await introUpdate(db, owner, {
      request_id: newRequestId('intro_room_human'),
      department: 'Engineering',
    });
    await introUpdate(db, owner, {
      request_id: newRequestId('intro_room_agent'),
      actor_id: 'agt_intro_room',
      agent_function: 'Room function',
    });
    // 已归档成员与已退群成员不能出现在成员的 intro 面。
    addRoomMember(sqlite, 'rm_intro_shared', 'agt_intro_archived');
    addRoomMember(sqlite, 'rm_intro_shared', 'usr_intro_stranger');
    sqlite
      .prepare("UPDATE room_members SET status = 'left' WHERE room_id = ? AND actor_id = ?")
      .run('rm_intro_shared', 'usr_intro_stranger');

    const sideEffectsBefore = {
      operations: scalar(sqlite, 'SELECT COUNT(*) AS n FROM operations'),
      events: scalar(sqlite, 'SELECT COUNT(*) AS n FROM events'),
      outbox: scalar(sqlite, 'SELECT COUNT(*) AS n FROM outbox'),
      pending: scalar(sqlite, 'SELECT pending_count AS n FROM actors WHERE actor_id = ?', 'usr_intro_owner'),
      head: scalar(sqlite, 'SELECT head_seq AS n FROM rooms WHERE room_id = ?', 'rm_intro_shared'),
    };
    const ownerRoom = await roomGet(db, owner, 'rm_intro_shared');
    const roomMembers = new Map(ownerRoom.members.map((member) => [member.actor_id, member]));
    checkEqual('room_get 成员行带 human intro 部门', roomMembers.get('usr_intro_owner')?.intro.department, 'Engineering');
    checkEqual('room_get human intro 的 agent_function 为空', roomMembers.get('usr_intro_owner')?.intro.agent_function, '');
    checkEqual('room_get human intro 的 owner 为 null', roomMembers.get('usr_intro_owner')?.intro.owner, null);
    checkEqual('room_get human intro 统计未归档 Agent', roomMembers.get('usr_intro_owner')?.intro.owned_agent_count, 4);
    checkEqual(
      'room_get intro 只含紧凑摘要字段',
      Object.keys(roomMembers.get('usr_intro_owner')?.intro ?? {}).sort().join(','),
      'agent_function,department,owned_agent_count,owner',
    );
    checkEqual('room_get 成员行带 agent intro 功能', roomMembers.get('agt_intro_room')?.intro.agent_function, 'Room function');
    checkEqual('room_get agent intro 的 department 为空', roomMembers.get('agt_intro_room')?.intro.department, '');
    checkEqual('room_get agent intro 返回 active owner', roomMembers.get('agt_intro_room')?.intro.owner?.actor_id, 'usr_intro_owner');
    checkEqual('room_get agent intro owner 带姓名', roomMembers.get('agt_intro_room')?.intro.owner?.name, 'Owner');
    checkEqual('room_get agent intro 的 owned 数为 0', roomMembers.get('agt_intro_room')?.intro.owned_agent_count, 0);
    checkEqual('room_get 无资料成员 department 为空', roomMembers.get('agt_intro_unclaimed')?.intro.department, '');
    checkEqual('room_get 无资料成员 agent_function 为空', roomMembers.get('agt_intro_unclaimed')?.intro.agent_function, '');
    checkEqual('room_get 无资料成员 owner 为 null', roomMembers.get('agt_intro_unclaimed')?.intro.owner, null);
    checkEqual('room_get 无资料成员 owned 数为 0', roomMembers.get('agt_intro_unclaimed')?.intro.owned_agent_count, 0);
    check('room_get 不列出已归档成员', !roomMembers.has('agt_intro_archived'));
    check('room_get 不列出已退群成员', !roomMembers.has('usr_intro_stranger'));

    // 非好友、无管理关系的同群成员也能读取成员 intro 摘要。
    const roommateRoom = await roomGet(db, roommate, 'rm_intro_shared');
    const roommateMembers = new Map(roommateRoom.members.map((member) => [member.actor_id, member]));
    checkEqual(
      '非好友同群成员可读 human intro',
      roommateMembers.get('usr_intro_owner')?.intro.department,
      'Engineering',
    );
    checkEqual(
      '非好友同群成员可读 agent owner',
      roommateMembers.get('agt_intro_room')?.intro.owner?.actor_id,
      'usr_intro_owner',
    );
    checkEqual(
      'room_get 不写 operations',
      scalar(sqlite, 'SELECT COUNT(*) AS n FROM operations'),
      sideEffectsBefore.operations,
    );
    checkEqual('room_get 不写 events', scalar(sqlite, 'SELECT COUNT(*) AS n FROM events'), sideEffectsBefore.events);
    checkEqual('room_get 不写 outbox', scalar(sqlite, 'SELECT COUNT(*) AS n FROM outbox'), sideEffectsBefore.outbox);
    checkEqual(
      'room_get 不改变 pending_count',
      scalar(sqlite, 'SELECT pending_count AS n FROM actors WHERE actor_id = ?', 'usr_intro_owner'),
      sideEffectsBefore.pending,
    );
    checkEqual(
      'room_get 不推进 rooms.head_seq',
      scalar(sqlite, 'SELECT head_seq AS n FROM rooms WHERE room_id = ?', 'rm_intro_shared'),
      sideEffectsBefore.head,
    );

    // ---- 写入权限矩阵 -----------------------------------------------------
    const actorUpdatedBefore = scalar(
      sqlite,
      'SELECT updated_at FROM actors WHERE actor_id = ?',
      'usr_intro_owner',
    );
    const humanWrite = await introUpdate(db, owner, {
      request_id: newRequestId('intro_human'),
      department: '  Engineering  ',
    });
    checkEqual('human 可写自己的 department', humanWrite.department, 'Engineering');
    checkEqual('human 写入后 agent_function 为空', humanWrite.agent_function, '');
    checkEqual(
      '自我介绍写入不更新 actors.updated_at',
      scalar(sqlite, 'SELECT updated_at FROM actors WHERE actor_id = ?', 'usr_intro_owner'),
      actorUpdatedBefore,
    );

    await expectCode(
      'human 写自己的 agent_function 被拒绝',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_human_bad'),
          agent_function: 'assistant',
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      '好友不能编辑他人 human',
      () =>
        introUpdate(db, friend, {
          request_id: newRequestId('intro_other_human'),
          actor_id: 'usr_intro_owner',
          department: 'Sales',
        }),
      'PERMISSION_DENIED',
    );

    const agentSelfWrite = await introUpdate(db, agentSelf, {
      request_id: newRequestId('intro_agent_self'),
      agent_function: 'research assistant',
    });
    checkEqual('agent 可写自己的 agent_function', agentSelfWrite.agent_function, 'research assistant');
    await expectCode(
      'agent 写自己的 department 被拒绝',
      () =>
        introUpdate(db, agentSelf, {
          request_id: newRequestId('intro_agent_bad'),
          department: 'Engineering',
        }),
      'INVALID_ARGUMENT',
    );

    const managerWrite = await introUpdate(db, owner, {
      request_id: newRequestId('intro_manager'),
      actor_id: 'agt_intro_owned',
      agent_function: 'owner override',
    });
    checkEqual('manager 可覆盖自己 Agent 的 function', managerWrite.agent_function, 'owner override');
    checkEqual('manager 写入后 owner 不变', managerWrite.owner?.actor_id, 'usr_intro_owner');

    await expectCode(
      'manager 不能编辑他人 Agent',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_other_agent'),
          actor_id: 'agt_intro_other',
          agent_function: 'hijack',
        }),
      'PERMISSION_DENIED',
    );
    await expectCode(
      'delegate 不能编辑受托 Agent',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_delegate'),
          actor_id: 'agt_intro_delegated',
          agent_function: 'delegate edit',
        }),
      'PERMISSION_DENIED',
    );
    const delegatorWrite = await introUpdate(db, friend, {
      request_id: newRequestId('intro_delegator'),
      actor_id: 'agt_intro_delegated',
      agent_function: 'manager edit',
    });
    checkEqual('manager 可写受托 Agent 的 function', delegatorWrite.agent_function, 'manager edit');

    await expectCode(
      '好友不能编辑 Agent function',
      () =>
        introUpdate(db, friend, {
          request_id: newRequestId('intro_agent_friend'),
          actor_id: 'agt_intro_owned',
          agent_function: 'friend edit',
        }),
      'PERMISSION_DENIED',
    );
    await expectCode(
      '任意 human 不能编辑未认领 Agent',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_unclaimed'),
          actor_id: 'agt_intro_unclaimed',
          agent_function: 'claim hijack',
        }),
      'PERMISSION_DENIED',
    );
    const unclaimedSelfWrite = await introUpdate(db, unclaimedSelf, {
      request_id: newRequestId('intro_unclaimed_self'),
      agent_function: 'self declared',
    });
    checkEqual('未认领 Agent 可写自己的 function', unclaimedSelfWrite.agent_function, 'self declared');

    await expectCode(
      'manager 给 Agent 写 department 被拒绝',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_agent_dept'),
          actor_id: 'agt_intro_owned',
          department: 'Engineering',
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      '两个字段都省略被拒绝',
      () => introUpdate(db, owner, { request_id: newRequestId('intro_empty') }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      '未知 actor 写入返回 NOT_FOUND',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_missing'),
          actor_id: 'usr_intro_missing',
          department: 'X',
        }),
      'NOT_FOUND',
    );

    // ---- 字段校验 ---------------------------------------------------------
    const longDepartment = await introUpdate(db, owner, {
      request_id: newRequestId('intro_department_boundary'),
      department: '部'.repeat(64),
    });
    checkEqual('department 64 字符边界可写', longDepartment.department.length, 64);
    const emojiDepartment = await introUpdate(db, owner, {
      request_id: newRequestId('intro_department_emoji'),
      department: '😀'.repeat(64),
    });
    checkEqual('department 64 个 4 字节字符（256 B）可写', emojiDepartment.department.length, 128);
    await expectCode(
      'department 超过 64 字符被拒绝',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_department_long'),
          department: '部'.repeat(65),
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      'department 换行被拒绝',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_department_newline'),
          department: 'a\nb',
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      'department 制表符被拒绝',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_department_tab'),
          department: 'a\tb',
        }),
      'INVALID_ARGUMENT',
    );

    const functionBoundary = await introUpdate(db, owner, {
      request_id: newRequestId('intro_function_boundary'),
      actor_id: 'agt_intro_owned',
      agent_function: '能'.repeat(120),
    });
    checkEqual('agent_function 120 字符边界可写', functionBoundary.agent_function.length, 120);
    const functionEmoji = await introUpdate(db, owner, {
      request_id: newRequestId('intro_function_emoji'),
      actor_id: 'agt_intro_owned',
      agent_function: '😀'.repeat(120),
    });
    checkEqual('agent_function 120 个 4 字节字符（480 B）可写', functionEmoji.agent_function.length, 240);
    await expectCode(
      'agent_function 超过 120 字符被拒绝',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_function_long'),
          actor_id: 'agt_intro_owned',
          agent_function: '能'.repeat(121),
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      'agent_function 换行被拒绝',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_function_newline'),
          actor_id: 'agt_intro_owned',
          agent_function: 'a\nb',
        }),
      'INVALID_ARGUMENT',
    );

    const cleared = await introUpdate(db, owner, {
      request_id: newRequestId('intro_clear'),
      department: '   ',
    });
    checkEqual('空白 department 按清空处理', cleared.department, '');
    const afterClear = await introGet(db, owner, {});
    checkEqual('清空后读取仍为空串', afterClear.department, '');
    checkEqual('清空后 updated_at 已写入', typeof afterClear.updated_at, 'string');

    // ---- 幂等 -------------------------------------------------------------
    const replayInput = {
      request_id: newRequestId('intro_replay'),
      department: 'Research',
    };
    const first = await introUpdate(db, owner, replayInput);
    const second = await introUpdate(db, owner, replayInput);
    checkEqual('同 request_id 同参数返回首次结果', second.department, first.department);
    checkEqual(
      '同 request_id 只写一次 operations',
      scalar(
        sqlite,
        'SELECT COUNT(*) AS n FROM operations WHERE actor_id = ? AND request_id = ?',
        'usr_intro_owner',
        replayInput.request_id,
      ),
      1,
    );
    await expectCode(
      '同 request_id 不同参数返回 IDEMPOTENCY_CONFLICT',
      () =>
        introUpdate(db, owner, {
          request_id: replayInput.request_id,
          department: 'Different',
        }),
      'IDEMPOTENCY_CONFLICT',
    );

    const concurrentInput = {
      request_id: newRequestId('intro_concurrent'),
      department: 'Concurrent',
    };
    const concurrent = await Promise.all([
      introUpdate(db, owner, concurrentInput),
      introUpdate(db, owner, concurrentInput),
    ]);
    checkEqual('并发同 request_id 结果一致', concurrent[0]?.department, concurrent[1]?.department);
    checkEqual(
      '并发同 request_id 只写一次 operations',
      scalar(
        sqlite,
        'SELECT COUNT(*) AS n FROM operations WHERE actor_id = ? AND request_id = ?',
        'usr_intro_owner',
        concurrentInput.request_id,
      ),
      1,
    );

    // ---- 关系变化不影响读取，只影响写入 -----------------------------------
    const beforeLeave = await introGet(db, roommate, { actor_id: 'usr_intro_owner' });
    checkEqual('退群前可读', beforeLeave.actor_id, 'usr_intro_owner');
    sqlite
      .prepare(
        "UPDATE room_members SET status = 'left' WHERE room_id = 'rm_intro_shared' AND actor_id = ?",
      )
      .run('usr_intro_roommate');
    checkEqual(
      '退群且无其他关系后仍可读',
      (await introGet(db, roommate, { actor_id: 'usr_intro_owner' })).actor_id,
      'usr_intro_owner',
    );
    sqlite
      .prepare(
        "UPDATE room_members SET status = 'active' WHERE room_id = 'rm_intro_shared' AND actor_id = ?",
      )
      .run('usr_intro_roommate');
    sqlite
      .prepare("UPDATE rooms SET dissolved_at = ? WHERE room_id = 'rm_intro_shared'")
      .run(AT);
    checkEqual(
      '已解散房间不影响读取',
      (await introGet(db, roommate, { actor_id: 'usr_intro_owner' })).actor_id,
      'usr_intro_owner',
    );
    sqlite
      .prepare("UPDATE rooms SET dissolved_at = NULL WHERE room_id = 'rm_intro_shared'")
      .run();

    sqlite
      .prepare("UPDATE contact_relations SET status = 'ended', ended_at = ? WHERE pair_key = ?")
      .run(AT, 'usr_intro_friend|usr_intro_owner');
    checkEqual(
      '好友关系结束后仍可读',
      (await introGet(db, friend, { actor_id: 'usr_intro_owner' })).actor_id,
      'usr_intro_owner',
    );
    addRoomMember(sqlite, 'rm_intro_shared', 'usr_intro_friend');
    const blockedButRoom = await introGet(db, friend, { actor_id: 'usr_intro_owner' });
    checkEqual('关系结束且仍在同一活跃房间时仍可读', blockedButRoom.actor_id, 'usr_intro_owner');

    // ---- 归档与交接 -------------------------------------------------------
    const archivedWrite = await introUpdate(db, owner, {
      request_id: newRequestId('intro_archived'),
      actor_id: 'agt_intro_archived',
      agent_function: 'archived but editable',
    });
    checkEqual('归档 Agent 的 owner 仍可编辑', archivedWrite.agent_function, 'archived but editable');
    const ownedAfterArchive = await introGet(db, owner, {});
    check(
      '归档 Agent 仍不进入 owned 列表',
      !ownedAfterArchive.owned_agents.some((agent) => agent.actor_id === 'agt_intro_archived'),
    );

    sqlite
      .prepare(
        "UPDATE agent_managements SET manager_id = ? WHERE agent_id = 'agt_intro_room' AND status = 'active'",
      )
      .run('usr_intro_friend');
    await expectCode(
      '交接后旧 manager 不可写',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_old_manager'),
          actor_id: 'agt_intro_room',
          agent_function: 'old manager',
        }),
      'PERMISSION_DENIED',
    );
    const newManagerWrite = await introUpdate(db, friend, {
      request_id: newRequestId('intro_new_manager'),
      actor_id: 'agt_intro_room',
      agent_function: 'new manager',
    });
    checkEqual('交接后新 manager 可写', newManagerWrite.agent_function, 'new manager');
    checkEqual('交接后 owner 名称同步更新', newManagerWrite.owner?.name, 'Friend');

    const handoffRoom = await roomGet(db, owner, 'rm_intro_shared');
    const handoffMembers = new Map(handoffRoom.members.map((member) => [member.actor_id, member]));
    checkEqual(
      'room_get 交接后 agent owner 随 active management 更新',
      handoffMembers.get('agt_intro_room')?.intro.owner?.actor_id,
      'usr_intro_friend',
    );
    checkEqual(
      'room_get 交接后旧 manager owned 数减少',
      handoffMembers.get('usr_intro_owner')?.intro.owned_agent_count,
      3,
    );
    checkEqual(
      'room_get 交接后新 manager owned 数增加',
      handoffMembers.get('usr_intro_friend')?.intro.owned_agent_count,
      3,
    );

    sqlite
      .prepare(
        `UPDATE agent_managements
            SET status = 'revoked', revoked_at = ?, updated_at = ?
          WHERE agent_id = 'agt_intro_room' AND status = 'active'`,
      )
      .run(AT, AT);
    const revokedRoom = await roomGet(db, owner, 'rm_intro_shared');
    const revokedMembers = new Map(revokedRoom.members.map((member) => [member.actor_id, member]));
    checkEqual(
      'room_get 不泄漏 revoked management',
      revokedMembers.get('agt_intro_room')?.intro.owner,
      null,
    );
    checkEqual(
      'room_get 撤销后旧 manager owned 数不再包含该 Agent',
      revokedMembers.get('usr_intro_friend')?.intro.owned_agent_count,
      2,
    );

    // ---- 事务不变量 -------------------------------------------------------
    checkEqual('自我介绍不写 events', scalar(sqlite, 'SELECT COUNT(*) AS n FROM events'), 0);
    checkEqual('自我介绍不写 outbox', scalar(sqlite, 'SELECT COUNT(*) AS n FROM outbox'), 0);
    checkEqual(
      '自我介绍不改变 pending_count',
      scalar(sqlite, 'SELECT pending_count AS n FROM actors WHERE actor_id = ?', 'usr_intro_owner'),
      0,
    );
    checkEqual(
      '自我介绍不推进 inbox_head_seq',
      scalar(sqlite, 'SELECT inbox_head_seq AS n FROM actors WHERE actor_id = ?', 'usr_intro_owner'),
      0,
    );
    checkEqual(
      '自我介绍不推进 rooms.head_seq',
      scalar(sqlite, 'SELECT head_seq AS n FROM rooms WHERE room_id = ?', 'rm_intro_shared'),
      0,
    );
    checkEqual('自我介绍不创建 delivery', scalar(sqlite, 'SELECT COUNT(*) AS n FROM deliveries'), 0);
    checkEqual(
      '迁移后旧 actor 无资料行时 updated_at 为 null',
      (await introGet(db, stranger, {})).updated_at,
      null,
    );

    // ---- 权限矩阵：关系与 direct 都不参与读取 -----------------------------
    // 不直接改 contact_relations：拉黑与删除好友都走真实 domain 事务。
    addRoom(sqlite, 'rm_intro_stale_direct', 'direct');
    addRoomMember(sqlite, 'rm_intro_stale_direct', 'usr_intro_friend');
    addRoomMember(sqlite, 'rm_intro_stale_direct', 'usr_intro_stranger');
    checkEqual(
      '仅共享 active direct 房间也能读 intro',
      (await introGet(db, stranger, { actor_id: 'usr_intro_friend' })).actor_id,
      'usr_intro_friend',
    );

    insertActor(sqlite, { actor_id: 'agt_intro_stale', kind: 'agent', name: 'Stale Direct Agent' });
    addManagement(sqlite, 'agt_intro_stale', 'usr_intro_owner');
    addRoom(sqlite, 'rm_intro_stale_agent', 'direct');
    addRoomMember(sqlite, 'rm_intro_stale_agent', 'usr_intro_friend');
    addRoomMember(sqlite, 'rm_intro_stale_agent', 'agt_intro_stale');
    checkEqual(
      'stale direct 仍可读取该 Agent 的 intro',
      (await introGet(db, friend, { actor_id: 'agt_intro_stale' })).actor_id,
      'agt_intro_stale',
    );
    const staleOwned = await introGet(db, friend, { actor_id: 'usr_intro_owner' });
    check(
      '可读 human 资料时 stale direct 的 Agent 名称也可见',
      staleOwned.owned_agents.some((agent) => agent.actor_id === 'agt_intro_stale'),
    );
    checkEqual('stale direct Agent 计入 owned_agent_count', staleOwned.owned_agent_count, 4);
    checkEqual('stale direct Agent 不被 payload 截断', staleOwned.owned_agents_truncated, false);

    addFriend(sqlite, 'usr_intro_stranger', 'usr_intro_owner');
    addRoom(sqlite, 'rm_intro_block_direct', 'direct');
    addRoomMember(sqlite, 'rm_intro_block_direct', 'usr_intro_owner');
    addRoomMember(sqlite, 'rm_intro_block_direct', 'usr_intro_stranger');
    checkEqual(
      '拉黑前好友可读',
      (await introGet(db, stranger, { actor_id: 'usr_intro_owner' })).actor_id,
      'usr_intro_owner',
    );
    await contactBlock(db, stranger, {
      request_id: newRequestId('intro_block'),
      actor_id: 'usr_intro_owner',
    });
    checkEqual(
      '真实拉黑结束好友关系',
      scalar(
        sqlite,
        "SELECT COUNT(*) AS n FROM contact_relations WHERE pair_key = ? AND status = 'active'",
        'usr_intro_owner|usr_intro_stranger',
      ),
      0,
    );
    checkEqual(
      '拉黑后 direct 房间仍 active（既有房间语义）',
      scalar(
        sqlite,
        "SELECT COUNT(*) AS n FROM room_members WHERE room_id = 'rm_intro_block_direct' AND status = 'active'",
      ),
      2,
    );
    checkEqual(
      '真实拉黑后 direct 房间仍可读',
      (await introGet(db, stranger, { actor_id: 'usr_intro_owner' })).actor_id,
      'usr_intro_owner',
    );
    await expectCode(
      '真实拉黑后仍不能编辑对方 intro',
      () =>
        introUpdate(db, stranger, {
          request_id: newRequestId('intro_block_write'),
          actor_id: 'usr_intro_owner',
          department: 'hijack',
        }),
      'PERMISSION_DENIED',
    );

    checkEqual(
      '拉黑前同群成员可读',
      (await introGet(db, friend, { actor_id: 'usr_intro_roommate' })).actor_id,
      'usr_intro_roommate',
    );
    await contactBlock(db, friend, {
      request_id: newRequestId('intro_block_group'),
      actor_id: 'usr_intro_roommate',
    });
    checkEqual(
      '拉黑后同 active group 仍可读',
      (await introGet(db, friend, { actor_id: 'usr_intro_roommate' })).actor_id,
      'usr_intro_roommate',
    );
    await expectCode(
      '拉黑后同群成员仍不能写',
      () =>
        introUpdate(db, friend, {
          request_id: newRequestId('intro_block_group_write'),
          actor_id: 'usr_intro_roommate',
          department: 'hijack',
        }),
      'PERMISSION_DENIED',
    );

    addFriend(sqlite, 'usr_intro_roommate', 'usr_intro_stranger');
    addRoom(sqlite, 'rm_intro_removed_direct', 'direct');
    addRoomMember(sqlite, 'rm_intro_removed_direct', 'usr_intro_roommate');
    addRoomMember(sqlite, 'rm_intro_removed_direct', 'usr_intro_stranger');
    await contactRemove(db, roommate, {
      request_id: newRequestId('intro_remove_friend'),
      actor_id: 'usr_intro_stranger',
    });
    checkEqual(
      '删除好友后 stale direct 仍可读 intro',
      (await introGet(db, stranger, { actor_id: 'usr_intro_roommate' })).actor_id,
      'usr_intro_roommate',
    );
    checkEqual(
      '删除好友后 direct 房间仍 active（既有房间语义）',
      scalar(
        sqlite,
        "SELECT COUNT(*) AS n FROM room_members WHERE room_id = 'rm_intro_removed_direct' AND status = 'active'",
      ),
      2,
    );

    insertActor(sqlite, { actor_id: 'agt_intro_blocked', kind: 'agent', name: 'Blocked Direct Agent' });
    addManagement(sqlite, 'agt_intro_blocked', 'usr_intro_owner');
    addFriend(sqlite, 'usr_intro_friend', 'agt_intro_blocked');
    addRoom(sqlite, 'rm_intro_blocked_agent', 'direct');
    addRoomMember(sqlite, 'rm_intro_blocked_agent', 'usr_intro_friend');
    addRoomMember(sqlite, 'rm_intro_blocked_agent', 'agt_intro_blocked');
    const beforeAgentBlock = await introGet(db, friend, { actor_id: 'usr_intro_owner' });
    check(
      '拉黑 owned Agent 前名称可见',
      beforeAgentBlock.owned_agents.some((agent) => agent.actor_id === 'agt_intro_blocked'),
    );
    await contactBlock(db, friend, {
      request_id: newRequestId('intro_block_agent'),
      actor_id: 'agt_intro_blocked',
    });
    const afterAgentBlock = await introGet(db, friend, { actor_id: 'usr_intro_owner' });
    check(
      '拉黑单个 owned Agent 不改变 human 资料的读范围，名称仍可见',
      afterAgentBlock.owned_agents.some((agent) => agent.actor_id === 'agt_intro_blocked'),
    );
    checkEqual('拉黑 owned Agent 后仍计入总数', afterAgentBlock.owned_agent_count, 5);
    checkEqual('拉黑 owned Agent 后不产生 payload 截断', afterAgentBlock.owned_agents_truncated, false);

    // 管理权交接：读不受影响，写只归新 manager。
    insertActor(sqlite, { actor_id: 'agt_intro_handoff', kind: 'agent', name: 'Handoff Agent' });
    addManagement(sqlite, 'agt_intro_handoff', 'usr_intro_owner');
    addRoom(sqlite, 'rm_intro_handoff_direct', 'direct');
    addRoomMember(sqlite, 'rm_intro_handoff_direct', 'usr_intro_owner');
    addRoomMember(sqlite, 'rm_intro_handoff_direct', 'agt_intro_handoff');
    checkEqual(
      '交接前旧 manager 可读',
      (await introGet(db, owner, { actor_id: 'agt_intro_handoff' })).actor_id,
      'agt_intro_handoff',
    );
    sqlite
      .prepare(
        "UPDATE agent_managements SET manager_id = 'usr_intro_friend' WHERE agent_id = 'agt_intro_handoff' AND status = 'active'",
      )
      .run();
    checkEqual(
      '交接后旧 manager 仍可读 intro',
      (await introGet(db, owner, { actor_id: 'agt_intro_handoff' })).actor_id,
      'agt_intro_handoff',
    );
    const handoffReadOnly = await introGet(db, owner, { actor_id: 'agt_intro_handoff' });
    checkEqual('交接后旧 manager 只读', handoffReadOnly.can_edit, false);
    await expectCode(
      '交接后旧 manager 不能写',
      () =>
        introUpdate(db, owner, {
          request_id: newRequestId('intro_handoff_old_write'),
          actor_id: 'agt_intro_handoff',
          agent_function: 'old manager hijack',
        }),
      'PERMISSION_DENIED',
    );
    const handoffView = await introGet(db, friend, { actor_id: 'agt_intro_handoff' });
    checkEqual('交接后新 manager 仍可读', handoffView.actor_id, 'agt_intro_handoff');
    checkEqual('交接后新 manager 可编辑', handoffView.can_edit, true);
  } finally {
    sqlite.close();
    rmSync(root, { recursive: true, force: true });
  }
}

interface RegisteredActor {
  actor_id: string;
  name: string;
}

interface CreatedAgent extends RegisteredActor {
  token: string;
}

async function serverChecks(): Promise<void> {
  const server = await Q05Server.start();
  try {
    const aliceToken = newToken();
    const bobToken = newToken();
    const alice = await q05Tool<RegisteredActor>(server, aliceToken, 'network_register', {
      request_id: newRequestId('intro_reg'),
      kind: 'human',
      name: 'Alice Intro',
    });
    const bob = await q05Tool<RegisteredActor>(server, bobToken, 'network_register', {
      request_id: newRequestId('intro_reg'),
      kind: 'human',
      name: 'Bob Intro',
    });
    const carolToken = newToken();
    const carol = await q05Tool<RegisteredActor>(server, carolToken, 'network_register', {
      request_id: newRequestId('intro_reg'),
      kind: 'human',
      name: 'Carol Intro',
    });
    const daveToken = newToken();
    const dave = await q05Tool<RegisteredActor>(server, daveToken, 'network_register', {
      request_id: newRequestId('intro_reg'),
      kind: 'human',
      name: 'Dave Intro',
    });
    const created = await q05Tool<CreatedAgent>(server, aliceToken, 'network_agent_create', {
      request_id: newRequestId('intro_create'),
      name: 'Intro Bot',
      agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
    });
    const unshared = await q05Tool<CreatedAgent>(server, aliceToken, 'network_agent_create', {
      request_id: newRequestId('intro_create_unshared'),
      name: 'Unshared Bot',
      agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
    });

    const selfIntro = await q05Tool<IntroProfileView>(server, aliceToken, 'network_intro_get', {});
    checkEqual('服务端省略 actor_id 读取自己', selfIntro.actor_id, alice.actor_id);
    checkEqual('服务端初始 can_edit', selfIntro.can_edit, true);

    const written = await q05Tool<IntroProfileView>(server, aliceToken, 'network_intro_update', {
      request_id: newRequestId('intro_live_human'),
      department: 'Research',
    });
    checkEqual('服务端 human 更新 department', written.department, 'Research');

    const agentWritten = await q05Tool<IntroProfileView>(server, aliceToken, 'network_intro_update', {
      request_id: newRequestId('intro_live_agent'),
      actor_id: created.actor_id,
      agent_function: 'live assistant',
    });
    checkEqual('服务端 manager 更新 Agent function', agentWritten.agent_function, 'live assistant');
    checkEqual('服务端 Agent owner 是 manager', agentWritten.owner?.actor_id, alice.actor_id);

    const agentSelf = await q05Tool<IntroProfileView>(server, created.token, 'network_intro_update', {
      request_id: newRequestId('intro_live_self'),
      agent_function: 'self update',
    });
    checkEqual('服务端 Agent 自助更新 function', agentSelf.agent_function, 'self update');
    await expectCode(
      '服务端 Agent 写 department 被拒绝',
      () =>
        q05Tool(server, created.token, 'network_intro_update', {
          request_id: newRequestId('intro_live_agent_bad'),
          department: 'Engineering',
        }),
      'INVALID_ARGUMENT',
    );
    const strangerRead = await q05Tool<IntroProfileView>(server, bobToken, 'network_intro_get', {
      actor_id: alice.actor_id,
    });
    checkEqual('服务端陌生注册用户读他人 intro 成功', strangerRead.actor_id, alice.actor_id);
    checkEqual('服务端陌生人读取部门字段', strangerRead.department, 'Research');
    checkEqual('服务端陌生人只读', strangerRead.can_edit, false);
    checkEqual(
      '服务端陌生人读取全部 owned Agent 名称',
      strangerRead.owned_agents.map((agent) => agent.name).join(','),
      'Intro Bot,Unshared Bot',
    );

    const requested = await q05Tool<{
      status: string;
      request: { contact_request_id: string } | null;
    }>(server, aliceToken, 'network_contact_request', {
      request_id: newRequestId('intro_friend'),
      actor_id: bob.actor_id,
    });
    if (requested.status !== 'accepted' && requested.request) {
      await q05Tool(server, bobToken, 'network_contact_request_respond', {
        request_id: newRequestId('intro_friend_accept'),
        contact_request_id: requested.request.contact_request_id,
        action: 'accept',
      });
    }
    const friendIntro = await q05Tool<IntroProfileView>(server, bobToken, 'network_intro_get', {
      actor_id: alice.actor_id,
    });
    checkEqual('服务端好友可读', friendIntro.actor_id, alice.actor_id);
    checkEqual('服务端好友只读', friendIntro.can_edit, false);
    checkEqual(
      '服务端好友看到全部 owned Agent 名称（含不可见关系）',
      friendIntro.owned_agents.map((agent) => agent.name).join(','),
      'Intro Bot,Unshared Bot',
    );
    checkEqual('服务端好友看到全部 owned Agent 数量', friendIntro.owned_agents.length, 2);
    check(
      '服务端好友能看到无好友/同群关系的 Agent',
      friendIntro.owned_agents.some((agent) => agent.actor_id === unshared.actor_id),
    );
    checkEqual('服务端好友没有 payload 截断', friendIntro.owned_agents_truncated, false);
    await expectCode(
      '服务端好友不能编辑',
      () =>
        q05Tool(server, bobToken, 'network_intro_update', {
          request_id: newRequestId('intro_live_other'),
          actor_id: alice.actor_id,
          department: 'Sales',
        }),
      'PERMISSION_DENIED',
    );

    const replayInput = {
      request_id: newRequestId('intro_live_replay'),
      actor_id: created.actor_id,
      agent_function: 'replay value',
    };
    const first = await q05Tool<IntroProfileView>(server, aliceToken, 'network_intro_update', replayInput);
    const second = await q05Tool<IntroProfileView>(server, aliceToken, 'network_intro_update', replayInput);
    checkEqual('服务端幂等重放返回同一结果', second.agent_function, first.agent_function);
    await expectCode(
      '服务端同 request_id 不同参数冲突',
      () =>
        q05Tool(server, aliceToken, 'network_intro_update', {
          ...replayInput,
          agent_function: 'different',
        }),
      'IDEMPOTENCY_CONFLICT',
    );

    const missing = await q05ToolOutcome(server, aliceToken, 'network_intro_get', {
      actor_id: 'usr_intro_missing',
    });
    checkEqual('服务端未知 actor 返回 NOT_FOUND', missing.code, 'NOT_FOUND');

    await runServerIntroPermissionChecks(server, {
      alice: { actor_id: alice.actor_id, token: aliceToken },
      bob: { actor_id: bob.actor_id, token: bobToken },
      carol: { actor_id: carol.actor_id, token: carolToken },
      dave: { actor_id: dave.actor_id, token: daveToken },
      created: { actor_id: created.actor_id, token: created.token },
    });
  } finally {
    await server.destroy();
  }
}

async function main(): Promise<void> {
  await domainChecks();
  await serverChecks();
  console.log(`自我介绍验收通过: ${checksPassed()} 项`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
