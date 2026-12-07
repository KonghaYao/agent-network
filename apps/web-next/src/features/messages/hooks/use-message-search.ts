import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api/types';
import { listMessages } from '../api/messages';
import type { ChatMessage } from '../api/types';

export const SEARCH_PAGE_SIZE = 200;
export const SEARCH_RESULT_LIMIT = 20;
export const SEARCH_SCAN_LIMIT = 10_000;
export const SEARCH_MAX_PAGES = 50;

export type MessageSearchState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'busy'; readonly query: string; readonly scanned: number }
  | {
      readonly kind: 'done';
      readonly query: string;
      readonly matches: readonly ChatMessage[];
      readonly scanned: number;
      readonly reachedStart: boolean;
      readonly capped: boolean;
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
  readonly onJump: (messageId: string) => void;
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

/**
 * Client-side message search. It scans the loaded timeline first and then walks
 * older pages through the existing `beforeSeq` cursor, capped at 20 matches,
 * 10,000 scanned messages and 50 pages. It never writes into the timeline
 * cache; jumping to a hit reuses the normal `useTimelineJump` path.
 */
export function useMessageSearch({ roomId, source, onJump }: UseMessageSearchOptions) {
  const [open, setOpenState] = useState(false);
  const [state, setState] = useState<MessageSearchState>({ kind: 'idle' });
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
  }, []);

  useEffect(() => cancel, [cancel]);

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

  const submit = useCallback(
    async (raw: string) => {
      const query = raw.trim();
      if (query.length === 0) {
        setState({ kind: 'idle' });
        return;
      }

      cancel();
      const request = requestRef.current + 1;
      requestRef.current = request;
      const controller = new AbortController();
      controllerRef.current = controller;
      const needle = query.toLocaleLowerCase('zh-CN');

      let scanned = 0;
      let reachedStart = false;
      let capped = false;
      const seen = new Set<string>();
      const matches: ChatMessage[] = [];

      const collect = (messages: readonly ChatMessage[]): void => {
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (message === undefined || seen.has(message.id)) continue;
          seen.add(message.id);
          scanned += 1;
          if (!message.tombstone && message.body.toLocaleLowerCase('zh-CN').includes(needle)) {
            matches.push(message);
          }
        }
      };

      const current = sourceRef.current;
      collect(current.messages);
      let cursor = current.oldestSeq;
      let hasOlder = current.hasOlder && cursor !== null;
      let pages = 0;

      setState({ kind: 'busy', query, scanned });

      while (
        matches.length < SEARCH_RESULT_LIMIT &&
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
          if (request !== requestRef.current || controller.signal.aborted) return;
          pages += 1;
          collect(page.messages);
          cursor = page.nextCursor;
          hasOlder = page.hasMore && page.nextCursor !== null;
          setState({ kind: 'busy', query, scanned });
        } catch (error) {
          if (request !== requestRef.current || controller.signal.aborted) return;
          setState({ kind: 'error', query, message: searchFailureMessage(error) });
          return;
        }
      }

      if (request !== requestRef.current || controller.signal.aborted) return;
      reachedStart = !hasOlder;
      capped =
        matches.length >= SEARCH_RESULT_LIMIT ||
        scanned >= SEARCH_SCAN_LIMIT ||
        pages >= SEARCH_MAX_PAGES;
      controllerRef.current = null;
      setState({
        kind: 'done',
        query,
        matches: matches.slice(0, SEARCH_RESULT_LIMIT),
        scanned,
        reachedStart,
        capped,
      });
    },
    [cancel, roomId],
  );

  const jump = useCallback(
    (messageId: string) => {
      cancel();
      setOpenState(false);
      setState({ kind: 'idle' });
      onJump(messageId);
    },
    [cancel, onJump],
  );

  return { open, setOpen, close, state, submit, jump };
}
