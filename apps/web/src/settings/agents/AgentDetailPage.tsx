import { useCallback, useEffect, useState } from 'react';
import { EmptyBlock, ErrorBlock, InlineNotice, LoadingBlock } from '../../components/Feedback.tsx';
import { UserAvatar } from '../../components/AppHeader.tsx';
import type { MeResponse } from '../../lib/api.ts';
import { getAgent, type AgentView } from '../../lib/agent-api.ts';
import {
  claimStatusMeta,
  describeAgentError,
  formatDateTime,
  isArchived,
  roleLabel,
  shortId,
  stateMeta,
} from '../../lib/agent-rules.ts';
import { SettingsShell } from '../SettingsShell.tsx';
import { AgentConfigSection } from './AgentConfigSection.tsx';
import { AgentDevicesSection } from './AgentDevicesSection.tsx';
import { AuditSection } from './AuditSection.tsx';
import { ClaimCodesSection } from './ClaimCodesSection.tsx';
import { LifecycleSection } from './LifecycleSection.tsx';
import { ManagerSection } from './ManagerSection.tsx';
import { TransferSection } from './TransferSection.tsx';

type State =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly status: number | null;
    }
  | { readonly kind: 'ready'; readonly agent: AgentView };

export function AgentDetailPage({
  me,
  agentId,
}: {
  readonly me: MeResponse;
  readonly agentId: string;
}) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setState({ kind: 'loading' });
      try {
        const agent = await getAgent(agentId);
        setState({ kind: 'ready', agent });
      } catch (caught) {
        if (silent) return;
        const described = describeAgentError(caught);
        setState({ kind: 'error', message: described.message, status: described.status });
      }
    },
    [agentId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    setRevision((value) => value + 1);
    void load(true);
  }, [load]);

  const setAgent = (agent: AgentView) => {
    setState({ kind: 'ready', agent });
    setRevision((value) => value + 1);
    setNotice('配置已更新。');
  };

  return (
    <SettingsShell me={me} section="agents">
      <nav className="breadcrumb" aria-label="面包屑">
        <a href="/settings">设置</a>
        <span aria-hidden="true">/</span>
        <a href="/settings/agents">Agents</a>
        <span aria-hidden="true">/</span>
        <span>{state.kind === 'ready' ? state.agent.displayName : 'Agent'}</span>
      </nav>

      {state.kind === 'loading' ? <LoadingBlock label="正在打开 Agent…" /> : null}

      {state.kind === 'error' ? (
        <ErrorBlock
          title={
            state.status === 403
              ? '你不是这个 Agent 的 Owner/Manager'
              : state.status === 404
                ? 'Agent 不存在或无权访问'
                : 'Agent 加载失败'
          }
          message={
            state.status === 403 || state.status === 404
              ? '直接访问链接不会授予权限。请确认你已被设为该 Agent 的 Owner 或 Manager。'
              : state.message
          }
          onRetry={() => void load()}
        >
          <a className="ghost button-link" href="/settings/agents">
            返回 Agent 列表
          </a>
        </ErrorBlock>
      ) : null}

      {state.kind === 'ready' ? (
        <>
          <header className="agent-detail-head">
            <div className="agent-detail-identity">
              <UserAvatar name={state.agent.displayName} url={state.agent.avatarUrl} />
              <div>
                <div className="agent-detail-title">
                  <h1>{state.agent.displayName}</h1>
                  <span className="kind-chip">Agent</span>
                  <span
                    className={`agent-state state-${stateMeta(state.agent).tone}`}
                    title={stateMeta(state.agent).hint}
                  >
                    {stateMeta(state.agent).label}
                  </span>
                  <span className="role role-agent">{roleLabel(state.agent.myRole)}</span>
                </div>
                <p className="muted">
                  {state.agent.description === null || state.agent.description.trim() === ''
                    ? '暂无描述'
                    : state.agent.description}
                </p>
              </div>
            </div>
            <div className="inline-actions">
              <button className="ghost" type="button" onClick={refresh}>
                刷新
              </button>
              <a className="ghost button-link" href="/settings/agents">
                返回列表
              </a>
            </div>
          </header>

          {isArchived(state.agent) ? (
            <InlineNotice tone="warning">
              该 Agent 已归档，页面为只读。历史审计与设备记录仍可查看。
            </InlineNotice>
          ) : null}
          {state.agent.status === 'disabled' ? (
            <InlineNotice tone="error">
              该 Agent 已禁用。旧 token、设备、连接与认领码均已失效；恢复后需要重新认领。
            </InlineNotice>
          ) : null}
          {state.agent.suspendedAt !== null && state.agent.status === 'active' ? (
            <InlineNotice tone="warning">
              该 Agent 已暂停。身份与设备保留，但任务/消息投递暂停。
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

          <section className="panel agent-overview" aria-labelledby="overview-title">
            <div className="panel-head">
              <div>
                <h2 id="overview-title">概览</h2>
                <p className="muted">Owner/Manager 可见的管理范围与认领状态。</p>
              </div>
              <span className={`claim-summary claim-${state.agent.claimStatus}`}>
                {claimStatusMeta(state.agent.claimStatus).label}
              </span>
            </div>
            <dl className="meta-list">
              <div>
                <dt>Agent ID</dt>
                <dd>
                  <code>{state.agent.id}</code>
                </dd>
              </div>
              <div>
                <dt>Owner</dt>
                <dd>{state.agent.owner?.displayName ?? '未设置'}</dd>
              </div>
              <div>
                <dt>Manager</dt>
                <dd>
                  {state.agent.managers.length === 0
                    ? '无'
                    : state.agent.managers.map((manager) => manager.displayName).join('、')}
                </dd>
              </div>
              <div>
                <dt>活跃设备</dt>
                <dd>
                  {state.agent.deviceCount ?? '—'} 台{' '}
                  <a href={`/settings/devices?agentId=${state.agent.id}`}>查看设备</a>
                </dd>
              </div>
              <div>
                <dt>认领状态</dt>
                <dd>{claimStatusMeta(state.agent.claimStatus).hint}</dd>
              </div>
              <div>
                <dt>Runtime</dt>
                <dd>
                  {state.agent.profile.runtimeKind}
                  {state.agent.profile.runtimeRef === null
                    ? ''
                    : ` · ${state.agent.profile.runtimeRef}`}
                </dd>
              </div>
              <div>
                <dt>创建 / 更新</dt>
                <dd>
                  {formatDateTime(state.agent.createdAt)} / {formatDateTime(state.agent.updatedAt)}
                </dd>
              </div>
              <div>
                <dt>ID 短码</dt>
                <dd>
                  <code>{shortId(state.agent.id)}</code>
                </dd>
              </div>
            </dl>
          </section>

          <LifecycleSection agent={state.agent} onChanged={refresh} />
          <AgentConfigSection agent={state.agent} onUpdated={setAgent} />
          <ManagerSection agent={state.agent} onChanged={refresh} />
          <ClaimCodesSection
            agent={state.agent}
            refreshKey={revision}
            onChanged={refresh}
          />
          <TransferSection
            agent={state.agent}
            me={me}
            refreshKey={revision}
            onChanged={refresh}
          />
          <AgentDevicesSection
            agent={state.agent}
            refreshKey={revision}
            onChanged={refresh}
          />
          <AuditSection agentId={state.agent.id} refreshKey={revision} />
        </>
      ) : null}

      {state.kind === 'ready' && state.agent.myRole === 'self' ? (
        <EmptyBlock
          icon="◈"
          title="Agent 自身没有管理权限"
          description="Agent 身份只能读取自身资料；生命周期与设备管理只对 Owner/Manager 开放。"
        />
      ) : null}
    </SettingsShell>
  );
}
