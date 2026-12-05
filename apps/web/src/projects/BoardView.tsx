import { useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyBlock, ErrorBlock, LoadingBlock } from '../components/Feedback.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import type { MeResponse } from '../lib/api.ts';
import {
  canCreateTask,
  formatRelative,
  progressLabel,
  TASK_STATUSES,
  STATUS_META,
} from '../lib/board-rules.ts';
import {
  describeApiError,
  listProjectTasks,
  type ProjectDetail,
  type TaskStatus,
  type TaskView,
} from '../lib/project-api.ts';
import { CreateTaskDialog } from './CreateTaskDialog.tsx';

type BoardState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly tasks: readonly TaskView[] };

type StatusFilter = 'all' | TaskStatus;

export function BoardView({
  project,
  me,
}: {
  readonly project: ProjectDetail;
  readonly me: MeResponse;
}) {
  const [state, setState] = useState<BoardState>({ kind: 'loading' });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [assigneeFilter, setAssigneeFilter] = useState('all');
  const [roomFilter, setRoomFilter] = useState('all');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const tasks = await listProjectTasks(project.project.id, { limit: 200 });
      setState({ kind: 'ready', tasks });
    } catch (error) {
      setState({ kind: 'error', message: describeApiError(error) });
    }
  }, [project.project.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const tasks = state.kind === 'ready' ? state.tasks : [];
  const counts = useMemo(() => {
    const map = new Map<TaskStatus, number>();
    for (const status of TASK_STATUSES) map.set(status, 0);
    for (const task of tasks) map.set(task.status, (map.get(task.status) ?? 0) + 1);
    return map;
  }, [tasks]);

  const filtered = useMemo(
    () =>
      tasks.filter(
        (task) =>
          (statusFilter === 'all' || task.status === statusFilter) &&
          (assigneeFilter === 'all' ||
            (assigneeFilter === 'unassigned'
              ? task.assigneeUserId === null
              : task.assigneeUserId === assigneeFilter)) &&
          (roomFilter === 'all' || task.sourceRoomId === roomFilter),
      ),
    [tasks, statusFilter, assigneeFilter, roomFilter],
  );

  const hasFilter = statusFilter !== 'all' || assigneeFilter !== 'all' || roomFilter !== 'all';
  const clearFilters = () => {
    setStatusFilter('all');
    setAssigneeFilter('all');
    setRoomFilter('all');
  };
  const writer = canCreateTask(project.project.role);

  return (
    <section className="project-section board-section" aria-labelledby="board-title">
      <div className="board-head">
        <div className="section-heading">
          <h2 id="board-title">Board</h2>
          <span className="count">{tasks.length}</span>
        </div>
        <div className="board-actions">
          {writer ? (
            <button className="primary" type="button" onClick={() => setCreating(true)}>
              新建任务
            </button>
          ) : (
            <span className="readonly-note">只读成员不能创建或修改任务</span>
          )}
        </div>
      </div>

      {state.kind === 'loading' ? <LoadingBlock label="正在读取 Board…" /> : null}

      {state.kind === 'error' ? (
        <ErrorBlock
          title="Board 加载失败"
          message={state.message}
          onRetry={() => void load()}
        />
      ) : null}

      {state.kind === 'ready' ? (
        <>
          <div className="board-filters" aria-label="Board 筛选">
            <div className="status-chips" role="group" aria-label="按状态筛选">
              <button
                type="button"
                className="status-chip"
                aria-pressed={statusFilter === 'all'}
                onClick={() => setStatusFilter('all')}
              >
                全部 <span>{tasks.length}</span>
              </button>
              {TASK_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  className={`status-chip status-chip-${status}`}
                  aria-pressed={statusFilter === status}
                  onClick={() => setStatusFilter(status)}
                >
                  <span aria-hidden="true">{STATUS_META[status].icon}</span>
                  {STATUS_META[status].label}
                  <span>{counts.get(status) ?? 0}</span>
                </button>
              ))}
            </div>

            <div className="filter-selects">
              <label className="inline-select">
                <span>负责人</span>
                <select
                  value={assigneeFilter}
                  onChange={(event) => setAssigneeFilter(event.target.value)}
                >
                  <option value="all">全部</option>
                  <option value="unassigned">未指派</option>
                  {project.members.map((member) => (
                    <option key={member.userId} value={member.userId}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-select">
                <span>来源群</span>
                <select
                  value={roomFilter}
                  onChange={(event) => setRoomFilter(event.target.value)}
                >
                  <option value="all">全部</option>
                  {project.rooms.map((room) => (
                    <option key={room.roomId} value={room.roomId}>
                      {room.title ?? '未命名群聊'}
                    </option>
                  ))}
                </select>
              </label>

              {hasFilter ? (
                <button type="button" className="ghost" onClick={clearFilters}>
                  清除筛选
                </button>
              ) : null}
            </div>
          </div>

          {tasks.length === 0 ? (
            <EmptyBlock
              icon="◫"
              title="这个项目还没有任务"
              description="任务与 Todo 固定两层，进度由 Todo 计算。创建第一个任务开始记录工作。"
            >
              {writer ? (
                <button className="secondary" type="button" onClick={() => setCreating(true)}>
                  创建第一个任务
                </button>
              ) : null}
            </EmptyBlock>
          ) : filtered.length === 0 ? (
            <EmptyBlock
              icon="⌕"
              title="没有符合条件的任务"
              description="当前状态、负责人与来源群组合没有匹配项。清除筛选可以看到全部任务。"
            >
              <button className="secondary" type="button" onClick={clearFilters}>
                清除筛选
              </button>
            </EmptyBlock>
          ) : (
            <div className="board-columns">
              {TASK_STATUSES.filter(
                (status) => statusFilter === 'all' || status === statusFilter,
              ).map((status) => {
                const group = filtered.filter((task) => task.status === status);
                return (
                  <section
                    key={status}
                    className={`board-column board-column-${status}`}
                    aria-labelledby={`board-group-${status}`}
                  >
                    <h3 id={`board-group-${status}`} className="board-column-title">
                      <span aria-hidden="true">{STATUS_META[status].icon}</span>
                      {STATUS_META[status].label}
                      <span className="board-column-count">{group.length}</span>
                    </h3>
                    {group.length === 0 ? (
                      <p className="board-column-empty">暂无任务</p>
                    ) : (
                      <ul className="task-card-list">
                        {group.map((task) => (
                          <li key={task.id}>
                            <TaskCard task={task} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          )}

          {tasks.length >= 200 ? (
            <p className="section-note">Board 当前显示最近 200 条任务；更多任务请按状态或负责人筛选。</p>
          ) : null}
        </>
      ) : null}

      {creating ? (
        <CreateTaskDialog
          project={project}
          onClose={() => setCreating(false)}
          onCreated={(taskId) => {
            window.location.assign(`/tasks/${taskId}`);
          }}
        />
      ) : null}
    </section>
  );
}

function TaskCard({ task }: { readonly task: TaskView }) {
  return (
    <a className="task-card" href={`/tasks/${task.id}`}>
      <span className="task-card-title">{task.title}</span>
      <span className="task-card-meta">
        <StatusBadge status={task.status} />
        <span className="task-assignee">
          {task.assigneeDisplayName ?? '未指派'}
        </span>
      </span>
      <span className="task-progress-line">
        <span className="task-progress-text">
          {task.progress === null ? '进度：—' : progressLabel(task.progress)}
        </span>
        {task.progress === null ? null : (
          <span className="progress-track" aria-hidden="true">
            <span style={{ width: `${String(task.progress.percent)}%` }} />
          </span>
        )}
      </span>
      <span className="task-card-source">
        {task.sourceHidden
          ? '来源会话不可见'
          : task.sourceRoomTitle === null
            ? '未关联会话'
            : `来源：${task.sourceRoomTitle}${task.sourceMessageId === null ? '' : ' · 关联消息'}`}
      </span>
      <span className="task-card-foot">
        <span>{task.todoCount === 0 ? '无 Todo' : `${String(task.todoCount)} 个 Todo`}</span>
        <span>更新于 {formatRelative(task.updatedAt)}</span>
      </span>
    </a>
  );
}
