/**
 * 自我介绍权限矩阵：真实 MCP 工具 + 临时服务的服务端断言。
 *
 * 读公开：任何已注册 principal 都能读取全部字段，好友、群聊、拉黑、删除
 * 好友、管理权交接与 direct 房间都不参与读取判定。写受限：本人或目标 Agent
 * 的 active manager 可写，其余身份只读。
 *
 * 同时覆盖好友接受自动建 direct 房间与 `network_room_get` 的语义差异：
 * direct 房间本身仍按既有成员语义可读，与 intro 读取互不影响。
 */
import type { IntroProfileView } from '../../src/domain/actor-intro';
import { check, checkEqual } from './harness';
import { newRequestId, q05Tool, type Q05Server } from './q05-harness';

interface RoomGetMemberView {
  actor_id: string;
  kind: 'human' | 'agent';
  intro: {
    department: string;
    agent_function: string;
    owner: { actor_id: string; name: string } | null;
    owned_agent_count: number;
  };
}

interface RoomGetView {
  room: { room_id: string; kind: 'direct' | 'group' };
  members: RoomGetMemberView[];
}

interface TransferView {
  transfer_id: string;
  status: 'pending';
}

interface MatrixActor {
  actor_id: string;
  token: string;
}

export interface IntroPermissionActors {
  alice: MatrixActor;
  bob: MatrixActor;
  carol: MatrixActor;
  dave: MatrixActor;
  created: MatrixActor;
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
      typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : String(error);
    checkEqual(label, actual, code);
    return;
  }
  throw new Error(`${label} 未按预期失败`);
}

/** 真实好友接受/建群会写入房间；只读 SQLite 用于定位房间与 stale 状态。 */
function directRoomId(server: Q05Server, left: string, right: string): string | null {
  const db = server.db();
  try {
    return (
      db.row<{ room_id: string }>(
        `SELECT r.room_id
           FROM rooms r
           JOIN room_members a
             ON a.room_id = r.room_id AND a.actor_id = ? AND a.status = 'active'
           JOIN room_members b
             ON b.room_id = r.room_id AND b.actor_id = ? AND b.status = 'active'
          WHERE r.kind = 'direct' AND r.dissolved_at IS NULL
          LIMIT 1`,
        left,
        right,
      )?.room_id ?? null
    );
  } finally {
    db.close();
  }
}

/** 走真实好友申请/接受，触发自动 direct 房间。 */
async function befriend(
  server: Q05Server,
  requesterToken: string,
  targetToken: string,
  targetActorId: string,
): Promise<void> {
  const requested = await q05Tool<{
    status: string;
    request: { contact_request_id: string } | null;
  }>(server, requesterToken, 'network_contact_request', {
    request_id: newRequestId('intro_contact'),
    actor_id: targetActorId,
  });
  if (requested.status === 'accepted') return;
  if (!requested.request) throw new Error(`好友申请未进入 pending: ${requested.status}`);
  await q05Tool(server, targetToken, 'network_contact_request_respond', {
    request_id: newRequestId('intro_accept'),
    contact_request_id: requested.request.contact_request_id,
    action: 'accept',
  });
}

export async function runServerIntroPermissionChecks(
  server: Q05Server,
  actors: IntroPermissionActors,
): Promise<void> {
  const { alice, bob, carol, dave, created } = actors;
  const aliceToken = alice.token;
  const bobToken = bob.token;
  const carolToken = carol.token;
  const daveToken = dave.token;

  // ---- 读范围内 owned Agent 名称全量可见 --------------------------------
  const aliceSelf = await q05Tool<IntroProfileView>(server, aliceToken, 'network_intro_get', {});
  const bobRead = await q05Tool<IntroProfileView>(server, bobToken, 'network_intro_get', {
    actor_id: alice.actor_id,
  });
  checkEqual(
    '好友读取全部 owned Agent 名称',
    bobRead.owned_agents.map((agent) => agent.name).join(','),
    aliceSelf.owned_agents.map((agent) => agent.name).join(','),
  );
  checkEqual('好友读取的 owned 名称数量等于 owner 总数', bobRead.owned_agents.length, aliceSelf.owned_agent_count);
  check(
    '好友能看到原本无好友/同群关系的 owned Agent',
    bobRead.owned_agents.some((agent) => agent.actor_id === created.actor_id),
  );
  checkEqual('好友读取 owned 名称不截断', bobRead.owned_agents_truncated, false);

  // ---- 权限矩阵：关系变化只影响写入，不影响读取 -------------------------
  const bobDirect = directRoomId(server, alice.actor_id, bob.actor_id);
  check('好友接受后自动创建 direct 房间', Boolean(bobDirect));
  if (!bobDirect) throw new Error('缺少 Alice/Bob 的 direct 房间');
  const bobRoomBefore = await q05Tool<RoomGetView>(server, bobToken, 'network_room_get', {
    room_id: bobDirect,
  });
  checkEqual('拉黑前 direct 房间可读', bobRoomBefore.room.kind, 'direct');
  const bobSeesAlice = bobRoomBefore.members.find((member) => member.actor_id === alice.actor_id);
  const bobSeesSelf = bobRoomBefore.members.find((member) => member.actor_id === bob.actor_id);
  checkEqual('direct 成员行带 human 部门摘要', bobSeesAlice?.intro.department, 'Research');
  checkEqual('direct 成员行 human owner 为 null', bobSeesAlice?.intro.owner, null);
  checkEqual('direct 成员行 human owned 数', bobSeesAlice?.intro.owned_agent_count, 2);
  checkEqual('direct 成员行无资料 human 的 department 为空', bobSeesSelf?.intro.department, '');
  checkEqual('direct 成员行无资料 human 的 agent_function 为空', bobSeesSelf?.intro.agent_function, '');
  checkEqual('direct 成员行无资料 human 的 owner 为 null', bobSeesSelf?.intro.owner, null);

  await q05Tool(server, aliceToken, 'network_contact_block', {
    request_id: newRequestId('intro_live_block'),
    actor_id: bob.actor_id,
  });
  const bobBlocked = await q05Tool<IntroProfileView>(server, bobToken, 'network_intro_get', {
    actor_id: alice.actor_id,
  });
  checkEqual('真实 network_contact_block 后仍可读 intro', bobBlocked.actor_id, alice.actor_id);
  checkEqual('真实 network_contact_block 后只读', bobBlocked.can_edit, false);
  const bobRoomAfter = await q05Tool<RoomGetView>(server, bobToken, 'network_room_get', {
    room_id: bobDirect,
  });
  checkEqual('拉黑后既有 direct 房间本身仍可被成员读取', bobRoomAfter.room.room_id, bobDirect);
  await expectCode(
    '拉黑后写仍拒绝',
    () =>
      q05Tool(server, bobToken, 'network_intro_update', {
        request_id: newRequestId('intro_live_block_write'),
        actor_id: alice.actor_id,
        department: 'hijack',
      }),
    'PERMISSION_DENIED',
  );

  await befriend(server, aliceToken, carolToken, carol.actor_id);
  const groupView = await q05Tool<RoomGetView>(server, aliceToken, 'network_room_create', {
    request_id: newRequestId('intro_group'),
    kind: 'group',
    members: [carol.actor_id],
    title: 'Intro Group',
  });
  await q05Tool(server, aliceToken, 'network_contact_block', {
    request_id: newRequestId('intro_live_block_group'),
    actor_id: carol.actor_id,
  });
  const carolIntro = await q05Tool<IntroProfileView>(server, carolToken, 'network_intro_get', {
    actor_id: alice.actor_id,
  });
  checkEqual('拉黑后同 active group 仍可读', carolIntro.actor_id, alice.actor_id);
  const carolRoom = await q05Tool<RoomGetView>(server, carolToken, 'network_room_get', {
    room_id: groupView.room.room_id,
  });
  checkEqual('拉黑后同群房间仍可读', carolRoom.room.kind, 'group');
  checkEqual(
    '非好友同群成员可读 human intro 摘要',
    carolRoom.members.find((member) => member.actor_id === alice.actor_id)?.intro.department,
    'Research',
  );
  await expectCode(
    '拉黑后同群成员仍不能写',
    () =>
      q05Tool(server, carolToken, 'network_intro_update', {
        request_id: newRequestId('intro_live_group_write'),
        actor_id: alice.actor_id,
        department: 'hijack',
      }),
    'PERMISSION_DENIED',
  );

  await befriend(server, aliceToken, daveToken, dave.actor_id);
  const daveDirect = directRoomId(server, alice.actor_id, dave.actor_id);
  check('删除好友前存在 direct 房间', Boolean(daveDirect));
  if (!daveDirect) throw new Error('缺少 Alice/Dave 的 direct 房间');
  await q05Tool(server, aliceToken, 'network_contact_remove', {
    request_id: newRequestId('intro_remove_live'),
    actor_id: dave.actor_id,
  });
  const daveRemoved = await q05Tool<IntroProfileView>(server, daveToken, 'network_intro_get', {
    actor_id: alice.actor_id,
  });
  checkEqual('删除好友后仍可读 intro', daveRemoved.actor_id, alice.actor_id);
  checkEqual('删除好友后只读', daveRemoved.can_edit, false);
  const daveRoomAfter = await q05Tool<RoomGetView>(server, daveToken, 'network_room_get', {
    room_id: daveDirect,
  });
  checkEqual(
    '删除好友后既有 direct 房间本身仍可被成员读取',
    daveRoomAfter.room.room_id,
    daveDirect,
  );

  // 管理权交接：显式建立 direct 房间后结束旧管理者的好友关系，只留下 stale direct。
  const agentRoom = await q05Tool<RoomGetView>(server, aliceToken, 'network_room_create', {
    request_id: newRequestId('intro_agent_direct'),
    kind: 'direct',
    members: [created.actor_id],
  });
  const agentDirect = agentRoom.room.room_id;
  checkEqual('管理关系可建立 direct 房间', agentRoom.room.kind, 'direct');
  const agentDirectView = await q05Tool<RoomGetView>(server, aliceToken, 'network_room_get', {
    room_id: agentDirect,
  });
  const createdMember = agentDirectView.members.find(
    (member) => member.actor_id === created.actor_id,
  );
  checkEqual('direct 成员行带 agent 功能摘要', createdMember?.intro.agent_function, 'replay value');
  checkEqual(
    'direct 成员行带 agent active owner',
    createdMember?.intro.owner?.actor_id,
    alice.actor_id,
  );
  checkEqual('direct 成员行 agent owned 数为 0', createdMember?.intro.owned_agent_count, 0);
  await q05Tool(server, aliceToken, 'network_contact_remove', {
    request_id: newRequestId('intro_remove_agent'),
    actor_id: created.actor_id,
  });
  const managementIntro = await q05Tool<IntroProfileView>(
    server,
    aliceToken,
    'network_intro_get',
    { actor_id: created.actor_id },
  );
  checkEqual('结束好友后旧 manager 仍可读', managementIntro.actor_id, created.actor_id);
  const proposed = await q05Tool<TransferView>(server, aliceToken, 'network_agent_transfer_propose', {
    request_id: newRequestId('intro_transfer'),
    actor_id: created.actor_id,
    to_manager_id: dave.actor_id,
  });
  await q05Tool(server, daveToken, 'network_agent_transfer_respond', {
    request_id: newRequestId('intro_transfer_accept'),
    transfer_id: proposed.transfer_id,
    decision: 'accept',
  });
  const oldManagerIntro = await q05Tool<IntroProfileView>(server, aliceToken, 'network_intro_get', {
    actor_id: created.actor_id,
  });
  checkEqual('交接后旧 manager 仍可读 intro', oldManagerIntro.actor_id, created.actor_id);
  checkEqual('交接后旧 manager 只读', oldManagerIntro.can_edit, false);
  const newManagerIntro = await q05Tool<IntroProfileView>(
    server,
    daveToken,
    'network_intro_get',
    { actor_id: created.actor_id },
  );
  checkEqual('交接后新 manager 仍可读', newManagerIntro.actor_id, created.actor_id);
  checkEqual('交接后新 manager 可编辑', newManagerIntro.can_edit, true);
  const staleAgentRoom = await q05Tool<RoomGetView>(server, aliceToken, 'network_room_get', {
    room_id: agentDirect,
  });
  checkEqual('交接后旧 manager 仍可读取既有 direct 房间', staleAgentRoom.room.room_id, agentDirect);
  checkEqual(
    'room_get 交接后 agent owner 为新 manager',
    staleAgentRoom.members.find((member) => member.actor_id === created.actor_id)?.intro.owner
      ?.actor_id,
    dave.actor_id,
  );
  checkEqual(
    'room_get 交接后旧 manager owned 数减少',
    staleAgentRoom.members.find((member) => member.actor_id === alice.actor_id)?.intro
      .owned_agent_count,
    1,
  );
}
