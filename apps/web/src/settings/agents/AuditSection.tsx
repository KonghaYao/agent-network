import { useCallback, useEffect, useState } from 'react';
import { InlineNotice, LoadingBlock } from '../../components/Feedback.tsx';
import { listAgentAudit, type AgentAuditEntry } from '../../lib/agent-api.ts';
import { auditActionLabel, describeAgentError, formatDateTime } from '../../lib/agent-rules.ts';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly entries: readonly AgentAuditEntry[] };

export function AuditSection({
  agentId,
  refreshKey = 0,
}: {
  readonly agentId: string;
  readonly refreshKey?: number;
}) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const entries = await listAgentAudit(agentId, 20);
      setState({ kind: 'ready', entries });
    } catch (caught) {
      setState({ kind: 'error', message: describeAgentError(caught).message });
    }
  }, [agentId, refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="panel" aria-labelledby="audit-title" data-testid="agent-audit">
      <div className="panel-head">
        <div>
          <h2 id="audit-title">审计记录</h2>
          <p className="muted">最近 20 条 Agent 管理动作。只显示动作与操作者，不展示凭据。</p>
        </div>
        <button className="ghost" type="button" onClick={() => void load()}>
          刷新
        </button>
      </div>

      {state.kind === 'loading' ? <LoadingBlock label="正在读取审计…" compact /> : null}
      {state.kind === 'error' ? (
        <InlineNotice tone="error" role="alert">
          {state.message}
          <button type="button" className="link-button" onClick={() => void load()}>
            重试
          </button>
        </InlineNotice>
      ) : null}
      {state.kind === 'ready' && state.entries.length === 0 ? (
        <p className="section-note">还没有审计记录。</p>
      ) : null}
      {state.kind === 'ready' && state.entries.length > 0 ? (
        <ol className="audit-list">
          {state.entries.map((entry) => (
            <li key={entry.id}>
              <div className="audit-main">
                <strong>{auditActionLabel(entry.action)}</strong>
                <span className="kind-chip">{entry.result}</span>
              </div>
              <p className="muted">
                {entry.actorDisplayName ?? '系统/未知操作者'} · {formatDateTime(entry.createdAt)}
              </p>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
