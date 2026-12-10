import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { useChatReference } from '@/features/projects/lib/chat-reference-context';
import type { ChatMessage, RoomMember } from '../api/types';
import { clearComposerDraft, readComposerDraft, type ReplyTarget } from '../lib/composer-draft';
import { forwardSenderLabel } from '../lib/forward';
import { latestLoadedSeq, oldestLoadedSeq } from '../lib/timeline-cache';
import { estimateRowSize } from '../lib/timeline-rows';
import { maxSeq } from '../lib/seq';
import { useMarkRoomRead } from '../hooks/use-mark-room-read';
import { useMentionSuggestions } from '../hooks/use-mention-suggestions';
import { useMessageSearch, type MessageSearchSource } from '../hooks/use-message-search';
import { useRoomDetail } from '../hooks/use-room-detail';
import { roomDetailQueryOptions } from '../api';
import { useRoomSync } from '../hooks/use-room-sync';
import { useRoomTimeline } from '../hooks/use-room-timeline';
import { useSendMessage } from '../hooks/use-send-message';
import { useTimelineJump } from '../hooks/use-timeline-jump';
import { useRoomPins, usePinMutations } from '../hooks/use-pins';
import { useDeliveryActions } from '../hooks/use-delivery-actions';
import { useRecallMessage } from '../hooks/use-message-actions';
import { canPinMessages, canRecallMessage, canSendInRoom } from '../lib/message-actions';
import { resolveReplyAgentTarget } from '../lib/reply-target';
import { ChatHeader } from './chat-header';
import {
  ChatBanner,
  ChatErrorState,
  ChatPaneSkeleton,
  EmptyTimeline,
  TimelineErrorState,
  TimelineLoading,
} from './chat-states';
import { Composer } from './composer/composer';
import type { ComposerReedit } from '../hooks/use-composer';
import { MeetingSummaryCard } from '@/features/meetings/components/meeting-summary-card';
import { ArchivedBanner } from '@/features/meetings/components/archived-banner';
import { meetingDetailQueryOptions } from '@/features/meetings/api/query-options';
import type { MeetingDetailView } from '@/features/meetings/api/types';
import { toast } from 'sonner';
import { ForwardDialog } from './forward-dialog';
import { InboxPanel } from './inbox-panel';
import { MessageSearchPanel } from './message-search-panel';
import { MessageTimeline } from './message-timeline';
import { MessageOutboxBar } from './message-outbox-bar';
import { PinnedBar } from './pinned-bar';
import { RoomAnnouncementBar } from './room-announcement-bar';
import { PinnedDialog } from './pinned-dialog';
import { RecallDialog } from './recall-dialog';

interface ChatPaneProps {
  readonly roomId: string;
  readonly currentUserId: string;
  readonly currentUserName: string;
  /**
   * The project workspace already renders the room title in its tab strip, so
   * the standalone room header (including its /messages back link) is hidden.
   */
  readonly embedded?: boolean;
  readonly meeting?: MeetingDetailView;
}

export function ChatPane({
  roomId,
  currentUserId,
  currentUserName,
  embedded = false,
  meeting,
}: ChatPaneProps) {
  const queryClient = useQueryClient();
  const room = useRoomDetail(roomId);
  const meetingId = room.data?.meeting?.meetingId ?? null;
  const linkedMeeting = useQuery({
    ...meetingDetailQueryOptions(meetingId ?? ''),
    enabled: meetingId !== null,
    initialData: meeting,
  });
  const activeMeeting = meeting ?? linkedMeeting.data;
  const activeMeetingId = activeMeeting?.id ?? null;
  // 会议默认只有创建者；@ 主群成员时服务端自动入会，所以 @ 选择器要包含主群成员。
  const parentRoomId = activeMeeting?.parentRoomId ?? null;
  const parentRoom = useQuery({
    ...roomDetailQueryOptions(parentRoomId ?? ''),
    enabled: parentRoomId !== null,
  });
  const chatReference = useChatReference();
  const pendingReference = chatReference?.pendingTaskReference;
  const taskReference = pendingReference?.roomId === roomId ? pendingReference.task : null;
  const mentionSuggestions = useMentionSuggestions(roomId);
  // Both the send contract and the room stream compare the current user's own
  // membership row. The room-level counter advances on every member change and
  // would always read as stale against the server's per-membership generation.
  const selfMember = room.data?.members.find((member) => member.userId === currentUserId) ?? null;
  const senderMembershipGeneration = selfMember?.generation ?? null;

  const [unreadFromSeq, setUnreadFromSeq] = useState<string | null>(null);
  const [unreadCountAtOpen, setUnreadCountAtOpen] = useState(0);
  const unreadLockedRef = useRef(false);
  useEffect(() => {
    if (room.data === undefined || unreadLockedRef.current) return;
    unreadLockedRef.current = true;
    setUnreadCountAtOpen(room.data.unreadCount);
    // The server derives the divider as max(readableFrom, lastRead + 1), so a
    // rejoin never shows pre-join history as unread.
    setUnreadFromSeq(room.data.unreadFromSeq);
  }, [room.data]);

  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(
    () => readComposerDraft(currentUserId, roomId)?.replyTo ?? null,
  );
  const [reedit, setReedit] = useState<ComposerReedit | null>(null);
  const reeditNonceRef = useRef(0);
  const [sentTick, setSentTick] = useState(0);
  const { send, sending, pending, outbox, retryOutbox, dismissOutbox, reconcileOutboxMessage } =
    useSendMessage({
      roomId,
      currentUserId,
      currentUserName,
      headSeq: room.data?.headSeq ?? null,
      senderMembershipGeneration,
      roomMembershipGeneration: room.data?.membershipGeneration ?? null,
      onSent: () => {
        setSentTick((current) => current + 1);
      },
    });

  const timeline = useRoomTimeline({
    roomId,
    currentUserId,
    unreadFromSeq,
    unreadCount: unreadCountAtOpen,
    pending,
  });

  const [nearBottom, setNearBottom] = useState(true);
  const nearBottomRef = useRef(true);
  const [newerCount, setNewerCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [accessLost, setAccessLost] = useState(false);
  const lastSelfGenerationRef = useRef<string | null>(null);
  const jumpActiveRef = useRef(false);
  /**
   * Deep-link/anchor jumps move the viewport without the viewer reading the
   * destination window. Keep the read watermark frozen until a real scroll
   * intent (wheel/touch/keyboard) or an explicit "back to latest" action.
   */
  const readSuppressedRef = useRef(false);
  const pendingReadSeqRef = useRef<string | null>(null);
  const readTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearReadTimer = useCallback(() => {
    if (readTimerRef.current !== null) {
      clearTimeout(readTimerRef.current);
      readTimerRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      clearReadTimer();
    },
    [clearReadTimer],
  );

  const handleNearBottomChange = useCallback(
    (next: boolean) => {
      nearBottomRef.current = next;
      setNearBottom(next);
      if (next) setNewerCount(0);
      else clearReadTimer();
    },
    [clearReadTimer],
  );

  const handleNewMessages = useCallback((count: number) => {
    setNewerCount((current) => current + count);
  }, []);

  const resetReadState = useCallback(() => {
    unreadLockedRef.current = false;
    setUnreadFromSeq(null);
    setUnreadCountAtOpen(0);
    pendingReadSeqRef.current = null;
    clearReadTimer();
  }, [clearReadTimer]);

  /**
   * A member-level generation change starts a new readable window. Cached
   * pages from the old window must be dropped: keeping them would show pre-join
   * bodies after a rejoin or after access was revoked.
   */
  const rebuildTimeline = useCallback(
    (message: string) => {
      resetReadState();
      setNotice(message);
      void queryClient.resetQueries({ queryKey: queryKeys.messages.room(roomId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(roomId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all });
    },
    [queryClient, resetReadState, roomId],
  );

  const handleMembershipChanged = useCallback(
    (reason: 'self' | 'access_lost') => {
      if (reason === 'access_lost') {
        setAccessLost(true);
        clearReadTimer();
        queryClient.removeQueries({ queryKey: queryKeys.messages.room(roomId) });
        queryClient.removeQueries({ queryKey: queryKeys.rooms.detail(roomId) });
        return;
      }
      // The refreshed detail owns the new generation; let the effect record it
      // instead of treating the stale one as another change.
      lastSelfGenerationRef.current = null;
      rebuildTimeline('成员已变化，消息已重新加载');
    },
    [clearReadTimer, queryClient, rebuildTimeline, roomId],
  );

  const handleRoomMembersChanged = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(roomId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all });
  }, [queryClient, roomId]);

  useEffect(() => {
    const generation = selfMember?.generation ?? null;
    if (generation === null) return;
    const previous = lastSelfGenerationRef.current;
    if (previous === null) {
      lastSelfGenerationRef.current = generation;
      return;
    }
    if (previous !== generation) {
      lastSelfGenerationRef.current = generation;
      rebuildTimeline('成员已变化，消息已重新加载');
    }
  }, [rebuildTimeline, selfMember?.generation]);

  const handleStreamReset = useCallback(() => {
    setNotice('消息流已重置，正在重新加载');
    void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(roomId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.messages.room(roomId) });
  }, [queryClient, roomId]);

  const latestSeq = useMemo(
    () => latestLoadedSeq(timeline.data, room.data?.headSeq ?? null),
    [room.data?.headSeq, timeline.data],
  );

  const sync = useRoomSync({
    roomId,
    currentUserId,
    enabled: room.isSuccess && timeline.isSuccess,
    currentSeq: latestSeq,
    // The web stream reports `room_memberships.generation`, not the room-level
    // counter. Falling back to the room-level value would loop forever.
    membershipGeneration: selfMember?.generation ?? null,
    isNearBottom: () => nearBottomRef.current,
    onNewMessages: handleNewMessages,
    onMessageCommitted: reconcileOutboxMessage,
    onMembershipChanged: handleMembershipChanged,
    onRoomMembersChanged: handleRoomMembersChanged,
    onReset: handleStreamReset,
  });

  const { markRead } = useMarkRoomRead(roomId, {
    resetKey: selfMember?.generation ?? roomId,
  });

  /**
   * Mark only what is actually visible. The 250ms debounce lets a scroll pass
   * settle; jump/anchor mode and a scrolled-up viewport never advance read.
   */
  const handleRenderedWatermark = useCallback(
    (lastVisibleSeq: string | null) => {
      if (lastVisibleSeq === null) return;
      if (!nearBottomRef.current || jumpActiveRef.current || readSuppressedRef.current) return;
      pendingReadSeqRef.current = maxSeq(pendingReadSeqRef.current, lastVisibleSeq);
      clearReadTimer();
      readTimerRef.current = setTimeout(() => {
        readTimerRef.current = null;
        if (!nearBottomRef.current || jumpActiveRef.current || readSuppressedRef.current) return;
        const target = pendingReadSeqRef.current;
        if (target !== null) markRead(target);
      }, 250);
    },
    [clearReadTimer, markRead],
  );

  const handleUserScrollIntent = useCallback(() => {
    readSuppressedRef.current = false;
  }, []);

  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = timeline.rows;
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual's chat mode is not memoizable by React Compiler
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => estimateRowSize(rows[index]),
    getItemKey: (index) => rows[index]?.key ?? `row-${String(index)}`,
    anchorTo: 'end',
    followOnAppend: true,
    scrollEndThreshold: 80,
    overscan: 6,
    paddingStart: 12,
    paddingEnd: 12,
  });

  const [searchParams, setSearchParams] = useSearchParams();
  const initialMessageId = searchParams.get('message');
  const hadInitialJumpRef = useRef(initialMessageId !== null);
  const handleJumpHandled = useCallback(() => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('message');
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);

  const jump = useTimelineJump({
    rows,
    virtualizer,
    hasOlder: timeline.hasOlder,
    isFetchingOlder: timeline.isLoadingOlder,
    loadOlder: timeline.loadOlder,
    initialMessageId,
    onJumpHandled: handleJumpHandled,
    enabled: timeline.isSuccess,
  });

  useEffect(() => {
    jumpActiveRef.current = jump.active;
    if (jump.active) {
      readSuppressedRef.current = true;
      clearReadTimer();
    }
  }, [clearReadTimer, jump.active]);

  const searchSource = useMemo<MessageSearchSource>(
    () => ({
      messages: timeline.messages,
      oldestSeq: oldestLoadedSeq(timeline.data),
      hasOlder: timeline.hasOlder,
    }),
    [timeline.data, timeline.hasOlder, timeline.messages],
  );
  const [inboxOpen, setInboxOpen] = useState(false);
  const navigate = useNavigate();
  const search = useMessageSearch({
    roomId,
    source: searchSource,
    onJump: (hit) => {
      if (hit.roomId === roomId) {
        jump.jumpToMessage(hit.messageId);
        return;
      }
      void navigate(
        `/messages/${encodeURIComponent(hit.roomId)}?message=${encodeURIComponent(hit.messageId)}`,
      );
    },
  });

  const pins = useRoomPins(roomId);
  const pinMutations = usePinMutations(roomId);
  const deliveryActions = useDeliveryActions(roomId);
  const recall = useRecallMessage(roomId);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [recallTarget, setRecallTarget] = useState<ChatMessage | null>(null);

  const recipientNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const member of room.data?.members ?? []) names.set(member.userId, member.displayName);
    return names;
  }, [room.data?.members]);

  const canPin = useMemo(
    () => (room.data === undefined ? false : canPinMessages(room.data, currentUserId)),
    [currentUserId, room.data],
  );

  const canRecall = useCallback(
    (message: ChatMessage) =>
      room.data === undefined ? false : canRecallMessage(message, room.data, currentUserId),
    [currentUserId, room.data],
  );

  const canReply = useMemo(
    () => (room.data === undefined ? false : canSendInRoom(room.data, currentUserId)),
    [currentUserId, room.data],
  );

  const [forwardTarget, setForwardTarget] = useState<ChatMessage | null>(null);

  const handleRecallConfirm = useCallback(async () => {
    if (recallTarget === null) return;
    try {
      await recall.mutateAsync(recallTarget.id);
      setRecallTarget(null);
    } catch {
      // The mutation already surfaced a toast; keep the dialog open for retry.
    }
  }, [recall, recallTarget]);

  const jumpFromOverlay = useCallback(
    (messageId: string) => {
      setPinnedOpen(false);
      jump.jumpToMessage(messageId);
    },
    [jump],
  );

  const scrollToBottom = useCallback(() => {
    readSuppressedRef.current = false;
    virtualizer.scrollToEnd({ behavior: 'smooth' });
    nearBottomRef.current = true;
    setNearBottom(true);
    setNewerCount(0);
  }, [virtualizer]);

  useEffect(() => {
    if (sentTick === 0) return;
    scrollToBottom();
  }, [scrollToBottom, sentTick]);

  const handleReplyToMessage = useCallback(
    (message: ChatMessage) => {
      // V1 parity: a human replying in a group prefills the replied Agent (or
      // the topmost Agent on its loaded parent chain). The composer turns that
      // mention into both @name text and an invoke target.
      const currentKind = room.data?.members.find(
        (member) => member.userId === currentUserId,
      )?.kind;
      const target =
        room.data?.kind === 'group' && currentKind === 'human'
          ? resolveReplyAgentTarget({
              messages: timeline.messages,
              messageId: message.id,
              members: room.data.members,
              currentUserId,
            })
          : null;
      setReplyTo({
        id: message.id,
        senderDisplayName: message.senderDisplayName,
        body: message.body,
        mention:
          target === null ? null : { userId: target.userId, displayName: target.displayName },
      });
      requestAnimationFrame(() => {
        document.getElementById('composer-body')?.focus();
      });
    },
    [currentUserId, room.data, timeline.messages],
  );

  const handleCancelReply = useCallback(() => {
    setReplyTo(null);
  }, []);

  const handleReedit = useCallback((message: ChatMessage, body: string) => {
    if (!message.tombstone) return;
    reeditNonceRef.current += 1;
    setReedit({ body, nonce: reeditNonceRef.current });
    setReplyTo(null);
    requestAnimationFrame(() => {
      document.getElementById('composer-body')?.focus();
    });
  }, []);

  const handleSend = useCallback(
    async (outgoing: Parameters<typeof send>[0]) => {
      try {
        await send(outgoing);
        clearComposerDraft(currentUserId, roomId);
        setReplyTo(null);
        // 会议中 @ 主群成员会新增参与者；刷新详情以更新参与者列表。
        if (activeMeetingId !== null) {
          await queryClient.invalidateQueries({
            queryKey: queryKeys.meetings.detail(activeMeetingId),
          });
        }
      } catch (error) {
        if (error instanceof ApiError && error.code === 'MEETING_ARCHIVED') {
          toast.error(error.message);
          const archivedMeetingId = activeMeetingId ?? meetingId;
          if (archivedMeetingId !== null) {
            await queryClient.invalidateQueries({
              queryKey: queryKeys.meetings.detail(archivedMeetingId),
            });
          }
          await queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(roomId) });
          await queryClient.invalidateQueries({ queryKey: queryKeys.meetings.all });
          throw error;
        }
        throw error;
      }
    },
    [activeMeetingId, currentUserId, meetingId, queryClient, roomId, send],
  );

  if (accessLost) {
    return (
      <ChatErrorState
        title="已离开该会话"
        description="你已不是该会话的成员，旧消息内容不再显示。"
        embedded={embedded}
      />
    );
  }

  if (room.isPending) return <ChatPaneSkeleton />;
  if (room.isError) {
    const notFound = room.error instanceof ApiError && room.error.status === 404;
    const forbidden = room.error instanceof ApiError && room.error.status === 403;
    return (
      <ChatErrorState
        title={notFound ? '会话不存在或无权访问' : forbidden ? '无权访问该会话' : '无法加载会话'}
        description={
          notFound
            ? '该会话可能已被解散，或你不在成员列表中。'
            : forbidden
              ? '请确认你仍是该会话的成员。'
              : '请检查网络后重试，或返回会话列表。'
        }
        {...(notFound || forbidden ? {} : { onRetry: () => void room.refetch() })}
        embedded={embedded}
      />
    );
  }

  const detail = room.data;
  const directAgentPeer =
    detail.kind === 'direct' && detail.directPeer !== null && detail.directPeer.kind === 'agent'
      ? detail.directPeer
      : null;
  const meetingMode =
    detail.kind === 'meeting' || (detail.meeting !== null && detail.meeting !== undefined);
  const pickerMembers =
    meetingMode && parentRoom.data !== undefined
      ? mergePickerMembers(detail.members, parentRoom.data.members)
      : detail.members;
  const renderComposer = meetingMode
    ? activeMeeting?.capabilities.canReadTranscript === true && activeMeeting.status === 'active'
    : true;

  return (
    <div className="flex h-full min-h-0 flex-col bg-muted/20">
      {embedded ? null : (
        <ChatHeader
          room={detail}
          currentUserId={currentUserId}
          meeting={activeMeeting}
          onSync={() => {
            sync.syncNow();
            void room.refetch();
            void pins.refetch();
          }}
          searchOpen={search.open}
          onToggleSearch={() => {
            search.setOpen(!search.open);
          }}
          onOpenInbox={() => {
            setInboxOpen(true);
          }}
          onExitedRoom={() => {
            void navigate('/messages');
          }}
        />
      )}

      {activeMeeting?.status === 'archived' ? <ArchivedBanner meeting={activeMeeting} /> : null}
      {activeMeeting?.status === 'archived' ? <MeetingSummaryCard meeting={activeMeeting} /> : null}
      {activeMeeting && !activeMeeting.capabilities.canReadTranscript ? (
        <p className="p-6 text-sm text-muted-foreground">
          你不是本场会议的参与者，只能查看会议纪要
        </p>
      ) : null}
      {search.open ? (
        <MessageSearchPanel
          open
          state={search.state}
          loadingMore={search.loadingMore}
          moreError={search.moreError}
          members={room.data?.members ?? []}
          onSearch={(query, options) => void search.submit(query, options)}
          onLoadMore={() => void search.loadMore()}
          onJump={search.jump}
          onClose={search.close}
        />
      ) : null}

      <RoomAnnouncementBar body={detail.announcement.body} />

      <PinnedBar
        pins={pins.data ?? []}
        canPin={canPin}
        busy={pinMutations.isPending}
        onOpen={() => {
          setPinnedOpen(true);
        }}
        onJump={jumpFromOverlay}
        onUnpin={pinMutations.unpin}
      />

      {sync.catchingUp ? <ChatBanner action={null}>正在补齐断线期间的消息…</ChatBanner> : null}

      {sync.syncError === null ? null : (
        <ChatBanner
          tone="error"
          action={
            <Button variant="ghost" size="sm" className="h-7" onClick={sync.syncNow}>
              立即重试
            </Button>
          }
        >
          消息同步失败，正在自动重试
        </ChatBanner>
      )}

      {notice === null ? null : (
        <ChatBanner
          action={
            <Button
              variant="ghost"
              size="sm"
              className="h-7"
              onClick={() => {
                setNotice(null);
              }}
            >
              知道了
            </Button>
          }
        >
          {notice}
        </ChatBanner>
      )}

      {jump.jumpError === null ? null : (
        <ChatBanner
          tone="error"
          action={
            <Button variant="ghost" size="sm" className="h-7" onClick={jump.clearJumpError}>
              知道了
            </Button>
          }
        >
          {jump.jumpError}
        </ChatBanner>
      )}

      <div className="relative min-h-0 flex-1">
        {timeline.isPending ? (
          <TimelineLoading />
        ) : timeline.isError ? (
          <TimelineErrorState onRetry={() => void timeline.refetch()} />
        ) : activeMeeting && !activeMeeting.capabilities.canReadTranscript ? (
          <div className="p-6 text-center text-sm text-muted-foreground">
            你不是本场会议的参与者，只能查看会议纪要
          </div>
        ) : timeline.messages.length === 0 ? (
          <EmptyTimeline />
        ) : (
          <MessageTimeline
            rows={rows}
            scrollRef={scrollRef}
            virtualizer={virtualizer}
            highlightedId={jump.highlightedId}
            hasOlder={timeline.hasOlder}
            isLoadingOlder={timeline.isLoadingOlder}
            olderError={timeline.olderError}
            onLoadOlder={timeline.loadOlder}
            onReply={handleReplyToMessage}
            onNearBottomChange={handleNearBottomChange}
            onRenderedWatermark={handleRenderedWatermark}
            onUserScrollIntent={handleUserScrollIntent}
            initialScrollToEnd={!hadInitialJumpRef.current}
            newerCount={newerCount}
            pageCount={timeline.data?.pages.length ?? 0}
            roomId={roomId}
            currentUserId={currentUserId}
            canPin={canPin}
            canRecall={canRecall}
            canReply={canReply}
            canForward={activeMeeting?.status !== 'archived'}
            recipientNames={recipientNames}
            onJumpToMessage={jump.jumpToMessage}
            onPin={pinMutations.pin}
            onUnpin={pinMutations.unpin}
            onRecall={setRecallTarget}
            onForward={setForwardTarget}
            onReedit={handleReedit}
            onCancelDelivery={(deliveryId) => {
              deliveryActions.cancel.mutate(deliveryId);
            }}
            onRetryDelivery={(deliveryId, attempt) => {
              deliveryActions.retry.mutate({ deliveryId, attempt });
            }}
            deliveryActionBusy={deliveryActions.busy}
          />
        )}

        {timeline.messages.length > 0 && !nearBottom ? (
          <Button
            size="sm"
            className="absolute right-4 bottom-4 z-10 h-8 rounded-full shadow-md"
            onClick={scrollToBottom}
          >
            <ArrowDown />
            {newerCount > 0 ? `${String(newerCount)} 条新消息` : '回到最新'}
          </Button>
        ) : null}
      </div>

      <MessageOutboxBar
        entries={outbox}
        sending={sending}
        onRetry={retryOutbox}
        onDismiss={dismissOutbox}
      />

      {renderComposer ? (
        <Composer
          roomId={roomId}
          roomKind={detail.kind}
          allowAttachments={!meetingMode}
          roomMembers={detail.members}
          loadedMessages={timeline.messages}
          currentUserKind={detail.members.find((member) => member.userId === currentUserId)?.kind}
          members={pickerMembers}
          currentUserId={currentUserId}
          mentionSuggestions={mentionSuggestions.data ?? []}
          mentionSuggestionsLoading={mentionSuggestions.isPending}
          autoInvokeAgent={directAgentPeer}
          replyTo={replyTo}
          reedit={reedit}
          taskReference={taskReference}
          onConsumeTaskReference={() => {
            if (pendingReference !== null && pendingReference !== undefined) {
              chatReference?.consumeTaskReference(pendingReference);
            }
          }}
          sending={sending}
          onCancelReply={handleCancelReply}
          onSend={handleSend}
        />
      ) : null}

      <PinnedDialog
        open={pinnedOpen}
        pins={pins.data ?? []}
        canPin={canPin}
        busy={pinMutations.isPending}
        onClose={() => {
          setPinnedOpen(false);
        }}
        onJump={jumpFromOverlay}
        onUnpin={pinMutations.unpin}
      />

      <InboxPanel open={inboxOpen} onOpenChange={setInboxOpen} />

      <RecallDialog
        message={recallTarget}
        pending={recall.isPending}
        onClose={() => {
          setRecallTarget(null);
        }}
        onConfirm={() => {
          void handleRecallConfirm();
        }}
      />

      {forwardTarget === null ? null : (
        <ForwardDialog
          open
          message={forwardTarget}
          senderLabel={forwardSenderLabel(forwardTarget, currentUserId)}
          sourceRoomId={roomId}
          onOpenChange={(open) => {
            if (!open) setForwardTarget(null);
          }}
        />
      )}
    </div>
  );
}

/** 会议 @ 选择器合并会议成员与主群成员；主群成员在发送时由服务端自动入会。 */
function mergePickerMembers(
  roomMembers: readonly RoomMember[],
  parentMembers: readonly RoomMember[],
): RoomMember[] {
  const seen = new Set(roomMembers.map((member) => member.userId));
  return [...roomMembers, ...parentMembers.filter((member) => !seen.has(member.userId))];
}
