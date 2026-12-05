import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { NetworkMessage, MessagePage } from '../lib/network-api.ts';

export const SEARCH_PAGE_SIZE = 200;
export const SEARCH_RESULT_LIMIT = 20;
export const SEARCH_SCAN_LIMIT = 10_000;

export type MessageSearchState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'busy'; readonly query: string }
  | {
      readonly kind: 'done';
      readonly query: string;
      readonly matches: readonly NetworkMessage[];
      readonly scanned: number;
      readonly reachedStart: boolean;
    }
  | { readonly kind: 'error'; readonly message: string };

interface MessageSearchOptions {
  readonly roomId: string | null;
  readonly messagesRef: RefObject<readonly NetworkMessage[]>;
  readonly loadOlderPage: (limit: number) => Promise<MessagePage | null>;
  readonly onJump: (messageId: string) => void;
}

/**
 * Message search stays a pure client concern: it scans the already loaded
 * pages and then asks the existing `beforeSeq` cursor for older pages. No new
 * backend endpoint, scope or permission check is introduced.
 */
export function useMessageSearch({
  roomId,
  messagesRef,
  loadOlderPage,
  onJump,
}: MessageSearchOptions) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<MessageSearchState>({ kind: 'idle' });
  const requestRef = useRef(0);

  useEffect(() => {
    requestRef.current += 1;
    setOpen(false);
    setState({ kind: 'idle' });
  }, [roomId]);

  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  const submit = useCallback(
    async (raw: string) => {
      const query = raw.trim();
      if (query.length === 0) {
        setState({ kind: 'idle' });
        return;
      }
      const request = requestRef.current + 1;
      requestRef.current = request;
      setState({ kind: 'busy', query });

      const needle = query.toLocaleLowerCase();
      const seen = new Set<string>();
      const matches: NetworkMessage[] = [];
      let scanned = 0;
      let reachedStart = false;

      const collect = (rows: readonly NetworkMessage[]): void => {
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          const message = rows[index];
          if (message === undefined || seen.has(message.id)) continue;
          seen.add(message.id);
          scanned += 1;
          if (
            !message.tombstone &&
            message.body.toLocaleLowerCase().includes(needle)
          ) {
            matches.push(message);
          }
        }
      };

      collect(messagesRef.current);
      try {
        while (matches.length < SEARCH_RESULT_LIMIT) {
          const page = await loadOlderPage(SEARCH_PAGE_SIZE);
          if (request !== requestRef.current) return;
          if (page === null) {
            reachedStart = true;
            break;
          }
          collect(page.messages);
          if (!page.hasMore) {
            reachedStart = true;
            break;
          }
          if (scanned >= SEARCH_SCAN_LIMIT) break;
        }
        if (request !== requestRef.current) return;
        setState({
          kind: 'done',
          query,
          matches: matches.slice(0, SEARCH_RESULT_LIMIT),
          scanned,
          reachedStart,
        });
      } catch (error) {
        if (request !== requestRef.current) return;
        setState({
          kind: 'error',
          message: error instanceof Error ? error.message : '搜索失败',
        });
      }
    },
    [loadOlderPage, messagesRef],
  );

  const jump = useCallback(
    (messageId: string) => {
      onJump(messageId);
      setOpen(false);
    },
    [onJump],
  );

  return {
    open,
    setOpen,
    close: useCallback(() => setOpen(false), []),
    state,
    submit,
    jump,
  };
}
