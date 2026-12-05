import { useSyncExternalStore } from 'react';
import { InlineNotice } from '../components/Feedback.tsx';
import {
  applyUpdate,
  checkForUpdate,
  getPwaState,
  promptInstall,
  subscribePwaState,
  type PwaState,
} from './register.ts';
import './pwa.css';

export function usePwaState(): PwaState {
  return useSyncExternalStore(subscribePwaState, getPwaState, getPwaState);
}

/** Global "new build downloaded" prompt; activation reloads into the new shell. */
export function PwaUpdateBanner() {
  const state = usePwaState();
  if (!state.updateReady) return null;

  return (
    <aside
      className="pwa-update-banner"
      data-testid="pwa-update-banner"
      role="status"
      aria-live="polite"
    >
      <span className="pwa-update-copy">
        <strong>新版本已就绪</strong>
        <span>激活后重新加载，旧缓存会被清理。</span>
      </span>
      <button
        className="primary"
        type="button"
        data-testid="pwa-update-apply"
        onClick={() => void applyUpdate()}
      >
        立即更新
      </button>
    </aside>
  );
}

export function InstallPrompt() {
  const state = usePwaState();
  const cacheLabel = !state.registered
    ? '尚未注册'
    : state.error !== null
      ? '注册失败'
      : `已就绪 · ${state.cacheNames.length} 个缓存`;

  return (
    <section className="panel pwa-panel" aria-labelledby="pwa-title" data-testid="pwa-install-panel">
      <div className="panel-head">
        <div>
          <h2 id="pwa-title">安装与离线</h2>
          <p className="muted">
            只缓存应用外壳与静态资源；消息、项目、文件等接口数据不会写入离线缓存。
          </p>
        </div>
        <span
          className={`pwa-status ${state.registered ? 'pwa-status-ready' : 'pwa-status-idle'}`}
          data-testid="pwa-status"
        >
          {state.registered ? '离线可用' : state.error !== null ? '不可用' : '等待注册'}
        </span>
      </div>

      <dl className="meta-list pwa-meta">
        <div>
          <dt>运行方式</dt>
          <dd data-testid="pwa-display-mode">{state.installed ? '独立应用' : '浏览器标签页'}</dd>
        </div>
        <div>
          <dt>离线缓存</dt>
          <dd data-testid="pwa-cache-state">{cacheLabel}</dd>
        </div>
        <div>
          <dt>构建版本</dt>
          <dd>
            <code data-testid="pwa-build-id">{state.buildId}</code>
          </dd>
        </div>
      </dl>

      {state.error === null ? null : (
        <InlineNotice tone="warning" role="status">
          安装或更新能力暂不可用：{state.error}
        </InlineNotice>
      )}

      <div className="pwa-actions">
        {state.installAvailable && !state.installed ? (
          <button
            className="primary"
            type="button"
            data-testid="pwa-install-button"
            onClick={() => void promptInstall()}
          >
            安装 WeBots
          </button>
        ) : null}
        <button
          className="secondary"
          type="button"
          data-testid="pwa-check-update"
          onClick={() => void checkForUpdate()}
        >
          检查更新
        </button>
        {state.updateReady ? (
          <button
            className="primary"
            type="button"
            data-testid="pwa-apply-update"
            onClick={() => void applyUpdate()}
          >
            重新加载新版本
          </button>
        ) : null}
      </div>

      {state.installAvailable || state.installed ? null : (
        <p className="muted pwa-hint">
          浏览器未提供安装提示时，可从地址栏或浏览器菜单选择“安装应用”。
        </p>
      )}
      {state.online ? null : (
        <p className="muted pwa-hint" data-testid="pwa-offline-hint">
          当前处于离线状态。已加载的页面仍可查看，恢复网络后再执行写操作。
        </p>
      )}
    </section>
  );
}
