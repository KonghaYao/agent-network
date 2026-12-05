import type { NetworkRoomSummary } from '../lib/network-api.ts';
import {
  formatListTime,
  roomAvatarText,
  roomDisplayName,
  roomMeta,
} from './format.ts';

interface RoomListProps {
  readonly rooms: readonly NetworkRoomSummary[];
  readonly selectedRoomId: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly pendingCount: number;
  readonly onRetry: () => void;
  readonly onOpenInbox: () => void;
}

export function RoomList({
  rooms,
  selectedRoomId,
  loading,
  error,
  pendingCount,
  onRetry,
  onOpenInbox,
}: RoomListProps) {
  return (
    <aside className="room-pane" aria-label="会话列表">
      <div className="pane-head">
        <div>
          <p className="eyebrow">Network</p>
          <h1>消息</h1>
        </div>
        <button
          type="button"
          className="inbox-button"
          onClick={onOpenInbox}
          aria-label={pendingCount > 0 ? `收件箱，${String(pendingCount)} 条待处理` : '收件箱'}
        >
          <span aria-hidden="true">◎</span>
          <span>收件箱</span>
          {pendingCount > 0 ? (
            <span className="count-badge" aria-hidden="true">
              {pendingCount > 99 ? '99+' : String(pendingCount)}
            </span>
          ) : null}
        </button>
      </div>

      {loading ? <RoomListSkeleton /> : null}

      {error !== null && !loading ? (
        <div className="pane-state" role="alert">
          <p className="state-title">会话加载失败</p>
          <p className="muted">{error}</p>
          <button type="button" className="secondary" onClick={onRetry}>
            重试
          </button>
        </div>
      ) : null}

      {!loading && error === null && rooms.length === 0 ? (
        <div className="pane-state empty-rooms">
          <span className="empty-ornament" aria-hidden="true">
            ✉
          </span>
          <p className="state-title">还没有会话</p>
          <p className="muted">
            加入群聊或收到私聊后，会话会出现在这里。
          </p>
        </div>
      ) : null}

      {!loading && error === null && rooms.length > 0 ? (
        <ul className="room-items">
          {rooms.map((room) => {
            const selected = room.id === selectedRoomId;
            const name = roomDisplayName(room);
            const preview = room.lastMessagePreview;
            const showSender =
              room.kind === 'group' &&
              room.lastMessageSenderName !== null &&
              preview !== null;
            return (
              <li key={room.id}>
                <a
                  className={`room-item ${selected ? 'is-selected' : ''}`}
                  href={`/messages/${room.id}`}
                  aria-current={selected ? 'page' : undefined}
                  aria-label={`${name}，${roomMeta(room)}${
                    room.unreadCount > 0 ? `，${String(room.unreadCount)} 条未读` : ''
                  }`}
                >
                  <span
                    className={`room-avatar ${room.kind === 'group' ? 'is-group' : ''}`}
                    aria-hidden="true"
                  >
                    {roomAvatarText(room)}
                  </span>
                  <span className="room-copy">
                    <span className="room-topline">
                      <span className="room-name">{name}</span>
                      <span className="room-time">
                        {formatListTime(room.lastMessageAt)}
                      </span>
                    </span>
                    <span className="room-bottomline">
                      <span className="room-preview">
                        {preview === null
                          ? '还没有消息'
                          : `${showSender ? `${room.lastMessageSenderName}：` : ''}${preview}`}
                      </span>
                      {room.unreadCount > 0 ? (
                        <span
                          className="unread-dot"
                          aria-label={`${String(room.unreadCount)} 条未读`}
                        >
                          {room.unreadCount > 99 ? '99+' : String(room.unreadCount)}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      ) : null}

      <div className="pane-foot">
        <span className="room-count">{String(rooms.length)} 个会话</span>
        <span className="pane-note">消息由 Network 持久化</span>
      </div>
    </aside>
  );
}

function RoomListSkeleton() {
  return (
    <div className="room-skeleton" aria-busy="true" aria-label="正在加载会话">
      {[0, 1, 2, 3].map((index) => (
        <div className="skeleton-row" key={String(index)}>
          <span className="skeleton-avatar" />
          <span className="skeleton-copy">
            <span className="skeleton-line wide" />
            <span className="skeleton-line" />
          </span>
        </div>
      ))}
    </div>
  );
}
