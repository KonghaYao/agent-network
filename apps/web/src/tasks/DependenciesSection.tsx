import { useState } from 'react';
import { InlineNotice } from '../components/Feedback.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { shortId } from '../lib/board-rules.ts';
import {
  addDependency,
  describeApiError,
  removeDependency,
  type TaskDetail,
  type TaskView,
} from '../lib/project-api.ts';

export function DependenciesSection({
  task,
  tasks,
  canWrite,
  onRefresh,
}: {
  readonly task: TaskDetail;
  readonly tasks: readonly TaskView[];
  readonly canWrite: boolean;
  readonly onRefresh: () => Promise<TaskDetail | null>;
}) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const existing = new Set(task.dependsOn.map((row) => row.dependsOnTaskId));
  const candidates = tasks
    .filter((row) => row.id !== task.id && !existing.has(row.id))
    .sort((a, b) => a.title.localeCompare(b.title));

  const onAdd = async () => {
    if (busy || selected === '') return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await addDependency(task.id, selected);
      setSelected('');
      await onRefresh();
      setNotice('依赖已添加。');
    } catch (caught) {
      setError(dependencyError(caught));
    } finally {
      setBusy(false);
    }
  };

  const onRemove = async (dependsOnTaskId: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await removeDependency(task.id, dependsOnTaskId);
      setConfirmRemove(null);
      await onRefresh();
      setNotice('依赖已移除。');
    } catch (caught) {
      setError(describeApiError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="task-panel" aria-labelledby="dependencies-title">
      <div className="section-heading">
        <h2 id="dependencies-title">依赖</h2>
        <span className="count">{task.dependsOn.length}</span>
      </div>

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

      {task.dependsOn.length === 0 ? (
        <p className="section-note">还没有依赖。依赖任务完成前，本任务不能标记为完成。</p>
      ) : (
        <ul className="dependency-list">
          {task.dependsOn.map((dep) => (
            <li key={dep.dependsOnTaskId} className="dependency-row">
              <a href={`/tasks/${dep.dependsOnTaskId}`} className="dependency-title">
                {dep.dependsOnTitle}
              </a>
              <StatusBadge status={dep.dependsOnStatus} />
              <span className="member-id">{shortId(dep.dependsOnTaskId)}</span>
              {canWrite ? (
                confirmRemove === dep.dependsOnTaskId ? (
                  <span className="inline-confirm">
                    <button
                      type="button"
                      className="danger-link"
                      disabled={busy}
                      onClick={() => void onRemove(dep.dependsOnTaskId)}
                    >
                      确认移除
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setConfirmRemove(null)}
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="link-button"
                    disabled={busy}
                    onClick={() => setConfirmRemove(dep.dependsOnTaskId)}
                  >
                    移除
                  </button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canWrite ? (
        <div className="dependency-add">
          <label className="inline-select">
            <span>添加依赖</span>
            <select
              value={selected}
              disabled={busy || candidates.length === 0}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">
                {candidates.length === 0 ? '没有可选任务' : '选择同项目任务'}
              </option>
              {candidates.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.title}（{shortId(row.id)}）
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary"
            disabled={busy || selected === ''}
            onClick={() => void onAdd()}
          >
            {busy ? '正在处理…' : '添加依赖'}
          </button>
        </div>
      ) : (
        <p className="section-note">只有任务创建者、负责人或项目管理员可以调整依赖。</p>
      )}
    </section>
  );
}

function dependencyError(error: unknown): string {
  const message = describeApiError(error);
  if (message.toLowerCase().includes('cycle')) {
    return '不能添加这个依赖：会形成循环依赖。请先移除链路上的其他依赖。';
  }
  if (message.includes('already exists')) return '这个依赖已经存在。';
  if (message.includes('itself')) return '任务不能依赖自己。';
  return message;
}
