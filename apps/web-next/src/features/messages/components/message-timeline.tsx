/* eslint-disable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions -- the scrollable log region is focusable and tracks wheel/touch/keyboard scrolling for read-watermark intent */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
} from 'react';
import { LoaderCircle } from 'lucide-react';
import type { Virtualizer } from '@tanstack/react-virtual';
import { Button } from '@/components/ui/button';
import type { ChatMessage } from '../api/types';
import { visibleMessageWatermark, type TimelineRow } from '../lib/timeline-rows';
import { MessageRow } from './message-row';
import { ChatBanner } from './chat-states';

interface MessageTimelineProps {
  readonly rows: readonly TimelineRow[];
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly virtualizer: Virtualizer<HTMLDivElement, Element>;
  readonly highlightedId: string | null;
  readonly hasOlder: boolean;
  readonly isLoadingOlder: boolean;
  readonly olderError: Error | null;
  readonly onLoadOlder: () => void;
  readonly onReply: (message: ChatMessage) => void;
  readonly onNearBottomChange: (nearBottom: boolean) => void;
  /**
   * Highest room seq among message rows intersecting the viewport. Read
   * watermark advances only through this value, never through the room head.
   */
  readonly onRenderedWatermark: (lastVisibleSeq: string | null) => void;
  /**
   * The viewer deliberately scrolled or used the keyboard. A deep-link walk
   * suppresses read advancement until this fires.
   */
  readonly onUserScrollIntent: () => void;
  readonly initialScrollToEnd: boolean;
  readonly newerCount: number;
  readonly pageCount: number;
  readonly roomId: string;
  readonly currentUserId: string;
  readonly canPin: boolean;
  readonly canRecall: (message: ChatMessage) => boolean;
  readonly canReply: boolean;
  readonly canForward: boolean;
  readonly recipientNames: ReadonlyMap<string, string>;
  readonly onJumpToMessage: (messageId: string) => void;
  readonly onPin: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
  readonly onRecall: (message: ChatMessage) => void;
  readonly onForward: (message: ChatMessage) => void;
  readonly onReedit: (message: ChatMessage, body: string) => void;
  readonly onCancelDelivery: (deliveryId: string) => void;
  readonly onRetryDelivery: (deliveryId: string, attempt: number) => void;
  readonly deliveryActionBusy: boolean;
}

const NEAR_BOTTOM_PX = 80;
const LOAD_OLDER_THRESHOLD_PX = 300;

export function MessageTimeline({
  rows,
  scrollRef,
  virtualizer,
  highlightedId,
  hasOlder,
  isLoadingOlder,
  olderError,
  onLoadOlder,
  onReply,
  onNearBottomChange,
  onRenderedWatermark,
  onUserScrollIntent,
  initialScrollToEnd,
  newerCount,
  pageCount,
  roomId,
  currentUserId,
  canPin,
  canRecall,
  canReply,
  canForward,
  recipientNames,
  onJumpToMessage,
  onPin,
  onUnpin,
  onRecall,
  onForward,
  onReedit,
  onCancelDelivery,
  onRetryDelivery,
  deliveryActionBusy,
}: MessageTimelineProps) {
  const initializedRef = useRef(false);
  const nearBottomRef = useRef(true);
  const loadFrameRef = useRef<number | null>(null);
  const olderAnchorRef = useRef<{
    readonly messageId: string;
    readonly offset: number;
    readonly pageCount: number;
  } | null>(null);
  const [showLoadOlder, setShowLoadOlder] = useState(false);
  const virtualItems = virtualizer.getVirtualItems();

  const reportRenderedWatermark = useCallback(() => {
    const container = scrollRef.current;
    if (container === null) return;
    const top = container.scrollTop;
    const bottom = top + container.clientHeight;
    onRenderedWatermark(visibleMessageWatermark(rows, virtualizer.getVirtualItems(), top, bottom));
  }, [onRenderedWatermark, rows, scrollRef, virtualizer]);

  // Initial paint of a loaded page (including deep-link windows that do not
  // scroll to the end) reports what is actually on screen.
  useEffect(() => {
    if (rows.length === 0) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(reportRenderedWatermark);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [reportRenderedWatermark, rows.length]);

  useEffect(
    () => () => {
      if (loadFrameRef.current !== null) cancelAnimationFrame(loadFrameRef.current);
    },
    [],
  );

  const requestOlder = useCallback(() => {
    if (!hasOlder || isLoadingOlder || loadFrameRef.current !== null) return;
    // Wait one frame so the virtualizer has observed the new scroll offset
    // before the count changes; otherwise prepended history can anchor against
    // a stale offset.
    loadFrameRef.current = requestAnimationFrame(() => {
      loadFrameRef.current = null;
      const container = scrollRef.current;
      if (container !== null) {
        const top = container.getBoundingClientRect().top;
        const messages = container.querySelectorAll<HTMLElement>('[data-message-id]');
        for (const element of messages) {
          const rect = element.getBoundingClientRect();
          if (rect.bottom > top + 1) {
            olderAnchorRef.current = {
              messageId: element.dataset.messageId ?? '',
              offset: rect.top - top,
              pageCount,
            };
            break;
          }
        }
      }
      onLoadOlder();
    });
  }, [hasOlder, isLoadingOlder, onLoadOlder, pageCount, scrollRef]);

  // The virtualizer anchors to the first row (often a date separator). When a
  // page is prepended, keep the first *message* at the same viewport offset so
  // reading position survives even at the absolute top of loaded history.
  useLayoutEffect(() => {
    const pending = olderAnchorRef.current;
    if (pending === null || pageCount <= pending.pageCount) return;
    const container = scrollRef.current;
    if (container === null) return;
    olderAnchorRef.current = null;

    const correct = () => {
      const element = [...container.querySelectorAll<HTMLElement>('[data-message-id]')].find(
        (candidate) => candidate.dataset.messageId === pending.messageId,
      );
      if (element === undefined) {
        const index = rows.findIndex(
          (row) => row.kind === 'message' && row.message.id === pending.messageId,
        );
        const target = index >= 0 ? virtualizer.getOffsetForIndex(index, 'start') : undefined;
        if (target !== undefined) {
          container.scrollTop = Math.max(0, target[0] - pending.offset);
        }
        return;
      }
      const offset = element.getBoundingClientRect().top - container.getBoundingClientRect().top;
      const delta = offset - pending.offset;
      if (Math.abs(delta) > 1) container.scrollTop += delta;
    };

    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(correct);
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [pageCount, rows, scrollRef, virtualizer]);

  useEffect(() => {
    if (!initialScrollToEnd || initializedRef.current || rows.length === 0) return;
    let cancelled = false;
    let second = 0;
    const first = requestAnimationFrame(() => {
      if (cancelled) return;
      virtualizer.scrollToEnd();
      second = requestAnimationFrame(() => {
        if (cancelled) return;
        virtualizer.scrollToEnd();
        initializedRef.current = true;
        nearBottomRef.current = true;
        onNearBottomChange(true);
        reportRenderedWatermark();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [initialScrollToEnd, onNearBottomChange, reportRenderedWatermark, rows.length, virtualizer]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const distanceToBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
    const nearBottom = distanceToBottom <= NEAR_BOTTOM_PX;
    if (nearBottom !== nearBottomRef.current) {
      nearBottomRef.current = nearBottom;
      onNearBottomChange(nearBottom);
    }
    setShowLoadOlder(element.scrollTop < LOAD_OLDER_THRESHOLD_PX);
    if (element.scrollTop < LOAD_OLDER_THRESHOLD_PX) requestOlder();
    reportRenderedWatermark();
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {olderError === null ? null : (
        <ChatBanner
          tone="error"
          action={
            <Button variant="ghost" size="sm" className="h-7" onClick={requestOlder}>
              重试
            </Button>
          }
        >
          更早的消息加载失败
        </ChatBanner>
      )}

      {(hasOlder || isLoadingOlder) && (showLoadOlder || isLoadingOlder) ? (
        <div className="pointer-events-none absolute top-2 left-1/2 z-10 -translate-x-1/2">
          <Button
            variant="outline"
            size="sm"
            className="pointer-events-auto h-7 rounded-full bg-background/95 px-3 text-[11px] shadow-sm"
            onClick={requestOlder}
            disabled={isLoadingOlder}
            aria-label="加载更早的消息"
          >
            {isLoadingOlder ? <LoaderCircle className="animate-spin" /> : null}
            {isLoadingOlder ? '加载中' : '加载更早'}
          </Button>
        </div>
      ) : null}

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {newerCount > 0 ? `${String(newerCount)} 条新消息` : ''}
      </p>

      <div
        ref={scrollRef}
        role="log"
        aria-label="消息时间线"
        aria-live="off"
        tabIndex={0}
        onScroll={handleScroll}
        onWheel={onUserScrollIntent}
        onTouchMove={onUserScrollIntent}
        onKeyDown={onUserScrollIntent}
        onPointerDown={(event) => {
          // Scrollbar drags target the scroll container itself.
          if (event.target === event.currentTarget) onUserScrollIntent();
        }}
        className="scrollbar-subtle h-full min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
      >
        <div
          className="relative w-full"
          style={{ height: `${String(virtualizer.getTotalSize())}px` }}
        >
          {virtualItems.map((item) => {
            const row = rows[item.index];
            if (row === undefined) return null;
            return (
              <div
                key={item.key}
                data-index={item.index}
                ref={virtualizer.measureElement}
                className="absolute top-0 left-0 w-full"
                style={{ transform: `translateY(${String(item.start)}px)` }}
              >
                {row.kind === 'date' ? (
                  <div className="flex justify-center py-2">
                    <span className="rounded-full bg-muted px-2.5 py-1 text-[10px] text-muted-foreground">
                      {row.label}
                    </span>
                  </div>
                ) : row.kind === 'unread' ? (
                  <div
                    role="separator"
                    aria-label={`${String(row.count)} 条未读消息`}
                    className="flex items-center gap-2 px-4 py-2 text-[10px] font-medium text-rose-600 dark:text-rose-400"
                  >
                    <span className="h-px flex-1 bg-rose-500/30" aria-hidden="true" />
                    {row.count > 0 ? `${String(row.count)} 条未读` : '以下是未读'}
                    <span className="h-px flex-1 bg-rose-500/30" aria-hidden="true" />
                  </div>
                ) : (
                  <MessageRow
                    row={row}
                    highlighted={highlightedId === row.message.id}
                    roomId={roomId}
                    currentUserId={currentUserId}
                    canPin={canPin}
                    canRecall={canRecall}
                    canReply={canReply}
                    canForward={canForward}
                    recipientNames={recipientNames}
                    onReply={onReply}
                    onJumpToMessage={onJumpToMessage}
                    onPin={onPin}
                    onUnpin={onUnpin}
                    onRecall={onRecall}
                    onForward={onForward}
                    onReedit={onReedit}
                    onCancelDelivery={onCancelDelivery}
                    onRetryDelivery={onRetryDelivery}
                    deliveryActionBusy={deliveryActionBusy}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
