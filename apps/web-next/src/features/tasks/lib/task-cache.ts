import type { TaskDetailView, TaskProgress, TaskView, TodoView } from '@/lib/api/types';

function progressFor(todos: readonly TodoView[]): TaskProgress | null {
  if (todos.length === 0) return null;
  const done = todos.filter((todo) => todo.status === 'done').length;
  return {
    total: todos.length,
    done,
    percent: Math.round((done / todos.length) * 100),
  };
}

export function withTodos(task: TaskView, todos: readonly TodoView[]): TaskView;
export function withTodos(task: TaskDetailView, todos: readonly TodoView[]): TaskDetailView;
export function withTodos(task: TaskView, todos: readonly TodoView[]): TaskView {
  return {
    ...task,
    todos,
    progress: progressFor(todos),
    todoCount: todos.length,
    doneTodoCount: todos.filter((todo) => todo.status === 'done').length,
  };
}

export function withTodoStatus(
  task: TaskView,
  todoId: string,
  status: TodoView['status'],
): TaskView;
export function withTodoStatus(
  task: TaskDetailView,
  todoId: string,
  status: TodoView['status'],
): TaskDetailView;
export function withTodoStatus(
  task: TaskView,
  todoId: string,
  status: TodoView['status'],
): TaskView {
  return withTodos(
    task,
    task.todos.map((todo) => (todo.id === todoId ? { ...todo, status } : todo)),
  );
}
