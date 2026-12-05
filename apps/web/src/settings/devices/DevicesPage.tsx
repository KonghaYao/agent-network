import { useCallback, useEffect, useState } from 'react';
import { ErrorBlock, InlineNotice, LoadingBlock } from '../../components/Feedback.tsx';
import type { MeResponse } from '../../lib/api.ts';
import { listAgents, type AgentView } from '../../lib/agent-api.ts';
import { describeAgentError } from '../../lib/agent-rules.ts';
import { SettingsShell } from '../SettingsShell.tsx';
import { AgentDevicesPanel } from './AgentDevicesPanel.tsx';
import { HumanDevicesSection } from './HumanDevicesSection.tsx';
import './devices.css';

type AgentsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly agents: readonly AgentView[] };

export function DevicesPage({ me }: { readonly me: MeResponse }) {
  const [agentsState, setAgentsState] = useState<AgentsState>({ kind: 'loading' });
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);

  const loadAgents = useCallback(async () => {
    setAgentsState({ kind: 'loading' });
    try {
      const agents = await listAgents({ includeArchived: true });
      setAgentsState({ kind: 'ready', agents });
    } catch (caught) {
      setAgentsState({ kind: 'error', message: describeAgentError(caught).message });
    }
  }, []);

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  const requestedAgentId = new URLSearchParams(window.location.search).get('agentId');

  useEffect(() => {
    if (agentsState.kind !== 'ready' || agentsState.agents.length === 0) {
      setSelectedAgentId(null);
      return;
    }
    setSelectedAgentId((current) => {
      const available = agentsState.agents;
      if (current !== null && available.some((agent) => agent.id === current)) {
        return current;
      }
      const requested =
        requestedAgentId === null
          ? undefined
          : available.find((agent) => agent.id === requestedAgentId);
      if (requested !== undefined) return requested.id;
      const withDevices = available.find((agent) => (agent.deviceCount ?? 0) > 0);
      return (withDevices ?? available[0] ?? null)?.id ?? null;
    });
  }, [agentsState, requestedAgentId]);

  const agents = agentsState.kind === 'ready' ? agentsState.agents : [];

  return (
    <SettingsShell me={me} section="devices">
      <header className="settings-head">
        <p className="eyebrow">设备</p>
        <h1>设备管理</h1>
        <p className="muted">
          人类设备属于当前账号；Agent 设备只对 Owner/Manager 可见。撤销会立即关闭连接，
          配对码与认领码都只在生成时显示一次明文。
        </p>
      </header>

      <InlineNotice tone="info">
        <span>
          设备页不会用本地缓存填充列表；所有状态来自{' '}
          <code>/api/network/devices</code> 与 <code>/api/agents/:id/devices</code>{' '}
          的实时响应。
        </span>
      </InlineNotice>

      <HumanDevicesSection />

      {agentsState.kind === 'loading' ? (
        <LoadingBlock label="正在读取可管理 Agent…" compact />
      ) : null}
      {agentsState.kind === 'error' ? (
        <ErrorBlock
          title="可管理 Agent 读取失败"
          message={`${agentsState.message} 人类设备部分不受影响。`}
          onRetry={() => void loadAgents()}
        />
      ) : null}
      {agentsState.kind === 'ready' ? (
        <AgentDevicesPanel
          agents={agents}
          selectedAgentId={selectedAgentId}
          onSelect={setSelectedAgentId}
          onCountsChanged={() => void loadAgents()}
        />
      ) : null}
    </SettingsShell>
  );
}
