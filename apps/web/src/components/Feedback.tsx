import type { ReactNode } from 'react';

export function LoadingBlock({
  label = '正在加载…',
  compact = false,
}: {
  readonly label?: string;
  readonly compact?: boolean;
}) {
  return (
    <div className={`state-block ${compact ? 'state-compact' : ''}`.trim()} aria-busy="true">
      <span className="spinner" aria-hidden="true" />
      <p className="muted">{label}</p>
    </div>
  );
}

export function ErrorBlock({
  title = '加载失败',
  message,
  onRetry,
  children,
}: {
  readonly title?: string;
  readonly message: string;
  readonly onRetry?: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <div className="state-block" role="alert">
      <h2 className="state-title">{title}</h2>
      <p className="muted">{message}</p>
      {onRetry === undefined && children === undefined ? null : (
        <div className="state-actions">
          {onRetry === undefined ? null : (
            <button className="secondary" type="button" onClick={onRetry}>
              重试
            </button>
          )}
          {children}
        </div>
      )}
    </div>
  );
}

export function EmptyBlock({
  icon = '◫',
  title,
  description,
  children,
}: {
  readonly icon?: string;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      <p className="muted">{description}</p>
      {children}
    </div>
  );
}

export function InlineNotice({
  tone = 'info',
  children,
  role,
}: {
  readonly tone?: 'info' | 'error' | 'warning';
  readonly children: ReactNode;
  readonly role?: 'alert' | 'status';
}) {
  return (
    <div className={`inline-notice notice-${tone}`} role={role}>
      {children}
    </div>
  );
}
