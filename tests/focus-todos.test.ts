import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { focusCommitSchema } from '../src/contracts/focus';
import { focusTodoProgress, mergeFocusTodos } from '../src/domain/focus/progress';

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
