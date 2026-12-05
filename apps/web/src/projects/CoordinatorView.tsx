import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { EmptyBlock, ErrorBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import { ApiError, type MeResponse } from '../lib/api.ts';
import {
  bindingBanner,
  canCancelRun,
  canRetryRun,
  canWriteCoordinator,
  describeCoordinatorError,
  findActiveRun,
  formatDuration,
  formatRunTime,
  formatUsage,
  isTerminalRunStatus,
  resultIds,
  resultRefsCount,
  runElapsedMs,
  runErrorText,
  shortId,
  sourceLabel,
  toolSummary,
  BINDING_STATUS_META,
  RUN_STATUS_META,
  SESSION_STATUS_LABELS,
} from '../lib/coordinator-rules.ts';
import {
  cancelCoordinatorRun,
  enableCoordinator,
  getCoordinator,
  getCoordinatorRun,
  retryCoordinatorRun,
  sendCoordinatorMessage,
  setCoordinatorWatch,
  type CoordinatorRun,
  type CoordinatorSnapshot,
  type CoordinatorWatch,
  type CoordinatorWatchMode,
} from '../lib/coordinator-api.ts';
import { CoordinatorFileRefLink } from './CoordinatorFileRefLink.tsx';
import { listMessages, type NetworkMessage } from '../lib/network-api.ts';
import type { ProjectDetail } from '../lib/project-api.ts';
import { CoordinatorMessages, type CoordinatorMessagesState } from './CoordinatorMessages.tsx';
import './coordinator.css';

type SnapshotState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly status: number; readonly message: string }
  | { readonly kind: 'ready'; readonly snapshot: CoordinatorSnapshot };

interface Notice {
  readonly tone: 'info' | 'warning' | 'error';
  readonly text: string;
}

const MESSAGE_PAGE_SIZE = 30;
const RUN_POLL_MS = 1_500;

export function CoordinatorView({
  project,
  me,
  onChanged,
}: {
  readonly project: ProjectDetail;
  readonly me: MeResponse;
  readonly onChanged?: () => void;
}) {
  const projectId = project.project.id;
  const canWrite = canWriteCoordinator(project.project.role, me.scopes);

  const [state, setState] = useState<SnapshotState>({ kind: 'loading' });
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [messages, setMessages] = useState<readonly NetworkMessage[]>([]);
  const [messagesState, setMessagesState] = useState<CoordinatorMessagesState>('idle');
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [composeError, setComposeError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [watchBusyRoom, setWatchBusyRoom] = useState<string | null>(null);
  const [watchError, setWatchError] = useState<string | null>(null);
  const [watchModes, setWatchModes] = useState<Record<string, CoordinatorWatchMode>>({});

  const sendingRef = useRef(false);
  const actionBusyRef = useRef(false);

  const snapshot = state.kind === 'ready' ? state.snapshot : null;
  const binding = snapshot?.binding ?? null;
  const directRoomId = binding?.directRoomId ?? null;
  const activeRun = snapshot === null ? null : findActiveRun(snapshot.runs);
  const hasActive = activeRun !== null;
  const selectedRun =
    snapshot?.runs.find((run) => run.id === selectedRunId) ?? activeRun ?? snapshot?.runs[0] ?? null;
  const selectedStatus = selectedRun?.status ?? 'pending';
  const hasWrite = canWrite && binding !== null && binding.status === 'active';

  const loadMessages = useCallback(
    async (silent = false) => {
      if (directRoomId === null) {
        setMessages([]);
        setMessagesState('idle');
        return;
      }
      if (!silent) setMessagesState('loading');
      try {
        const page = await listMessages(directRoomId, { limit: MESSAGE_PAGE_SIZE });
        const next = [...page.messages].sort((left, right) => {
          const a = BigInt(left.roomSeq);
          const b = BigInt(right.roomSeq);
          return a < b ? -1 : a > b ? 1 : 0;
        });
        setMessages((current) => (sameMessageIds(current, next) ? current : next));
        setMessagesState('ready');
        setMessagesError(null);
      } catch (error) {
        if (!silent) {
          setMessagesState('error');
          setMessagesError(describeCoordinatorError(error));
        }
      }
    },
    [directRoomId],
  );

  const applyWatches = (watches: readonly CoordinatorWatch[]) => {
    setState((current) =>
      current.kind === 'ready'
        ? { kind: 'ready', snapshot: { ...current.snapshot, watches } }
        : current,
    );
  };

  const toggleWatch = async (
    roomId: string,
    enabled: boolean,
    mode: CoordinatorWatchMode,
  ) => {
    setWatchBusyRoom(roomId);
    setWatchError(null);
    try {
      const watches = await setCoordinatorWatch(projectId, roomId, { enabled, mode });
      applyWatches(watches);
      setNotice({
        tone: 'info',
        text: enabled
          ? mode === 'mentions'
            ? '已开启观察：只有新的 @ 提及会触发一次运行，历史消息不会补跑。'
            : '已开启观察：新的群消息会合并成一次摘要运行，历史消息不会补跑。'
          : '已停用观察：该群的新消息不再自动触发运行；共享消息与 Task 不受影响。',
      });
    } catch (error) {
      setWatchError(describeCoordinatorError(error));
    } finally {
      setWatchBusyRoom(null);
    }
  };

  const loadSnapshot = useCallback(
    async (silent = false) => {
      if (!silent) setState({ kind: 'loading' });
      try {
        const next = await getCoordinator(projectId);
        setState({ kind: 'ready', snapshot: next });
        setNotice((current) => (current?.tone === 'error' ? null : current));
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 0;
        const message = describeCoordinatorError(error);
        if (silent && status !== 401 && status !== 403 && status !== 404) {
          setNotice({ tone: 'error', text: message });
          return;
        }
        setState({ kind: 'error', status, message });
      }
    },
    [projectId],
  );

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (directRoomId !== null) void loadMessages();
    else {
      setMessages([]);
      setMessagesState('idle');
    }
  }, [directRoomId, loadMessages]);

  useEffect(() => {
    if (snapshot === null) return;
    setSelectedRunId((current) => {
      if (current !== null && snapshot.runs.some((run) => run.id === current)) {
        return current;
      }
      return findActiveRun(snapshot.runs)?.id ?? snapshot.runs[0]?.id ?? null;
    });
  }, [snapshot]);

  useEffect(() => {
    if (activeRun === null) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [activeRun?.id]);

  useEffect(() => {
    const runId = activeRun?.id ?? null;
    if (runId === null) return;
    let stopped = false;
    let inFlight = false;
    let tickCount = 0;

    const tick = async () => {
      if (stopped || inFlight) return;
      inFlight = true;
      try {
        const run = await getCoordinatorRun(projectId, runId);
        if (stopped) return;
        setState((current) =>
          current.kind === 'ready'
            ? {
                kind: 'ready',
                snapshot: {
                  ...current.snapshot,
                  runs: upsertRun(current.snapshot.runs, run),
                },
              }
            : current,
        );
        tickCount += 1;
        if (isTerminalRunStatus(run.status)) {
          stopped = true;
          setNotice({
            tone:
              run.status === 'succeeded'
                ? 'info'
                : run.status === 'failed'
                  ? 'error'
                  : 'warning',
            text:
              run.status === 'succeeded'
                ? '运行已完成，结果引用已刷新。'
                : run.status === 'failed'
                  ? '运行失败，请查看错误并可重试。'
                  : '运行已取消；取消前提交的工具写入不会回滚。',
          });
          void loadSnapshot(true);
          void loadMessages(true);
        } else if (tickCount % 2 === 0) {
          void loadMessages(true);
        }
      } catch (error) {
        if (stopped) return;
        const status = error instanceof ApiError ? error.status : 0;
        if (status === 401 || status === 403 || status === 404) {
          stopped = true;
          setState({ kind: 'error', status, message: describeCoordinatorError(error) });
        } else {
          setNotice({ tone: 'error', text: describeCoordinatorError(error) });
        }
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => void tick(), RUN_POLL_MS);
    void tick();
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
    // The active run id is the stable key; polling must not restart per frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRun?.id, projectId, loadSnapshot, loadMessages]);

  const enable = async () => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    setActionBusy(true);
    setNotice(null);
    try {
      const result = await enableCoordinator(projectId);
      setNotice({
        tone: 'info',
        text: result.replayed
          ? 'Coordinator 已存在，已打开现有绑定。'
          : 'Coordinator 已启用。发送一条请求即可开始。',
      });
      onChanged?.();
      await loadSnapshot();
      await loadMessages();
    } catch (error) {
      setNotice({ tone: 'error', text: describeCoordinatorError(error) });
    } finally {
      actionBusyRef.current = false;
      setActionBusy(false);
    }
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = draft.trim();
    if (
      sendingRef.current ||
      text === '' ||
      binding === null ||
      binding.status !== 'active' ||
      !hasWrite
    ) {
      return;
    }
    if (hasActive) {
      setComposeError('上一条请求仍在处理中；同一 Coordinator 同时只能有一个活跃运行。');
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setComposeError(null);
    setNotice(null);
    try {
      const result = await sendCoordinatorMessage(projectId, {
        requestKey: `web:${crypto.randomUUID()}`,
        body: text,
      });
      setDraft('');
      setSelectedRunId(result.run.id);
      setState((current) =>
        current.kind === 'ready'
          ? {
              kind: 'ready',
              snapshot: {
                ...current.snapshot,
                runs: upsertRun(current.snapshot.runs, result.run),
              },
            }
          : current,
      );
      setNotice({
        tone: 'info',
        text: result.replayed
          ? '该请求键已存在，已打开原运行。'
          : '请求已提交，Coordinator 开始处理。',
      });
      await loadMessages(true);
      void loadSnapshot(true);
    } catch (error) {
      setComposeError(describeCoordinatorError(error));
      if (error instanceof ApiError && (error.status === 403 || error.status === 409)) {
        void loadSnapshot(true);
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };

  const cancelSelected = async () => {
    if (selectedRun === null || actionBusyRef.current || !canCancelRun(selectedRun)) return;
    actionBusyRef.current = true;
    setActionBusy(true);
    setNotice(null);
    try {
      const run = await cancelCoordinatorRun(
        projectId,
        selectedRun.id,
        '用户在 Coordinator 页面取消',
      );
      setState((current) =>
        current.kind === 'ready'
          ? {
              kind: 'ready',
              snapshot: {
                ...current.snapshot,
                runs: upsertRun(current.snapshot.runs, run),
              },
            }
          : current,
      );
      setNotice({
        tone: 'warning',
        text: '取消请求已提交。取消前已经提交的工具写入不会回滚。',
      });
      void loadSnapshot(true);
    } catch (error) {
      setNotice({ tone: 'error', text: describeCoordinatorError(error) });
      void loadSnapshot(true);
    } finally {
      actionBusyRef.current = false;
      setActionBusy(false);
    }
  };

  const retrySelected = async () => {
    if (
      selectedRun === null ||
      actionBusyRef.current ||
      !canRetryRun(selectedRun, hasActive)
    ) {
      return;
    }
    actionBusyRef.current = true;
    setActionBusy(true);
    setNotice(null);
    try {
      const result = await retryCoordinatorRun(projectId, selectedRun.id);
      setSelectedRunId(result.run.id);
      setState((current) =>
        current.kind === 'ready'
          ? {
              kind: 'ready',
              snapshot: {
                ...current.snapshot,
                runs: upsertRun(current.snapshot.runs, result.run),
              },
            }
          : current,
      );
      setNotice({ tone: 'info', text: '重试已提交，Coordinator 开始处理。' });
      await loadMessages(true);
      void loadSnapshot(true);
    } catch (error) {
      setNotice({ tone: 'error', text: describeCoordinatorError(error) });
      void loadSnapshot(true);
    } finally {
      actionBusyRef.current = false;
      setActionBusy(false);
    }
  };

  if (state.kind === 'loading') {
    return (
      <section className="coordinator-shell" aria-labelledby="coordinator-title">
        <h2 id="coordinator-title" className="coordinator-heading">
          Coordinator
        </h2>
        <LoadingBlock label="正在读取 Coordinator…" />
      </section>
    );
  }

  if (state.kind === 'error') {
    return (
      <section className="coordinator-shell" aria-labelledby="coordinator-title">
        <h2 id="coordinator-title" className="coordinator-heading">
          Coordinator
        </h2>
        <ErrorBlock
          title={
            state.status === 404
              ? '项目或 Coordinator 不可访问'
              : state.status === 403
                ? '没有访问权限'
                : 'Coordinator 加载失败'
          }
          message={state.message}
          onRetry={() => void loadSnapshot()}
        />
      </section>
    );
  }

  const { snapshot: ready } = state;

  if (ready.binding === null) {
    return (
      <section className="coordinator-shell" aria-labelledby="coordinator-title">
        <header className="coordinator-intro">
          <p className="eyebrow">Coordinator</p>
          <h2 id="coordinator-title">为这个项目启用一位 Coordinator</h2>
          <p className="coordinator-lead">
            每个项目、每位发起者各有一位唯一 Coordinator。它只在你和项目共同可见的范围内工作；
            私聊不会自动进入群摘要，也不会代表其他成员。
          </p>
          <ul className="coordinator-points">
            <li>在项目私聊中接收请求，状态和工具结果会显示在本页。</li>
            <li>创建任务、引用固定文件版本，并给出可回看的消息与任务链接。</li>
            <li>同一时间只保留一个活跃运行；失败或取消后可以显式重试。</li>
          </ul>
          {canWrite ? (
            <div className="coordinator-actions">
              <button
                className="primary"
                type="button"
                onClick={() => void enable()}
                disabled={actionBusy}
              >
                {actionBusy ? '正在启用…' : '启用 Coordinator'}
              </button>
              <span className="readonly-note">
                启用只会创建一个本地 Agent、私聊和绑定，不会调用模型；发送第一条请求时才开始运行。
              </span>
            </div>
          ) : (
            <InlineNotice tone="warning">
              你在项目中的角色是只读，或当前会话缺少 <code>network:write</code>，因此不能启用
              Coordinator。可以查看项目页面，但不能创建绑定或发送请求。
            </InlineNotice>
          )}
          {notice === null ? null : (
            <InlineNotice tone={notice.tone} role="alert">
              {notice.text}
            </InlineNotice>
          )}
        </header>
      </section>
    );
  }

  const activeBinding = ready.binding;
  const banner = bindingBanner(activeBinding);
  const statusMeta = RUN_STATUS_META[selectedStatus];
  const hasAnotherActive = hasActive && activeRun?.id !== selectedRun?.id;
  const retryAllowed =
    hasWrite && canRetryRun(selectedRun, hasActive) && !actionBusy;
  const cancelAllowed = canWrite && canCancelRun(selectedRun) && !actionBusy;
  const coordinatorName = ready.coordinator?.displayName?.trim() || 'Coordinator';
  const tool = selectedRun === null ? null : toolSummary(selectedRun.result);
  const taskIds = selectedRun === null ? [] : resultIds(selectedRun.result, 'task_ids');
  const messageIds = selectedRun === null ? [] : resultIds(selectedRun.result, 'message_ids');
  const fileRefs = selectedRun === null ? [] : resultIds(selectedRun.result, 'file_refs');
  const usage = selectedRun === null ? null : formatUsage(selectedRun.result);
  const refCount = selectedRun === null ? 0 : resultRefsCount(selectedRun.result);

  return (
    <section className="coordinator-shell" aria-labelledby="coordinator-title">
      <header className="coordinator-hero">
        <span className="coordinator-avatar" aria-hidden="true">
          {[...coordinatorName][0] ?? 'C'}
        </span>
        <div className="coordinator-hero-copy">
          <div className="coordinator-hero-top">
            <h2 id="coordinator-title">{coordinatorName}</h2>
            <span
              className={`coordinator-chip coordinator-chip-${BINDING_STATUS_META[activeBinding.status].tone}`}
              data-binding-status={activeBinding.status}
            >
              {BINDING_STATUS_META[activeBinding.status].label}
            </span>
            <span className="coordinator-chip">
              {SESSION_STATUS_LABELS[activeBinding.swarmSessionStatus]}
            </span>
          </div>
          <p className="muted coordinator-hero-meta">
            Agent · 代表你 · 模型 <code>{activeBinding.swarmModel}</code> ·{' '}
            {activeBinding.swarmSessionStatus === 'active' ? '运行端已连接' : '运行端尚未连接'}
          </p>
          <p className="coordinator-hero-links">
            <a href={`/messages/${activeBinding.directRoomId}`}>打开 Coordinator 私聊</a>
            <span aria-hidden="true">·</span>
            <span title={activeBinding.id}>绑定 {shortId(activeBinding.id)}</span>
          </p>
        </div>
        <button
          className="ghost"
          type="button"
          onClick={() => void loadSnapshot()}
          disabled={sending || actionBusy}
        >
          刷新
        </button>
      </header>

      {banner === null ? null : (
        <InlineNotice tone="warning" role="status">
          {banner}
        </InlineNotice>
      )}
      {!canWrite ? (
        <InlineNotice tone="warning" role="status">
          你在项目中的角色是只读，或当前会话缺少 network:write。你可以查看运行历史，但不能发送、取消或重试。
        </InlineNotice>
      ) : null}
      {activeBinding.status === 'revoked' && canWrite ? (
        <div className="coordinator-actions">
          <button
            className="secondary"
            type="button"
            onClick={() => void enable()}
            disabled={actionBusy}
          >
            {actionBusy ? '正在重新启用…' : '重新启用 Coordinator'}
          </button>
          <span className="readonly-note">
            重新启用会创建新的 Agent、私聊和绑定；旧撤销绑定及其历史不会被复用。
          </span>
        </div>
      ) : null}
      {activeBinding.swarmSessionStatus === 'unavailable' ? (
        <InlineNotice tone="warning" role="status">
          运行端会话暂不可用。新请求可能失败；可以稍后刷新，已提交的工具写入仍以 Board / Network
          为准。
        </InlineNotice>
      ) : null}
      {notice === null ? null : (
        <InlineNotice tone={notice.tone} role="alert">
          {notice.text}
        </InlineNotice>
      )}

      <div className="coordinator-layout">
        <section className="coordinator-chat" aria-labelledby="coordinator-chat-title">
          <div className="coordinator-chat-head">
            <div>
              <p className="eyebrow">与 Coordinator 对话</p>
              <h3 id="coordinator-chat-title">
                显示最近 {MESSAGE_PAGE_SIZE} 条私聊消息（完整记录在消息页）
              </h3>
            </div>
            <a className="link-button" href={`/messages/${activeBinding.directRoomId}`}>
              在消息页打开
            </a>
          </div>

          <CoordinatorMessages
            messages={messages}
            state={messagesState}
            error={messagesError}
            currentUserId={me.user.id}
            currentUserName={me.user.displayName}
            onRetry={() => void loadMessages()}
          />

          <form className="coordinator-composer" onSubmit={(event) => void submit(event)}>
            <label className="sr-only" htmlFor="coordinator-composer">
              给 Coordinator 的消息
            </label>
            <textarea
              id="coordinator-composer"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={
                !hasWrite
                  ? '当前角色或会话是只读，不能发送请求'
                  : hasActive
                    ? '上一条请求仍在处理中…'
                    : '描述你要 Coordinator 完成的工作；⌘/Ctrl + Enter 发送'
              }
              disabled={!hasWrite || hasActive || sending}
              rows={3}
              maxLength={20_000}
            />
            <div className="coordinator-composer-foot">
              <span className="readonly-note">
                {!hasWrite
                  ? '只读角色不能发送请求。'
                  : hasActive
                    ? '同一 Coordinator 同时只允许一个活跃运行。'
                    : 'Enter 换行；⌘/Ctrl + Enter 发送。'}
              </span>
              <button
                className="primary"
                type="submit"
                disabled={!hasWrite || hasActive || sending || draft.trim() === ''}
              >
                {sending ? '发送中…' : '发送请求'}
              </button>
            </div>
            {composeError === null ? null : (
              <InlineNotice tone="error" role="alert">
                {composeError}
              </InlineNotice>
            )}
          </form>
        </section>

        <aside className="coordinator-side" aria-label="Coordinator 运行与设置">
          <section className="coordinator-card" aria-labelledby="coordinator-run-title">
            <div className="coordinator-card-head">
              <h3 id="coordinator-run-title">运行详情</h3>
              {selectedRun === null ? null : (
                <button
                  className="link-button"
                  type="button"
                  onClick={() => void loadSnapshot()}
                  disabled={actionBusy}
                >
                  重新读取
                </button>
              )}
            </div>

            {selectedRun === null ? (
              <EmptyBlock
                icon="◌"
                title="还没有运行"
                description="发送第一条请求后，运行状态、耗时、工具摘要和结果引用会显示在这里。"
              />
            ) : (
              <div className="coordinator-run-card" data-run-status={selectedStatus}>
                <div className="coordinator-run-head">
                  <span
                    className={`coordinator-status coordinator-status-${statusMeta.tone}`}
                    data-testid="coordinator-run-status"
                  >
                    {statusMeta.label}
                  </span>
                  <span className="coordinator-run-time">
                    {sourceLabel(selectedRun.sourceKind)} · {formatRunTime(selectedRun.createdAt)}
                  </span>
                </div>
                <p className="coordinator-run-hint">{statusMeta.hint}</p>
                <dl className="coordinator-run-facts">
                  <div>
                    <dt>运行</dt>
                    <dd title={selectedRun.id}>{shortId(selectedRun.id)}</dd>
                  </div>
                  <div>
                    <dt>耗时</dt>
                    <dd>
                      {formatDuration(runElapsedMs(selectedRun, clock))}
                      {isTerminalRunStatus(selectedRun.status) ? '' : '（进行中）'}
                    </dd>
                  </div>
                  <div>
                    <dt>来源</dt>
                    <dd>{sourceLabel(selectedRun.sourceKind)}</dd>
                  </div>
                  <div>
                    <dt>确认事件</dt>
                    <dd>{selectedRun.lastConfirmedEvent ?? '—'}</dd>
                  </div>
                </dl>

                {runErrorText(selectedRun) === null ? null : (
                  <InlineNotice tone="error" role="alert">
                    错误：<code>{runErrorText(selectedRun)}</code>
                  </InlineNotice>
                )}

                {selectedRun.status === 'waiting' ? (
                  <InlineNotice tone="warning" role="status">
                    运行正在等待用户决定。当前里程碑不提供逐工具审批；本页只允许取消。
                  </InlineNotice>
                ) : null}
                {selectedRun.status === 'unknown' ? (
                  <InlineNotice tone="warning" role="status">
                    运行状态未知，应用正在与运行端对账。对账完成前不能发起新运行。
                  </InlineNotice>
                ) : null}

                <div className="coordinator-run-actions">
                  {canCancelRun(selectedRun) && canWrite ? (
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => void cancelSelected()}
                      disabled={!cancelAllowed}
                    >
                      {actionBusy ? '处理中…' : '取消运行'}
                    </button>
                  ) : null}
                  {(selectedRun.status === 'failed' || selectedRun.status === 'cancelled') &&
                  hasWrite ? (
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => void retrySelected()}
                      disabled={!retryAllowed}
                      title={
                        hasAnotherActive
                          ? '另一个运行仍在处理中，暂不能重试'
                          : undefined
                      }
                    >
                      {actionBusy ? '处理中…' : '重试'}
                    </button>
                  ) : null}
                  {!canWrite &&
                  (canCancelRun(selectedRun) ||
                    selectedRun.status === 'failed' ||
                    selectedRun.status === 'cancelled') ? (
                    <span className="readonly-note">
                      当前角色或会话是只读，不能取消或重试运行。
                    </span>
                  ) : null}
                  {hasAnotherActive ? (
                    <span className="readonly-note">另一个运行仍在处理中，暂不能重试。</span>
                  ) : null}
                </div>

                <div className="coordinator-summary">
                  <h4>工具摘要</h4>
                  {tool === null ? (
                    <p className="readonly-note">运行尚未返回工具摘要。</p>
                  ) : (
                    <>
                      <p className="coordinator-tool-count">
                        调用 {tool.count} 次
                        {tool.failed > 0 ? ` · 失败 ${tool.failed} 次` : ' · 无失败工具'}
                      </p>
                      <ul className="coordinator-tool-list" aria-label="调用的工具">
                        {tool.names.map((name) => (
                          <li key={name}>
                            <code>{name}</code>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {usage === null ? null : <p className="readonly-note">{usage}</p>}
                </div>

                <div className="coordinator-results">
                  <h4>结果引用</h4>
                  {refCount === 0 && selectedRun.status === 'succeeded' ? (
                    <p className="readonly-note">本次运行没有返回任务、消息或固定文件引用。</p>
                  ) : null}
                  {taskIds.length > 0 ? (
                    <div className="coordinator-ref-group">
                      <span className="coordinator-ref-label">任务</span>
                      <ul>
                        {taskIds.map((id) => (
                          <li key={id}>
                            <a
                              href={`/tasks/${encodeURIComponent(id)}`}
                              title={id}
                              data-ref-kind="task"
                            >
                              任务 {shortId(id)}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {messageIds.length > 0 ? (
                    <div className="coordinator-ref-group">
                      <span className="coordinator-ref-label">消息</span>
                      <ul>
                        {messageIds.map((id) => (
                          <li key={id}>
                            <a
                              href={`/messages/${encodeURIComponent(
                                activeBinding.directRoomId,
                              )}?message=${encodeURIComponent(id)}`}
                              title={id}
                              data-ref-kind="message"
                            >
                              回复 {shortId(id)}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {fileRefs.length > 0 ? (
                    <div className="coordinator-ref-group">
                      <span className="coordinator-ref-label">固定文件</span>
                      <ul>
                        {fileRefs.map((id) => (
                          <li key={id}>
                            <CoordinatorFileRefLink projectId={projectId} fileRefId={id} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="readonly-note">本次运行没有固定文件引用。</p>
                  )}
                  {selectedRun.sourceMessageId !== null ? (
                    <div className="coordinator-ref-group">
                      <span className="coordinator-ref-label">触发消息</span>
                      <ul>
                        <li>
                          <a
                            href={`/messages/${encodeURIComponent(
                              activeBinding.directRoomId,
                            )}?message=${encodeURIComponent(selectedRun.sourceMessageId)}`}
                            title={selectedRun.sourceMessageId}
                          >
                            请求 {shortId(selectedRun.sourceMessageId)}
                          </a>
                        </li>
                      </ul>
                    </div>
                  ) : null}
                </div>
              </div>
            )}

            {ready.runs.length === 0 ? null : (
              <div className="coordinator-history">
                <h4>最近运行</h4>
                <ul className="coordinator-run-list" aria-label="最近运行">
                  {ready.runs.map((run) => (
                    <li key={run.id}>
                      <button
                        type="button"
                        className="coordinator-run-item"
                        aria-pressed={run.id === selectedRun?.id}
                        data-run-id={run.id}
                        data-run-status={run.status}
                        onClick={() => setSelectedRunId(run.id)}
                      >
                        <span
                          className={`coordinator-status coordinator-status-${
                            RUN_STATUS_META[run.status].tone
                          }`}
                        >
                          {RUN_STATUS_META[run.status].label}
                        </span>
                        <span>{sourceLabel(run.sourceKind)}</span>
                        <span className="coordinator-run-item-time">
                          {formatRunTime(run.createdAt)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="coordinator-card" aria-labelledby="coordinator-watch-title">
            <div className="coordinator-card-head">
              <h3 id="coordinator-watch-title">观察与群设置</h3>
            </div>
            <p className="readonly-note">
              观察只作用于项目群；私聊永远不会被观察。开启后从当前群头开始，不补跑历史消息。
              关闭后的新消息不再自动运行；同一消息区间只会产生一个运行。
            </p>
            {watchError === null ? null : (
              <InlineNotice tone="error" role="alert">
                {watchError}
              </InlineNotice>
            )}
            {project.rooms.length === 0 ? (
              <p className="readonly-note">暂无关联群，无法开启观察。</p>
            ) : (
              <ul className="coordinator-watch-list">
                {project.rooms.map((room) => {
                  const watch = ready.watches.find(
                    (candidate) => candidate.roomId === room.roomId,
                  );
                  const mode = watch?.mode ?? watchModes[room.roomId] ?? 'mentions';
                  const busy = watchBusyRoom === room.roomId;
                  return (
                    <li key={room.roomId} className="coordinator-watch-row">
                      <div className="coordinator-watch-room">
                        <strong>{room.title ?? `群 ${shortId(room.roomId)}`}</strong>
                        <span>
                          {watch === undefined
                            ? '未开启观察'
                            : `${watch.enabled ? '观察中' : '已停用'} · 游标 ${watch.lastEventSeq}`}
                        </span>
                      </div>
                      <div className="coordinator-watch-actions">
                        <label className="coordinator-watch-mode">
                          <span className="sr-only">观察模式</span>
                          <select
                            value={mode}
                            disabled={busy || !hasWrite}
                            onChange={(event) =>
                              setWatchModes((current) => ({
                                ...current,
                                [room.roomId]: event.target.value as CoordinatorWatchMode,
                              }))
                            }
                          >
                            <option value="mentions">仅 @ 提及</option>
                            <option value="digest">群消息摘要</option>
                          </select>
                        </label>
                        {watch?.enabled === true ? (
                          <button
                            type="button"
                            className="ghost"
                            disabled={busy || !hasWrite}
                            onClick={() => void toggleWatch(room.roomId, false, mode)}
                          >
                            停用观察
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="secondary"
                            disabled={busy || !hasWrite}
                            onClick={() => void toggleWatch(room.roomId, true, mode)}
                          >
                            开启观察
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {ready.watches.length === 0 ? (
              <p className="readonly-note">当前没有观察记录。</p>
            ) : null}
            <p className="readonly-note">
              只有发起 Coordinator 的本人可以修改观察开关；Coordinator 入群仍需要群管理员授权。
            </p>
          </section>
        </aside>
      </div>
    </section>
  );
}

function sameMessageIds(
  current: readonly NetworkMessage[],
  next: readonly NetworkMessage[],
): boolean {
  if (current.length !== next.length) return false;
  return current.every((message, index) => message.id === next[index]?.id);
}

function upsertRun(
  runs: readonly CoordinatorRun[],
  run: CoordinatorRun,
): readonly CoordinatorRun[] {
  const index = runs.findIndex((candidate) => candidate.id === run.id);
  if (index === -1) return [run, ...runs].slice(0, 20);
  const next = [...runs];
  next[index] = run;
  next.sort((left, right) => {
    const a = Date.parse(left.createdAt);
    const b = Date.parse(right.createdAt);
    return b - a;
  });
  return next;
}
