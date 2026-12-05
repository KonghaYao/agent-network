import { useEffect, useRef } from 'react';
import type { InboxCategory, InboxPage } from '../lib/network-api.ts';
import {
  deliveryStatusText,
  formatFullTime,
  inboxEventText,
  truncate,
} from './format.ts';

interface InboxPanelProps {
  readonly category: InboxCategory;
  readonly page: InboxPage | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onCategory: (category: InboxCategory) => void;
  readonly onRetry: () => void;
  readonly onClose: () => void;
  readonly onOpenRoom: (roomId: string) => void;
}

const TABS: readonly { readonly id: InboxCategory; readonly label: string }[] = [
  { id: 'notification', label: '通知' },
  { id: 'pending', label: '待处理' },
  { id: 'receipt', label: '回执' },
  { id: 'all', label: '全部' },
];

export function InboxPanel({
  category,
  page,
  loading,
  error,
  onCategory,
  onRetry,
  onClose,
  onOpenRoom,
}: InboxPanelProps) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="inbox-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="inbox-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="inbox-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="inbox-head">
          <div>
            <p className="eyebrow">Network</p>
            <h2 id="inbox-title">收件箱</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="关闭收件箱"
            ref={closeRef}
          >
            ×
          </button>
        </div>

        <div className="inbox-tabs" role="tablist" aria-label="收件箱分类">
          {TABS.map((tab) => (
            <button
              type="button"
              key={tab.id}
              role="tab"
              aria-selected={category === tab.id}
              className={category === tab.id ? 'is-active' : ''}
              onClick={() => onCategory(tab.id)}
            >
              {tab.label}
              {tab.id === 'pending' && page !== null ? (
                <span className="tab-count">{String(page.pendingCount)}</span>
              ) : null}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="inbox-state" aria-busy="true">
            <span className="spinner small" aria-hidden="true" />
            <p className="muted">正在读取收件箱…</p>
          </div>
        ) : null}

        {error !== null && !loading ? (
          <div className="inbox-state" role="alert">
            <p className="state-title">收件箱加载失败</p>
            <p className="muted">{error}</p>
            <button type="button" className="secondary small" onClick={onRetry}>
              重试
            </button>
          </div>
        ) : null}

        {!loading && error === null && page !== null && page.events.length === 0 ? (
          <div className="inbox-state">
            <span className="empty-ornament" aria-hidden="true">
              ◎
            </span>
            <p className="state-title">这里还没有记录</p>
            <p className="muted">收到处理请求或回执后会显示在这里。</p>
          </div>
        ) : null}

        {!loading && error === null && page !== null && page.events.length > 0 ? (
          <ul className="inbox-events" data-testid="inbox-events">
            {page.events.map((event) => (
              <li key={event.id} className={`inbox-event type-${event.type}`}>
                <span className="inbox-dot" aria-hidden="true" />
                <div className="inbox-event-copy">
                  <p className="inbox-event-title">{inboxEventText(event)}</p>
                  <p className="inbox-event-meta">
                    <time dateTime={event.createdAt}>
                      {formatFullTime(event.createdAt)}
                    </time>
                    {deliveryStatusText(event.payload.status) === null ? null : (
                      <span className="inbox-status">
                        {deliveryStatusText(event.payload.status)}
                      </span>
                    )}
                  </p>
                  {typeof event.payload.messageId === 'string' ? (
                    <p className="inbox-event-preview">
                      关联消息 {truncate(event.payload.messageId, 8)}
                    </p>
                  ) : null}
                  {typeof event.payload.roomId === 'string' ? (
                    <button
                      type="button"
                      className="ghost small"
                      onClick={() => {
                        if (typeof event.payload.roomId === 'string') {
                          onOpenRoom(event.payload.roomId);
                        }
                      }}
                    >
                      打开会话
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="inbox-foot">
          <span>
            {page === null ? '—' : `待处理 ${String(page.pendingCount)}`}
          </span>
          <span>只读视图 · 处理动作由 Agent 宿主完成</span>
        </div>
      </section>
    </div>
  );
}
