import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import {
  EmptyBlock,
  ErrorBlock,
  InlineNotice,
  LoadingBlock,
} from '../../components/Feedback.tsx';
import type { MeResponse } from '../../lib/api.ts';
import {
  acceptTransferRequest,
  listAgents,
  listIncomingTransfers,
  rejectTransferRequest,
  type AgentView,
  type IncomingAgentTransferView,
} from '../../lib/agent-api.ts';
import {
  claimStatusMeta,
  describeAgentError,
  formatDateTime,
  formatRelative,
  roleLabel,
  shortId,
  stateMeta,
} from '../../lib/agent-rules.ts';
import { SettingsShell } from '../SettingsShell.tsx';
import { AgentCreateDialog } from './AgentCreateDialog.tsx';

type ListState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly status: number | null;
    }
  | { readonly kind: 'ready'; readonly agents: readonly AgentView[] };

type Decision = {
  readonly item: IncomingAgentTransferView;
  readonly action: 'accept' | 'reject';
};

export function AgentsPage({ me }: { readonly me: MeResponse }) {
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [incoming, setIncoming] = useState<readonly IncomingAgentTransferView[]>([]);
  const [incomingError, setIncomingError] = useState<string | null>(null);
  const [scope, setScope] = useState<'all' | 'owner' | 'manager'>('all');
  const [includeArchived, setIncludeArchived] = useState(true);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const canWrite = me.scopes.includes('network:write');

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setState({ kind: 'loading' });
      const [agentsResult, incomingResult] = await Promise.allSettled([
        listAgents({ scope, includeArchived }),
        listIncomingTransfers(),
      ]);

      if (agentsResult.status === 'fulfilled') {
        setState({ kind: 'ready', agents: agentsResult.value });
      } else {
        const described = describeAgentError(agentsResult.reason);
        setState({ kind: 'error', message: described.message, status: described.status });
      }

      if (incomingResult.status === 'fulfilled') {
        setIncoming(incomingResult.value);
        setIncomingError(null);
      } else {
        setIncomingError(describeAgentError(incomingResult.reason).message);
      }
    },
    [scope, includeArchived],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const agents = state.kind === 'ready' ? state.agents : [];
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (term === '') return agents;
    return agents.filter(
      (agent) =>
        agent.displayName.toLowerCase().includes(term) ||
        (agent.owner?.displayName ?? '').toLowerCase().includes(term) ||
        agent.managers.some((manager) =>
          manager.displayName.toLowerCase().includes(term),
        ),
    );
  }, [agents, search]);

  const submitDecision = async () => {
    if (decision === null) return;
    setDeciding(true);
    setDecisionError(null);
    try {
      if (decision.action === 'accept') {
        await acceptTransferRequest(decision.item.transfer.agentId, decision.item.transfer.id);
        setNotice(`已接受「${decision.item.agentDisplayName}」的移交，你现在是 Owner。`);
      } else {
        await rejectTransferRequest(decision.item.transfer.agentId, decision.item.transfer.id);
        setNotice(`已拒绝「${decision.item.agentDisplayName}」的移交。`);
      }
      setDecision(null);
      await load(true);
    } catch (caught) {
      setDecisionError(describeAgentError(caught).message);
    } finally {
      setDeciding(false);
    }
  };

  return (
    <SettingsShell me={me} section="agents">
      <header className="settings-head settings-head-row">
        <div>
          <p className="eyebrow">Agents</p>
          <h1>Agent 托管</h1>
          <p className="muted">
            列表只返回你是 owner 或 manager 的 Agent。认领码明文只在生成时显示一次；
            禁用、归档与移交会撤销旧身份和设备。
          </p>
        </div>
        <button
          className="primary"
          type="button"
          disabled={!canWrite || me.organization === null}
          title={
            me.organization === null
              ? '当前账号没有组织'
              : canWrite
                ? '新建 Agent'
                : '当前会话缺少 network:write scope'
          }
          onClick={() => setCreating(true)}
          data-testid="create-agent"
        >
          新建 Agent
        </button>
      </header>

      {me.organization === null ? (
        <InlineNotice tone="warning">
          当前账号没有活跃组织，无法创建或管理 Agent。请先完成组织成员关系同步。
        </InlineNotice>
      ) : null}

      {notice === null ? null : (
        <InlineNotice tone="info" role="status">
          {notice}
          <button type="button" className="link-button" onClick={() => setNotice(null)}>
            知道了
          </button>
        </InlineNotice>
      )}

      {incomingError === null ? null : (
        <InlineNotice tone="error" role="alert">
          待确认移交读取失败：{incomingError}
        </InlineNotice>
      )}

      {incoming.length > 0 ? (
        <section className="panel incoming-panel" aria-labelledby="incoming-title">
          <div className="panel-head">
            <div>
              <h2 id="incoming-title">待我确认的移交（{incoming.length}）</h2>
              <p className="muted">
                接受后你会成为 Owner，旧 Owner/Manager、旧身份、设备和未完成投递会被撤销。
              </p>
            </div>
          </div>
          <ul className="incoming-list">
            {incoming.map((item) => (
              <li key={item.transfer.id} data-testid={`incoming-transfer-${item.transfer.id}`}>
                <div>
                  <strong>{item.agentDisplayName}</strong>
                  <p className="muted">
                    来自 {item.transfer.fromOwnerDisplayName} · 到期{' '}
                    {formatDateTime(item.transfer.expiresAt)}（
                    {formatRelative(item.transfer.expiresAt)}）
                  </p>
                </div>
                <div className="inline-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setDecisionError(null);
                      setDecision({ item, action: 'reject' });
                    }}
                  >
                    拒绝
                  </button>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      setDecisionError(null);
                      setDecision({ item, action: 'accept' });
                    }}
                  >
                    接受
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="agent-list-title">
        <div className="panel-head">
          <div>
            <h2 id="agent-list-title">可管理 Agent</h2>
            <p className="muted">
              共 {agents.length} 个{state.kind === 'ready' ? `，当前显示 ${filtered.length} 个` : ''}。
            </p>
          </div>
          <button className="ghost" type="button" onClick={() => void load(true)}>
            刷新
          </button>
        </div>

        <div className="filter-row">
          <label className="inline-select">
            <span>范围</span>
            <select
              value={scope}
              onChange={(event) => {
                setScope(event.target.value as 'all' | 'owner' | 'manager');
              }}
            >
              <option value="all">全部管理关系</option>
              <option value="owner">仅 Owner</option>
              <option value="manager">仅 Manager</option>
            </select>
          </label>
          <label className="inline-check">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(event) => setIncludeArchived(event.target.checked)}
            />
            包含已归档
          </label>
          <label className="filter-search">
            <span className="sr-only">搜索 Agent</span>
            <input
              type="search"
              value={search}
              placeholder="按 Agent、Owner 或 Manager 搜索"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>

        {state.kind === 'loading' ? <LoadingBlock label="正在读取 Agent…" /> : null}

        {state.kind === 'error' ? (
          <ErrorBlock
            title={state.status === 403 ? '无权查看 Agents' : 'Agent 列表加载失败'}
            message={state.message}
            onRetry={() => void load()}
          >
            {state.status === 401 ? (
              <a className="ghost button-link" href="/auth/login">
                重新登录
              </a>
            ) : null}
          </ErrorBlock>
        ) : null}

        {state.kind === 'ready' && filtered.length === 0 ? (
          <EmptyBlock
            icon="◈"
            title={agents.length === 0 ? '还没有可管理的 Agent' : '没有匹配的 Agent'}
            description={
              agents.length === 0
                ? '创建第一个 Agent 后，可以生成认领码、管理设备并移交所有权。'
                : '清除搜索词或调整范围筛选后再试。'
            }
          >
            {agents.length === 0 && canWrite ? (
              <button className="primary" type="button" onClick={() => setCreating(true)}>
                新建 Agent
              </button>
            ) : null}
          </EmptyBlock>
        ) : null}

        {state.kind === 'ready' && filtered.length > 0 ? (
          <ul className="agent-list">
            {filtered.map((agent) => {
              const meta = stateMeta(agent);
              const claim = claimStatusMeta(agent.claimStatus);
              return (
                <li
                  key={agent.id}
                  className={`agent-card state-border-${meta.tone}`}
                  data-testid={`agent-card-${agent.id}`}
                >
                  <div className="agent-card-main">
                    <div className="agent-card-title">
                      <a href={`/settings/agents/${agent.id}`}>
                        <strong>{agent.displayName}</strong>
                      </a>
                      <span className="kind-chip">Agent</span>
                      <span className={`agent-state state-${meta.tone}`} title={meta.hint}>
                        {meta.label}
                      </span>
                      <span className="role role-agent">{roleLabel(agent.myRole)}</span>
                    </div>
                    <p className="muted agent-card-description">
                      {agent.description === null || agent.description.trim() === ''
                        ? '暂无描述'
                        : agent.description}
                    </p>
                    <dl className="agent-card-meta">
                      <div>
                        <dt>Owner</dt>
                        <dd>{agent.owner?.displayName ?? '未设置'}</dd>
                      </div>
                      <div>
                        <dt>Manager</dt>
                        <dd>
                          {agent.managers.length === 0
                            ? '无'
                            : agent.managers.map((manager) => manager.displayName).join('、')}
                        </dd>
                      </div>
                      <div>
                        <dt>设备</dt>
                        <dd>{agent.deviceCount ?? '—'} 台活跃</dd>
                      </div>
                      <div>
                        <dt>认领</dt>
                        <dd title={claim.hint}>{claim.label}</dd>
                      </div>
                      <div>
                        <dt>更新</dt>
                        <dd>{formatDateTime(agent.updatedAt)}</dd>
                      </div>
                      <div>
                        <dt>ID</dt>
                        <dd>
                          <code>{shortId(agent.id)}</code>
                        </dd>
                      </div>
                    </dl>
                  </div>
                  <div className="agent-card-actions">
                    <a className="secondary button-link" href={`/settings/agents/${agent.id}`}>
                      管理
                    </a>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>

      {creating ? (
        <AgentCreateDialog
          onClose={() => setCreating(false)}
          onCreated={(agentId) => {
            window.location.assign(`/settings/agents/${agentId}`);
          }}
        />
      ) : null}

      {decision === null ? null : (
        <ConfirmDialog
          title={decision.action === 'accept' ? '接受 Agent 移交？' : '拒绝 Agent 移交？'}
          eyebrow="所有权移交"
          description={
            decision.action === 'accept' ? (
              <>
                你将接手 <strong>{decision.item.agentDisplayName}</strong>。接受后：
                <ul className="confirm-list">
                  <li>你会成为唯一 Owner；旧 Owner/Manager 管理关系全部撤销。</li>
                  <li>旧身份绑定、Agent 设备、连接与认领码全部失效。</li>
                  <li>未完成的投递会被取消，Agent 需要用新身份重新认领设备。</li>
                </ul>
              </>
            ) : (
              <>
                拒绝后 <strong>{decision.item.agentDisplayName}</strong> 仍归{' '}
                {decision.item.transfer.fromOwnerDisplayName} 所有，你不会获得任何权限。
              </>
            )
          }
          confirmLabel={decision.action === 'accept' ? '确认接受' : '确认拒绝'}
          tone={decision.action === 'accept' ? 'danger' : 'primary'}
          busy={deciding}
          error={decisionError}
          onConfirm={() => void submitDecision()}
          onClose={() => {
            if (!deciding) setDecision(null);
          }}
        />
      )}
    </SettingsShell>
  );
}
