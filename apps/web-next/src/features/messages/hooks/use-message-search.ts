import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api/types';
import { listMessages, searchRoomMessages } from '../api/messages';
import type {
  ChatMessage,
  MessageSearchMode,
  MessageSearchRange,
  MessageSearchScope,
} from '../api/types';
import { buildMessageSearchSnippet, findMessageSearchRanges } from '../lib/message-search-match';

export const SEARCH_PAGE_SIZE = 200;
export const SEARCH_RESULT_LIMIT = 20;
export const SEARCH_SCAN_LIMIT = 10_000;
export const SEARCH_MAX_PAGES = 50;

export interface MessageSearchHitView {
  readonly messageId: string;
  readonly roomId: string;
  readonly roomTitle: string | null;
  readonly roomSeq: string;
  readonly senderDisplayName: string;
  readonly createdAt: string;
  readonly snippet: string;
  readonly matchRanges: readonly MessageSearchRange[];
}

/**
 * Filters travel with the query and are echoed back with each cursor, so a
 * "load more" call can never silently widen the result set.
 */
export interface MessageSearchFilters {
  /** Inclusive ISO instant, already converted from the picked local day. */
  readonly from: string | null;
  /** Exclusive ISO instant: the start of the day after the picked end date. */
  readonly to: string | null;
  readonly senderUserIds: readonly string[];
}

export const EMPTY_SEARCH_FILTERS: MessageSearchFilters = {
  from: null,
  to: null,
  senderUserIds: [],
};

export function hasSearchFilters(filters: MessageSearchFilters): boolean {
  return filters.from !== null || filters.to !== null || filters.senderUserIds.length > 0;
}

export type MessageSearchState =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'busy';
      readonly query: string;
      readonly mode: MessageSearchMode;
      readonly scope: MessageSearchScope;
      readonly filters: MessageSearchFilters;
      readonly scanned: number;
    }
  | {
      readonly kind: 'done';
      readonly query: string;
      readonly mode: MessageSearchMode;
      readonly scope: MessageSearchScope;
      readonly filters: MessageSearchFilters;
      readonly hits: readonly MessageSearchHitView[];
      readonly scanned: number;
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
      readonly scanLimited: boolean;
      readonly source: 'server' | 'client';
      readonly reachedStart: boolean;
    }
  | { readonly kind: 'error'; readonly query: string; readonly message: string };

export interface MessageSearchSource {
  /** Messages already in the timeline cache, newest last. */
  readonly messages: readonly ChatMessage[];
  /** Oldest seq available in the cache; null when nothing is loaded. */
  readonly oldestSeq: string | null;
  readonly hasOlder: boolean;
}

interface UseMessageSearchOptions {
  readonly roomId: string;
  readonly source: MessageSearchSource;
  readonly onJump: (hit: MessageSearchHitView) => void;
}

function searchFailureMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return '当前账号无权读取更早的消息历史。';
    if (error.status === 404) return '会话不存在或你已不在成员列表中。';
    if (error.status === 0) return '网络连接中断，搜索已停止。';
    return error.message;
  }
  return error instanceof Error && error.message.length > 0 ? error.message : '搜索失败，请重试。';
}

/** Old servers do not expose the search route; an offline browser scan is a safe fallback. */
function shouldFallback(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 0 || error.status === 404 || error.status === 501 || error.status === 503)
  );
}

interface FallbackResult {
  readonly hits: readonly MessageSearchHitView[];
  readonly scanned: number;
  readonly reachedStart: boolean;
  readonly capped: boolean;
}

/**
 * Message search is server-first (G13). It only falls back to the legacy
 * client scan when the endpoint is unavailable (old server or offline), and
 * the fallback scans the already loaded timeline plus older pages. Neither
 * path writes into the timeline cache; jumping reuses `useTimelineJump`.
 */
export function useMessageSearch({ roomId, source, onJump }: UseMessageSearchOptions) {
  const [open, setOpenState] = useState(false);
  const [state, setState] = useState<MessageSearchState>({ kind: 'idle' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const sourceRef = useRef(source);
  const requestRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    sourceRef.current = source;
  }, [source]);

  const cancel = useCallback(() => {
    requestRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setLoadingMore(false);
    setMoreError(null);
  }, []);

  useEffect(() => cancel, [cancel]);

  const setOpen = useCallback(
    (next: boolean) => {
      if (!next) {
        cancel();
        setState({ kind: 'idle' });
      }
      setOpenState(next);
    },
    [cancel],
  );

  const close = useCallback(() => {
    setOpen(false);
  }, [setOpen]);

  const runFallback = useCallback(
    async (
      query: string,
      mode: MessageSearchMode,
      filters: MessageSearchFilters,
      request: number,
      controller: AbortController,
    ): Promise<FallbackResult | null> => {
      const seen = new Set<string>();
      const hits: MessageSearchHitView[] = [];
      let scanned = 0;
      let reachedStart = false;
      const fromMs = filters.from === null ? null : Date.parse(filters.from);
      const toMs = filters.to === null ? null : Date.parse(filters.to);
      const senders = filters.senderUserIds.length === 0 ? null : new Set(filters.senderUserIds);

      const collect = (messages: readonly ChatMessage[]): void => {
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (message === undefined || seen.has(message.id)) continue;
          seen.add(message.id);
          scanned += 1;
          if (message.tombstone) continue;
          if (senders !== null && !senders.has(message.senderUserId)) continue;
          if (fromMs !== null || toMs !== null) {
            const createdMs = Date.parse(message.createdAt);
            if (Number.isNaN(createdMs)) continue;
            if (fromMs !== null && createdMs < fromMs) continue;
            if (toMs !== null && createdMs >= toMs) continue;
          }
          const ranges = findMessageSearchRanges(message.body, query, mode);
          if (ranges.length === 0) continue;
          const snippet = buildMessageSearchSnippet(message.body, ranges);
          hits.push({
            messageId: message.id,
            roomId: message.roomId,
            roomTitle: null,
            roomSeq: message.roomSeq,
            senderDisplayName: message.senderDisplayName,
            createdAt: message.createdAt,
            snippet: snippet.snippet,
            matchRanges: snippet.ranges,
          });
          if (hits.length >= SEARCH_RESULT_LIMIT) break;
        }
      };

      const current = sourceRef.current;
      collect(current.messages);
      let cursor = current.oldestSeq;
      let hasOlder = current.hasOlder && cursor !== null;
      let pages = 0;
      setState({ kind: 'busy', query, mode, scope: 'room', filters, scanned });

      while (
        hits.length < SEARCH_RESULT_LIMIT &&
        scanned < SEARCH_SCAN_LIMIT &&
        pages < SEARCH_MAX_PAGES &&
        hasOlder &&
        cursor !== null
      ) {
        try {
          const page = await listMessages(roomId, {
            beforeSeq: cursor,
            limit: SEARCH_PAGE_SIZE,
            signal: controller.signal,
          });
          if (request !== requestRef.current || controller.signal.aborted) return null;
          pages += 1;
          collect(page.messages);
          cursor = page.nextCursor;
          hasOlder = page.hasMore && page.nextCursor !== null;
          setState({ kind: 'busy', query, mode, scope: 'room', filters, scanned });
        } catch (error) {
          if (request !== requestRef.current || controller.signal.aborted) return null;
          throw error;
        }
      }

      if (request !== requestRef.current || controller.signal.aborted) return null;
      reachedStart = !hasOlder;
      return {
        hits: hits.slice(0, SEARCH_RESULT_LIMIT),
        scanned,
        reachedStart,
        capped:
          hits.length >= SEARCH_RESULT_LIMIT ||
          scanned >= SEARCH_SCAN_LIMIT ||
          pages >= SEARCH_MAX_PAGES,
      };
    },
    [roomId],
  );

  const submit = useCallback(
    async (
      raw: string,
      options: {
        readonly mode?: MessageSearchMode;
        readonly scope?: MessageSearchScope;
        readonly filters?: MessageSearchFilters;
      } = {},
    ) => {
      const query = raw.trim();
      if (query.length === 0) {
        setState({ kind: 'idle' });
        return;
      }
      const mode = options.mode ?? 'exact';
      const scope = options.scope ?? 'room';
      const filters = options.filters ?? EMPTY_SEARCH_FILTERS;

      cancel();
      const request = requestRef.current + 1;
      requestRef.current = request;
      const controller = new AbortController();
      controllerRef.current = controller;
      setMoreError(null);
      setState({ kind: 'busy', query, mode, scope, filters, scanned: 0 });

      try {
        const page = await searchRoomMessages(roomId, {
          query,
          mode,
          scope,
          from: filters.from,
          to: filters.to,
          senderUserIds: filters.senderUserIds,
          limit: SEARCH_RESULT_LIMIT,
          signal: controller.signal,
        });
        if (request !== requestRef.current || controller.signal.aborted) return;
        controllerRef.current = null;
        setState({
          kind: 'done',
          query,
          mode,
          scope,
          filters,
          hits: page.hits.map((hit) => ({
            messageId: hit.messageId,
            roomId: hit.roomId,
            roomTitle: hit.roomTitle ?? (hit.roomKind === 'group' ? '群聊' : '私聊'),
            roomSeq: hit.roomSeq,
            senderDisplayName: hit.senderDisplayName,
            createdAt: hit.createdAt,
            snippet: hit.snippet,
            matchRanges: hit.matchRanges,
          })),
          scanned: page.scanned,
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
          scanLimited: page.scanLimited,
          source: 'server',
          reachedStart: !page.hasMore,
        });
      } catch (error) {
        if (request !== requestRef.current || controller.signal.aborted) return;
        if (!shouldFallback(error)) {
          controllerRef.current = null;
          setState({ kind: 'error', query, message: searchFailureMessage(error) });
          return;
        }
        try {
          const fallback = await runFallback(query, mode, filters, request, controller);
          if (fallback === null) return;
          controllerRef.current = null;
          setState({
            kind: 'done',
            query,
            mode,
            scope: 'room',
            filters,
            hits: fallback.hits,
            scanned: fallback.scanned,
            hasMore: false,
            nextCursor: null,
            scanLimited: fallback.capped,
            source: 'client',
            reachedStart: fallback.reachedStart,
          });
        } catch (fallbackError) {
          if (request !== requestRef.current || controller.signal.aborted) return;
          controllerRef.current = null;
          setState({
            kind: 'error',
            query,
            message: searchFailureMessage(fallbackError),
          });
        }
      }
    },
    [cancel, roomId, runFallback],
  );

  const loadMore = useCallback(async () => {
    if (state.kind !== 'done' || state.nextCursor === null || state.source !== 'server') return;
    if (loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    const controller = new AbortController();
    controllerRef.current?.abort();
    controllerRef.current = controller;
    const request = requestRef.current;
    try {
      const page = await searchRoomMessages(roomId, {
        query: state.query,
        mode: state.mode,
        scope: state.scope,
        from: state.filters.from,
        to: state.filters.to,
        senderUserIds: state.filters.senderUserIds,
        cursor: state.nextCursor,
        limit: SEARCH_RESULT_LIMIT,
        signal: controller.signal,
      });
      if (request !== requestRef.current || controller.signal.aborted) return;
      controllerRef.current = null;
      setState({
        ...state,
        hits: [
          ...state.hits,
          ...page.hits.map((hit) => ({
            messageId: hit.messageId,
            roomId: hit.roomId,
            roomTitle: hit.roomTitle ?? (hit.roomKind === 'group' ? '群聊' : '私聊'),
            roomSeq: hit.roomSeq,
            senderDisplayName: hit.senderDisplayName,
            createdAt: hit.createdAt,
            snippet: hit.snippet,
            matchRanges: hit.matchRanges,
          })),
        ],
        scanned: state.scanned + page.scanned,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        scanLimited: page.scanLimited,
        reachedStart: !page.hasMore,
      });
    } catch (error) {
      if (request !== requestRef.current || controller.signal.aborted) return;
      controllerRef.current = null;
      setMoreError(searchFailureMessage(error));
    } finally {
      if (request === requestRef.current) setLoadingMore(false);
    }
  }, [loadingMore, roomId, state]);

  const jump = useCallback(
    (hit: MessageSearchHitView) => {
      cancel();
      setOpenState(false);
      setState({ kind: 'idle' });
      onJump(hit);
    },
    [cancel, onJump],
  );

  return {
    open,
    setOpen,
    close,
    state,
    submit,
    loadMore,
    loadingMore,
    moreError,
    jump,
  };
}
