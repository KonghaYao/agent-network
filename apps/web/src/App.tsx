import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  fetchMe,
  fetchProjects,
  switchOrganization,
  type MeResponse,
  type ProjectSummary,
} from './lib/api.ts';

type ViewState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly me: MeResponse;
      readonly projects: readonly ProjectSummary[];
    };

const AUTH_ERRORS: Readonly<Record<string, string>> = {
  login_cancelled: '登录已取消，可以重新开始。',
  forbidden: '登录会话无效，或当前账号无权访问该组织。',
  unavailable: '身份服务暂时不可用，请稍后重试。',
  login_failed: '登录没有完成，请重试。',
};

function authErrorFromLocation(): string | null {
  const code = new URLSearchParams(window.location.search).get('auth_error');
  return code === null ? null : (AUTH_ERRORS[code] ?? '登录失败，请重试。');
}

export function App() {
  const [view, setView] = useState<ViewState>({ kind: 'loading' });
  const [notice, setNotice] = useState<string | null>(() => authErrorFromLocation());
  const [switching, setSwitching] = useState(false);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setView({ kind: 'loading' });
    try {
      const me = await fetchMe();
      if (me === null) {
        setView({ kind: 'anonymous' });
        return;
      }
      const projects = await fetchProjects();
      setView({ kind: 'ready', me, projects: projects.projects });
    } catch (error) {
      setView({ kind: 'error', message: messageFor(error) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (window.location.search.includes('auth_error=')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const onSwitch = async (organizationId: string) => {
    setSwitching(true);
    setNotice(null);
    try {
      const me = await switchOrganization(organizationId);
      const projects = await fetchProjects();
      setView({ kind: 'ready', me, projects: projects.projects });
    } catch (error) {
      setNotice(messageFor(error));
    } finally {
      setSwitching(false);
    }
  };

  if (view.kind === 'loading') {
    return <LoadingScreen />;
  }

  if (view.kind === 'anonymous') {
    return <LoginScreen notice={notice} />;
  }

  if (view.kind === 'error') {
    return (
      <main className="centered">
        <section className="card narrow" role="alert">
          <p className="eyebrow">连接失败</p>
          <h1>暂时读不到会话</h1>
          <p className="muted">{view.message}</p>
          <button className="primary" type="button" onClick={() => void load()}>
            重试
          </button>
        </section>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <Brand />
          <div className="user-area">
            <Avatar name={view.me.user.displayName} url={view.me.user.avatarUrl} />
            <div className="user-copy">
              <span className="user-name">{view.me.user.displayName}</span>
              <span className="user-meta">已通过 Logto 登录</span>
            </div>
            <a className="ghost" href="/auth/logout">
              退出
            </a>
          </div>
        </div>
      </header>

      <main className="content">
        <section className="page-heading">
          <div>
            <p className="eyebrow">项目</p>
            <h1>你的工作空间</h1>
            <p className="muted">
              当前账号与组织由 Logto 提供；项目列表只显示你在本组织内可见的项目。
            </p>
          </div>
          <button className="primary" type="button" onClick={() => setCreating(true)}>
            新建项目
          </button>
        </section>

        {notice === null ? null : (
          <div className="notice error" role="alert">
            {notice}
          </div>
        )}

        <OrganizationBar
          me={view.me}
          switching={switching}
          onSwitch={(organizationId) => void onSwitch(organizationId)}
        />

        <section className="projects" aria-labelledby="projects-title">
          <div className="section-heading">
            <h2 id="projects-title">项目列表</h2>
            <span className="count">{view.projects.length}</span>
          </div>

          {view.projects.length === 0 ? (
            <EmptyProjects onCreate={() => setCreating(true)} />
          ) : (
            <ul className="project-grid">
              {view.projects.map((project) => (
                <li key={project.id} className="project-card">
                  <div className="project-topline">
                    <span className={`role role-${project.role}`}>{roleLabel(project.role)}</span>
                    <span className="project-date">{formatDate(project.updatedAt)}</span>
                  </div>
                  <h3>{project.name}</h3>
                  <p className="muted">
                    {project.description === null || project.description.trim() === ''
                      ? '暂无项目描述'
                      : project.description}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {creating ? <CreateProjectDialog onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function Brand() {
  return (
    <div className="brand" aria-label="WeBots V2">
      <span className="brand-mark" aria-hidden="true">
        W
      </span>
      <span className="brand-copy">
        <strong>WeBots</strong>
        <span>V2 预览</span>
      </span>
    </div>
  );
}

function LoginScreen({ notice }: { readonly notice: string | null }) {
  return (
    <main className="centered">
      <section className="card login-card">
        <Brand />
        <p className="eyebrow">身份已接入 Logto</p>
        <h1>登录你的 WeBots 工作空间</h1>
        <p className="muted">
          使用组织账号登录，随后可以查看当前组织、角色与项目。令牌只保存在服务端，
          浏览器仅持有 HttpOnly 会话 Cookie。
        </p>

        {notice === null ? null : (
          <div className="notice error" role="alert">
            {notice}
          </div>
        )}

        <a className="primary button-link" href="/auth/login">
          使用 Logto 登录
        </a>

        <ul className="login-points">
          <li>组织与角色由 Logto 统一管理</li>
          <li>服务端校验 ID Token 与组织级 Access Token</li>
          <li>退出后会话立即失效</li>
        </ul>
      </section>
    </main>
  );
}

function LoadingScreen() {
  return (
    <main className="centered" aria-busy="true">
      <section className="card narrow loading-card">
        <span className="spinner" aria-hidden="true" />
        <h1>正在读取会话</h1>
        <p className="muted">正在确认登录状态与当前组织…</p>
      </section>
    </main>
  );
}

function OrganizationBar({
  me,
  switching,
  onSwitch,
}: {
  readonly me: MeResponse;
  readonly switching: boolean;
  readonly onSwitch: (organizationId: string) => void;
}) {
  const roleNames = me.organization?.roles ?? [];
  const onlyOne = me.organizations.length <= 1;

  return (
    <section className="org-bar" aria-labelledby="org-title">
      <div className="org-main">
        <div>
          <p className="eyebrow" id="org-title">
            当前组织
          </p>
          <div className="org-name-row">
            <strong>{me.organization?.name ?? '尚未加入组织'}</strong>
            {roleNames.map((role) => (
              <span key={role} className="role">
                {roleLabel(role)}
              </span>
            ))}
          </div>
        </div>
        <label className="org-switcher">
          <span className="sr-only">切换组织</span>
          <select
            value={me.organization?.id ?? ''}
            disabled={switching || onlyOne}
            onChange={(event) => {
              if (event.target.value !== '' && event.target.value !== me.organization?.id) {
                onSwitch(event.target.value);
              }
            }}
          >
            {me.organization === null ? <option value="">未选择组织</option> : null}
            {me.organizations.map((organization) => (
              <option key={organization.id} value={organization.id}>
                {organization.name}
              </option>
            ))}
          </select>
          {switching ? <span className="switching">切换中…</span> : null}
        </label>
      </div>

      <div className="org-foot">
        <span>
          {me.organizations.length === 0
            ? '当前账号尚未加入任何组织。请联系组织管理员邀请后再试。'
            : onlyOne
              ? '当前账号仅加入 1 个组织，邀请或加入更多组织后可在这里切换。'
              : `可切换 ${me.organizations.length} 个组织。`}
        </span>
        <ScopeSummary scopes={me.scopes} />
      </div>
    </section>
  );
}

function ScopeSummary({ scopes }: { readonly scopes: readonly string[] }) {
  if (scopes.length === 0) {
    return <span className="scope-summary">当前组织没有可用 API scope</span>;
  }
  return (
    <details className="scope-summary">
      <summary>{scopes.length} 项组织权限</summary>
      <div className="scope-list">
        {scopes.map((scope) => (
          <code key={scope}>{scope}</code>
        ))}
      </div>
    </details>
  );
}

function EmptyProjects({ onCreate }: { readonly onCreate: () => void }) {
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true">
        ◫
      </span>
      <h3>还没有项目</h3>
      <p className="muted">
        M1 先验证登录、组织与项目空态。项目创建与成员邀请会在后续里程碑接入。
      </p>
      <button className="secondary" type="button" onClick={onCreate}>
        查看新建项目占位
      </button>
    </div>
  );
}

function CreateProjectDialog({ onClose }: { readonly onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <p className="eyebrow">新建项目</p>
        <h2 id="create-title">项目创建将在 M2 接入</h2>
        <p className="muted">
          M1-06 只交付项目壳。这里的表单不会写入数据库，也不会创建项目。
        </p>
        <label className="field">
          <span>项目名称</span>
          <input type="text" placeholder="例如：移动端发布" disabled />
        </label>
        <div className="dialog-actions">
          <button className="ghost" type="button" onClick={onClose}>
            关闭
          </button>
          <button className="primary" type="button" disabled>
            创建（M2 接入）
          </button>
        </div>
      </section>
    </div>
  );
}

function Avatar({ name, url }: { readonly name: string; readonly url: string | null }) {
  if (url !== null) {
    return <img className="avatar" src={url} alt="" referrerPolicy="no-referrer" />;
  }
  return (
    <span className="avatar avatar-fallback" aria-hidden="true">
      {initials(name)}
    </span>
  );
}

function initials(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return '?';
  return [...trimmed].slice(0, 2).join('').toUpperCase();
}

function roleLabel(role: string): string {
  const labels: Readonly<Record<string, string>> = {
    Owner: '所有者',
    Admin: '管理员',
    Member: '成员',
    Viewer: '只读',
    owner: '所有者',
    admin: '管理员',
    member: '成员',
    viewer: '只读',
  };
  return labels[role] ?? role;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }).format(date);
}

function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录。';
    if (error.status === 403) return '当前账号无权执行这个操作。';
    if (error.status === 503) return '身份或数据服务暂时不可用，请稍后重试。';
    return error.message;
  }
  return '网络请求失败，请稍后重试。';
}
