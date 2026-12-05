import { useCallback, useEffect, useState } from 'react';
import { ErrorBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import { request, type MeResponse } from '../lib/api.ts';
import { describeAgentError } from '../lib/agent-rules.ts';
import { InstallPrompt } from '../pwa/InstallPrompt.tsx';
import { SettingsShell } from './SettingsShell.tsx';

interface HealthResponse {
  readonly status: string;
  readonly service: string;
  readonly version: string;
  readonly uptime_seconds: number;
}

interface ReadinessResponse {
  readonly status: string;
  readonly checked_at: string;
  readonly checks: readonly {
    readonly name: string;
    readonly status: string;
    readonly detail?: string;
  }[];
}

type HealthState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly health: HealthResponse;
      readonly readiness: ReadinessResponse;
    };

export function SettingsOverviewPage({ me }: { readonly me: MeResponse }) {
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' });

  const loadHealth = useCallback(async () => {
    setHealth({ kind: 'loading' });
    try {
      const [healthBody, readiness] = await Promise.all([
        request<HealthResponse>('/healthz'),
        request<ReadinessResponse>('/readyz'),
      ]);
      setHealth({ kind: 'ready', health: healthBody, readiness });
    } catch (error) {
      setHealth({ kind: 'error', message: describeAgentError(error).message });
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  return (
    <SettingsShell me={me} section="overview">
      <header className="settings-head">
        <p className="eyebrow">设置</p>
        <h1>管理空间</h1>
        <p className="muted">
          集中查看 Agent 托管、设备配对与当前组织身份。所有写操作都经过服务端权限校验，
          页面不会用本地假数据替代 API。
        </p>
      </header>

      <div className="settings-cards">
        <a className="settings-card" href="/settings/agents" data-testid="overview-agents">
          <span className="settings-card-icon" aria-hidden="true">
            ◈
          </span>
          <strong>Agents</strong>
          <span className="muted">
            创建、配置、Manager、认领码、暂停/禁用/归档与双向移交。
          </span>
          <span className="settings-card-link">进入 Agent 管理 →</span>
        </a>
        <a className="settings-card" href="/settings/devices" data-testid="overview-devices">
          <span className="settings-card-icon" aria-hidden="true">
            ⌁
          </span>
          <strong>设备</strong>
          <span className="muted">
            人类设备配对码、最近活动与撤销；Agent 设备仅 owner/manager 可见。
          </span>
          <span className="settings-card-link">进入设备管理 →</span>
        </a>
        <a
          className="settings-card"
          href="/settings/organization"
          data-testid="overview-organization"
        >
          <span className="settings-card-icon" aria-hidden="true">
            ◫
          </span>
          <strong>组织</strong>
          <span className="muted">只读展示当前组织、角色与 API scope。</span>
          <span className="settings-card-link">查看组织信息 →</span>
        </a>
      </div>

      <InstallPrompt />

      <section className="panel" aria-labelledby="identity-title">
        <div className="panel-head">
          <div>
            <h2 id="identity-title">当前身份</h2>
            <p className="muted">来自当前 Logto 会话与组织同步，不提供本地编辑。</p>
          </div>
          <a className="ghost button-link" href="/auth/logout">
            退出登录
          </a>
        </div>
        <dl className="meta-list">
          <div>
            <dt>显示名称</dt>
            <dd>{me.user.displayName}</dd>
          </div>
          <div>
            <dt>User ID</dt>
            <dd>
              <code>{me.user.id}</code>
            </dd>
          </div>
          <div>
            <dt>当前组织</dt>
            <dd>{me.organization?.name ?? '尚未加入组织'}</dd>
          </div>
          <div>
            <dt>组织角色</dt>
            <dd>
              {me.organization === null || me.organization.roles.length === 0
                ? '—'
                : me.organization.roles.join('、')}
            </dd>
          </div>
          <div>
            <dt>API scopes</dt>
            <dd>{me.scopes.length === 0 ? '无' : me.scopes.join('、')}</dd>
          </div>
        </dl>
      </section>

      <section className="panel" aria-labelledby="health-title">
        <div className="panel-head">
          <div>
            <h2 id="health-title">服务状态</h2>
            <p className="muted">直接读取 <code>/healthz</code> 与 <code>/readyz</code>，不缓存结论。</p>
          </div>
          <button className="secondary" type="button" onClick={() => void loadHealth()}>
            刷新
          </button>
        </div>

        {health.kind === 'loading' ? <LoadingBlock label="正在检查服务…" /> : null}
        {health.kind === 'error' ? (
          <ErrorBlock
            title="服务状态读取失败"
            message={health.message}
            onRetry={() => void loadHealth()}
          />
        ) : null}
        {health.kind === 'ready' ? (
          <div className="health-grid">
            <div className="health-summary">
              <span className={`health-dot ${health.health.status === 'ok' ? 'ok' : 'bad'}`} />
              <div>
                <strong>
                  {health.health.status === 'ok' ? '服务正常' : '服务异常'} · v
                  {health.health.version}
                </strong>
                <p className="muted">
                  已运行 {Math.floor(health.health.uptime_seconds / 60)} 分钟；就绪状态{' '}
                  {health.readiness.status}
                </p>
              </div>
            </div>
            <ul className="check-list">
              {health.readiness.checks.map((check) => (
                <li key={check.name}>
                  <span className={`check-state check-${check.status}`}>{check.status}</span>
                  <span>{check.name}</span>
                  {check.detail === undefined ? null : (
                    <span className="muted">{check.detail}</span>
                  )}
                </li>
              ))}
            </ul>
            {health.readiness.checks.length === 0 ? (
              <InlineNotice tone="warning">当前没有可报告的就绪检查项。</InlineNotice>
            ) : null}
          </div>
        ) : null}
      </section>
    </SettingsShell>
  );
}
