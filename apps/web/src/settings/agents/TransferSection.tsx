import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { InlineNotice, LoadingBlock } from '../../components/Feedback.tsx';
import type { MeResponse } from '../../lib/api.ts';
import {
  acceptTransferRequest,
  cancelTransferRequest,
  createTransferRequest,
  listOrganizationPeople,
  listTransferRequests,
  rejectTransferRequest,
  type AgentTransferView,
  type AgentView,
  type OrganizationPersonView,
} from '../../lib/agent-api.ts';
import {
  canOwnerAct,
  describeAgentError,
  formatDateTime,
  formatRelative,
  isArchived,
  shortId,
  transferStatusLabel,
} from '../../lib/agent-rules.ts';

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly transfers: readonly AgentTransferView[] };

type PendingAction =
  | { readonly kind: 'create'; readonly targetUserId: string }
  | { readonly kind: 'cancel'; readonly transfer: AgentTransferView }
  | { readonly kind: 'accept'; readonly transfer: AgentTransferView }
  | { readonly kind: 'reject'; readonly transfer: AgentTransferView };

export function TransferSection({
  agent,
  me,
  refreshKey = 0,
  onChanged,
}: {
  readonly agent: AgentView;
  readonly me: MeResponse;
  readonly refreshKey?: number;
  readonly onChanged: () => void;
}) {
  const owner = canOwnerAct(agent) && !isArchived(agent);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [people, setPeople] = useState<readonly OrganizationPersonView[]>([]);
  const [target, setTarget] = useState('');
  const [manualId, setManualId] = useState('');
  const [action, setAction] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const transfers = await listTransferRequests(agent.id);
      setState({ kind: 'ready', transfers });
    } catch (caught) {
      setState({ kind: 'error', message: describeAgentError(caught).message });
    }
  }, [agent.id, refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    void listOrganizationPeople()
      .then((rows) => {
        if (!cancelled) setPeople(rows);
      })
      .catch(() => {
        if (!cancelled) setPeople([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const candidates = useMemo(
    () => people.filter((person) => person.userId !== agent.owner?.userId),
    [people, agent.owner],
  );

  const pending = state.kind === 'ready'
    ? state.transfers.find((transfer) => transfer.status === 'pending') ?? null
    : null;

  const chooseTarget = (userId: string) => {
    if (!UUID.test(userId)) {
      setError('请输入完整的组织成员 User ID（UUID）。');
      return;
    }
    setError(null);
    setAction({ kind: 'create', targetUserId: userId });
  };

  const run = async () => {
    if (action === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (action.kind === 'create') {
        await createTransferRequest(agent.id, action.targetUserId);
        setNotice('移交请求已创建，等待目标人类接受。');
        setTarget('');
        setManualId('');
      } else if (action.kind === 'cancel') {
        await cancelTransferRequest(agent.id, action.transfer.id);
        setNotice('移交请求已取消。');
      } else if (action.kind === 'accept') {
        await acceptTransferRequest(agent.id, action.transfer.id);
        setNotice('已接受移交，你现在是 Owner。');
      } else {
        await rejectTransferRequest(agent.id, action.transfer.id);
        setNotice('已拒绝移交。');
      }
      setAction(null);
      await load();
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="transfer-title" data-testid="agent-transfers">
      <div className="panel-head">
        <div>
          <h2 id="transfer-title">所有权移交</h2>
          <p className="muted">
            双向确认：当前 Owner 发起，目标人类接受后生效。接受会让旧 Owner/Manager、旧身份、设备、连接与认领码失效。
          </p>
        </div>
      </div>

      {owner && pending === null ? (
        <div className="manager-add">
          <div className="manager-add-row">
            <label className="inline-select">
              <span>目标人类</span>
              <select
                value={target}
                disabled={busy}
                onChange={(event) => setTarget(event.target.value)}
              >
                <option value="">选择组织内的人类成员</option>
                {candidates.map((person) => (
                  <option key={person.userId} value={person.userId}>
                    {person.displayName}（{shortId(person.userId)}）
                  </option>
                ))}
              </select>
            </label>
            <button
              className="secondary"
              type="button"
              disabled={busy || target === ''}
              onClick={() => chooseTarget(target)}
            >
              发起移交
            </button>
          </div>
          <div className="manager-add-row">
            <label className="filter-search">
              <span className="sr-only">手动输入目标 Owner 的 User ID</span>
              <input
                type="text"
                value={manualId}
                placeholder="或直接输入目标人类 User ID"
                disabled={busy}
                onChange={(event) => setManualId(event.target.value)}
              />
            </label>
            <button
              className="ghost"
              type="button"
              disabled={busy || manualId.trim() === ''}
              onClick={() => chooseTarget(manualId.trim())}
            >
              按 ID 发起
            </button>
          </div>
        </div>
      ) : null}

      {!owner && pending === null ? (
        <p className="section-note">只有当前 Owner 可以发起移交。</p>
      ) : null}

      {pending !== null ? (
        <div className="pending-transfer" data-testid="pending-transfer">
          <div>
            <strong>待接受：{pending.toOwnerDisplayName}</strong>
            <p className="muted">
              发起于 {formatDateTime(pending.requestedAt)} · 到期{' '}
              {formatDateTime(pending.expiresAt)}（{formatRelative(pending.expiresAt)}）
            </p>
          </div>
          <div className="inline-actions">
            {pending.toOwnerUserId === me.user.id ? (
              <>
                <button
                  className="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setAction({ kind: 'reject', transfer: pending });
                  }}
                >
                  拒绝
                </button>
                <button
                  className="primary"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setAction({ kind: 'accept', transfer: pending });
                  }}
                >
                  接受
                </button>
              </>
            ) : null}
            {pending.fromOwnerUserId === me.user.id ? (
              <button
                className="danger-link"
                type="button"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setAction({ kind: 'cancel', transfer: pending });
                }}
              >
                取消移交
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}
      {notice === null ? null : (
        <InlineNotice tone="info" role="status">
          {notice}
        </InlineNotice>
      )}

      {state.kind === 'loading' ? <LoadingBlock label="正在读取移交记录…" compact /> : null}
      {state.kind === 'error' ? (
        <InlineNotice tone="error" role="alert">
          {state.message}
          <button type="button" className="link-button" onClick={() => void load()}>
            重试
          </button>
        </InlineNotice>
      ) : null}
      {state.kind === 'ready' && state.transfers.length === 0 ? (
        <p className="section-note">还没有移交记录。</p>
      ) : null}
      {state.kind === 'ready' && state.transfers.length > 0 ? (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>状态</th>
                <th>从</th>
                <th>到</th>
                <th>发起</th>
                <th>到期</th>
                <th>处理</th>
              </tr>
            </thead>
            <tbody>
              {state.transfers.map((transfer) => (
                <tr key={transfer.id} data-testid={`transfer-${transfer.id}`}>
                  <td>
                    <span className={`transfer-state transfer-${transfer.status}`}>
                      {transferStatusLabel(transfer.status)}
                    </span>
                  </td>
                  <td>{transfer.fromOwnerDisplayName}</td>
                  <td>{transfer.toOwnerDisplayName}</td>
                  <td>{formatDateTime(transfer.requestedAt)}</td>
                  <td>{formatDateTime(transfer.expiresAt)}</td>
                  <td>{formatDateTime(transfer.resolvedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {action === null ? null : (
        <ConfirmDialog
          title={
            action.kind === 'create'
              ? '发起 Agent 移交？'
              : action.kind === 'cancel'
                ? '取消移交？'
                : action.kind === 'accept'
                  ? '接受 Agent 移交？'
                  : '拒绝 Agent 移交？'
          }
          eyebrow="所有权移交"
          description={
            action.kind === 'create' ? (
              <>
                目标人类必须接受后才会生效。届时：
                <ul className="confirm-list">
                  <li>你不再是 Owner，所有 Manager 关系被撤销。</li>
                  <li>旧身份绑定、Agent 设备、连接与认领码全部失效。</li>
                  <li>未完成投递取消，新 Owner 需要重新生成认领码。</li>
                </ul>
              </>
            ) : action.kind === 'cancel' ? (
              '取消后目标人类将看不到这条移交，Agent 所有权保持不变。'
            ) : action.kind === 'accept' ? (
              '接受后你会成为 Owner，旧管理关系、身份、设备和认领码全部失效。'
            ) : (
              '拒绝后 Agent 所有权保持不变。'
            )
          }
          confirmLabel={
            action.kind === 'create'
              ? '确认发起'
              : action.kind === 'cancel'
                ? '确认取消'
                : action.kind === 'accept'
                  ? '确认接受'
                  : '确认拒绝'
          }
          tone={action.kind === 'reject' ? 'primary' : 'danger'}
          busy={busy}
          error={error}
          onConfirm={() => void run()}
          onClose={() => {
            if (!busy) setAction(null);
          }}
        />
      )}
    </section>
  );
}
