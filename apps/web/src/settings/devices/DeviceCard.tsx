import type { ReactNode } from 'react';
import { formatDateTime } from '../../lib/agent-rules.ts';
import type { DeviceView } from '../../lib/device-api.ts';

export function DeviceCard({
  device,
  action,
  showActivity = false,
  testId,
}: {
  readonly device: DeviceView;
  readonly action?: ReactNode;
  readonly showActivity?: boolean;
  readonly testId?: string;
}) {
  const activeBindings = device.bindings.filter((binding) => binding.status === 'active');
  return (
    <li className="device-card" data-testid={testId}>
      <div className="device-card-main">
        <div className="device-card-title">
          <strong>{device.name}</strong>
          <span className={`device-state device-${device.status}`}>
            {device.status === 'active' ? '活跃' : '已撤销'}
          </span>
          <span className="kind-chip">{device.platform ?? '未报告平台'}</span>
          {device.activeConnectionCount > 0 ? (
            <span className="device-live">{device.activeConnectionCount} 个连接</span>
          ) : null}
        </div>
        <dl className="device-meta">
          <div>
            <dt>最近活动</dt>
            <dd>{formatDateTime(device.lastSeenAt ?? device.createdAt)}</dd>
          </div>
          <div>
            <dt>创建</dt>
            <dd>{formatDateTime(device.createdAt)}</dd>
          </div>
          <div>
            <dt>绑定</dt>
            <dd>{activeBindings.length} 个活跃</dd>
          </div>
          <div>
            <dt>设备 ID</dt>
            <dd>
              <code>{device.id}</code>
            </dd>
          </div>
          {device.revokedAt === null ? null : (
            <div>
              <dt>撤销时间</dt>
              <dd>{formatDateTime(device.revokedAt)}</dd>
            </div>
          )}
        </dl>

        {showActivity ? (
          <div className="device-activity">
            <h4>最近连接</h4>
            {device.recentConnections.length === 0 ? (
              <p className="field-hint">还没有连接记录。</p>
            ) : (
              <ol>
                {device.recentConnections.slice(0, 4).map((connection) => (
                  <li key={connection.id}>
                    <span>
                      {formatDateTime(connection.connectedAt)} · 代次 {connection.generation}
                    </span>
                    <span className="muted">
                      {connection.closedAt === null
                        ? `活动中 · 心跳 ${formatDateTime(connection.lastHeartbeatAt)}`
                        : `已关闭：${connection.closedReason ?? '未知原因'} · ${formatDateTime(connection.closedAt)}`}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        ) : null}
      </div>
      {action === undefined ? null : <div className="device-card-actions">{action}</div>}
    </li>
  );
}
