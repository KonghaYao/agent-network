import type { MeResponse } from '../lib/api.ts';

export type AppSection = 'projects' | 'tasks' | 'messages' | 'contacts' | 'settings';

interface AppHeaderProps {
  readonly me: MeResponse;
  readonly current: AppSection;
}

export function Brand({ link = false }: { readonly link?: boolean }) {
  const content = (
    <>
      <span className="brand-mark" aria-hidden="true">
        W
      </span>
      <span className="brand-copy">
        <strong>WeBots</strong>
        <span>V2 预览</span>
      </span>
    </>
  );
  if (link) {
    return (
      <a className="brand brand-link" href="/" aria-label="WeBots 首页">
        {content}
      </a>
    );
  }
  return (
    <div className="brand" aria-label="WeBots V2">
      {content}
    </div>
  );
}

export function AppHeader({ me, current }: AppHeaderProps) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Brand link />
        <nav className="app-nav" aria-label="主导航">
          <a href="/projects" aria-current={current === 'projects' ? 'page' : undefined}>
            项目
          </a>
          <a href="/tasks" aria-current={current === 'tasks' ? 'page' : undefined}>
            我的任务
          </a>
          <a
            href="/messages"
            aria-current={current === 'messages' ? 'page' : undefined}
          >
            消息
          </a>
          <a
            href="/contacts"
            aria-current={current === 'contacts' ? 'page' : undefined}
            data-testid="nav-contacts"
          >
            联系人
          </a>
          <a
            href="/settings"
            aria-current={current === 'settings' ? 'page' : undefined}
            data-testid="nav-settings"
          >
            设置
          </a>
        </nav>
        <div className="user-area">
          <UserAvatar name={me.user.displayName} url={me.user.avatarUrl} />
          <div className="user-copy">
            <span className="user-name">{me.user.displayName}</span>
            <span className="user-meta">已通过 Logto 登录</span>
          </div>
          <a className="ghost" href="/auth/logout">
            退出
          </a>
        </div>
      </div>
    </header>
  );
}

export function UserAvatar({
  name,
  url,
  className = '',
}: {
  readonly name: string;
  readonly url: string | null;
  readonly className?: string;
}) {
  if (url !== null) {
    return (
      <img
        className={`avatar ${className}`.trim()}
        src={url}
        alt=""
        referrerPolicy="no-referrer"
      />
    );
  }
  return (
    <span className={`avatar avatar-fallback ${className}`.trim()} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function initials(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return '?';
  return [...trimmed].slice(0, 2).join('').toUpperCase();
}
