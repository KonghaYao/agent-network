import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppHeader } from '../components/AppHeader.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import type { MeResponse } from '../lib/api.ts';
import {
  getRoom,
  listInbox,
  listMessages,
  listPins,
  listRooms,
  listSentDeliveries,
  markRoomRead,
  pinMessage,
  recallMessage,
  sendMessage,
  unpinMessage,
  type InboxCategory,
  type InboxPage,
  type MessagePage,
  type NetworkDelivery,
  type NetworkMessage,
  type NetworkRoomDetail,
  type NetworkRoomPin,
  type NetworkRoomSummary,
  type SendMessageInput,
} from '../lib/network-api.ts';
import { governanceError } from '../lib/network-errors.ts';
import { roleLabel } from '../lib/board-rules.ts';
import { ChatHeaderActions } from './ChatHeaderActions.tsx';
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
import { MessageSearch } from './MessageSearch.tsx';
import { PinnedBar, PinnedMessagesDialog } from './PinnedMessages.tsx';
import { RoomGovernancePanel } from './RoomGovernancePanel.tsx';
import { hasActiveDeliveries, lastSeq, mergeDeliveries, mergeMessages } from './merge.ts';
import { RoomList } from './RoomList.tsx';
import { useMessageSearch } from './useMessageSearch.ts';
import type { TimelineJumpTarget } from './useVirtualTimeline.ts';
import './messages.css';
import './messages-chat.css';
import './messages-overlays.css';
import './messages-governance.css';
import './messages-attachments.css';

const PAGE_SIZE = 30;
const NEWER_PAGE_SIZE = 50;
const HISTORY_PAGE_SIZE = 200;
const HISTORY_JUMP_LIMIT = 80;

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
  const [membershipGeneration, setMembershipGeneration] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<readonly NetworkDelivery[]>([]);
  const [pins, setPins] = useState<readonly NetworkRoomPin[]>([]);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [pinsError, setPinsError] = useState<string | null>(null);
  const [pinnedBusyId, setPinnedBusyId] = useState<string | null>(null);
  const [governanceOpen, setGovernanceOpen] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [recallTarget, setRecallTarget] = useState<NetworkMessage | null>(null);
  const [recallBusy, setRecallBusy] = useState(false);
  const [recallError, setRecallError] = useState<string | null>(null);

  const [olderHasMore, setOlderHasMore] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<TimelineJumpTarget | null>(null);
  const jumpNonce = useRef(0);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);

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
  const olderCursorRef = useRef<string | null>(null);
  const olderHasMoreRef = useRef(false);
  const olderLoadingRef = useRef(false);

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
      setMembershipGeneration(null);
      setPins([]);
      setPinsError(null);
      setPinsOpen(false);
      setActionNotice(null);
      setActionError(null);
      olderCursorRef.current = null;
      setOlderHasMore(false);
      olderHasMoreRef.current = false;
      setOlderError(null);
      setJumpTarget(null);
      setJumpNotice(null);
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
        setMembershipGeneration(page.membershipGeneration);
        void listPins(targetRoomId)
          .then((rows) => {
            if (request === loadSeq.current) {
              setPins(rows);
              setPinsError(null);
            }
          })
          .catch((error: unknown) => {
            if (request === loadSeq.current) setPinsError(governanceError(error));
          });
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
    messagesRef.current = page.messages;
    olderCursorRef.current = page.nextCursor;
    setOlderHasMore(page.hasMore);
    olderHasMoreRef.current = page.hasMore;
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
      setMembershipGeneration(null);
      setPins([]);
      setPinsError(null);
      setPinsOpen(false);
      setActionNotice(null);
      setActionError(null);
      setUnreadFromSeq(null);
      olderCursorRef.current = null;
      setOlderHasMore(false);
      olderHasMoreRef.current = false;
      setJumpTarget(null);
      setJumpNotice(null);
      return;
    }
    void loadRoom(roomId);
  }, [roomId, loadRoom]);

  /**
   * All older-page loads share one cursor. Waiting for an in-flight page keeps
   * jump/search scans contiguous from the currently loaded head backwards, so
   * the virtual list never has a gap in the middle of history.
   */
  const loadOlderPage = useCallback(
    async (limit: number): Promise<MessagePage | null> => {
      if (roomId === null) return null;
      const generation = loadSeq.current;
      while (olderLoadingRef.current) {
        await new Promise((resolve) => window.setTimeout(resolve, 25));
        if (generation !== loadSeq.current) return null;
      }
      const cursor = olderCursorRef.current;
      if (cursor === null) return null;
      olderLoadingRef.current = true;
      setOlderLoading(true);
      setOlderError(null);
      try {
        const page = await listMessages(roomId, { beforeSeq: cursor, limit });
        if (
          generation !== loadSeq.current ||
          roomIdRef.current !== roomId
        ) {
          return null;
        }
        setMessages((current) => mergeMessages(current, page.messages));
        messagesRef.current = mergeMessages(
          messagesRef.current,
          page.messages,
        );
        olderCursorRef.current = page.nextCursor;
        olderHasMoreRef.current = page.hasMore;
            setOlderHasMore(page.hasMore);
        return page;
      } catch (error) {
        if (generation === loadSeq.current) {
          setOlderError(errorMessage(error));
        }
        return null;
      } finally {
        olderLoadingRef.current = false;
        if (generation === loadSeq.current) setOlderLoading(false);
      }
    },
    [roomId],
  );

  const loadOlder = useCallback(() => {
    void loadOlderPage(PAGE_SIZE);
  }, [loadOlderPage]);

  const ensureMessageLoaded = useCallback(
    async (matches: (message: NetworkMessage) => boolean): Promise<boolean> => {
      if (messagesRef.current.some(matches)) return true;
      for (let pageIndex = 0; pageIndex < HISTORY_JUMP_LIMIT; pageIndex += 1) {
        if (!olderHasMoreRef.current) break;
        const page = await loadOlderPage(HISTORY_PAGE_SIZE);
        if (page === null) break;
        if (page.messages.some(matches)) return true;
        if (!page.hasMore) break;
      }
      return messagesRef.current.some(matches);
    },
    [loadOlderPage],
  );

  const requestJump = useCallback((messageId: string) => {
    jumpNonce.current += 1;
    setJumpTarget({ messageId, nonce: jumpNonce.current });
  }, []);

  const jumpToMessage = useCallback(
    async (target: { readonly messageId: string; readonly roomSeq?: string }) => {
      const predicate = (message: NetworkMessage): boolean =>
        message.id === target.messageId;
      if (!messagesRef.current.some(predicate)) {
        setJumpNotice('正在按需加载历史消息…');
        const found = await ensureMessageLoaded(predicate);
        if (roomIdRef.current !== roomId) return;
        setJumpNotice(null);
        if (!found) {
          setActionError('没有找到这条消息，可能已超出可读历史。');
          return;
        }
      }
      requestJump(target.messageId);
    },
    [ensureMessageLoaded, requestJump, roomId],
  );

  const messageSearch = useMessageSearch({
    roomId,
    messagesRef,
    loadOlderPage,
    onJump: (messageId) => void jumpToMessage({ messageId }),
  });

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
      setMembershipGeneration(page.membershipGeneration);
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
    let lastPinsPoll = 0;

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
          if (now - lastPinsPoll > 15_000) {
            const nextPins = await listPins(roomId).catch(() => null);
            if (!cancelled && nextPins !== null) {
              setPins(nextPins);
              setPinsError(null);
            }
            lastPinsPoll = now;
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
    if (actionNotice === null) return;
    const timer = window.setTimeout(() => setActionNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [actionNotice]);

  useEffect(() => {
    if (jumpNotice === null) return;
    const timer = window.setTimeout(() => setJumpNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [jumpNotice]);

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
      if (membershipGeneration === null) {
        throw new Error('room membership generation is not loaded');
      }
      setSending(true);
      setSendError(null);
      try {
        const result = await sendMessage(room.id, {
          ...input,
          senderMembershipGeneration: membershipGeneration,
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
    [room, membershipGeneration, loadRooms, refreshPendingCount],
  );

  const openInbox = useCallback(() => {
    setGovernanceOpen(false);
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

  // Coordinator run links carry `?message=<id>` so a result reference opens
  // the exact reply, loading older pages when the target is outside the first
  // page. It is a one-shot focus.
  const focusedMessageRef = useRef(false);
  const focusMessageId = new URLSearchParams(window.location.search).get('message');
  useEffect(() => {
    if (focusMessageId === null || focusedMessageRef.current) return;
    if (room === null || messagesLoading) return;
    focusedMessageRef.current = true;
    void jumpToMessage({ messageId: focusMessageId });
  }, [focusMessageId, room, messagesLoading, jumpToMessage]);

  const selectedRoom = useMemo(
    () => rooms.find((candidate) => candidate.id === roomId) ?? null,
    [rooms, roomId],
  );
  const myRole =
    room === null
      ? null
      : (room.members.find((member) => member.userId === currentUserId)?.role ?? null);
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
          )} 个 Agent${myRole === null ? '' : ` · 我是${roleLabel(myRole)}`}`
        : room.directPeer === null
          ? '私聊'
          : `${kindLabel(room.directPeer.kind)} 私聊`;

  const canModerate =
    room !== null &&
    room.kind === 'group' &&
    (myRole === 'owner' || myRole === 'admin');
  const canPin = room !== null && (room.kind === 'direct' || canModerate);

  const refreshPins = useCallback(async () => {
    if (roomId === null) return;
    try {
      const next = await listPins(roomId);
      setPins(next);
      setPinsError(null);
    } catch (error) {
      setPinsError(governanceError(error));
    }
  }, [roomId]);

  const jumpToPin = useCallback(
    (pin: NetworkRoomPin) => {
      setPinsOpen(false);
      void jumpToMessage({
        messageId: pin.message.id,
        roomSeq: pin.message.roomSeq,
      });
    },
    [jumpToMessage],
  );

  const handlePin = useCallback(
    async (message: NetworkMessage) => {
      if (room === null) return;
      setPinnedBusyId(message.id);
      setActionError(null);
      try {
        const result = await pinMessage(message.id);
        setPins((current) => [
          result.pin,
          ...current.filter((pin) => pin.messageId !== message.id),
        ]);
        setMessages((current) =>
          current.map((row) => (row.id === message.id ? { ...row, pinned: true } : row)),
        );
        setActionNotice('消息已置顶。');
      } catch (error) {
        setActionError(governanceError(error));
      } finally {
        setPinnedBusyId(null);
      }
    },
    [room],
  );

  const handleUnpin = useCallback(
    async (messageId: string) => {
      setPinnedBusyId(messageId);
      setActionError(null);
      try {
        await unpinMessage(messageId);
        setPins((current) => current.filter((pin) => pin.messageId !== messageId));
        setMessages((current) =>
          current.map((row) => (row.id === messageId ? { ...row, pinned: false } : row)),
        );
        setActionNotice('已取消置顶。');
      } catch (error) {
        setActionError(governanceError(error));
      } finally {
        setPinnedBusyId(null);
      }
    },
    [],
  );

  const requestRecall = useCallback((message: NetworkMessage) => {
    setRecallError(null);
    setRecallTarget(message);
  }, []);

  const confirmRecall = useCallback(async () => {
    if (recallTarget === null) return;
    setRecallBusy(true);
    setRecallError(null);
    try {
      const updated = await recallMessage(recallTarget.id);
      setMessages((current) =>
        current.map((row) => (row.id === updated.id ? updated : row)),
      );
      setPins((current) => current.filter((pin) => pin.messageId !== updated.id));
      setRecallTarget(null);
      setActionNotice('消息已撤回，正文不可再读取。');
      await refreshPins();
    } catch (error) {
      setRecallError(governanceError(error));
    } finally {
      setRecallBusy(false);
    }
  }, [recallTarget, refreshPins]);

  const handleRoomChanged = useCallback(
    (next: NetworkRoomDetail) => {
      setRoom(next);
      void refreshPins();
      // Membership changes invalidate the per-member generation used by send.
      void syncNewer().catch(() => undefined);
    },
    [refreshPins, syncNewer],
  );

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
                <ChatHeaderActions
                  connection={connection}
                  searchOpen={messageSearch.open}
                  isGroup={room.kind === 'group'}
                  onToggleSearch={() =>
                    messageSearch.setOpen(!messageSearch.open)
                  }
                  onSync={() =>
                    void syncNewer().catch(() =>
                      setConnection('reconnecting'),
                    )
                  }
                  onOpenGovernance={() => {
                    setInboxOpen(false);
                    setGovernanceOpen(true);
                  }}
                  onOpenInbox={openInbox}
                />
              </header>

              <MessageSearch
                open={messageSearch.open}
                state={messageSearch.state}
                onSearch={(query) => void messageSearch.submit(query)}
                onJump={messageSearch.jump}
                onClose={messageSearch.close}
              />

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
              {jumpNotice === null ? null : (
                <div className="sync-banner" role="status">
                  {jumpNotice}
                </div>
              )}
              {actionNotice === null ? null : (
                <div className="sync-banner" role="status">
                  {actionNotice}
                </div>
              )}
              {actionError === null ? null : (
                <div className="connection-banner" role="alert">
                  {actionError}
                </div>
              )}

              <PinnedBar
                pins={pins}
                canPin={canPin}
                busy={pinnedBusyId !== null}
                error={pinsError}
                onOpen={() => setPinsOpen(true)}
                onJump={(pin) => void jumpToPin(pin)}
                onUnpin={(pin) => void handleUnpin(pin.messageId)}
              />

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
                canModerate={canModerate}
                onRetry={() => void loadRoom(room.id)}
                onLoadOlder={() => void loadOlder()}
                onReply={setReplyTo}
                onPin={(message) => void handlePin(message)}
                onUnpin={(message) => void handleUnpin(message.id)}
                onRecall={requestRecall}
                onScrollToMessage={(messageId) =>
                  void jumpToMessage({ messageId })
                }
                bottomToken={bottomToken}
                jumpTarget={jumpTarget}
              />

              <Composer
                roomId={room.id}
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

      {pinsOpen ? (
        <PinnedMessagesDialog
          pins={pins}
          canPin={canPin}
          busyId={pinnedBusyId}
          error={pinsError}
          onClose={() => setPinsOpen(false)}
          onJump={(pin) => void jumpToPin(pin)}
          onUnpin={(pin) => void handleUnpin(pin.messageId)}
        />
      ) : null}

      {governanceOpen && room !== null && room.kind === 'group' ? (
        <RoomGovernancePanel
          room={room}
          currentUserId={currentUserId}
          onClose={() => setGovernanceOpen(false)}
          onRoomChanged={handleRoomChanged}
          onExited={() => {
            setGovernanceOpen(false);
            window.location.href = '/messages';
          }}
        />
      ) : null}

      {recallTarget === null ? null : (
        <ConfirmDialog
          title="撤回消息"
          eyebrow="Message"
          description={
            <p>
              撤回后正文会立即清空，所有成员只能看到“消息已撤回”。
              引用该消息的回复也会失去正文。此操作不可撤销。
            </p>
          }
          confirmLabel="确认撤回"
          busy={recallBusy}
          error={recallError}
          onClose={() => {
            if (!recallBusy) setRecallTarget(null);
          }}
          onConfirm={() => void confirmRecall()}
        />
      )}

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
