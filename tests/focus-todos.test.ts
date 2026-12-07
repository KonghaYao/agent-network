import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { focusCommitSchema } from '../src/contracts/focus';
import { focusTodoProgress, focusEffectiveColumn, mergeFocusTodos } from '../src/domain/focus/progress';
import { focusTodoSchema } from '../src/mcp/outputs/focus';
import {
  FOCUS_TODO_STATE_META,
  focusCardTodos,
} from '../src/web/features/focus/focus-types';

const decision = { type: 'create', title: '任务', column_key: 'tracking', evidence: [{ candidate_id: 'candidate' }] };
const input = (changes: Record<string, unknown>) => ({
  attempt_ref: 'attempt', decision_id: 'decision', complete: false,
  decisions: [{ ...decision, ...changes }],
});

test('todo 创建、稳定 id、增量保留与状态覆盖', () => {
  const initial = mergeFocusTodos([], { todos: [{ text: '  准备材料  ' }, { text: '完成验收', state: 'done' }] });
  expect(initial[0]!.text).toBe('准备材料');
  expect(focusTodoProgress(initial)).toBe(50);
  const merged = mergeFocusTodos(initial, {
    todos: [{ id: initial[0]!.id, text: '检查材料', state: 'done' }, { text: '发布' }],
    todo_states: [{ id: initial[0]!.id, state: 'todo' }],
  });
  expect(merged.map((todo) => todo.id).slice(0, 2)).toEqual(initial.map((todo) => todo.id));
  expect(merged.map((todo) => todo.state)).toEqual(['todo', 'done', 'todo']);
  expect(focusTodoProgress(merged)).toBe(33);
  expect(initial[0]!.text).toBe('准备材料');
  expect(focusTodoProgress([])).toBe(0);
});

test('12 项允许，文字按 Unicode 字符 trim 校验，未知 id/非法状态/旧 progress 拒绝', () => {
  expect(focusCommitSchema.safeParse(input({ todos: Array.from({ length: 12 }, () => ({ text: '任务' })) })).success).toBe(true);
  expect(focusCommitSchema.safeParse(input({ todos: [{ text: '😀'.repeat(40) }] })).success).toBe(true);
  for (const changes of [
    { progress: 50 }, { todos: [{ text: '中'.repeat(41) }] }, { todos: [{ text: '   ' }] },
    { todos: [{ text: '任务', state: 'invalid' }] }, { todo_states: [{ id: 'x', state: 'invalid' }] },
  ]) expect(focusCommitSchema.safeParse(input(changes)).success).toBe(false);
  expect(focusCommitSchema.safeParse({ ...input({}), decisions: [{ type: 'update', item_id: 'item', expected_version: 1, changes: { progress: 0 } }] }).success).toBe(false);
  expect(() => mergeFocusTodos([], { todo_states: [{ id: 'unknown', state: 'done' }] })).toThrow('未知');
  expect(() => mergeFocusTodos([], { todos: [{ id: 'unknown', text: '任务' }] })).toThrow('未知');
});

test('doing 合法且不计入完成，旧 todo/done 保持兼容', () => {
  const initial = mergeFocusTodos([], {
    todos: [
      { text: '已完成', state: 'done' },
      { text: '进行中', state: 'doing' },
      { text: '待办', state: 'todo' },
      { text: '默认待办' },
    ],
  });
  expect(initial.map((todo) => todo.state)).toEqual(['done', 'doing', 'todo', 'todo']);
  expect(focusTodoProgress(initial)).toBe(25);
  expect(focusCommitSchema.safeParse(input({ todos: [{ text: '进行中', state: 'doing' }] })).success).toBe(true);
  expect(focusCommitSchema.safeParse(input({ todo_states: [{ id: 'x', state: 'doing' }] })).success).toBe(true);
  for (const state of ['todo', 'doing', 'done']) {
    expect(focusTodoSchema.safeParse({ id: 'todo', text: '任务', state }).success).toBe(true);
  }
  expect(focusTodoSchema.safeParse({ id: 'todo', text: '任务', state: 'invalid' }).success).toBe(false);
  const moved = mergeFocusTodos(initial, {
    todo_states: [{ id: initial[0]!.id, state: 'doing' }],
  });
  expect(moved[0]?.state).toBe('doing');
  expect(focusTodoProgress(moved)).toBe(0);
  expect(() =>
    mergeFocusTodos([], {
      todos: [{ text: '非法', state: 'blocked' as (typeof initial)[number]['state'] }],
    }),
  ).toThrow('todo state');
});

test('卡片外部清单按 doing → todo → done 取前 3，doing 在第 4 位也可见', () => {
  const todos = [
    { id: 'a', text: '完成一', state: 'done' as const },
    { id: 'b', text: '完成二', state: 'done' as const },
    { id: 'c', text: '待办一', state: 'todo' as const },
    { id: 'd', text: '进行中', state: 'doing' as const },
    { id: 'e', text: '待办二', state: 'todo' as const },
  ];
  const { visible, hidden } = focusCardTodos(todos);
  expect(visible.map((todo) => todo.text)).toEqual(['进行中', '待办一', '待办二']);
  expect(visible[0]?.state).toBe('doing');
  expect(hidden).toBe(2);
  expect(focusCardTodos(todos.slice(0, 2)).hidden).toBe(0);
  expect(FOCUS_TODO_STATE_META).toEqual({
    done: { emoji: '✅', label: '已完成' },
    doing: { emoji: '🔄', label: '进行中' },
    todo: { emoji: '⬜', label: '待办' },
  });
});

test('全部 todo 完成才提升到 done，部分完成保持原列且已 done 不自动重开', () => {
  const todo = (state: 'todo' | 'doing' | 'done', id: string = state) => ({ id, text: state, state });
  expect(focusEffectiveColumn('needs_me', [])).toBe('needs_me');
  expect(focusEffectiveColumn('tracking', [])).toBe('tracking');
  expect(focusEffectiveColumn('needs_me', [todo('done', 'a'), todo('todo', 'b')])).toBe('needs_me');
  expect(focusEffectiveColumn('tracking', [todo('done', 'a'), todo('doing', 'b')])).toBe('tracking');
  expect(focusEffectiveColumn('needs_me', [todo('done', 'a'), todo('done', 'b')])).toBe('done');
  expect(focusEffectiveColumn('tracking', [todo('done')])).toBe('done');
  // 只提升、不自动降级/重开：新增未完成 todo 由秘书显式移回。
  expect(focusEffectiveColumn('done', [todo('done', 'a'), todo('todo', 'b')])).toBe('done');
});

test('0057 升级清除摘要表、触发器和旧百分比，新增合法 JSON 清单', () => {
  const db = new Database(':memory:');
  try {
    const directory = join(import.meta.dir, '../migrations');
    for (const name of readdirSync(directory).filter((name) => name.endsWith('.sql') && name < '0057').sort()) {
      db.exec(readFileSync(join(directory, name), 'utf8'));
    }
    db.exec(`INSERT INTO actors (actor_id, kind, name, created_at, updated_at) VALUES ('owner', 'human', '用户', 1, 1);
      INSERT INTO actors (actor_id, kind, agent_session_id, name, created_at, updated_at) VALUES ('secretary', 'agent', 'session', '秘书', 1, 1);
      INSERT INTO focus_items (item_id, owner_actor_id, secretary_actor_id, title, column_key, next_step, summary, progress, created_at, updated_at)
      VALUES ('item', 'owner', 'secretary', '旧卡', 'tracking', '', '', 73, 1, 1);`);
    db.exec(readFileSync(join(directory, '0057_focus_todos.sql'), 'utf8'));
    expect(db.query('SELECT progress, todos_json FROM focus_items').get()).toEqual({ progress: 0, todos_json: '[]' });
    expect(db.query("SELECT name FROM sqlite_master WHERE name LIKE 'focus_digest%' OR name = 'focus_job_digest_lock' OR (type = 'trigger' AND sql LIKE '%focus_digest%')").all()).toEqual([]);
    expect(() => db.exec("UPDATE focus_items SET todos_json = 'invalid'")).toThrow();
  } finally { db.close(); }
});
