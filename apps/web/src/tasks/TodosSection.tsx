import { useState, type FormEvent } from 'react';
import { InlineNotice } from '../components/Feedback.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import type { MeResponse } from '../lib/api.ts';
import {
  allowedStatuses,
  canWriteTask,
  canWriteTodo,
  isTerminalStatus,
  progressLabel,
  STATUS_META,
} from '../lib/board-rules.ts';
import {
  createTodo,
  deleteTodo,
  describeApiError,
  isStaleRevision,
  updateTodo,
  type ProjectDetail,
  type TaskDetail,
  type TaskStatus,
  type TodoView,
} from '../lib/project-api.ts';

interface TodoDraft {
  readonly title: string;
  readonly status: TaskStatus;
  readonly assigneeUserId: string;
  readonly blockedReason: string;
  readonly closedReason: string;
}

interface TodoConflict {
  readonly todoId: string;
  readonly latest: TodoView | null;
}

function draftFrom(todo: TodoView): TodoDraft {
  return {
    title: todo.title,
    status: todo.status,
    assigneeUserId: todo.assigneeUserId ?? '',
    blockedReason: todo.blockedReason ?? '',
    closedReason: todo.closedReason ?? '',
  };
}

export function TodosSection({
  task,
  project,
  me,
  onRefresh,
}: {
  readonly task: TaskDetail;
  readonly project: ProjectDetail | null;
  readonly me: MeResponse;
  readonly onRefresh: () => Promise<TaskDetail | null>;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingRevision, setEditingRevision] = useState<string | null>(null);
  const [draft, setDraft] = useState<TodoDraft | null>(null);
  const [conflict, setConflict] = useState<TodoConflict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addTitle, setAddTitle] = useState('');
  const [addAssignee, setAddAssignee] = useState('');
  const [adding, setAdding] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const taskOpen = !isTerminalStatus(task.status);
  const writer = canWriteTask(task, me.user.id);
  const todos = task.todos;

  const startEdit = (todo: TodoView) => {
    setEditingId(todo.id);
    setEditingRevision(todo.revision);
    setDraft(draftFrom(todo));
    setConflict(null);
    setError(null);
    setNotice(null);
  };

  const stopEdit = () => {
    setEditingId(null);
    setEditingRevision(null);
    setDraft(null);
    setConflict(null);
    setError(null);
  };

  const persist = async (todoId: string, input: TodoDraft, revision: string) => {
    if (busy) return;
    if (input.title.trim() === '') {
      setError('Todo 标题不能为空。');
      return;
    }
    if (input.status === 'blocked' && input.blockedReason.trim() === '') {
      setError('受阻的 Todo 必须填写原因。');
      return;
    }
    if (input.status === 'closed' && input.closedReason.trim() === '') {
      setError('关闭的 Todo 必须填写原因。');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await updateTodo(task.id, todoId, {
        revision,
        title: input.title.trim(),
        status: input.status,
        assigneeUserId: input.assigneeUserId === '' ? null : input.assigneeUserId,
        blockedReason: input.status === 'blocked' ? input.blockedReason : null,
        closedReason: input.status === 'closed' ? input.closedReason : null,
      });
      stopEdit();
      await onRefresh();
      setNotice('Todo 已保存。');
    } catch (caught) {
      if (isStaleRevision(caught)) {
        const latest = await onRefresh();
        const latestTodo = latest?.todos.find((row) => row.id === todoId) ?? null;
        setConflict({ todoId, latest: latestTodo });
        setError(
          latestTodo === null
            ? '这个 Todo 已被删除或你已无权访问。'
            : '这个 Todo 已被其他人修改。你的输入仍保留，下面是服务器最新值。',
        );
      } else {
        setError(describeApiError(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  const onAdd = async (event: FormEvent) => {
    event.preventDefault();
    if (adding || busy) return;
    if (addTitle.trim() === '') {
      setError('Todo 标题不能为空。');
      return;
    }
    setAdding(true);
    setError(null);
    setNotice(null);
    try {
      await createTodo(task.id, {
        title: addTitle.trim(),
        assigneeUserId: addAssignee === '' ? null : addAssignee,
      });
      setAddTitle('');
      setAddAssignee('');
      await onRefresh();
      setNotice('Todo 已添加。');
    } catch (caught) {
      setError(describeApiError(caught));
    } finally {
      setAdding(false);
    }
  };

  const onDelete = async (todo: TodoView) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await deleteTodo(task.id, todo.id);
      setConfirmDeleteId(null);
      if (editingId === todo.id) stopEdit();
      await onRefresh();
      setNotice('Todo 已删除。');
    } catch (caught) {
      setError(describeApiError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="task-panel" aria-labelledby="todos-title">
      <div className="section-heading">
        <h2 id="todos-title">Todo</h2>
        <span className="count">{todos.length}</span>
        <span className="todo-progress-text">{progressLabel(task.progress)}</span>
      </div>

      {task.progress === null ? null : (
        <div
          className="progress-track large"
          role="progressbar"
          aria-label="Todo 完成进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={task.progress.percent}
        >
          <span style={{ width: `${String(task.progress.percent)}%` }} />
        </div>
      )}

      {notice === null ? null : (
        <InlineNotice tone="info" role="status">
          {notice}
        </InlineNotice>
      )}
      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}

      {conflict === null ? null : (
        <div className="todo-conflict" role="alert">
          <h3>Todo revision 冲突</h3>
          <dl className="conflict-latest">
            <div>
              <dt>服务器最新标题</dt>
              <dd>{conflict.latest?.title ?? '（已删除）'}</dd>
            </div>
            <div>
              <dt>最新状态</dt>
              <dd>
                {conflict.latest === null ? '—' : <StatusBadge status={conflict.latest.status} />}
              </dd>
            </div>
            <div>
              <dt>最新负责人</dt>
              <dd>{conflict.latest?.assigneeDisplayName ?? '未指派'}</dd>
            </div>
            <div>
              <dt>最新 revision</dt>
              <dd>{conflict.latest?.revision ?? '—'}</dd>
            </div>
          </dl>
          <div className="state-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                if (conflict.latest === null) {
                  stopEdit();
                  return;
                }
                setEditingRevision(conflict.latest.revision);
                setDraft(draftFrom(conflict.latest));
                setConflict(null);
                setError(null);
              }}
            >
              {conflict.latest === null ? '关闭编辑' : '采用最新值'}
            </button>
            {conflict.latest === null || draft === null ? null : (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() =>
                  void persist(conflict.todoId, draft, conflict.latest?.revision ?? '')
                }
              >
                用最新 revision 重新提交
              </button>
            )}
          </div>
        </div>
      )}

      {todos.length === 0 ? (
        <p className="section-note">还没有 Todo。进度由 Todo 计算，无 Todo 时任务进度为空。</p>
      ) : (
        <ul className="todo-list">
          {todos.map((todo) => {
            const editable = writer && taskOpen && canWriteTodo(task, todo, me.user.id);
            const editing = editingId === todo.id && draft !== null;
            return (
              <li key={todo.id} className="todo-item">
                {editing ? (
                  <form
                    className="todo-edit-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (draft !== null) {
                        void persist(todo.id, draft, editingRevision ?? todo.revision);
                      }
                    }}
                  >
                    <label className="field">
                      <span>Todo 标题</span>
                      <input
                        type="text"
                        value={draft.title}
                        maxLength={200}
                        onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                      />
                    </label>
                    <div className="field-row">
                      <label className="field">
                        <span>状态</span>
                        <select
                          value={draft.status}
                          onChange={(event) =>
                            setDraft({ ...draft, status: event.target.value as TaskStatus })
                          }
                        >
                          {allowedStatuses(todo.status).map((status) => (
                            <option key={status} value={status}>
                              {STATUS_META[status].icon} {STATUS_META[status].label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>负责人</span>
                        <select
                          value={draft.assigneeUserId}
                          onChange={(event) =>
                            setDraft({ ...draft, assigneeUserId: event.target.value })
                          }
                        >
                          <option value="">继承任务负责人</option>
                          {(project?.members ?? []).map((member) => (
                            <option key={member.userId} value={member.userId}>
                              {member.displayName}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {draft.status === 'blocked' ? (
                      <label className="field">
                        <span>受阻原因（必填）</span>
                        <textarea
                          rows={2}
                          value={draft.blockedReason}
                          maxLength={1000}
                          onChange={(event) =>
                            setDraft({ ...draft, blockedReason: event.target.value })
                          }
                        />
                      </label>
                    ) : null}
                    {draft.status === 'closed' ? (
                      <label className="field">
                        <span>关闭原因（必填）</span>
                        <textarea
                          rows={2}
                          value={draft.closedReason}
                          maxLength={1000}
                          onChange={(event) =>
                            setDraft({ ...draft, closedReason: event.target.value })
                          }
                        />
                      </label>
                    ) : null}
                    <div className="form-actions">
                      <button type="submit" className="primary" disabled={busy}>
                        {busy ? '正在保存…' : '保存 Todo'}
                      </button>
                      <button type="button" className="ghost" disabled={busy} onClick={stopEdit}>
                        取消
                      </button>
                      <span className="field-hint">revision {todo.revision}</span>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="todo-view">
                      <span className="todo-title">{todo.title}</span>
                      <StatusBadge status={todo.status} />
                      <span className="todo-assignee">
                        {todo.assigneeDisplayName ??
                          task.assigneeDisplayName ??
                          '未指派'}
                      </span>
                    </div>
                    {todo.blockedReason === null ? null : (
                      <p className="todo-reason">受阻：{todo.blockedReason}</p>
                    )}
                    {todo.closedReason === null ? null : (
                      <p className="todo-reason">关闭：{todo.closedReason}</p>
                    )}
                    <div className="todo-actions">
                      <span className="todo-revision">revision {todo.revision}</span>
                      {editable ? (
                        <>
                          {confirmDeleteId === todo.id ? (
                            <span className="inline-confirm">
                              <button
                                type="button"
                                className="danger-link"
                                disabled={busy}
                                onClick={() => void onDelete(todo)}
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                取消
                              </button>
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="link-button"
                                disabled={busy}
                                onClick={() => startEdit(todo)}
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className="danger-link"
                                disabled={busy}
                                onClick={() => setConfirmDeleteId(todo.id)}
                              >
                                删除
                              </button>
                            </>
                          )}
                        </>
                      ) : (
                        <span className="field-hint">
                          {taskOpen
                            ? '只有任务创建者、负责人、Todo 负责人或项目管理员可以编辑'
                            : '任务已结束，重开后才能修改 Todo'}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {task.progress !== null &&
      task.progress.total > 0 &&
      task.progress.done === task.progress.total &&
      !isTerminalStatus(task.status) ? (
        <p className="todo-hint">全部 Todo 已完成，可由负责人确认后把任务标记为完成。</p>
      ) : null}

      {writer && taskOpen ? (
        <form className="todo-add-form" onSubmit={(event) => void onAdd(event)}>
          <h3>添加 Todo</h3>
          <div className="field-row">
            <label className="field">
              <span>标题</span>
              <input
                type="text"
                value={addTitle}
                maxLength={200}
                placeholder="可执行的一步"
                onChange={(event) => setAddTitle(event.target.value)}
              />
            </label>
            <label className="field">
              <span>负责人（可选）</span>
              <select
                value={addAssignee}
                onChange={(event) => setAddAssignee(event.target.value)}
              >
                <option value="">继承任务负责人</option>
                {(project?.members ?? []).map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.displayName}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button type="submit" className="secondary" disabled={adding || busy}>
            {adding ? '正在添加…' : '添加 Todo'}
          </button>
        </form>
      ) : null}
    </section>
  );
}
