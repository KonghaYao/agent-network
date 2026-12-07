/** Todo 增量合并与进度计算；不接受模型百分比。 */

import { BusinessError } from '../../contracts/errors';
import type { FocusColumn, FocusCreateDecision, FocusTodo } from '../../contracts/focus';
import { LIMITS } from '../../contracts/limits';
import { newId } from '../../storage/db';

type TodoChanges = Pick<FocusCreateDecision, 'todos' | 'todo_states'>;

export function focusTodoProgress(todos: FocusTodo[]): number {
  // doing 只是当前进行项，不改变完成口径。
  return todos.length ? Math.round(todos.filter((todo) => todo.state === 'done').length / todos.length * 100) : 0;
}

/**
 * 秘书提交后的实际列：非空清单全部 done 时确定性提升到 done。
 *
 * 只提升、不降级/重开：已 done 的卡新增未完成 todo 时保持 done，由秘书在
 * 提示词要求下显式提交 needs_me / tracking。
 */
export function focusEffectiveColumn(
  column: FocusColumn,
  todos: FocusTodo[],
): FocusColumn {
  return todos.length > 0 && todos.every((todo) => todo.state === 'done')
    ? 'done'
    : column;
}

export function mergeFocusTodos(current: FocusTodo[], changes: TodoChanges): FocusTodo[] {
  const todos = current.map((todo) => ({ ...todo }));
  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  const requireTodo = (id: string): FocusTodo => {
    const todo = byId.get(id);
    if (!todo) throw new BusinessError('INVALID_ARGUMENT', '未知的 todo id');
    return todo;
  };
  const checkState = (state: string): FocusTodo['state'] => {
    if (state !== 'todo' && state !== 'doing' && state !== 'done') {
      throw new BusinessError('INVALID_ARGUMENT', 'todo state 必须为 todo、doing 或 done');
    }
    return state;
  };
  for (const input of changes.todos ?? []) {
    const text = input.text.trim();
    if (!text || Array.from(text).length > LIMITS.focusTodoTextChars) {
      throw new BusinessError('INVALID_ARGUMENT', `todo 文字必须为 1–${LIMITS.focusTodoTextChars} 字`);
    }
    const todo = input.id === undefined
      ? { id: newId('ftodo'), text, state: 'todo' as const }
      : requireTodo(input.id);
    todo.text = text;
    if (input.state !== undefined) todo.state = checkState(input.state);
    if (input.id === undefined) {
      todos.push(todo);
      byId.set(todo.id, todo);
    }
  }
  // 同批 state patch 后应用，明确覆盖 todos 中提交的 state。
  for (const patch of changes.todo_states ?? []) requireTodo(patch.id).state = checkState(patch.state);
  return todos;
}
