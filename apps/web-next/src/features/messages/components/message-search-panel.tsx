import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle, Search, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatAbsoluteTime } from '@/lib/utils/format';
import type { MessageSearchMode, MessageSearchScope } from '../api/types';
import type { MessageSearchHitView, MessageSearchState } from '../hooks/use-message-search';

interface MessageSearchPanelProps {
  readonly open: boolean;
  readonly state: MessageSearchState;
  readonly loadingMore: boolean;
  readonly moreError: string | null;
  readonly onSearch: (
    query: string,
    options: { readonly mode: MessageSearchMode; readonly scope: MessageSearchScope },
  ) => void;
  readonly onLoadMore: () => void;
  readonly onJump: (hit: MessageSearchHitView) => void;
  readonly onClose: () => void;
}

const MODE_OPTIONS: readonly { readonly value: MessageSearchMode; readonly label: string }[] = [
  { value: 'exact', label: '精确' },
  { value: 'fuzzy', label: '模糊' },
];
const SCOPE_OPTIONS: readonly { readonly value: MessageSearchScope; readonly label: string }[] = [
  { value: 'room', label: '本会话' },
  { value: 'all', label: '全部会话' },
];

function ToggleGroup<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly disabled: boolean;
  readonly onChange: (next: T) => void;
}) {
  return (
    <div
      className="flex items-center gap-1 rounded-md bg-muted/40 p-0.5"
      role="group"
      aria-label={label}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          disabled={disabled}
          aria-pressed={value === option.value}
          className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
            value === option.value
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => {
            onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function HighlightedSnippet({
  snippet,
  ranges,
}: {
  readonly snippet: string;
  readonly ranges: MessageSearchHitView['matchRanges'];
}) {
  if (ranges.length === 0) return <>{snippet}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor || range.start >= snippet.length) continue;
    if (range.start > cursor) parts.push(snippet.slice(cursor, range.start));
    if (range.end > range.start) {
      parts.push(
        <mark
          key={`${String(range.start)}-${String(range.end)}`}
          className="rounded-sm bg-amber-200 px-0.5 text-foreground dark:bg-amber-500/40"
        >
          {snippet.slice(range.start, range.end)}
        </mark>,
      );
    }
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < snippet.length) parts.push(snippet.slice(cursor));
  return <>{parts}</>;
}

export function MessageSearchPanel({
  open,
  state,
  loadingMore,
  moreError,
  onSearch,
  onLoadMore,
  onJump,
  onClose,
}: MessageSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<MessageSearchMode>('exact');
  const [scope, setScope] = useState<MessageSearchScope>('room');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!open) return null;

  const busy = state.kind === 'busy';
  const canLoadMore =
    state.kind === 'done' &&
    state.source === 'server' &&
    state.hasMore &&
    state.nextCursor !== null;
  const limitNote = (limited: boolean): string =>
    limited ? (canLoadMore ? '，可继续加载' : '，已达到搜索上限') : '';
  const close = () => {
    setQuery('');
    onClose();
  };
  const submit = () => {
    onSearch(query, { mode, scope });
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
          submit();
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
            placeholder="搜索消息正文"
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

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <ToggleGroup
          label="匹配方式"
          value={mode}
          options={MODE_OPTIONS}
          disabled={busy}
          onChange={setMode}
        />
        <ToggleGroup
          label="搜索范围"
          value={scope}
          options={SCOPE_OPTIONS}
          disabled={busy}
          onChange={setScope}
        />
        <span className="text-[10px] text-muted-foreground">
          {mode === 'fuzzy' ? '忽略空格/标点，支持近似词' : '连续子串，英文不区分大小写'}
        </span>
      </div>

      {state.kind === 'idle' ? null : (
        <div
          className="mt-2 max-h-[min(45dvh,22rem)] overflow-y-auto"
          data-testid="message-search-results"
        >
          {busy ? (
            <p className="flex items-center gap-2 px-1 py-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              {state.scanned > 0
                ? `正在扫描本地历史…已扫描 ${String(state.scanned)} 条`
                : '正在搜索服务端消息…'}
            </p>
          ) : null}

          {state.kind === 'error' ? (
            <p className="px-1 py-2 text-xs text-destructive" role="alert">
              {state.message}
            </p>
          ) : null}

          {moreError === null ? null : (
            <p className="px-1 py-1 text-xs text-destructive" role="alert">
              {moreError}
            </p>
          )}

          {state.kind === 'done' ? (
            <>
              <p className="px-1 pb-1.5 text-[11px] text-muted-foreground">
                {state.hits.length === 0
                  ? `没有匹配消息（已扫描 ${String(state.scanned)} 条${limitNote(
                      state.scanLimited,
                    )}）`
                  : `找到 ${String(state.hits.length)} 条（已扫描 ${String(
                      state.scanned,
                    )} 条${limitNote(state.scanLimited)}）`}
                {state.source === 'client'
                  ? ` · 搜索服务不可用，已回退到本地扫描${
                      state.scope === 'all' ? '（仅当前会话）' : ''
                    }`
                  : ''}
              </p>
              {state.hits.length === 0 ? null : (
                <ul className="space-y-1" aria-label="消息搜索结果">
                  {state.hits.map((hit) => (
                    <li key={`${hit.roomId}:${hit.messageId}`}>
                      <button
                        type="button"
                        className="w-full rounded-lg border bg-card px-2.5 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                        onClick={() => {
                          onJump(hit);
                        }}
                        data-testid={`message-search-hit-${hit.messageId}`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[12px] font-semibold">
                            {hit.senderDisplayName}
                          </span>
                          {state.scope === 'all' && hit.roomTitle !== null ? (
                            <Badge variant="muted" className="h-4 max-w-[9rem] px-1.5 text-[9px]">
                              <span className="truncate">{hit.roomTitle}</span>
                            </Badge>
                          ) : null}
                          <Badge variant="muted" className="h-4 px-1.5 text-[9px]">
                            #{hit.roomSeq}
                          </Badge>
                          <time
                            className="ml-auto shrink-0 text-[10px] text-muted-foreground"
                            dateTime={hit.createdAt}
                          >
                            {formatAbsoluteTime(hit.createdAt)}
                          </time>
                        </span>
                        <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">
                          <HighlightedSnippet snippet={hit.snippet} ranges={hit.matchRanges} />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {canLoadMore ? (
                <div className="flex justify-center pt-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-[11px]"
                    disabled={loadingMore}
                    onClick={onLoadMore}
                    data-testid="message-search-more"
                  >
                    {loadingMore ? (
                      <>
                        <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                        加载中…
                      </>
                    ) : (
                      '加载更多'
                    )}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}
