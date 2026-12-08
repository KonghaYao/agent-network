import { expect, test } from 'bun:test';

import { LIMITS } from '../src/contracts/limits';
import type { MentionSuggestion, RoomMember } from '../src/web/lib/chat';
import { mentionCandidates, mentionSuggestionMembers } from '../src/web/lib/mentions';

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

function suggestion(
  actorId: string,
  mentionCount: number,
  lastMentionedAt: number,
): MentionSuggestion {
  return {
    actor_id: actorId,
    kind: actorId.startsWith('agent') ? 'agent' : 'human',
    name: actorId,
    avatar_url: null,
    mention_count: mentionCount,
    last_mentioned_at: String(lastMentionedAt),
  };
}

function members(...items: RoomMember[]): Map<string, RoomMember> {
  return new Map(items.map((item) => [item.actor_id, item]));
}

test('常 @ 分区按次数与最近时间排序，排除自己、成员缺失与重复项', () => {
  const map = members(
    member('me', '我自己'),
    member('human1', '小明'),
    member('agent1', '小助手', 'agent'),
    member('human2', '小红'),
    member('human3', '小刚'),
  );
  const suggestions = [
    suggestion('human1', 1, 100),
    suggestion('agent1', 3, 200),
    suggestion('me', 99, 900),
    suggestion('removed', 50, 999),
    suggestion('human2', 2, 300),
    suggestion('human1', 1, 100),
    suggestion('human3', 2, 400),
  ];

  const result = mentionSuggestionMembers(map, suggestions, 'me', '');
  expect(result.map((item) => item.member.actor_id)).toEqual([
    'agent1',
    'human3',
    'human2',
    'human1',
  ]);
  expect(result.map((item) => item.mentionCount)).toEqual([3, 2, 2, 1]);
});

test('常 @ 分区最多 5 条，并按查询过滤；无建议时为空', () => {
  const map = members(
    member('me'),
    ...Array.from({ length: 8 }, (_, index) => member(`human${index}`, `成员${index}`)),
  );
  const suggestions = Array.from({ length: 8 }, (_, index) =>
    suggestion(`human${index}`, 8 - index, 1000 - index),
  );
  expect(mentionSuggestionMembers(map, suggestions, 'me', '')).toHaveLength(
    LIMITS.mentionSuggestionsMax,
  );
  expect(
    mentionSuggestionMembers(map, suggestions, 'me', '成员3').map((item) => item.member.actor_id),
  ).toEqual(['human3']);
  expect(mentionSuggestionMembers(map, [], 'me', '')).toEqual([]);
  expect(mentionSuggestionMembers(map, undefined, 'me', '')).toEqual([]);
});

test('全部成员排除常用项后仍按名称过滤，且不含自己', () => {
  const map = members(
    member('me'),
    member('human1', '小明'),
    member('agent1', '小助手', 'agent'),
    member('human2', '小红'),
  );
  const excluded = new Set(['agent1']);
  expect(mentionCandidates(map, 'me', '', undefined, excluded).map((item) => item.actor_id)).toEqual([
    'human1',
    'human2',
  ]);
  expect(
    mentionCandidates(map, 'me', '小', undefined, excluded).map((item) => item.name),
  ).toEqual(['小明', '小红']);
  expect(mentionCandidates(map, 'me', '', undefined, new Set()).map((item) => item.actor_id)).toEqual(
    ['human1', 'agent1', 'human2'],
  );
});
