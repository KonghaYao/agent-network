import { useMemo } from 'react';
import type {
  NetworkDelivery,
  NetworkMessage,
  NetworkRoomDetail,
  NetworkRoomMember,
  PersonKind,
} from '../lib/network-api.ts';
import { UserAvatar } from '../components/AppHeader.tsx';
import {
  deliveryStatusClass,
  deliveryStatusLabel,
  formatFullTime,
  formatMessageTime,
  kindLabel,
  truncate,
} from './format.ts';
import { deliveryFor } from './merge.ts';
import { MessageAttachments } from './MessageAttachments.tsx';
import { SafeBody } from './SafeBody.tsx';
import { useVirtualTimeline, type TimelineJumpTarget } from './useVirtualTimeline.ts';

const RECALL_WINDOW_MS = 120_000;

interface MessageListProps {
  readonly room: NetworkRoomDetail;
  readonly currentUserId: string;
  readonly messages: readonly NetworkMessage[];
  readonly deliveries: readonly NetworkDelivery[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly loadingOlder: boolean;
  readonly hasMoreOlder: boolean;
  readonly olderError: string | null;
  readonly unreadFromSeq: bigint | null;
  readonly canModerate: boolean;
  readonly onRetry: () => void;
  readonly onLoadOlder: () => void;
  readonly onReply: (message: NetworkMessage) => void;
  readonly onPin: (message: NetworkMessage) => void;
  readonly onUnpin: (message: NetworkMessage) => void;
  readonly onRecall: (message: NetworkMessage) => void;
  readonly onScrollToMessage: (messageId: string) => void;
  readonly bottomToken: number;
  readonly jumpTarget: TimelineJumpTarget | null;
}

export function MessageList({
  room,
  currentUserId,
  messages,
  deliveries,
  loading,
  error,
  loadingOlder,
  hasMoreOlder,
  olderError,
  unreadFromSeq,
  canModerate,
  onRetry,
  onLoadOlder,
  onReply,
  onPin,
  onUnpin,
  onRecall,
  onScrollToMessage,
  bottomToken,
  jumpTarget,
}: MessageListProps) {
  const messageById = useMemo(() => {
    const map = new Map<string, NetworkMessage>();
    for (const message of messages) map.set(message.id, message);
    return map;
  }, [messages]);

  const memberById = useMemo(() => {
    const map = new Map<string, NetworkRoomMember>();
    for (const member of room.members) map.set(member.userId, member);
    return map;
  }, [room.members]);
  const now = Date.now();
  const timeline = useVirtualTimeline({
    messages,
    roomId: room.id,
    isGroup: room.kind === 'group',
    hasMoreOlder,
    loadingOlder,
    onLoadOlder,
    bottomToken,
    jumpTarget,
  });
  const visibleMessages = messages.slice(
    timeline.startIndex,
    timeline.endIndex,
  );

  if (loading) {
    return (
      <div className="message-scroll loading-messages" aria-busy="true">
        <div className="message-skeleton left" />
        <div className="message-skeleton right" />
        <div className="message-skeleton left short" />
      </div>
    );
  }

  if (error !== null) {
    return (
      <div className="message-scroll">
        <div className="pane-state" role="alert">
          <p className="state-title">消息加载失败</p>
          <p className="muted">{error}</p>
          <button type="button" className="secondary" onClick={onRetry}>
            重试
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="message-scroll"
      ref={timeline.containerRef}
      data-testid="message-scroll"
      data-timeline-mode="virtual"
      data-loaded-messages={String(messages.length)}
      data-loaded-first-seq={messages[0]?.roomSeq ?? ''}
      data-loaded-last-seq={messages[messages.length - 1]?.roomSeq ?? ''}
      data-jump-target={jumpTarget?.messageId ?? ''}
      data-highlighted-id={timeline.highlightedId ?? ''}
      data-rendered-messages={String(
        timeline.endIndex - timeline.startIndex,
      )}
      data-window-start={String(timeline.startIndex)}
      data-window-end={String(timeline.endIndex)}
      data-total-height={String(Math.round(timeline.totalHeight))}
      onScroll={timeline.onScroll}
    >
      <div className="message-stack">
        <div className="timeline-head">
          {hasMoreOlder ? (
            <div className="load-older">
              <button
                type="button"
                className="secondary small"
                onClick={onLoadOlder}
                disabled={loadingOlder}
              >
                {loadingOlder ? '正在加载更早消息…' : '加载更早消息'}
              </button>
              {olderError === null ? null : (
                <p className="inline-error" role="alert">
                  {olderError}
                </p>
              )}
            </div>
          ) : (
            <p className="history-start">已到达可读历史起点</p>
          )}
        </div>

        {messages.length === 0 ? (
          <div className="empty-messages">
            <span className="empty-ornament" aria-hidden="true">
              ✦
            </span>
            <p className="state-title">还没有消息</p>
            <p className="muted">发一条消息开始这段会话。</p>
          </div>
        ) : (
          <div
            className="timeline-body"
            ref={timeline.viewportRef}
            style={{ height: `${String(timeline.totalHeight)}px` }}
            data-testid="timeline-body"
          >
            <div
              className="timeline-window"
              style={{ transform: `translateY(${String(timeline.topSpacer)}px)` }}
            >
              {visibleMessages.map((message, offset) => {
                const index = timeline.startIndex + offset;
                const own = message.senderUserId === currentUserId;
                const previous = messages[index - 1];
                const showSender =
                  room.kind === 'group' &&
                  !own &&
                  (previous === undefined ||
                    previous.senderUserId !== message.senderUserId);
                const unread =
                  unreadFromSeq !== null && BigInt(message.roomSeq) >= unreadFromSeq;
                const previousUnread =
                  unreadFromSeq !== null &&
                  previous !== undefined &&
                  BigInt(previous.roomSeq) >= unreadFromSeq;
                const member = memberById.get(message.senderUserId);
                const senderKind: PersonKind = member?.kind ?? message.senderKind;
                const canPinMessage = canModerate || room.kind === 'direct';
                const createdAtMs = Date.parse(message.createdAt);
                const withinRecallWindow =
                  Number.isFinite(createdAtMs) &&
                  now - createdAtMs <= RECALL_WINDOW_MS;
                const canRecallMessage =
                  !message.tombstone &&
                  (canModerate || (own && withinRecallWindow));
                return (
                  <div
                    key={message.id}
                    className="timeline-item"
                    data-timeline-message-id={message.id}
                    ref={timeline.refFor(message.id)}
                  >
                    {unread && !previousUnread ? (
                      <div className="unread-divider" role="separator">
                        <span>以下为新消息</span>
                      </div>
                    ) : null}
                    <article
                      className={`message-row ${own ? 'is-own' : 'is-other'}${
                        timeline.highlightedId === message.id
                          ? ' is-highlighted'
                          : ''
                      }`}
                      id={`message-${message.id}`}
                      aria-label={`${message.senderDisplayName} 在 ${formatFullTime(
                        message.createdAt,
                      )} 的消息`}
                    >
                {own ? null : (
                  <UserAvatar
                    name={message.senderDisplayName}
                    url={null}
                    className="message-avatar"
                  />
                )}
                <div className="message-main">
                  {showSender ? (
                    <div className="message-sender">
                      <span>{message.senderDisplayName}</span>
                      <span className={`kind-chip kind-${senderKind}`}>
                        {kindLabel(senderKind)}
                      </span>
                    </div>
                  ) : null}
                  <div className="bubble">
                    {message.replyToMessageId === null ? null : (
                      <ReplyQuote
                        replyId={message.replyToMessageId}
                        message={messageById.get(message.replyToMessageId)}
                        onJump={onScrollToMessage}
                      />
                    )}
                    {message.tombstone ? (
                      <p className="tombstone">消息已撤回</p>
                    ) : (
                      <div className="message-body">
                        <SafeBody body={message.body} format={message.bodyFormat} />
                      </div>
                    )}
                    {message.tombstone ? null : (
                      <MessageAttachments
                        roomId={room.id}
                        projectId={room.projectId}
                        attachments={message.attachments}
                        disabled={false}
                      />
                    )}
                    <MessageTargets
                      message={message}
                      deliveries={deliveries}
                      own={own}
                      memberById={memberById}
                    />
                  </div>
                  <div className="message-meta">
                    <time dateTime={message.createdAt}>
                      {formatMessageTime(message.createdAt)}
                    </time>
                    {own ? <span className="message-kind">我</span> : null}
                    {message.pinned ? (
                      <span className="pinned-chip">已置顶</span>
                    ) : null}
                    {message.tombstone ? null : (
                      <button
                        type="button"
                        className="message-action"
                        onClick={() => onReply(message)}
                        aria-label={`回复 ${message.senderDisplayName} 的消息`}
                      >
                        回复
                      </button>
                    )}
                    {canPinMessage && !message.tombstone ? (
                      message.pinned ? (
                        <button
                          type="button"
                          className="message-action"
                          data-testid={`message-unpin-${message.id}`}
                          onClick={() => onUnpin(message)}
                        >
                          取消置顶
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="message-action"
                          data-testid={`message-pin-${message.id}`}
                          onClick={() => onPin(message)}
                        >
                          置顶
                        </button>
                      )
                    ) : null}
                    {canRecallMessage ? (
                      <button
                        type="button"
                        className="message-action danger-text"
                        data-testid={`message-recall-${message.id}`}
                        onClick={() => onRecall(message)}
                      >
                        撤回
                      </button>
                    ) : null}
                  </div>
                </div>
                {own ? (
                  <UserAvatar
                    name={message.senderDisplayName}
                    url={null}
                    className="message-avatar"
                  />
                ) : null}
              </article>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <div className="message-bottom-anchor" aria-hidden="true" />
      </div>
    </div>
  );
}

function ReplyQuote({
  replyId,
  message,
  onJump,
}: {
  readonly replyId: string;
  readonly message: NetworkMessage | undefined;
  readonly onJump: (messageId: string) => void;
}) {
  if (message === undefined) {
    return (
      <div className="reply-quote is-missing">
        <span className="reply-author">引用了一条更早的消息</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="reply-quote"
      onClick={() => onJump(replyId)}
      aria-label={`查看 ${message.senderDisplayName} 被引用的消息`}
    >
      <span className="reply-author">{message.senderDisplayName}</span>
      <span className="reply-text">
        {message.tombstone ? '消息已撤回' : truncate(message.body, 90)}
      </span>
    </button>
  );
}

function MessageTargets({
  message,
  deliveries,
  own,
  memberById,
}: {
  readonly message: NetworkMessage;
  readonly deliveries: readonly NetworkDelivery[];
  readonly own: boolean;
  readonly memberById: ReadonlyMap<string, NetworkRoomMember>;
}) {
  if (message.targets.length === 0) return null;
  const mentions = message.targets.filter((target) => target.mention);
  const invokes = message.targets.filter((target) => target.invoke);
  return (
    <div className="target-summary">
      {mentions.length > 0 ? (
        <p className="mention-line">
          <span className="target-label">仅提醒</span>
          {mentions.map((target) => (
            <span className="mention-chip" key={target.userId}>
              @{target.displayName}
            </span>
          ))}
        </p>
      ) : null}
      {invokes.length > 0 ? (
        <div className="delivery-line" aria-label="处理请求状态">
          {invokes.map((target) => {
            const delivery = deliveryFor(deliveries, message.id, target.userId);
            const status = delivery?.status;
            const member = memberById.get(target.userId);
            return (
              <span
                className={`delivery-chip ${
                  own && status !== undefined ? deliveryStatusClass(status) : ''
                }`}
                key={target.userId}
                title={
                  delivery?.lastError === null || delivery?.lastError === undefined
                    ? undefined
                    : delivery.lastError
                }
              >
                <span className="delivery-name">
                  {target.displayName}
                  {member === undefined ? '' : ` · ${kindLabel(member.kind)}`}
                </span>
                <span className="delivery-state">
                  {own
                    ? status === undefined
                      ? '状态未知'
                      : deliveryStatusLabel(status)
                    : '处理请求'}
                </span>
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
