import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { EmptyBlock, InlineNotice, LoadingBlock } from '../../components/Feedback.tsx';
import type { AgentView } from '../../lib/agent-api.ts';
import { describeAgentError, isArchived } from '../../lib/agent-rules.ts';
import {
  listAgentDevices,
  revokeAgentDevice,
  type DeviceView,
} from '../../lib/device-api.ts';
import { DeviceCard } from './DeviceCard.tsx';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly devices: readonly DeviceView[] };

export function AgentDevicesPanel({
  agents,
  selectedAgentId,
  onSelect,
  onCountsChanged,
}: {
  readonly agents: readonly AgentView[];
  readonly selectedAgentId: string | null;
  readonly onSelect: (agentId: string) => void;
  readonly onCountsChanged: () => void;
}) {
  const selected = agents.find((agent) => agent.id === selectedAgentId) ?? null;
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [revoking, setRevoking] = useState<DeviceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (selected === null) {
      setState({ kind: 'ready', devices: [] });
      return;
    }
    setState({ kind: 'loading' });
    try {
      const devices = await listAgentDevices(selected.id);
      setState({ kind: 'ready', devices });
    } catch (caught) {
      setState({ kind: 'error', message: describeAgentError(caught).message });
    }
  }, [selected]);

  useEffect(() => {
    void load();
  }, [load]);

  const confirmRevoke = async () => {
    if (revoking === null || selected === null) return;
    setBusy(true);
    setError(null);
    try {
      await revokeAgentDevice(selected.id, revoking.id);
      setRevoking(null);
      setNotice('Agent 设备已撤销；旧连接会立即失败。');
      await load();
      onCountsChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const devices = state.kind === 'ready' ? state.devices : [];
  const activeCount = devices.filter((device) => device.status === 'active').length;

  return (
    <section className="panel" aria-labelledby="agent-devices-page-title" data-testid="agent-devices-panel">
      <div className="panel-head">
        <div>
          <h2 id="agent-devices-page-title">Agent 设备</h2>
          <p className="muted">
            只列出你作为 Owner/Manager 管理的 Agent 设备，不会跨用户返回设备清单。
          </p>
        </div>
      </div>

      {agents.length === 0 ? (
        <EmptyBlock
          icon="◈"
          title="没有可管理的 Agent"
          description="你当前不是任何 Agent 的 Owner 或 Manager，因此设备页不会返回 Agent 设备。"
        >
          <a className="secondary button-link" href="/settings/agents">
            查看 Agents
          </a>
        </EmptyBlock>
      ) : (
        <>
          <div className="filter-row">
            <label className="inline-select">
              <span>Agent</span>
              <select
                value={selected?.id ?? ''}
                onChange={(event) => onSelect(event.target.value)}
                data-testid="agent-device-selector"
              >
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.displayName}（{agent.deviceCount ?? 0} 台活跃）
                  </option>
                ))}
              </select>
            </label>
            {selected === null ? null : (
              <a className="ghost button-link" href={`/settings/agents/${selected.id}`}>
                打开 Agent
              </a>
            )}
          </div>

          {selected !== null ? (
            <div className="device-summary">
              <span className="role role-agent">{selected.displayName}</span>
              <span className="muted">
                活跃设备 {activeCount} 台 · 列表共 {devices.length} 台
              </span>
              {isArchived(selected) ? <span className="role role-viewer">已归档只读</span> : null}
            </div>
          ) : null}

          {notice === null ? null : (
            <InlineNotice tone="info" role="status">
              {notice}
            </InlineNotice>
          )}
          {error === null ? null : (
            <InlineNotice tone="error" role="alert">
              {error}
            </InlineNotice>
          )}

          {state.kind === 'loading' ? <LoadingBlock label="正在读取 Agent 设备…" compact /> : null}
          {state.kind === 'error' ? (
            <InlineNotice tone="error" role="alert">
              {state.message}
              <button type="button" className="link-button" onClick={() => void load()}>
                重试
              </button>
            </InlineNotice>
          ) : null}
          {state.kind === 'ready' && selected !== null && devices.length === 0 ? (
            <EmptyBlock
              icon="⌁"
              title="这个 Agent 还没有设备"
              description="在 Agent 详情生成认领码，由 Agent 用自己的 Logto M2M 身份认领后，设备会出现在这里。"
            />
          ) : null}
          {devices.length > 0 ? (
            <ul className="device-list">
              {devices.map((device) => (
                <DeviceCard
                  key={device.id}
                  device={device}
                  showActivity
                  testId={`managed-agent-device-${device.id}`}
                  action={
                    device.status === 'active' && selected !== null && !isArchived(selected) ? (
                      <button
                        className="danger-link"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setError(null);
                          setRevoking(device);
                        }}
                      >
                        撤销设备
                      </button>
                    ) : null
                  }
                />
              ))}
            </ul>
          ) : null}
        </>
      )}

      {revoking === null ? null : (
        <ConfirmDialog
          title="撤销 Agent 设备？"
          eyebrow="Agent 设备"
          description={
            <>
              撤销 <strong>{revoking.name}</strong> 会关闭连接并释放已领取的工作。
              旧设备凭据不会恢复；Agent 需要重新认领才能换新设备。
            </>
          }
          confirmLabel="撤销设备"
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
