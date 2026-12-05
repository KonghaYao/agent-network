import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { RefObject } from 'react';
import type { NetworkMessage } from '../lib/network-api.ts';
import {
  anchorAtOffset,
  buildTimelineLayout,
  offsetForAnchor,
  windowRange,
  type TimelineAnchor,
} from './timeline-math.ts';

const NEAR_TOP_PX = 320;
const NEAR_BOTTOM_PX = 140;
const HIGHLIGHT_MS = 1_400;

export interface TimelineJumpTarget {
  readonly messageId: string;
  readonly nonce: number;
}

interface ViewportState {
  readonly top: number;
  readonly height: number;
  readonly bodyTop: number;
}

const EMPTY_VIEWPORT: ViewportState = { top: 0, height: 0, bodyTop: 0 };

export interface VirtualTimelineOptions {
  readonly messages: readonly NetworkMessage[];
  readonly roomId: string;
  readonly isGroup: boolean;
  readonly hasMoreOlder: boolean;
  readonly loadingOlder: boolean;
  readonly onLoadOlder: () => void;
  readonly bottomToken: number;
  readonly jumpTarget: TimelineJumpTarget | null;
}

export interface VirtualTimeline {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly topSpacer: number;
  readonly totalHeight: number;
  readonly highlightedId: string | null;
  readonly onScroll: () => void;
  readonly refFor: (messageId: string) => (node: HTMLDivElement | null) => void;
}

/**
 * Windowed rendering for the chat timeline.
 *
 * Only messages intersecting the viewport (plus overscan) are mounted. The
 * unmounted ranges are represented by spacers so scroll height stays stable.
 * Heights are measured with ResizeObserver; after every measurement or
 * prepended page the scroll position is restored against a message anchor,
 * which is what keeps long markdown, attachments and older pages from jumping.
 */
export function useVirtualTimeline({
  messages,
  roomId,
  isGroup,
  hasMoreOlder,
  loadingOlder,
  onLoadOlder,
  bottomToken,
  jumpTarget,
}: VirtualTimelineOptions): VirtualTimeline {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const itemNodes = useRef(new Map<string, HTMLDivElement>());
  const measured = useRef(new Map<string, number>());
  const anchors = useRef<Map<string, (node: HTMLDivElement | null) => void>>(
    new Map(),
  );
  const observerRef = useRef<ResizeObserver | null>(null);

  const [measureVersion, setMeasureVersion] = useState(0);
  const [viewport, setViewport] = useState<ViewportState>(EMPTY_VIEWPORT);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const layout = useMemo(
    () => buildTimelineLayout(messages, measured.current, isGroup),
    // `measured` is mutated by the observer; measureVersion makes it explicit.
    [messages, isGroup, measureVersion],
  );
  const indexById = useMemo(
    () => new Map(messages.map((message, index) => [message.id, index])),
    [messages],
  );

  const anchorRef = useRef<TimelineAnchor | null>(null);
  const stickToBottomRef = useRef(true);
  const forceBottomRef = useRef(true);
  const previousRoomRef = useRef<string | null>(null);
  const previousFirstRef = useRef<string | undefined>(undefined);
  const previousLastRef = useRef<string | undefined>(undefined);
  const previousBottomTokenRef = useRef(bottomToken);
  const handledJumpRef = useRef(0);
  const scrollFrameRef = useRef<number | null>(null);

  const latestRef = useRef({ layout, messages, hasMoreOlder, loadingOlder });
  latestRef.current = { layout, messages, hasMoreOlder, loadingOlder };
  const onLoadOlderRef = useRef(onLoadOlder);
  onLoadOlderRef.current = onLoadOlder;

  const heightsRoomRef = useRef(roomId);
  if (heightsRoomRef.current !== roomId) {
    heightsRoomRef.current = roomId;
    measured.current.clear();
    anchors.current.clear();
  }

  const bodyTopOf = useCallback((): number => {
    const container = containerRef.current;
    const viewportElement = viewportRef.current;
    if (container === null || viewportElement === null) return 0;
    return (
      viewportElement.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop
    );
  }, []);

  const readViewport = useCallback((): ViewportState | null => {
    const container = containerRef.current;
    if (container === null) return null;
    const bodyTop = bodyTopOf();
    const next: ViewportState = {
      top: container.scrollTop,
      height: container.clientHeight,
      bodyTop,
    };
    setViewport((current) =>
      Math.abs(current.top - next.top) < 0.5 &&
      Math.abs(current.height - next.height) < 0.5 &&
      Math.abs(current.bodyTop - next.bodyTop) < 0.5
        ? current
        : next,
    );
    return next;
  }, [bodyTopOf]);

  const captureAnchor = useCallback(() => {
    const container = containerRef.current;
    if (container === null) return;
    const bodyTop = bodyTopOf();
    const { layout: currentLayout, messages: currentMessages } =
      latestRef.current;
    anchorRef.current = anchorAtOffset(
      currentLayout,
      currentMessages,
      container.scrollTop - bodyTop,
    );
    stickToBottomRef.current =
      container.scrollHeight - container.scrollTop - container.clientHeight <
      NEAR_BOTTOM_PX;
  }, [bodyTopOf]);

  const onScroll = useCallback(() => {
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      captureAnchor();
      const container = containerRef.current;
      readViewport();
      if (container === null) return;
      const bodyTop = bodyTopOf();
      const { hasMoreOlder: more, loadingOlder: loading } = latestRef.current;
      if (
        more &&
        !loading &&
        container.scrollTop - bodyTop < NEAR_TOP_PX
      ) {
        onLoadOlderRef.current();
      }
    });
  }, [bodyTopOf, captureAnchor, readViewport]);

  const registerItem = useCallback(
    (messageId: string, node: HTMLDivElement | null) => {
      const previous = itemNodes.current.get(messageId);
      if (node === null) {
        if (previous !== undefined) observerRef.current?.unobserve(previous);
        itemNodes.current.delete(messageId);
        return;
      }
      itemNodes.current.set(messageId, node);
      observerRef.current?.observe(node);
    },
    [],
  );

  const refFor = useCallback(
    (messageId: string) => {
      let callback = anchors.current.get(messageId);
      if (callback === undefined) {
        callback = (node: HTMLDivElement | null) =>
          registerItem(messageId, node);
        anchors.current.set(messageId, callback);
      }
      return callback;
    },
    [registerItem],
  );

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const node = entry.target as HTMLDivElement;
        const messageId = node.dataset.timelineMessageId;
        if (messageId === undefined) continue;
        const height = node.offsetHeight;
        const previous = measured.current.get(messageId);
        if (
          Number.isFinite(height) &&
          height > 0 &&
          (previous === undefined || Math.abs(previous - height) > 0.5)
        ) {
          measured.current.set(messageId, height);
          changed = true;
        }
      }
      if (changed) setMeasureVersion((version) => version + 1);
    });
    observerRef.current = observer;
    for (const node of itemNodes.current.values()) observer.observe(node);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (highlightedId === null) return;
    const timer = window.setTimeout(() => setHighlightedId(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  const centerMessage = useCallback(
    (messageId: string, attempt = 0) => {
      const container = containerRef.current;
      const node = itemNodes.current.get(messageId);
      let settled = false;
      if (container !== null && node !== undefined) {
        const containerRect = container.getBoundingClientRect();
        const nodeRect = node.getBoundingClientRect();
        const delta =
          nodeRect.top -
          containerRect.top -
          (container.clientHeight - nodeRect.height) / 2;
        if (Math.abs(delta) > 1) {
          container.scrollTop += delta;
          readViewport();
        } else {
          settled = true;
        }
      }
      if (!settled && attempt < 8) {
        window.setTimeout(
          () => centerMessage(messageId, attempt + 1),
          attempt === 0 ? 24 : 48,
        );
      }
    },
    [readViewport],
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    const viewportElement = viewportRef.current;
    if (container === null || viewportElement === null) return;

    const roomChanged = previousRoomRef.current !== roomId;
    if (roomChanged) {
      previousRoomRef.current = roomId;
      previousFirstRef.current = undefined;
      previousLastRef.current = undefined;
      anchorRef.current = null;
      stickToBottomRef.current = true;
      forceBottomRef.current = true;
      handledJumpRef.current = 0;
    }

    const bottomChanged = previousBottomTokenRef.current !== bottomToken;
    previousBottomTokenRef.current = bottomToken;
    if (bottomChanged) forceBottomRef.current = true;

    const firstId = messages[0]?.id;
    const lastId = messages[messages.length - 1]?.id;
    const previousLast = previousLastRef.current;
    const becameNonEmpty = previousLast === undefined && lastId !== undefined;
    const appended =
      previousLast !== undefined && lastId !== undefined && lastId !== previousLast;

    if (
      jumpTarget !== null &&
      handledJumpRef.current !== jumpTarget.nonce
    ) {
      const index = indexById.get(jumpTarget.messageId);
      if (index !== undefined) {
        handledJumpRef.current = jumpTarget.nonce;
        const bodyTop = bodyTopOf();
        const itemHeight = layout.heights[index] ?? 0;
        const estimatedTop =
          bodyTop + (layout.offsets[index] ?? 0) - Math.max(0, (container.clientHeight - itemHeight) / 2);
        container.scrollTop = Math.max(
          0,
          Math.min(estimatedTop, container.scrollHeight),
        );
        anchorRef.current = null;
        stickToBottomRef.current = false;
        // A jump requested right after the room page mounted must win over
        // the initial "scroll to bottom" intent (both can run in the same
        // commit when the focus link is present).
        forceBottomRef.current = false;
        setHighlightedId(jumpTarget.messageId);
        readViewport();
        centerMessage(jumpTarget.messageId);
        previousFirstRef.current = firstId;
        previousLastRef.current = lastId;
        return;
      }
    }

    if (
      forceBottomRef.current ||
      becameNonEmpty ||
      (appended && stickToBottomRef.current)
    ) {
      container.scrollTop = container.scrollHeight;
      forceBottomRef.current = false;
      captureAnchor();
      readViewport();
    } else if (anchorRef.current !== null) {
      const index = indexById.get(anchorRef.current.id);
      if (index !== undefined) {
        const bodyTop = bodyTopOf();
        const target = bodyTop + offsetForAnchor(layout, index, anchorRef.current);
        if (Math.abs(target - container.scrollTop) > 0.5) {
          container.scrollTop = target;
        }
      }
      readViewport();
    } else {
      readViewport();
    }
    previousFirstRef.current = firstId;
    previousLastRef.current = lastId;
  }, [
    messages,
    roomId,
    measureVersion,
    bottomToken,
    jumpTarget,
    layout,
    indexById,
    bodyTopOf,
    captureAnchor,
    readViewport,
    centerMessage,
  ]);

  useEffect(
    () => () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
      }
    },
    [],
  );

  const range = useMemo(
    () =>
      windowRange(
        layout,
        Math.max(0, viewport.top - viewport.bodyTop),
        viewport.height,
      ),
    [layout, viewport],
  );

  return {
    containerRef,
    viewportRef,
    startIndex: range.start,
    endIndex: range.end,
    topSpacer: layout.offsets[range.start] ?? 0,
    totalHeight: layout.total,
    highlightedId,
    onScroll,
    refFor,
  };
}
