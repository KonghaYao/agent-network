import type { ReactNode } from 'react';
import { AppHeader } from '../components/AppHeader.tsx';
import { OfflineBanner } from '../components/OfflineBanner.tsx';
import type { MeResponse } from '../lib/api.ts';
import './settings.css';

export type SettingsSection = 'overview' | 'agents' | 'devices' | 'organization';

const ITEMS: readonly {
  readonly key: SettingsSection;
  readonly href: string;
  readonly label: string;
  readonly description: string;
}[] = [
  { key: 'overview', href: '/settings', label: '概览', description: '服务与范围' },
  { key: 'agents', href: '/settings/agents', label: 'Agents', description: '托管与生命周期' },
  { key: 'devices', href: '/settings/devices', label: '设备', description: '配对与撤销' },
  {
    key: 'organization',
    href: '/settings/organization',
    label: '组织',
    description: '只读身份信息',
  },
];

export function SettingsShell({
  me,
  section,
  children,
}: {
  readonly me: MeResponse;
  readonly section: SettingsSection;
  readonly children: ReactNode;
}) {
  return (
    <div className="workspace-shell settings-shell">
      <AppHeader me={me} current="settings" />
      <OfflineBanner />
      <main className="settings-main">
        <aside className="settings-sidebar" aria-label="设置导航">
          <div className="settings-sidebar-head">
            <p className="eyebrow">设置</p>
            <h1>管理空间</h1>
            <p className="section-note">
              Agent 与设备只显示你有权管理的范围；组织信息来自当前 Logto 会话。
            </p>
          </div>
          <nav className="settings-nav">
            {ITEMS.map((item) => (
              <a
                key={item.key}
                href={item.href}
                aria-current={section === item.key ? 'page' : undefined}
                data-testid={`settings-nav-${item.key}`}
              >
                <span>{item.label}</span>
                <small>{item.description}</small>
              </a>
            ))}
          </nav>
          <div className="settings-sidebar-foot">
            <span className="role">{me.organization?.name ?? '尚未加入组织'}</span>
            <a href="/projects">返回项目</a>
          </div>
        </aside>
        <section className="settings-content">{children}</section>
      </main>
    </div>
  );
}
