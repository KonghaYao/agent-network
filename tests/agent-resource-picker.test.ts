import { expect, test } from 'bun:test';

import { LIMITS } from '../src/contracts/limits';
import type { InvitableAgent, RoomMember, RoomView } from '../src/web/lib/chat';
import { buildSendPlan, needsLatestMentionProbe } from '../src/web/lib/chat';
import { insertMention, invitableCandidates, pruneSelections } from '../src/web/lib/mentions';

function member(id: string, name = id, kind: 'human' | 'agent' = 'human'): RoomMember {
  return {
    actor_id: id,
    kind,
    name,
    agent_session_id: kind === 'agent' ? `session_${id}` : null,
    role: 'member',
    online: null,
    avatar_url: null,
    actions: null,
  };
}

function invitable(
  id: string,
  name = id,
  relation: InvitableAgent['relation'] = 'manager',
): InvitableAgent {
  return {
    actor_id: id,
    kind: 'agent',
    name,
    avatar_url: null,
    relation,
    manager_name: relation === 'friend' ? null : 'owner',
  };
}

function room(kind: 'group' | 'direct' = 'group'): RoomView {
  return {
    room_id: 'room',
    kind,
    owner_id: 'me',
    title: '验收群',
    head_seq: '1',
    member_seq: '0',
    member_count: 2,
    my_role: 'owner',
    my_last_read_seq: '1',
    announcement: '',
    status: 'active',
    read_only: false,
    created_at: '0',
    updated_at: '0',
  } as RoomView;
}

function asMap(items: RoomMember[]): Map<string, RoomMember> {
  return new Map(items.map((item) => [item.actor_id, item]));
}

function invitableMap(items: InvitableAgent[]): Map<string, InvitableAgent> {
  return new Map(items.map((item) => [item.actor_id, item]));
}

test('可拉入候选按名称过滤、去重并保持服务端顺序', () => {
  const items = [
    invitable('agt_1', '小助手'),
    invitable('agt_2', '翻译官'),
    invitable('agt_3', '小秘书'),
    invitable('agt_4', '小助手', 'friend'),
  ];
  expect(invitableCandidates(items, '小').map((item) => item.actor_id)).toEqual([
    'agt_1',
    'agt_3',
    'agt_4',
  ]);
  expect(
    invitableCandidates(items, '', 2, new Set(['agt_1'])).map((item) => item.actor_id),
  ).toEqual(['agt_2', 'agt_3']);
  expect(invitableCandidates(items, '不存在')).toEqual([]);
});

test('插入与清理选择器目标：非成员 Agent 在正文保留时不会被丢弃', () => {
  const agent = invitable('agt_1', '小助手');
  const insertion = insertMention('请 @小', { start: 2, end: 4, query: '小' }, agent);
  expect(insertion.text).toBe('请 @小助手 ');
  expect(insertion.selection).toEqual({
    actor_id: 'agt_1',
    name: '小助手',
    kind: 'agent',
  });

  const selections = [insertion.selection];
  const map = invitableMap([agent]);
  expect(pruneSelections(selections, insertion.text, new Map(), map)).toEqual(selections);
  expect(pruneSelections(selections, '请 @别的 ', new Map(), map)).toEqual([]);
  // 旧调用方不传可拉入列表时仍只保留当前成员，避免把过期目标带进 invoke。
  expect(pruneSelections(selections, insertion.text, new Map())).toEqual([]);
});

test('发送计划把可拉入 Agent 放进 invoke，并拒绝未知目标', () => {
  const members = asMap([member('me', '我'), member('agt_member', '群内助手', 'agent')]);
  const invitableAgents = invitableMap([
    invitable('agt_new', '新助手'),
    invitable('agt_friend', '好友助手', 'friend'),
  ]);
  const plan = buildSendPlan({
    room: room(),
    members,
    invitableAgents,
    identityId: 'me',
    identityKind: 'human',
    body: '@新助手 看一下',
    selections: [{ actor_id: 'agt_new', name: '新助手', kind: 'agent' }],
  });
  expect(plan.error).toBeNull();
  expect(plan.invoke).toEqual(['agt_new']);
  expect(plan.invokeExplicit).toBe(true);
  expect(plan.mentions).toEqual([]);

  const mixed = buildSendPlan({
    room: room(),
    members,
    invitableAgents,
    identityId: 'me',
    identityKind: 'human',
    body: '@群内助手 @好友助手 一起看',
    selections: [
      { actor_id: 'agt_member', name: '群内助手', kind: 'agent' },
      { actor_id: 'agt_friend', name: '好友助手', kind: 'agent' },
    ],
  });
  expect(mixed.error).toBeNull();
  expect(mixed.invoke).toEqual(['agt_member', 'agt_friend']);

  const unknown = buildSendPlan({
    room: room(),
    members,
    invitableAgents,
    identityId: 'me',
    identityKind: 'human',
    body: '@外人 看一下',
    selections: [{ actor_id: 'agt_unknown', name: '外人', kind: 'agent' }],
  });
  expect(unknown.error).toBe('所选成员或 Agent 已不可用，请重新选择');
  expect(unknown.invoke).toEqual([]);
});

test('可拉入 Agent 数量沿用单条消息 invoke 上限', () => {
  const agents = Array.from({ length: LIMITS.invokeMax + 1 }, (_, index) =>
    invitable(`agt_${index}`, `助手${index}`),
  );
  const selections = agents.map((agent) => ({
    actor_id: agent.actor_id,
    name: agent.name,
    kind: 'agent' as const,
  }));
  const plan = buildSendPlan({
    room: room(),
    members: asMap([member('me', '我')]),
    invitableAgents: invitableMap(agents),
    identityId: 'me',
    identityKind: 'human',
    body: agents.map((agent) => `@${agent.name}`).join(' '),
    selections,
  });
  expect(plan.error).toBe(`一次最多 @ ${LIMITS.invokeMax} 个 Agent，请减少目标后重试`);
  expect(plan.invoke).toEqual([]);
});

test('已解析的可拉入 Agent 不再触发发送前的最新消息回读', () => {
  const members = asMap([member('me', '我')]);
  const invitableAgents = invitableMap([invitable('agt_new', '新助手')]);
  const input = {
    room: room(),
    members,
    invitableAgents,
    identityId: 'me',
    identityKind: 'human' as const,
    body: '@新助手 开始',
    selections: [{ actor_id: 'agt_new', name: '新助手', kind: 'agent' as const }],
    items: [],
    historyStale: true,
  };
  expect(needsLatestMentionProbe(input)).toBe(false);
  // 未选择时仍按原有兜底判定回读，证明开关只影响已解析目标。
  expect(needsLatestMentionProbe({ ...input, selections: [] })).toBe(true);
});
