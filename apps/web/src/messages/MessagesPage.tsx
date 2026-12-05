import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppHeader } from '../components/AppHeader.tsx';
import type { MeResponse } from '../lib/api.ts';
import {
  getRoom,
  listInbox,
  listMessages,
  listRooms,
  listSentDeliveries,
  markRoomRead,
  sendMessage,
  type InboxCategory,
  type InboxPage,
  type MessagePage,
  type NetworkDelivery,
  type NetworkMessage,
  type NetworkRoomDetail,
  type NetworkRoomSummary,
  type SendMessageInput,
} from '../lib/network-api.ts';
import { Composer } from './Composer.tsx';
import {
  errorMessage,
  kindLabel,
  roomDisplayName,
  roomMeta,
  unreadBoundarySeq,
} from './format.ts';
import { InboxPanel } from './InboxPanel.tsx';
import { MessageList } from './MessageList.tsx';
import { hasActiveDeliveries, lastSeq, mergeDeliveries, mergeMessages } from './merge.ts';
import { RoomList } from './RoomList.tsx';
import './messages.css';
import './messages-chat.css';
import './messages-overlays.css';

const PAGE_SIZE = 30;
const NEWER_PAGE_SIZE = 50;

interface MessagesPageProps {
  readonly me: MeResponse;
}

export function MessagesPage({ me }: MessagesPageProps) {
  const roomId = readRoomId();
  const currentUserId = me.user.id;

  const [rooms, setRooms] = useState<readonly NetworkRoomSummary[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(true);
  const [roomsError, setRoomsError] = useState<string | null>(null);

  const [room, setRoom] = useState<NetworkRoomDetail | null>(null);
  const [roomLoading, setRoomLoading] = useState(roomId !== null);
  const [roomError, setRoomError] = useState<string | null>(null);

  const [messages, setMessages] = useState<readonly NetworkMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(roomId !== null);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<readonly NetworkDelivery[]>([]);

  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [olderHasMore, setOlderHasMore] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);

  const [unreadFromSeq, setUnreadFromSeq] = useState<bigint | null>(null);
  const [replyTo, setReplyTo] = useState<NetworkMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [connection, setConnection] = useState<'online' | 'reconnecting'>('online');
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [bottomToken, setBottomToken] = useState(0);

  const [inboxOpen, setInboxOpen] = useState(false);
  const [inboxCategory, setInboxCategory] = useState<InboxCategory>('pending');
  const [inboxPage, setInboxPage] = useState<InboxPage | null>(null);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);

  const messagesRef = useRef<readonly NetworkMessage[]>([]);
  const deliveriesRef = useRef<readonly NetworkDelivery[]>([]);
  const inboxRequestSeq = useRef(0);
  const loadSeq = useRef(0);
  const roomIdRef = useRef<string | null>(roomId);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  useEffect(() => {
    deliveriesRef.current = deliveries;
  }, [deliveries]);
  useEffect(() => {
    roomIdRef.current = roomId;
  }, [roomId]);

  const loadRooms = useCallback(async (silent = false) => {
    if (!silent) setRoomsLoading(true);
    try {
      const next = await listRooms(50);
      setRooms(next);
      setRoomsError(null);
    } catch (error) {
      if (!silent) setRoomsError(errorMessage(error));
    } finally {
      if (!silent) setRoomsLoading(false);
    }
  }, []);

  const loadInbox = useCallback(async (category: InboxCategory) => {
    const request = ++inboxRequestSeq.current;
    setInboxLoading(true);
    setInboxError(null);
    try {
      const page = await listInbox(category, 50);
      if (request !== inboxRequestSeq.current) return;
      setInboxPage(page);
      setPendingCount(page.pendingCount);
    } catch (error) {
      if (request !== inboxRequestSeq.current) return;
      setInboxError(errorMessage(error));
    } finally {
      if (request === inboxRequestSeq.current) setInboxLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRooms();
    void loadInbox('pending');
  }, [loadRooms, loadInbox]);

  const refreshPendingCount = useCallback(async () => {
    try {
      const page = await listInbox('pending', 1);
      setPendingCount(page.pendingCount);
    } catch {
      // The inbox panel keeps its last explicit error; the badge is advisory.
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => void refreshPendingCount(), 20_000);
    return () => window.clearInterval(timer);
  }, [refreshPendingCount]);

  const loadRoom = useCallback(
    async (targetRoomId: string) => {
      const request = ++loadSeq.current;
      setRoom(null);
      setRoomLoading(true);
      setRoomError(null);
      setMessagesLoading(true);
      setMessagesError(null);
      setMessages([]);
      setDeliveries([]);
      setOlderCursor(null);
      setOlderHasMore(false);
      setOlderError(null);
      setUnreadFromSeq(null);
      setReplyTo(null);
      setSendError(null);
      setConnection('online');
      try {
        const [detail, page] = await Promise.all([
          getRoom(targetRoomId),
          listMessages(targetRoomId, { limit: PAGE_SIZE }),
        ]);
        if (request !== loadSeq.current) return;
        setRoom(detail);
        applyPage(page);
        const boundary = unreadBoundarySeq(detail);
        const hasUnreadFromOthers =
          boundary !== null &&
          page.messages.some(
            (message) =>
              BigInt(message.roomSeq) >= boundary &&
              message.senderUserId !== currentUserId,
          );
        setUnreadFromSeq(hasUnreadFromOthers ? boundary : null);
        setMessagesLoading(false);
        if (document.visibilityState === 'visible') {
          void markRoomRead(targetRoomId, detail.headSeq).catch(() => undefined);
        }
        const sent = await listSentDeliveries(targetRoomId, 200).catch(() => []);
        if (request === loadSeq.current) setDeliveries(sent);
        void loadRooms(true);
      } catch (error) {
        if (request !== loadSeq.current) return;
        const message = errorMessage(error);
        setRoomError(message);
        setMessagesError(message);
        setMessagesLoading(false);
      } finally {
        if (request === loadSeq.current) setRoomLoading(false);
      }
    },
    [currentUserId, loadRooms],
  );

  function applyPage(page: MessagePage): void {
    setMessages(page.messages);
    setOlderCursor(page.nextCursor);
    setOlderHasMore(page.hasMore);
  }

  useEffect(() => {
    if (roomId === null) {
      loadSeq.current += 1;
      setRoom(null);
      setRoomLoading(false);
      setRoomError(null);
      setMessages([]);
      setMessagesLoading(false);
      setMessagesError(null);
      setDeliveries([]);
      setUnreadFromSeq(null);
      setOlderCursor(null);
      setOlderHasMore(false);
      return;
    }
    void loadRoom(roomId);
  }, [roomId, loadRoom]);

  const loadOlder = useCallback(async () => {
    if (roomId === null || olderCursor === null || olderLoading) return;
    setOlderLoading(true);
    setOlderError(null);
    try {
      const page = await listMessages(roomId, {
        beforeSeq: olderCursor,
        limit: PAGE_SIZE,
      });
      setMessages((current) => mergeMessages(current, page.messages));
      setOlderCursor(page.nextCursor);
      setOlderHasMore(page.hasMore);
    } catch (error) {
      setOlderError(errorMessage(error));
    } finally {
      setOlderLoading(false);
    }
  }, [roomId, olderCursor, olderLoading]);

  const syncNewer = useCallback(async (): Promise<number> => {
    if (roomId === null) return 0;
    let cursor = lastSeq(messagesRef.current);
    let added = 0;
    let newestWatermark: string | null = null;
    for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
      const page = await listMessages(roomId, {
        ...(cursor === null ? {} : { afterSeq: cursor }),
        limit: NEWER_PAGE_SIZE,
      });
      newestWatermark = page.watermark;
      if (page.messages.length === 0) break;
      const known = new Set(messagesRef.current.map((message) => message.id));
      added += page.messages.filter((message) => !known.has(message.id)).length;
      setMessages((current) => mergeMessages(current, page.messages));
      messagesRef.current = mergeMessages(messagesRef.current, page.messages);
      cursor = lastSeq(page.messages) ?? cursor;
      if (!page.hasMore) break;
    }
    if (added > 0) {
      void listSentDeliveries(roomId, 200)
        .then((next) => setDeliveries((current) => mergeDeliveries(current, next)))
        .catch(() => undefined);
      if (newestWatermark !== null && document.visibilityState === 'visible') {
        void markRoomRead(roomId, newestWatermark).catch(() => undefined);
      }
      void loadRooms(true);
      setSyncNotice(`已补读 ${String(added)} 条新消息`);
    }
    return added;
  }, [roomId, loadRooms]);

  const roomReady = room !== null;
  useEffect(() => {
    if (roomId === null || !roomReady) return;
    let cancelled = false;
    let timer: number | undefined;
    let backoff = 2_000;
    let lastDeliveryPoll = 0;

    const run = async () => {
      if (cancelled) return;
      if (document.visibilityState === 'visible') {
        try {
          await syncNewer();
          if (cancelled) return;
          setConnection('online');
          backoff = 2_000;
          const now = Date.now();
          if (now - lastDeliveryPoll > 6_000 || hasActiveDeliveries(deliveriesRef.current)) {
            const next = await listSentDeliveries(roomId, 200);
            if (!cancelled) setDeliveries((current) => mergeDeliveries(current, next));
            lastDeliveryPoll = now;
          }
        } catch {
          if (cancelled) return;
          setConnection('reconnecting');
          backoff = Math.min(backoff * 2, 30_000);
        }
      }
      if (!cancelled) timer = window.setTimeout(() => void run(), backoff);
    };

    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      backoff = 2_000;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => void run(), 0);
    };

    timer = window.setTimeout(() => void run(), 3_000);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [roomId, roomReady, syncNewer]);

  useEffect(() => {
    if (syncNotice === null) return;
    const timer = window.setTimeout(() => setSyncNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [syncNotice]);

  useEffect(() => {
    if (!inboxOpen) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadInbox(inboxCategory);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [inboxOpen, inboxCategory, loadInbox]);

  const handleSend = useCallback(
    async (input: Omit<SendMessageInput, 'senderMembershipGeneration'>) => {
      if (room === null) throw new Error('room is not loaded');
      setSending(true);
      setSendError(null);
      try {
        const result = await sendMessage(room.id, {
          ...input,
          senderMembershipGeneration: room.membershipGeneration,
        });
        setMessages((current) => mergeMessages(current, [result.message]));
        setDeliveries((current) => mergeDeliveries(current, result.deliveries));
        setReplyTo(null);
        setBottomToken((token) => token + 1);
        if (document.visibilityState === 'visible') {
          void markRoomRead(room.id, result.message.roomSeq).catch(() => undefined);
        }
        void loadRooms(true);
        void refreshPendingCount();
      } catch (error) {
        setSendError(errorMessage(error));
        throw error;
      } finally {
        setSending(false);
      }
    },
    [room, loadRooms, refreshPendingCount],
  );

  const openInbox = useCallback(() => {
    setInboxOpen(true);
    void loadInbox(inboxCategory);
  }, [inboxCategory, loadInbox]);

  const closeInbox = useCallback(() => setInboxOpen(false), []);

  const switchInbox = useCallback(
    (category: InboxCategory) => {
      setInboxCategory(category);
      void loadInbox(category);
    },
    [loadInbox],
  );

  const scrollToMessage = useCallback((messageId: string) => {
    const element = document.getElementById(`message-${messageId}`);
    if (element === null) return;
    element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    element.classList.add('is-highlighted');
    window.setTimeout(() => element.classList.remove('is-highlighted'), 1_200);
  }, []);

  // Coordinator run links carry `?message=<id>` so a result reference opens
  // the exact reply once its page is loaded. It is a one-shot focus.
  const focusedMessageRef = useRef(false);
  const focusMessageId = new URLSearchParams(window.location.search).get('message');
  useEffect(() => {
    if (focusMessageId === null || focusedMessageRef.current) return;
    if (!messages.some((message) => message.id === focusMessageId)) return;
    focusedMessageRef.current = true;
    window.setTimeout(() => scrollToMessage(focusMessageId), 60);
  }, [focusMessageId, messages, scrollToMessage]);

  const selectedRoom = useMemo(
    () => rooms.find((candidate) => candidate.id === roomId) ?? null,
    [rooms, roomId],
  );
  const roomTitle =
    room === null
      ? selectedRoom === null
        ? '会话'
        : roomDisplayName(selectedRoom)
      : roomDisplayName(room);
  const roomSubtitle =
    room === null
      ? selectedRoom === null
        ? ''
        : roomMeta(selectedRoom)
      : room.kind === 'group'
        ? `${String(room.memberCount)} 位成员 · ${String(
            room.members.filter((member) => member.kind === 'agent').length,
          )} 个 Agent`
        : room.directPeer === null
          ? '私聊'
          : `${kindLabel(room.directPeer.kind)} 私聊`;

  const openRoom = useCallback((targetRoomId: string) => {
    window.location.href = `/messages/${encodeURIComponent(targetRoomId)}`;
  }, []);

  return (
    <div className={`messenger-shell ${roomId === null ? 'no-room' : 'has-room'}`}>
      <AppHeader me={me} current="messages" />
      <main className="messenger-main">
        <div className={`room-column ${roomId === null ? '' : 'is-mobile-hidden'}`}>
          <RoomList
            rooms={rooms}
            selectedRoomId={roomId}
            loading={roomsLoading}
            error={roomsError}
            pendingCount={pendingCount}
            onRetry={() => void loadRooms()}
            onOpenInbox={openInbox}
          />
        </div>

        <section className="chat-column" aria-label="会话">
          {roomId === null ? (
            <ChatEmptyState pendingCount={pendingCount} onOpenInbox={openInbox} />
          ) : null}

          {roomId !== null && roomLoading ? (
            <div className="chat-loading" aria-busy="true">
              <span className="spinner" aria-hidden="true" />
              <p className="muted">正在打开会话…</p>
            </div>
          ) : null}

          {roomId !== null && !roomLoading && roomError !== null ? (
            <div className="chat-error" role="alert">
              <p className="state-title">会话打开失败</p>
              <p className="muted">{roomError}</p>
              <div className="chat-error-actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void loadRoom(roomId)}
                >
                  重试
                </button>
                <a className="ghost" href="/messages">
                  返回会话列表
                </a>
              </div>
            </div>
          ) : null}

          {room !== null && !roomLoading && roomError === null ? (
            <>
              <header className="chat-head">
                <a className="mobile-back" href="/messages" aria-label="返回会话列表">
                  ‹
                </a>
                <span
                  className={`chat-head-avatar ${
                    room.kind === 'group' ? 'is-group' : ''
                  }`}
                  aria-hidden="true"
                >
                  {room.kind === 'group'
                    ? '群'
                    : [...roomDisplayName(room)][0] ?? '?'}
                </span>
                <div className="chat-head-copy">
                  <div className="chat-title-row">
                    <h2>{roomTitle}</h2>
                    {room.kind === 'group' ? (
                      <span className="kind-chip kind-group">群聊</span>
                    ) : room.directPeer?.kind === 'agent' ? (
                      <span className="kind-chip kind-agent">Agent</span>
                    ) : null}
                  </div>
                  <p className="chat-subtitle">{roomSubtitle}</p>
                </div>
                <div className="chat-head-actions">
                  <span
                    className={`connection-pill ${connection}`}
                    data-testid="connection-status"
                    aria-live="polite"
                  >
                    {connection === 'online' ? '已连接' : '连接中断，正在补读'}
                  </span>
                  <button
                    type="button"
                    className="inbox-button compact"
                    onClick={() =>
                      void syncNewer().catch(() => setConnection('reconnecting'))
                    }
                    aria-label="加载新消息"
                    title="加载新消息"
                  >
                    ↻
                  </button>
                  <button
                    type="button"
                    className="inbox-button compact"
                    onClick={openInbox}
                    aria-label="打开收件箱"
                  >
                    ◎
                  </button>
                </div>
              </header>

              {connection === 'reconnecting' ? (
                <div className="connection-banner" role="status">
                  网络中断，消息已保留；恢复后会自动补读。
                </div>
              ) : null}
              {syncNotice === null ? null : (
                <div className="sync-banner" role="status">
                  {syncNotice}
                </div>
              )}

              <MessageList
                room={room}
                currentUserId={currentUserId}
                messages={messages}
                deliveries={deliveries}
                loading={messagesLoading}
                error={messagesError}
                loadingOlder={olderLoading}
                hasMoreOlder={olderHasMore}
                olderError={olderError}
                unreadFromSeq={unreadFromSeq}
                onRetry={() => void loadRoom(room.id)}
                onLoadOlder={() => void loadOlder()}
                onReply={setReplyTo}
                onScrollToMessage={scrollToMessage}
                bottomToken={bottomToken}
              />

              <Composer
                roomLabel={roomTitle}
                members={room.members}
                selfUserId={currentUserId}
                replyTo={replyTo}
                sending={sending}
                error={sendError}
                onCancelReply={() => setReplyTo(null)}
                onSend={handleSend}
                onClearError={() => setSendError(null)}
              />
            </>
          ) : null}
        </section>
      </main>

      {inboxOpen ? (
        <InboxPanel
          category={inboxCategory}
          page={inboxPage}
          loading={inboxLoading}
          error={inboxError}
          onCategory={switchInbox}
          onRetry={() => void loadInbox(inboxCategory)}
          onClose={closeInbox}
          onOpenRoom={openRoom}
        />
      ) : null}
    </div>
  );
}

function ChatEmptyState({
  pendingCount,
  onOpenInbox,
}: {
  readonly pendingCount: number;
  readonly onOpenInbox: () => void;
}) {
  return (
    <div className="chat-empty">
      <div className="chat-empty-card">
        <span className="chat-empty-mark" aria-hidden="true">
          ◌
        </span>
        <p className="eyebrow">Network</p>
        <h1>选择一个会话</h1>
        <p className="muted">
          左侧列出你参与的私聊与群聊。消息、提醒与处理请求都保存在服务端。
        </p>
        <button type="button" className="secondary" onClick={onOpenInbox}>
          查看收件箱{pendingCount > 0 ? `（${String(pendingCount)}）` : ''}
        </button>
        <p className="chat-empty-note">已通过 Logto 登录</p>
      </div>
    </div>
  );
}

function readRoomId(): string | null {
  const match = /^\/messages\/([^/]+)\/?$/.exec(window.location.pathname);
  if (match === null || match[1] === undefined) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
