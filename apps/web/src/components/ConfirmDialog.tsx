import type { ReactNode } from 'react';
import { Modal } from './Modal.tsx';
import { InlineNotice } from './Feedback.tsx';

export function ConfirmDialog({
  title,
  eyebrow,
  description,
  confirmLabel,
  tone = 'danger',
  busy = false,
  error = null,
  children,
  onConfirm,
  onClose,
}: {
  readonly title: string;
  readonly eyebrow?: string;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly tone?: 'danger' | 'primary';
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly children?: ReactNode;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Modal title={title} eyebrow={eyebrow} onClose={busy ? () => undefined : onClose}>
      <div className="confirm-copy">{description}</div>
      {children}
      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}
      <div className="dialog-actions">
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className={tone === 'danger' ? 'danger' : 'primary'}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? '处理中…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
