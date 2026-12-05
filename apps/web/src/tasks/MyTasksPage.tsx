import { useCallback, useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader.tsx';
import { EmptyBlock, ErrorBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import type { MeResponse } from '../lib/api.ts';
import { formatRelative, progressLabel, shortId } from '../lib/board-rules.ts';
import {
  describeApiError,
  hideTask,
  listMyTasks,
  unhideTask,
  type TaskView,
} from '../lib/project-api.ts';
import './tasks.css';

type TaskTab = 'assigned' | 'created' | 'blocked' | 'finished';

const TABS: readonly { readonly key: TaskTab; readonly label: string; readonly hint: string }[] = [
  { key: 'assigned', label: '分配给我', hint: '跨项目、所有状态' },
  { key: 'created', label: '我创建', hint: '跨项目、所有状态' },
  { key: 'blocked', label: '受阻', hint: '分配给我且状态为受阻' },
  { key: 'finished', label: '结束', hint: '分配给我的已完成与已关闭' },
];

type ListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly tasks: readonly TaskView[] };

export function MyTasksPage({ me }: { readonly me: MeResponse }) {
  const [tab, setTab] = useState<TaskTab>('assigned');
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [hideBusyId, setHideBusyId] = useState<string | null>(null);
  const [lastHidden, setLastHidden] = useState<{ readonly id: string; readonly title: string } | null>(
    null,
  );
  const [hideError, setHideError] = useState<string | null>(null);

  const load = useCallback(async (target: TaskTab) => {
    setState({ kind: 'loading' });
    try {
      let tasks: readonly TaskView[];
      if (target === 'assigned') {
        tasks = await listMyTasks({ filter: 'assigned', limit: 200 });
      } else if (target === 'created') {
        tasks = await listMyTasks({ filter: 'created', limit: 200 });
      } else if (target === 'blocked') {
        tasks = await listMyTasks({ filter: 'assigned', status: 'blocked', limit: 200 });
      } else {
        const [done, closed] = await Promise.all([
          listMyTasks({ filter: 'assigned', status: 'done', limit: 200 }),
          listMyTasks({ filter: 'assigned', status: 'closed', limit: 200 }),
        ]);
        tasks = [...done, ...closed].sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        );
      }
      setState({ kind: 'ready', tasks });
    } catch (error) {
      setState({ kind: 'error', message: describeApiError(error) });
    }
  }, []);

  useEffect(() => {
    void load(tab);
  }, [load, tab]);

  const activeHint = TABS.find((item) => item.key === tab)?.hint ?? '';

  const hideForMe = async (task: TaskView) => {
    setHideBusyId(task.id);
    setHideError(null);
    try {
      await hideTask(task.id);
      setLastHidden({ id: task.id, title: task.title });
      await load(tab);
    } catch (error) {
      setHideError(describeApiError(error));
    } finally {
      setHideBusyId(null);
    }
  };

  const undoHide = async () => {
    if (lastHidden === null) return;
    setHideBusyId(lastHidden.id);
    setHideError(null);
    try {
      await unhideTask(lastHidden.id);
      setLastHidden(null);
      await load(tab);
    } catch (error) {
      setHideError(describeApiError(error));
    } finally {
      setHideBusyId(null);
    }
  };

  return (
    <div className="workspace-shell">
      <AppHeader me={me} current="tasks" />
      <main className="workspace-main tasks-main">
        <section className="page-heading">
          <div>
            <p className="eyebrow">My Tasks</p>
            <h1>我的任务</h1>
            <p className="muted">
              跨授权项目汇总。列表、详情与 Board 共用同一个 task_id，点击即可打开同一条任务。
            </p>
          </div>
        </section>

        <div className="task-tabs" role="tablist" aria-label="我的任务筛选">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              id={`tasks-tab-${item.key}`}
              aria-selected={tab === item.key}
              aria-controls="tasks-panel"
              className="task-tab"
              onClick={() => setTab(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="section-note" id="tasks-panel-hint">
          {activeHint}
        </p>

        {lastHidden === null ? null : (
          <InlineNotice tone="info" role="status">
            已仅对你隐藏“{lastHidden.title}”，其他成员仍可见。
            <button
              type="button"
              className="ghost"
              disabled={hideBusyId !== null}
              onClick={() => void undoHide()}
            >
              取消隐藏
            </button>
          </InlineNotice>
        )}

        {hideError === null ? null : (
          <InlineNotice tone="error" role="alert">
            {hideError}
          </InlineNotice>
        )}

        <section
          id="tasks-panel"
          role="tabpanel"
          aria-labelledby={`tasks-tab-${tab}`}
          aria-describedby="tasks-panel-hint"
          className="task-list-panel"
        >
          {state.kind === 'loading' ? <LoadingBlock label="正在读取任务…" /> : null}
          {state.kind === 'error' ? (
            <ErrorBlock
              title="任务列表加载失败"
              message={state.message}
              onRetry={() => void load(tab)}
            />
          ) : null}
          {state.kind === 'ready' && state.tasks.length === 0 ? (
            <EmptyBlock
              icon="◫"
              title={emptyTitle(tab)}
              description={emptyDescription(tab)}
            >
              <a className="secondary button-link" href="/projects">
                浏览项目
              </a>
            </EmptyBlock>
          ) : null}
          {state.kind === 'ready' && state.tasks.length > 0 ? (
            <ul className="my-task-list">
              {state.tasks.map((task) => (
                <li key={task.id} className="my-task-item">
                  <a className="my-task-row" href={`/tasks/${task.id}`}>
                    <span className="my-task-main">
                      <span className="my-task-title">{task.title}</span>
                      <span className="my-task-meta">
                        <span className="my-task-project">
                          {task.projectName ?? '未知项目'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>任务 {shortId(task.id)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{task.assigneeDisplayName ?? '未指派'}</span>
                      </span>
                    </span>
                    <span className="my-task-side">
                      <StatusBadge status={task.status} />
                      <span className="my-task-progress">
                        {progressLabel(task.progress)}
                      </span>
                      <span className="my-task-updated">
                        更新于 {formatRelative(task.updatedAt)}
                      </span>
                    </span>
                  </a>
                  <button
                    type="button"
                    className="ghost my-task-hide"
                    disabled={hideBusyId === task.id}
                    title="仅从你的视图中隐藏；共享任务与其他成员不受影响"
                    onClick={() => void hideForMe(task)}
                  >
                    {hideBusyId === task.id ? '隐藏中…' : '隐藏'}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <p className="section-note">
          结果只包含你仍是成员的项目；其他项目不会因任务 ID、搜索或深链接出现。
        </p>
      </main>
    </div>
  );
}

function emptyTitle(tab: TaskTab): string {
  if (tab === 'assigned') return '没有分配给你的任务';
  if (tab === 'created') return '你还没有创建任务';
  if (tab === 'blocked') return '没有受阻的任务';
  return '没有已结束的任务';
}

function emptyDescription(tab: TaskTab): string {
  if (tab === 'assigned') return '项目成员在 Board 中把任务负责人指派给你后，会出现在这里。';
  if (tab === 'created') return '在任意项目的 Board 中创建任务后，会按更新时间出现在这里。';
  if (tab === 'blocked') return '受阻任务需要记录原因与下一步；当前没有分配给你的受阻任务。';
  return '已完成或已关闭且分配给你的任务会保留在这里，便于回看。';
}
