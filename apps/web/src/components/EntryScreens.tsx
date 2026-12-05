import { Brand } from './AppHeader.tsx';

const AUTH_ERRORS: Readonly<Record<string, string>> = {
  login_cancelled: '登录已取消，可以重新开始。',
  forbidden: '登录会话无效，或当前账号无权访问该组织。',
  unavailable: '身份服务暂时不可用，请稍后重试。',
  login_failed: '登录没有完成，请重试。',
};

export function authErrorFromLocation(): string | null {
  const code = new URLSearchParams(window.location.search).get('auth_error');
  return code === null ? null : (AUTH_ERRORS[code] ?? '登录失败，请重试。');
}

export function LoginScreen({ notice }: { readonly notice: string | null }) {
  const returnTo = `${window.location.pathname}${window.location.search}`;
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

        <a
          className="primary button-link"
          href={`/auth/login?return_to=${encodeURIComponent(returnTo)}`}
        >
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

export function LoadingScreen({ label = '正在读取会话' }: { readonly label?: string }) {
  return (
    <main className="centered" aria-busy="true">
      <section className="card narrow loading-card">
        <span className="spinner" aria-hidden="true" />
        <h1>{label}</h1>
        <p className="muted">正在确认登录状态与当前组织…</p>
      </section>
    </main>
  );
}

export function AuthErrorScreen({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <main className="centered">
      <section className="card narrow" role="alert">
        <p className="eyebrow">连接失败</p>
        <h1>暂时读不到会话</h1>
        <p className="muted">{message}</p>
        <button className="primary" type="button" onClick={onRetry}>
          重试
        </button>
      </section>
    </main>
  );
}

export function NotFoundScreen() {
  return (
    <main className="centered">
      <section className="card narrow">
        <p className="eyebrow">404</p>
        <h1>页面不存在</h1>
        <p className="muted">链接可能已失效，或你打开了不属于当前导航的地址。</p>
        <a className="secondary button-link" href="/projects">
          返回项目
        </a>
      </section>
    </main>
  );
}
