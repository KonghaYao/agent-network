import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { EmptyBlock, InlineNotice, LoadingBlock } from '../../components/Feedback.tsx';
import type { AgentView } from '../../lib/agent-api.ts';
import { describeAgentError, formatDateTime, isArchived } from '../../lib/agent-rules.ts';
import {
  listAgentDevices,
  revokeAgentDevice,
  type DeviceView,
} from '../../lib/device-api.ts';
import '../devices/devices.css';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly devices: readonly DeviceView[] };

export function AgentDevicesSection({
  agent,
  refreshKey = 0,
  onChanged,
}: {
  readonly agent: AgentView;
  readonly refreshKey?: number;
  readonly onChanged: () => void;
}) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [revoking, setRevoking] = useState<DeviceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const devices = await listAgentDevices(agent.id);
      setState({ kind: 'ready', devices });
    } catch (caught) {
      setState({ kind: 'error', message: describeAgentError(caught).message });
    }
  }, [agent.id, refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const confirmRevoke = async () => {
    if (revoking === null) return;
    setBusy(true);
    setError(null);
    try {
      await revokeAgentDevice(agent.id, revoking.id);
      setRevoking(null);
      setNotice('设备已撤销；旧连接会立即关闭，后续请求会被拒绝。');
      await load();
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const devices = state.kind === 'ready' ? state.devices : [];
  const activeCount = devices.filter((device) => device.status === 'active').length;

  return (
    <section className="panel" aria-labelledby="agent-devices-title" data-testid="agent-devices">
      <div className="panel-head">
        <div>
          <h2 id="agent-devices-title">Agent 设备</h2>
          <p className="muted">
            只对 Owner/Manager 可见。当前 {activeCount} 台活跃，Agent 概览的设备数按活跃设备统计。
          </p>
        </div>
        <a className="ghost button-link" href={`/settings/devices?agentId=${agent.id}`}>
          在设备页查看
        </a>
      </div>

      {isArchived(agent) ? (
        <InlineNotice tone="warning">Agent 已归档，设备为只读记录。</InlineNotice>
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
      {state.kind === 'ready' && devices.length === 0 ? (
        <EmptyBlock
          icon="⌁"
          title="还没有 Agent 设备"
          description="生成认领码，并由 Agent 用自己的 Logto M2M 身份认领后，设备会出现在这里。"
        />
      ) : null}
      {devices.length > 0 ? (
        <ul className="device-list">
          {devices.map((device) => (
            <li key={device.id} className="device-card" data-testid={`agent-device-${device.id}`}>
              <div className="device-card-main">
                <div className="device-card-title">
                  <strong>{device.name}</strong>
                  <span className={`device-state device-${device.status}`}>
                    {device.status === 'active' ? '活跃' : '已撤销'}
                  </span>
                  <span className="kind-chip">{device.platform ?? '未报告平台'}</span>
                </div>
                <dl className="device-meta">
                  <div>
                    <dt>最近活动</dt>
                    <dd>{formatDateTime(device.lastSeenAt ?? device.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>活动连接</dt>
                    <dd>{device.activeConnectionCount}</dd>
                  </div>
                  <div>
                    <dt>绑定</dt>
                    <dd>{device.bindings.filter((binding) => binding.status === 'active').length} 个活跃</dd>
                  </div>
                  <div>
                    <dt>设备 ID</dt>
                    <dd>
                      <code>{device.id.slice(0, 8)}</code>
                    </dd>
                  </div>
                </dl>
              </div>
              <div className="device-card-actions">
                {device.status === 'active' && !isArchived(agent) ? (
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
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {revoking === null ? null : (
        <ConfirmDialog
          title="撤销 Agent 设备？"
          eyebrow="设备"
          description={
            <>
              撤销 <strong>{revoking.name}</strong> 会立即关闭它的连接并释放已领取的工作。
              该设备的旧凭据不会恢复；需要重新认领才能换新设备。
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
