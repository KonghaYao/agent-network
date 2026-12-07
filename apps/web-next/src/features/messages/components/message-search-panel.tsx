import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Search, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatAbsoluteTime } from '@/lib/utils/format';
import type { MessageSearchState } from '../hooks/use-message-search';
import { truncateText } from '../lib/inbox-format';

interface MessageSearchPanelProps {
  readonly open: boolean;
  readonly state: MessageSearchState;
  readonly onSearch: (query: string) => void;
  readonly onJump: (messageId: string) => void;
  readonly onClose: () => void;
}

export function MessageSearchPanel({
  open,
  state,
  onSearch,
  onJump,
  onClose,
}: MessageSearchPanelProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!open) return null;

  const busy = state.kind === 'busy';
  const close = () => {
    setQuery('');
    onClose();
  };

  return (
    <section
      className="shrink-0 border-b bg-background/95 px-2 py-2 backdrop-blur-sm sm:px-3"
      role="search"
      aria-label="搜索消息"
      data-testid="message-search"
    >
      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch(query);
        }}
      >
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                close();
              }
            }}
            placeholder="搜索消息正文（会按需加载更早消息）"
            aria-label="搜索消息正文"
            maxLength={200}
            className="h-9 bg-muted/40 pr-3 pl-8 text-[13px] shadow-none [&::-webkit-search-cancel-button]:hidden"
            data-testid="message-search-input"
          />
        </div>
        <Button type="submit" size="sm" className="h-9 shrink-0" disabled={busy}>
          {busy ? '搜索中…' : '搜索'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          onClick={close}
          aria-label="关闭消息搜索"
        >
          <X />
        </Button>
      </form>

      {state.kind === 'idle' ? null : (
        <div
          className="mt-2 max-h-[min(45dvh,22rem)] overflow-y-auto"
          data-testid="message-search-results"
        >
          {busy ? (
            <p className="flex items-center gap-2 px-1 py-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              正在扫描消息历史…已扫描 {String(state.scanned)} 条
            </p>
          ) : null}

          {state.kind === 'error' ? (
            <p className="px-1 py-2 text-xs text-destructive" role="alert">
              {state.message}
            </p>
          ) : null}

          {state.kind === 'done' ? (
            <>
              <p className="px-1 pb-1.5 text-[11px] text-muted-foreground">
                {state.matches.length === 0
                  ? `没有匹配消息（已扫描 ${String(state.scanned)} 条${
                      state.reachedStart ? '，已到历史起点' : ''
                    }）`
                  : `找到 ${String(state.matches.length)} 条（扫描 ${String(state.scanned)} 条${
                      state.reachedStart ? '，已到历史起点' : '，已达到搜索上限'
                    }）`}
              </p>
              {state.matches.length === 0 ? null : (
                <ul className="space-y-1" aria-label="消息搜索结果">
                  {state.matches.map((message) => (
                    <li key={message.id}>
                      <button
                        type="button"
                        className="w-full rounded-lg border bg-card px-2.5 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                        onClick={() => {
                          onJump(message.id);
                        }}
                        data-testid={`message-search-hit-${message.id}`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[12px] font-semibold">
                            {message.senderDisplayName}
                          </span>
                          <Badge variant="muted" className="h-4 px-1.5 text-[9px]">
                            #{message.roomSeq}
                          </Badge>
                          <time
                            className="ml-auto shrink-0 text-[10px] text-muted-foreground"
                            dateTime={message.createdAt}
                          >
                            {formatAbsoluteTime(message.createdAt)}
                          </time>
                        </span>
                        <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">
                          {truncateText(message.body, 140)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}
