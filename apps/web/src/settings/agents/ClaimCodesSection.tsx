import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { InlineNotice, LoadingBlock } from '../../components/Feedback.tsx';
import {
  createClaimCode,
  listClaimCodes,
  revokeClaimCode,
  type AgentView,
  type ClaimCodeView,
} from '../../lib/agent-api.ts';
import {
  claimCodeStatusLabel,
  describeAgentError,
  formatDateTime,
  formatRelative,
  isArchived,
} from '../../lib/agent-rules.ts';

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly codes: readonly ClaimCodeView[] };

export function ClaimCodesSection({
  agent,
  refreshKey = 0,
  onChanged,
}: {
  readonly agent: AgentView;
  readonly refreshKey?: number;
  readonly onChanged: () => void;
}) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [revealed, setRevealed] = useState<{
    readonly code: string;
    readonly claimCode: ClaimCodeView;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ClaimCodeView | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const codes = await listClaimCodes(agent.id);
      setState({ kind: 'ready', codes });
    } catch (caught) {
      setState({ kind: 'error', message: describeAgentError(caught).message });
    }
  }, [agent.id, refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const issue = async () => {
    setBusy(true);
    setError(null);
    setCopyNotice(null);
    try {
      const result = await createClaimCode(agent.id);
      setRevealed({ code: result.code, claimCode: result.claimCode });
      await load();
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const confirmRevoke = async () => {
    if (revoking === null) return;
    setBusy(true);
    setError(null);
    try {
      await revokeClaimCode(agent.id, revoking.id);
      if (revealed?.claimCode.id === revoking.id) setRevealed(null);
      setRevoking(null);
      await load();
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (revealed === null) return;
    try {
      await navigator.clipboard.writeText(revealed.code);
      setCopyNotice('已复制。请粘贴到 Agent 侧的安全位置。');
    } catch {
      setCopyNotice('浏览器拒绝访问剪贴板，请手动选择并复制。');
    }
  };

  const canIssue = !isArchived(agent) && agent.status === 'active';

  return (
    <section className="panel" aria-labelledby="claims-title" data-testid="agent-claims">
      <div className="panel-head">
        <div>
          <h2 id="claims-title">认领码</h2>
          <p className="muted">
            一次性明文只在生成响应中返回一次；服务端只保存 SHA-256 摘要，之后无法回显。
          </p>
        </div>
        <button
          className="secondary"
          type="button"
          disabled={busy || !canIssue}
          title={
            isArchived(agent)
              ? '已归档的 Agent 不能生成认领码'
              : agent.status !== 'active'
                ? '恢复 Agent 后才能生成认领码'
                : '生成认领码'
          }
          onClick={() => void issue()}
        >
          {busy ? '处理中…' : '生成认领码'}
        </button>
      </div>

      {!canIssue ? (
        <InlineNotice tone="warning">
          {isArchived(agent)
            ? 'Agent 已归档，只能查看历史认领码，不能生成或撤销。'
            : 'Agent 当前不在运行状态；恢复后才能生成新的认领码。'}
        </InlineNotice>
      ) : null}

      {revealed === null ? null : (
        <div className="claim-reveal" role="status" data-testid="revealed-claim-code">
          <div className="claim-reveal-head">
            <strong>新认领码（仅本次显示）</strong>
            <span className="role">有效至 {formatDateTime(revealed.claimCode.expiresAt)}</span>
          </div>
          <code className="claim-code-value">{revealed.code}</code>
          <p className="field-hint">
            请立即交给 Agent 侧，用其 Logto M2M 身份调用认领接口。关闭或刷新页面后无法再次查看；
            生成新码会让旧的活动码失效。
          </p>
          <div className="inline-actions">
            <button className="secondary" type="button" onClick={() => void copy()}>
              复制
            </button>
            <button className="ghost" type="button" onClick={() => setRevealed(null)}>
              我已保存，关闭
            </button>
          </div>
          {copyNotice === null ? null : <p className="field-hint">{copyNotice}</p>}
        </div>
      )}

      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}

      {state.kind === 'loading' ? <LoadingBlock label="正在读取认领码…" compact /> : null}
      {state.kind === 'error' ? (
        <InlineNotice tone="error" role="alert">
          {state.message}
          <button type="button" className="link-button" onClick={() => void load()}>
            重试
          </button>
        </InlineNotice>
      ) : null}
      {state.kind === 'ready' && state.codes.length === 0 ? (
        <p className="section-note">还没有认领码。生成后 Agent 才能绑定第一个设备。</p>
      ) : null}
      {state.kind === 'ready' && state.codes.length > 0 ? (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>状态</th>
                <th>创建</th>
                <th>到期</th>
                <th>使用/撤销</th>
                <th>创建者</th>
                <th aria-label="操作" />
              </tr>
            </thead>
            <tbody>
              {state.codes.map((code) => (
                <tr key={code.id} data-testid={`claim-code-${code.id}`}>
                  <td>
                    <span className={`claim-code-state claim-code-${code.status}`}>
                      {claimCodeStatusLabel(code.status)}
                    </span>
                  </td>
                  <td>{formatDateTime(code.createdAt)}</td>
                  <td>{formatDateTime(code.expiresAt)}</td>
                  <td>
                    {code.usedAt !== null
                      ? `使用于 ${formatDateTime(code.usedAt)}`
                      : code.revokedAt !== null
                        ? `撤销于 ${formatDateTime(code.revokedAt)}`
                        : `剩余 ${formatRelative(code.expiresAt)}`}
                  </td>
                  <td>
                    <code>{code.createdByUserId.slice(0, 8)}</code>
                  </td>
                  <td>
                    {code.status === 'active' && !isArchived(agent) ? (
                      <button
                        type="button"
                        className="danger-link"
                        disabled={busy}
                        onClick={() => setRevoking(code)}
                      >
                        撤销
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {revoking === null ? null : (
        <ConfirmDialog
          title="撤销认领码？"
          eyebrow="认领码"
          description="撤销后这个一次性码不能再被兑换。已经认领的 Agent 身份与设备不受影响。"
          confirmLabel="撤销认领码"
          busy={busy}
          error={error}
          onConfirm={() => void confirmRevoke()}
          onClose={() => {
            if (!busy) setRevoking(null);
          }}
        />
      )}
    </section>
  );
}
