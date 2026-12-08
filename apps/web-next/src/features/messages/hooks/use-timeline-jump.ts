import { useCallback, useEffect, useRef, useState } from 'react';
import { TIMELINE_MAX_OLDER_PAGES } from '../api';
import type { TimelineRow } from '../lib/timeline-rows';

interface TimelineVirtualizer {
  readonly scrollToIndex: (
    index: number,
    options?: { readonly align?: 'start' | 'center' | 'end' },
  ) => void;
}

interface UseTimelineJumpOptions {
  readonly rows: readonly TimelineRow[];
  readonly virtualizer: TimelineVirtualizer;
  readonly hasOlder: boolean;
  readonly isFetchingOlder: boolean;
  readonly loadOlder: () => void;
  readonly initialMessageId: string | null;
  readonly onJumpHandled: () => void;
  readonly enabled: boolean;
}

const HIGHLIGHT_MS = 1_500;

/**
 * Deep-link jump (`?message=<id>`). It walks older pages (max 50) until the
 * message is available, then centers the row and highlights it briefly.
 */
export function useTimelineJump({
  rows,
  virtualizer,
  hasOlder,
  isFetchingOlder,
  loadOlder,
  initialMessageId,
  onJumpHandled,
  enabled,
}: UseTimelineJumpOptions) {
  const [targetId, setTargetId] = useState<string | null>(initialMessageId);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [jumpError, setJumpError] = useState<string | null>(null);
  const attemptsRef = useRef(0);

  // The inbox can target a message in the room that is already mounted. The
  // route keeps the same ChatPane instance, so react to new `?message=` values
  // instead of only reading the initial one.
  useEffect(() => {
    if (initialMessageId === null) return;
    attemptsRef.current = 0;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- new deep-link target from the router
    setTargetId(initialMessageId);
  }, [initialMessageId]);

  useEffect(() => {
    if (!enabled || targetId === null) return;

    const index = rows.findIndex((row) => row.kind === 'message' && row.message.id === targetId);
    if (index >= 0) {
      virtualizer.scrollToIndex(index, { align: 'center' });
      // eslint-disable-next-line react-hooks/set-state-in-effect -- jump completion is driven by newly loaded pages
      setHighlightedId(targetId);
      setTargetId(null);
      attemptsRef.current = 0;
      onJumpHandled();
      return;
    }

    if (isFetchingOlder) return;

    if (hasOlder && attemptsRef.current < TIMELINE_MAX_OLDER_PAGES) {
      attemptsRef.current += 1;
      loadOlder();
      return;
    }

    setJumpError('未找到目标消息，可能已超出可读历史');
    setTargetId(null);
    attemptsRef.current = 0;
    onJumpHandled();
  }, [enabled, hasOlder, isFetchingOlder, loadOlder, onJumpHandled, rows, targetId, virtualizer]);

  useEffect(() => {
    if (highlightedId === null) return;
    const timer = setTimeout(() => {
      setHighlightedId(null);
    }, HIGHLIGHT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [highlightedId]);

  const jumpToMessage = useCallback((messageId: string) => {
    attemptsRef.current = 0;
    setJumpError(null);
    setTargetId(messageId);
  }, []);

  const clearJumpError = useCallback(() => {
    setJumpError(null);
  }, []);

  return {
    highlightedId,
    jumpError,
    jumpToMessage,
    clearJumpError,
    /** A deep-link/anchor walk is in progress; reads must not advance. */
    active: targetId !== null,
  };
}
