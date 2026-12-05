import { EmptyBlock, InlineNotice } from '../components/Feedback.tsx';
import type { MeResponse } from '../lib/api.ts';
import { roleLabel } from '../lib/board-rules.ts';
import { formatDateTime } from '../lib/agent-rules.ts';
import { SettingsShell } from './SettingsShell.tsx';

export function OrganizationPage({ me }: { readonly me: MeResponse }) {
  return (
    <SettingsShell me={me} section="organization">
      <header className="settings-head">
        <p className="eyebrow">组织</p>
        <h1>只读组织信息</h1>
        <p className="muted">
          组织与角色由 Logto 会话同步。设置页不提供邀请、改角色或切换组织的写入口；
          这些动作仍由组织管理流程负责。
        </p>
      </header>

      {me.organization === null ? (
        <EmptyBlock
          icon="◫"
          title="尚未加入组织"
          description="当前 Logto 账号没有可用的组织成员关系。请联系组织管理员邀请后再登录。"
        >
          <a className="secondary button-link" href="/projects">
            返回项目
          </a>
        </EmptyBlock>
      ) : (
        <>
          <section className="panel" aria-labelledby="org-title">
            <div className="panel-head">
              <div>
                <h2 id="org-title">{me.organization.name}</h2>
                <p className="muted">当前活跃组织</p>
              </div>
              <span className="role">组织 ID {me.organization.id.slice(0, 8)}</span>
            </div>
            <dl className="meta-list">
              <div>
                <dt>组织 ID</dt>
                <dd>
                  <code>{me.organization.id}</code>
                </dd>
              </div>
              <div>
                <dt>我的角色</dt>
                <dd>
                  {me.organization.roles.length === 0
                    ? '—'
                    : me.organization.roles
                        .map((role) => `${roleLabel(role)}（${role}）`)
                        .join('、')}
                </dd>
              </div>
              <div>
                <dt>已加入组织</dt>
                <dd>{me.organizations.map((org) => org.name).join('、') || '—'}</dd>
              </div>
            </dl>
            <InlineNotice tone="info">
              需要在组织之间切换时，请到项目页顶部的组织栏操作；切换会刷新当前会话的
              组织上下文。设置页只展示当前组织。
            </InlineNotice>
          </section>

          <section className="panel" aria-labelledby="scope-title">
            <div className="panel-head">
              <div>
                <h2 id="scope-title">API scopes</h2>
                <p className="muted">
                  当前组织访问令牌授权的能力范围。没有对应 scope 的写操作会被服务端拒绝。
                </p>
              </div>
            </div>
            {me.scopes.length === 0 ? (
              <InlineNotice tone="warning">当前会话没有返回任何 API scope。</InlineNotice>
            ) : (
              <ul className="scope-chip-list">
                {me.scopes.map((scope) => (
                  <li key={scope}>
                    <code>{scope}</code>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel" aria-labelledby="session-title">
            <div className="panel-head">
              <div>
                <h2 id="session-title">登录会话</h2>
                <p className="muted">由 Logto OIDC 建立，服务端以 HttpOnly Cookie 保存。</p>
              </div>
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
                <dt>身份来源</dt>
                <dd>Logto（真实 OIDC 登录）</dd>
              </div>
              <div>
                <dt>检查时间</dt>
                <dd>{formatDateTime(new Date().toISOString())}</dd>
              </div>
            </dl>
          </section>
        </>
      )}
    </SettingsShell>
  );
}
