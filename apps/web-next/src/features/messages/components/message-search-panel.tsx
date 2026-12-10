import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarRange, ChevronDown, LoaderCircle, Search, Users, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatAbsoluteTime } from '@/lib/utils/format';
import type { PersonKind } from '@/lib/api/types';
import type { MessageSearchMode, MessageSearchScope } from '../api/types';
import type {
  MessageSearchFilters,
  MessageSearchHitView,
  MessageSearchState,
} from '../hooks/use-message-search';
import {
  describeSearchRange,
  isInvertedSearchRange,
  searchDayEndExclusive,
  searchDayStart,
} from '../lib/search-date-range';

export interface MessageSearchMember {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
}

interface MessageSearchPanelProps {
  readonly open: boolean;
  readonly state: MessageSearchState;
  readonly loadingMore: boolean;
  readonly moreError: string | null;
  /** Active room members; the only senders a room-scoped search can name. */
  readonly members: readonly MessageSearchMember[];
  readonly onSearch: (
    query: string,
    options: {
      readonly mode: MessageSearchMode;
      readonly scope: MessageSearchScope;
      readonly filters: MessageSearchFilters;
    },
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

/** "林可、Peri +2" – long member lists stay inside the header line. */
function summarizeNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join('、');
  return `${names.slice(0, 2).join('、')} +${String(names.length - 2)}`;
}

export function MessageSearchPanel({
  open,
  state,
  loadingMore,
  moreError,
  members,
  onSearch,
  onLoadMore,
  onJump,
  onClose,
}: MessageSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<MessageSearchMode>('exact');
  const [scope, setScope] = useState<MessageSearchScope>('room');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [senderUserIds, setSenderUserIds] = useState<readonly string[]>([]);
  const [sendersOpen, setSendersOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const memberNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const member of members) names.set(member.userId, member.displayName);
    return names;
  }, [members]);

  if (!open) return null;

  const busy = state.kind === 'busy';
  const canLoadMore =
    state.kind === 'done' &&
    state.source === 'server' &&
    state.hasMore &&
    state.nextCursor !== null;
  const limitNote = (limited: boolean): string =>
    limited ? (canLoadMore ? '，可继续加载' : '，已达到搜索上限') : '';
  const rangeInvalid = isInvertedSearchRange(fromDate, toDate);
  const filters: MessageSearchFilters = {
    from: searchDayStart(fromDate),
    to: searchDayEndExclusive(toDate),
    senderUserIds,
  };
  const applied = state.kind === 'busy' || state.kind === 'done' ? state.filters : null;
  const appliedRange = applied === null ? null : describeSearchRange(applied.from, applied.to);
  const appliedSenders =
    applied === null || applied.senderUserIds.length === 0
      ? null
      : summarizeNames(applied.senderUserIds.map((id) => memberNames.get(id) ?? '已离开的成员'));
  const appliedSummary =
    appliedRange === null && appliedSenders === null
      ? null
      : [appliedRange, appliedSenders === null ? null : `发言人：${appliedSenders}`]
          .filter((part): part is string => part !== null)
          .join(' · ');
  const filtersDirty =
    applied !== null &&
    (applied.from !== filters.from ||
      applied.to !== filters.to ||
      applied.senderUserIds.length !== senderUserIds.length ||
      applied.senderUserIds.some((id, index) => id !== senderUserIds[index]));
  const hasFormFilters = fromDate !== '' || toDate !== '' || senderUserIds.length > 0;
  const selectedNames = senderUserIds
    .map((id) => memberNames.get(id) ?? '已离开的成员')
    .slice(0, 2);

  const close = () => {
    setQuery('');
    setFromDate('');
    setToDate('');
    setSenderUserIds([]);
    setSendersOpen(false);
    onClose();
  };
  const submit = () => {
    if (rangeInvalid) return;
    setSendersOpen(false);
    onSearch(query, { mode, scope, filters });
  };
  const clearFilters = () => {
    setFromDate('');
    setToDate('');
    setSenderUserIds([]);
    setSendersOpen(false);
    // Clearing must also drop the conditions the visible results were built on.
    if (state.kind === 'done' && state.query === query.trim()) {
      if (
        state.filters.from !== null ||
        state.filters.to !== null ||
        state.filters.senderUserIds.length > 0
      ) {
        onSearch(state.query, {
          mode: state.mode,
          scope: state.scope,
          filters: { from: null, to: null, senderUserIds: [] },
        });
      }
    }
  };
  const toggleSender = (userId: string, checked: boolean) => {
    setSenderUserIds((current) =>
      checked
        ? [...current.filter((id) => id !== userId), userId]
        : current.filter((id) => id !== userId),
    );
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
        <Button type="submit" size="sm" className="h-9 shrink-0" disabled={busy || rangeInvalid}>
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

      <div
        className="mt-1.5 flex flex-wrap items-center gap-1.5"
        data-testid="message-search-filters"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 sm:flex-none">
          <CalendarRange className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Input
            type="date"
            value={fromDate}
            max={toDate === '' ? undefined : toDate}
            aria-label="开始日期"
            aria-invalid={rangeInvalid}
            onChange={(event) => {
              setFromDate(event.target.value);
            }}
            className="h-8 min-w-0 flex-1 bg-muted/30 px-1.5 text-[11px] shadow-none sm:w-[8.5rem] sm:flex-none"
            data-testid="message-search-from"
          />
          <span className="text-[10px] text-muted-foreground">至</span>
          <Input
            type="date"
            value={toDate}
            min={fromDate === '' ? undefined : fromDate}
            aria-label="结束日期"
            aria-invalid={rangeInvalid}
            onChange={(event) => {
              setToDate(event.target.value);
            }}
            className="h-8 min-w-0 flex-1 bg-muted/30 px-1.5 text-[11px] shadow-none sm:w-[8.5rem] sm:flex-none"
            data-testid="message-search-to"
          />
        </div>

        <div className="min-w-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 max-w-full gap-1 px-2 text-[11px] font-normal"
            aria-expanded={sendersOpen}
            aria-controls="message-search-sender-list"
            onClick={() => {
              setSendersOpen((current) => !current);
            }}
            data-testid="message-search-senders-toggle"
          >
            <Users className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {senderUserIds.length === 0
                ? '发言人：全部'
                : `发言人：${selectedNames.join('、')}${
                    senderUserIds.length > selectedNames.length
                      ? ` +${String(senderUserIds.length - selectedNames.length)}`
                      : ''
                  }`}
            </span>
            <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden="true" />
          </Button>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 shrink-0 px-2 text-[11px]"
          disabled={!hasFormFilters}
          onClick={clearFilters}
          data-testid="message-search-clear-filters"
        >
          清除筛选
        </Button>
      </div>

      {/*
        The member list expands inline instead of floating: the chat pane clips
        overflow, and an absolute popover would be painted under the timeline.
      */}
      {sendersOpen ? (
        <div
          id="message-search-sender-list"
          role="group"
          aria-label="按发言人筛选"
          className="mt-1.5 max-h-48 w-full overflow-y-auto rounded-md border bg-popover p-1"
          data-testid="message-search-sender-list"
        >
          <button
            type="button"
            className="w-full rounded px-2 py-1 text-left text-[11px] text-muted-foreground hover:bg-accent/60"
            onClick={() => {
              setSenderUserIds([]);
            }}
          >
            全部发言人
          </button>
          {members.length === 0 ? (
            <p className="px-2 py-1 text-[11px] text-muted-foreground">成员加载中…</p>
          ) : (
            members.map((member) => (
              <label
                key={member.userId}
                className="flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-[11px] hover:bg-accent/60"
              >
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={senderUserIds.includes(member.userId)}
                  onChange={(event) => {
                    toggleSender(member.userId, event.target.checked);
                  }}
                  aria-label={`只看 ${member.displayName} 的发言`}
                />
                <span className="min-w-0 truncate">{member.displayName}</span>
                <Badge variant="muted" className="ml-auto h-4 px-1 text-[9px]">
                  {member.kind === 'agent' ? 'Agent' : '成员'}
                </Badge>
              </label>
            ))
          )}
        </div>
      ) : null}

      {rangeInvalid ? (
        <p className="mt-1 px-1 text-[11px] text-destructive" role="alert">
          开始日期不能晚于结束日期。
        </p>
      ) : null}
      {filtersDirty && !rangeInvalid ? (
        <p className="mt-1 px-1 text-[10px] text-muted-foreground">
          筛选已修改，点击“搜索”后生效。
        </p>
      ) : null}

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
              {appliedSummary === null ? null : (
                <p
                  className="px-1 pb-1.5 text-[10px] text-muted-foreground"
                  data-testid="message-search-applied-filters"
                >
                  筛选：{appliedSummary}
                </p>
              )}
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
