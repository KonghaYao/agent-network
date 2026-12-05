import { Modal } from '../components/Modal.tsx';
import { InlineNotice } from '../components/Feedback.tsx';
import type { NetworkRoomPin } from '../lib/network-api.ts';
import { formatFullTime, truncate } from './format.ts';

export function PinnedBar({
  pins,
  canPin,
  busy,
  error,
  onOpen,
  onJump,
  onUnpin,
}: {
  readonly pins: readonly NetworkRoomPin[];
  readonly canPin: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onOpen: () => void;
  readonly onJump: (pin: NetworkRoomPin) => void;
  readonly onUnpin: (pin: NetworkRoomPin) => void;
}) {
  if (pins.length === 0 && error === null) return null;
  const first = pins[0];
  return (
    <div className="pinned-bar" data-testid="pinned-bar">
      <span className="pinned-mark" aria-hidden="true">
        置顶
      </span>
      {first === undefined ? (
        <span className="pinned-empty">{error ?? '暂无置顶消息'}</span>
      ) : (
        <>
          <button
            type="button"
            className="pinned-preview"
            data-testid="pinned-preview"
            onClick={() => onJump(first)}
            aria-label={`跳转到 ${first.message.senderDisplayName} 的置顶消息`}
          >
            <strong>{first.message.senderDisplayName}</strong>
            <span>{truncate(first.message.body, 60)}</span>
          </button>
          <span className="pinned-count">{pins.length} 条</span>
          <button
            type="button"
            className="ghost small"
            data-testid="pinned-open"
            onClick={onOpen}
          >
            查看全部
          </button>
          {canPin ? (
            <button
              type="button"
              className="ghost small"
              data-testid="pinned-unpin"
              disabled={busy}
              onClick={() => onUnpin(first)}
            >
              取消置顶
            </button>
          ) : null}
        </>
      )}
      {error === null || first === undefined ? null : (
        <span className="pinned-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

export function PinnedMessagesDialog({
  pins,
  canPin,
  busyId,
  error,
  onClose,
  onJump,
  onUnpin,
}: {
  readonly pins: readonly NetworkRoomPin[];
  readonly canPin: boolean;
  readonly busyId: string | null;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onJump: (pin: NetworkRoomPin) => void;
  readonly onUnpin: (pin: NetworkRoomPin) => void;
}) {
  return (
    <Modal title="置顶消息" eyebrow="Pinned" wide onClose={onClose}>
      <p className="dialog-hint">
        置顶消息会显示在会话顶部。群聊中群主和管理员可以置顶，私聊双方都可以置顶。
      </p>
      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}
      {pins.length === 0 ? (
        <p className="compact-empty">当前没有置顶消息。</p>
      ) : (
        <ul className="pinned-list">
          {pins.map((pin) => (
            <li
              className="pinned-row"
              key={pin.messageId}
              data-testid={`pinned-row-${pin.messageId}`}
            >
              <div className="pinned-copy">
                <div className="pinned-topline">
                  <strong>{pin.message.senderDisplayName}</strong>
                  <span className="contact-meta">
                    {formatFullTime(pin.message.createdAt)}
                  </span>
                </div>
                <p className="pinned-body">{truncate(pin.message.body, 240)}</p>
                <span className="contact-meta">
                  由 {pin.pinnedByDisplayName} 置顶于 {formatFullTime(pin.createdAt)}
                </span>
              </div>
              <div className="pinned-actions">
                <button
                  type="button"
                  className="secondary small"
                  data-testid={`pinned-jump-${pin.messageId}`}
                  onClick={() => onJump(pin)}
                >
                  跳转
                </button>
                {canPin ? (
                  <button
                    type="button"
                    className="ghost small"
                    data-testid={`pinned-row-unpin-${pin.messageId}`}
                    disabled={busyId !== null}
                    onClick={() => onUnpin(pin)}
                  >
                    {busyId === pin.messageId ? '取消中…' : '取消置顶'}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="dialog-actions">
        <button type="button" className="ghost" onClick={onClose}>
          关闭
        </button>
      </div>
    </Modal>
  );
}
