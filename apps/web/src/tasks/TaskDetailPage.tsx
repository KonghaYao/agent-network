import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AppHeader } from '../components/AppHeader.tsx';
import { ActivityList } from '../components/ActivityList.tsx';
import { ErrorBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { ApiError, type MeResponse } from '../lib/api.ts';
import {
  allowedStatuses,
  canWriteTask,
  formatDateTime,
  isTerminalStatus,
  shortId,
  STATUS_META,
} from '../lib/board-rules.ts';
import {
  describeApiError,
  getProject,
  getTask,
  hideTask,
  isStaleRevision,
  listActivity,
  listProjectTasks,
  unhideTask,
  updateTask,
  type ActivityView,
  type ProjectDetail,
  type TaskDetail,
  type TaskStatus,
  type TaskView,
} from '../lib/project-api.ts';
import { DependenciesSection } from './DependenciesSection.tsx';
import { TodosSection } from './TodosSection.tsx';
import './tasks.css';

export interface TaskFormState {
  readonly title: string;
  readonly description: string;
  readonly status: TaskStatus;
  readonly assigneeUserId: string;
  readonly blockedReason: string;
  readonly closedReason: string;
}

export function initTaskForm(task: TaskDetail): TaskFormState {
  return {
    title: task.title,
    description: task.description ?? '',
    status: task.status,
    assigneeUserId: task.assigneeUserId ?? '',
    blockedReason: task.blockedReason ?? '',
    closedReason: task.closedReason ?? '',
  };
}

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly status: number; readonly message: string }
  | { readonly kind: 'ready'; readonly task: TaskDetail };

interface ConflictState {
  readonly message: string;
}

export function TaskDetailPage({ me, taskId }: { readonly me: MeResponse; readonly taskId: string }) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [projectTasks, setProjectTasks] = useState<readonly TaskView[]>([]);
  const [activity, setActivity] = useState<readonly ActivityView[]>([]);
  const [form, setForm] = useState<TaskFormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [closing, setClosing] = useState(false);
  const [closeReason, setCloseReason] = useState('');
  const [hideBusy, setHideBusy] = useState(false);

  const formRef = useRef<TaskFormState | null>(null);
  const baseRef = useRef<TaskFormState | null>(null);

  const updateForm = (next: TaskFormState) => {
    formRef.current = next;
    setForm(next);
  };

  const applyDetail = useCallback((detail: TaskDetail, resetForm: boolean) => {
    setState({ kind: 'ready', task: detail });
    const pristine =
      formRef.current === null ||
      baseRef.current === null ||
      JSON.stringify(formRef.current) === JSON.stringify(baseRef.current);
    if (resetForm || pristine) {
      const next = initTaskForm(detail);
      baseRef.current = next;
      formRef.current = next;
      setForm(next);
    }
  }, []);

  const loadAux = useCallback(async (detail: TaskDetail) => {
    const [projectResult, tasksResult, activityResult] = await Promise.allSettled([
      getProject(detail.projectId),
      listProjectTasks(detail.projectId, { limit: 200 }),
      listActivity(detail.projectId, { taskId: detail.id, limit: 30 }),
    ]);
    setProject(projectResult.status === 'fulfilled' ? projectResult.value : null);
    setProjectTasks(tasksResult.status === 'fulfilled' ? tasksResult.value : []);
    setActivity(activityResult.status === 'fulfilled' ? activityResult.value : []);
  }, []);

  const load = useCallback(
    async (options: { readonly resetForm: boolean; readonly silent?: boolean }) => {
      if (options.silent !== true) setState({ kind: 'loading' });
      try {
        const detail = await getTask(taskId);
        applyDetail(detail, options.resetForm);
        // Auxiliary reads never block the task itself.
        void loadAux(detail);
        return detail;
      } catch (error) {
        if (options.silent === true) return null;
        const status = error instanceof ApiError ? error.status : 0;
        setState({ kind: 'error', status, message: describeApiError(error) });
        return null;
      }
    },
    [taskId, applyDetail, loadAux],
  );

  useEffect(() => {
    void load({ resetForm: true });
  }, [load]);

  const task = state.kind === 'ready' ? state.task : null;
  const writer = task === null ? false : canWriteTask(task, me.user.id);
  const dirty =
    task !== null &&
    form !== null &&
    JSON.stringify(form) !== JSON.stringify(initTaskForm(task));
  const memberNames = useMemo(
    () => new Map((project?.members ?? []).map((member) => [member.userId, member.displayName])),
    [project],
  );

  const refreshAfterMutation = useCallback(async () => {
    const detail = await load({ resetForm: false, silent: true });
    return detail;
  }, [load]);

  const save = async (next: TaskFormState) => {
    if (task === null || busy) return;
    if (!writer) {
      setFormError('你没有编辑这条任务的权限。');
      return;
    }
    const title = next.title.trim();
    if (title === '') {
      setFormError('任务标题不能为空。');
      return;
    }
    if (next.status === 'blocked' && next.blockedReason.trim() === '') {
      setFormError('受阻状态必须填写原因与下一步。');
      return;
    }
    if (next.status === 'closed' && next.closedReason.trim() === '') {
      setFormError('关闭任务必须填写原因。');
      return;
    }
    setBusy(true);
    setFormError(null);
    setNotice(null);
    updateForm(next);
    try {
      const updated = await updateTask(task.id, {
        revision: task.revision,
        title,
        description: next.description.trim() === '' ? null : next.description,
        status: next.status,
        assigneeUserId: next.assigneeUserId === '' ? null : next.assigneeUserId,
        blockedReason: next.status === 'blocked' ? next.blockedReason : null,
        closedReason: next.status === 'closed' ? next.closedReason : null,
      });
      applyDetail(updated, true);
      setConflict(null);
      setClosing(false);
      setCloseReason('');
      setFormError(null);
      setNotice('已保存任务的最新更改。');
      void loadAux(updated);
    } catch (error) {
      if (isStaleRevision(error)) {
        const latest = await refreshAfterMutation();
        setConflict({
          message:
            latest === null
              ? '其他人刚刚修改过这条任务，但最新值加载失败。请稍后重试。'
              : '其他人刚刚修改过这条任务。表单中保留了你的未提交输入，下方显示服务器最新值。',
        });
      } else {
        setFormError(describeApiError(error));
      }
    } finally {
      setBusy(false);
    }
  };

  const adoptLatest = () => {
    if (task === null) return;
    const next = initTaskForm(task);
    baseRef.current = next;
    updateForm(next);
    setConflict(null);
    setFormError(null);
    setNotice('已采用服务器最新值。');
  };

  const togglePersonalHidden = async () => {
    if (task === null) return;
    setHideBusy(true);
    try {
      const updated = task.personalHidden
        ? await unhideTask(task.id)
        : await hideTask(task.id);
      applyDetail(updated, true);
      setNotice(
        updated.personalHidden
          ? '已仅对你隐藏：Board、My Tasks 与群筛选不再显示这条任务；其他成员、Activity 与 Delivery 不受影响。'
          : '已取消隐藏，这条任务重新出现在你的 Board 与 My Tasks。',
      );
    } catch (error) {
      setFormError(describeApiError(error));
    } finally {
      setHideBusy(false);
    }
  };

  const runQuick = async (status: TaskStatus) => {
    if (form === null) return;
    const next: TaskFormState = {
      ...form,
      status,
      ...(status === 'closed' ? { closedReason: closeReason.trim() } : {}),
    };
    await save(next);
  };

  return (
    <div className="workspace-shell">
      <AppHeader me={me} current="tasks" />
      <main className="workspace-main task-main">
        <nav className="breadcrumb" aria-label="面包屑">
          <a href="/tasks">我的任务</a>
          <span aria-hidden="true">/</span>
          {task === null ? (
            <span>任务</span>
          ) : (
            <>
              <a href={`/projects/${task.projectId}/board`}>
                {project?.project.name ?? task.projectName ?? '项目'}
              </a>
              <span aria-hidden="true">/</span>
              <span>任务 {shortId(task.id)}</span>
            </>
          )}
        </nav>

        {state.kind === 'loading' ? <LoadingBlock label="正在读取任务…" /> : null}

        {state.kind === 'error' ? (
          <ErrorBlock
            title={state.status === 404 ? '任务不存在或你无权访问' : '任务加载失败'}
            message={
              state.status === 404
                ? '任务可能已删除，或你已不再是所属项目的成员。深链接不会授予访问权。'
                : state.message
            }
            onRetry={() => void load({ resetForm: true })}
          >
            <a className="ghost button-link" href="/tasks">
              返回我的任务
            </a>
          </ErrorBlock>
        ) : null}

        {task !== null && form !== null ? (
          <>
            <header className="task-detail-head">
              <div>
                <p className="eyebrow">任务 {shortId(task.id)}</p>
                <h1>{task.title}</h1>
                <p className="task-head-meta">
                  <StatusBadge status={task.status} hint />
                  <span>更新于 {formatDateTime(task.updatedAt)}</span>
                  <span>revision {task.revision}</span>
                </p>
              </div>
              <div className="task-head-actions">
                {writer ? (
                  <>
                    {allowedStatuses(task.status).includes('done') ? (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy || dirty}
                        title={dirty ? '请先保存或放弃表单修改' : undefined}
                        onClick={() => void runQuick('done')}
                      >
                        完成任务
                      </button>
                    ) : null}
                    {allowedStatuses(task.status).includes('closed') ? (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy || dirty}
                        title={dirty ? '请先保存或放弃表单修改' : undefined}
                        onClick={() => setClosing((open) => !open)}
                      >
                        关闭任务
                      </button>
                    ) : null}
                    {isTerminalStatus(task.status) ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy || dirty}
                        title={dirty ? '请先保存或放弃表单修改' : undefined}
                        onClick={() => void runQuick('pending')}
                      >
                        重开为待执行
                      </button>
                    ) : null}
                  </>
                ) : (
                  <span className="readonly-note">
                    {task.projectRole === 'viewer'
                      ? '项目只读成员只能查看任务'
                      : '只有任务创建者、负责人或项目管理员可以编辑'}
                  </span>
                )}
                <button
                  type="button"
                  className="ghost"
                  disabled={hideBusy}
                  aria-pressed={task.personalHidden}
                  onClick={() => void togglePersonalHidden()}
                >
                  {task.personalHidden ? '取消隐藏' : '仅自己隐藏'}
                </button>
              </div>
            </header>

            {task.personalHidden ? (
              <InlineNotice tone="info" role="status">
                这条任务仅对你隐藏。其他成员的 Board、My Tasks、Activity 与 Delivery
                不受影响；共享任务本身没有被修改。
              </InlineNotice>
            ) : null}

            {notice === null ? null : (
              <InlineNotice tone="info" role="status">
                {notice}
              </InlineNotice>
            )}

            {conflict === null ? null : (
              <section className="conflict-panel" role="alert" aria-live="assertive">
                <h2>revision 冲突</h2>
                <p>{conflict.message}</p>
                <dl className="conflict-latest">
                  <div>
                    <dt>服务器最新标题</dt>
                    <dd>{task.title}</dd>
                  </div>
                  <div>
                    <dt>最新状态</dt>
                    <dd>
                      <StatusBadge status={task.status} />
                    </dd>
                  </div>
                  <div>
                    <dt>最新负责人</dt>
                    <dd>{task.assigneeDisplayName ?? '未指派'}</dd>
                  </div>
                  <div>
                    <dt>最新 revision / 更新时间</dt>
                    <dd>
                      {task.revision} · {formatDateTime(task.updatedAt)}
                    </dd>
                  </div>
                </dl>
                <div className="state-actions">
                  <button type="button" className="secondary" onClick={adoptLatest}>
                    采用最新值
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void save(form)}
                  >
                    用最新 revision 重新提交
                  </button>
                </div>
              </section>
            )}

            {closing ? (
              <section className="close-panel" aria-labelledby="close-title">
                <h2 id="close-title">关闭任务</h2>
                <label className="field">
                  <span>关闭原因（必填）</span>
                  <textarea
                    rows={2}
                    value={closeReason}
                    maxLength={1000}
                    placeholder="失败、取消或不再继续的原因"
                    onChange={(event) => setCloseReason(event.target.value)}
                  />
                </label>
                <div className="state-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || closeReason.trim() === ''}
                    onClick={() => void runQuick('closed')}
                  >
                    确认关闭
                  </button>
                  <button type="button" className="ghost" onClick={() => setClosing(false)}>
                    取消
                  </button>
                </div>
              </section>
            ) : null}

            <div className="task-layout">
              <div className="task-primary">
                <section className="task-panel" aria-labelledby="task-edit-title">
                  <div className="section-heading">
                    <h2 id="task-edit-title">任务详情</h2>
                    {dirty ? <span className="dirty-chip">未保存</span> : null}
                  </div>
                  <form
                    className="stack-form"
                    onSubmit={(event: FormEvent) => {
                      event.preventDefault();
                      if (form !== null) void save(form);
                    }}
                  >
                    <label className="field">
                      <span>标题</span>
                      <input
                        type="text"
                        value={form.title}
                        maxLength={200}
                        disabled={!writer || busy}
                        onChange={(event) => updateForm({ ...form, title: event.target.value })}
                      />
                    </label>

                    <label className="field">
                      <span>描述</span>
                      <textarea
                        rows={6}
                        value={form.description}
                        maxLength={20000}
                        disabled={!writer || busy}
                        placeholder="补充背景、验收标准与结果"
                        onChange={(event) =>
                          updateForm({ ...form, description: event.target.value })
                        }
                      />
                    </label>

                    <div className="field-row">
                      <label className="field">
                        <span>负责人</span>
                        <select
                          value={form.assigneeUserId}
                          disabled={!writer || busy || project === null}
                          onChange={(event) =>
                            updateForm({ ...form, assigneeUserId: event.target.value })
                          }
                        >
                          <option value="">未指派</option>
                          {(project?.members ?? []).map((member) => (
                            <option key={member.userId} value={member.userId}>
                              {member.displayName}
                              {member.kind === 'agent' ? '（Agent）' : ''}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field">
                        <span>状态</span>
                        <select
                          value={form.status}
                          disabled={!writer || busy}
                          onChange={(event) =>
                            updateForm({ ...form, status: event.target.value as TaskStatus })
                          }
                        >
                          {allowedStatuses(task.status).map((status) => (
                            <option key={status} value={status}>
                              {STATUS_META[status].icon} {STATUS_META[status].label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {form.status === 'blocked' ? (
                      <label className="field">
                        <span>受阻原因与下一步（必填）</span>
                        <textarea
                          rows={3}
                          value={form.blockedReason}
                          maxLength={1000}
                          disabled={!writer || busy}
                          placeholder="例如：等待设计确认；下一步联系设计负责人"
                          onChange={(event) =>
                            updateForm({ ...form, blockedReason: event.target.value })
                          }
                        />
                      </label>
                    ) : null}

                    {form.status === 'closed' ? (
                      <label className="field">
                        <span>关闭原因（必填）</span>
                        <textarea
                          rows={3}
                          value={form.closedReason}
                          maxLength={1000}
                          disabled={!writer || busy}
                          placeholder="失败、取消或不再继续的原因"
                          onChange={(event) =>
                            updateForm({ ...form, closedReason: event.target.value })
                          }
                        />
                      </label>
                    ) : null}

                    {task.blockedReason !== null && form.status !== 'blocked' ? (
                      <p className="field-hint">上次受阻原因：{task.blockedReason}</p>
                    ) : null}
                    {task.closedReason !== null && form.status !== 'closed' ? (
                      <p className="field-hint">上次关闭原因：{task.closedReason}</p>
                    ) : null}

                    {formError === null ? null : (
                      <InlineNotice tone="error" role="alert">
                        {formError}
                      </InlineNotice>
                    )}

                    {writer ? (
                      <div className="form-actions">
                        <button type="submit" className="primary" disabled={busy || !dirty}>
                          {busy ? '正在保存…' : '保存更改'}
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          disabled={busy || !dirty}
                          onClick={() => {
                            const next = initTaskForm(task);
                            baseRef.current = next;
                            updateForm(next);
                            setFormError(null);
                            setConflict(null);
                          }}
                        >
                          放弃修改
                        </button>
                        <span className="field-hint">
                          revision {task.revision} · 冲突时会保留你的输入
                        </span>
                      </div>
                    ) : null}
                  </form>
                </section>

                <TodosSection
                  task={task}
                  project={project}
                  me={me}
                  onRefresh={refreshAfterMutation}
                />

                <DependenciesSection
                  task={task}
                  tasks={projectTasks}
                  canWrite={writer}
                  onRefresh={refreshAfterMutation}
                />
              </div>

              <aside className="task-side" aria-label="任务元数据与活动">
                <section className="task-panel" aria-labelledby="task-meta-title">
                  <div className="section-heading">
                    <h2 id="task-meta-title">元数据</h2>
                  </div>
                  <dl className="meta-list">
                    <div>
                      <dt>项目</dt>
                      <dd>
                        <a href={`/projects/${task.projectId}`}>
                          {project?.project.name ?? task.projectName ?? '项目'}
                        </a>
                      </dd>
                    </div>
                    <div>
                      <dt>任务 ID</dt>
                      <dd>
                        <code>{task.id}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>创建者</dt>
                      <dd>{memberNames.get(task.createdBy) ?? shortId(task.createdBy)}</dd>
                    </div>
                    <div>
                      <dt>负责人</dt>
                      <dd>{task.assigneeDisplayName ?? '未指派'}</dd>
                    </div>
                    <div>
                      <dt>来源</dt>
                      <dd>{sourceLabel(task)}</dd>
                    </div>
                    <div>
                      <dt>创建 / 更新</dt>
                      <dd>
                        {formatDateTime(task.createdAt)} / {formatDateTime(task.updatedAt)}
                      </dd>
                    </div>
                  </dl>
                </section>

                <section className="task-panel" aria-labelledby="task-activity-title">
                  <div className="section-heading">
                    <h2 id="task-activity-title">任务活动</h2>
                    <span className="count">{activity.length}</span>
                  </div>
                  <ActivityList
                    items={activity}
                    memberNames={memberNames}
                    emptyLabel="这条任务还没有活动记录。"
                  />
                </section>
              </aside>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}

function sourceLabel(task: TaskDetail): string {
  if (task.sourceHidden) return '来源会话不可见';
  if (task.sourceRoomTitle === null) return '未关联会话';
  return `${task.sourceRoomTitle}${task.sourceMessageId === null ? '' : ' · 关联消息'}`;
}
