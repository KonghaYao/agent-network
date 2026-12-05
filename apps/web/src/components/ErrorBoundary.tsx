import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly error: Error | null;
}

/**
 * Last-resort UI guard. It deliberately shows only a generic message: React
 * error stacks may contain request data, and credentials must never surface in
 * a rendered error screen or a log line.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('ui_render_failed', {
      name: error.name,
      component: info.componentStack?.split('\n')[1]?.trim() ?? null,
    });
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;

    return (
      <main className="centered">
        <section className="card narrow" role="alert">
          <p className="eyebrow">界面异常</p>
          <h1>这个页面没有正常渲染</h1>
          <p className="muted">
            已阻止错误界面继续扩散。可以重新加载页面；如果问题持续出现，请返回项目页并联系管理员。
          </p>
          <div className="state-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                window.location.reload();
              }}
            >
              重新加载
            </button>
            <a className="secondary button-link" href="/projects">
              返回项目
            </a>
          </div>
        </section>
      </main>
    );
  }
}
