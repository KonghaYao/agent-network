import { useEffect, useRef, type KeyboardEvent } from 'react';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils/cn';
import { formatRelativeShort } from '@/lib/utils/format';
import { getInitials } from '@/lib/utils/initials';
import type { PickerMode, PickableMember } from '../../hooks/use-composer';
import type { ComposerTarget } from '../../lib/composer-draft';

interface MentionPickerProps {
  readonly mode: PickerMode;
  readonly options: readonly PickableMember[];
  readonly query: string;
  readonly activeIndex: number;
  readonly selected: readonly ComposerTarget[];
  readonly autoFocusSearch: boolean;
  readonly suggestionsLoading: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onActiveIndexChange: (index: number) => void;
  readonly onSelect: (member: PickableMember) => void;
  readonly onClose: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}

const TITLES: Record<PickerMode, string> = {
  mention: '提醒或派活给谁？',
  invoke: '请求谁处理？',
};

const HINTS: Record<PickerMode, string> = {
  mention: '选中 Agent 会同时派活；选中人类只提醒。正文里手打的 @ 不会自动派活。',
  invoke: '只有在这里明确选择的 Agent 会收到处理请求；最多 8 个。',
};

export function MentionPicker({
  mode,
  options,
  query,
  activeIndex,
  selected,
  autoFocusSearch,
  suggestionsLoading,
  onQueryChange,
  onActiveIndexChange,
  onSelect,
  onClose,
  onKeyDown,
}: MentionPickerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (autoFocusSearch) searchRef.current?.focus();
  }, [autoFocusSearch]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node) !== true) onClose();
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [onClose]);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, options.length]);

  const suggestedOptions = options.filter((member) => member.suggested === true);
  const otherOptions = options.filter((member) => member.suggested !== true);
  const indexByUserId = new Map(options.map((member, index) => [member.userId, index]));
  const otherHeading = query.trim().length > 0 ? '匹配成员' : '全部成员';

  const renderOption = (member: PickableMember) => {
    const index = indexByUserId.get(member.userId) ?? 0;
    const target = selected.find((item) => item.userId === member.userId);
    const active = mode === 'mention' ? target?.mention === true : target?.invoke === true;
    const lastMentioned = member.lastMentionedAt ?? null;
    return (
      <li key={member.userId} role="presentation">
        <button
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          data-active={index === activeIndex}
          data-testid={
            member.suggested === true ? `mention-suggestion-${member.userId}` : undefined
          }
          className={cn(
            'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px]',
            index === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/60',
          )}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            onSelect(member);
          }}
          onMouseEnter={() => {
            onActiveIndexChange(index);
          }}
        >
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[10px] font-medium">
            {getInitials(member.displayName)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate">{member.displayName}</span>
            {member.suggested === true ? (
              <span className="mt-0.5 block truncate text-[9px] text-muted-foreground">
                @过 {String(member.mentionCount ?? 0)} 次
                {lastMentioned === null ? '' : ` · 最近 ${formatRelativeShort(lastMentioned)}`}
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              'shrink-0 rounded px-1 py-0.5 text-[9px]',
              member.kind === 'agent'
                ? 'bg-primary/10 text-primary'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {member.kind === 'agent' ? (mode === 'mention' ? 'Agent · 会派活' : 'Agent') : '人类'}
          </span>
          {active ? (
            <span className="shrink-0 text-[10px] font-medium text-primary" aria-hidden="true">
              已选
            </span>
          ) : null}
        </button>
      </li>
    );
  };

  return (
    <div
      ref={rootRef}
      className="absolute bottom-full left-2 z-30 mb-2 w-80 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg"
      role="dialog"
      aria-label={mode === 'mention' ? '选择提醒成员' : '选择派活 Agent'}
      data-testid={`${mode}-picker`}
    >
      <div className="border-b px-3 py-2">
        <p className="text-[12px] font-semibold">{TITLES[mode]}</p>
        <p className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground">{HINTS[mode]}</p>
      </div>

      <div className="relative border-b p-2">
        <Search
          className="pointer-events-none absolute top-1/2 left-4 size-3 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          ref={searchRef}
          value={query}
          onChange={(event) => {
            onQueryChange(event.target.value);
          }}
          onKeyDown={onKeyDown}
          placeholder={mode === 'mention' ? '搜索成员' : '搜索 Agent'}
          aria-label={mode === 'mention' ? '搜索提醒成员' : '搜索派活 Agent'}
          className="h-8 bg-muted/40 pr-2 pl-7 text-[12px] shadow-none"
        />
      </div>

      {suggestionsLoading ? (
        <p
          className="border-b px-3 py-1.5 text-[10px] text-muted-foreground"
          data-testid="mention-suggestions-loading"
        >
          正在加载常 @ 的人…
        </p>
      ) : null}

      {options.length === 0 ? (
        <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">
          {mode === 'invoke' ? '没有可派活的 Agent' : '没有匹配的成员'}
        </p>
      ) : (
        <ul
          ref={listRef}
          role="listbox"
          aria-label={mode === 'mention' ? '可提醒成员' : '可派活 Agent'}
          className="scrollbar-subtle max-h-64 overflow-y-auto p-1"
        >
          {suggestedOptions.length > 0 ? (
            <li
              role="presentation"
              className="px-2 pt-1.5 pb-1 text-[10px] font-medium text-muted-foreground"
              data-testid="mention-suggestions-section"
            >
              常 @ 的人
            </li>
          ) : null}
          {suggestedOptions.map(renderOption)}
          {suggestedOptions.length > 0 && otherOptions.length > 0 ? (
            <li
              role="presentation"
              className="mt-1 border-t px-2 pt-2 pb-1 text-[10px] font-medium text-muted-foreground"
              data-testid="mention-others-section"
            >
              {otherHeading}
            </li>
          ) : null}
          {otherOptions.map(renderOption)}
        </ul>
      )}

      <div className="flex items-center justify-between border-t px-3 py-1.5 text-[10px] text-muted-foreground">
        <span>↑↓ 选择 · Enter 确认 · Esc 关闭</span>
        <button type="button" className="rounded px-1.5 py-0.5 hover:bg-muted" onClick={onClose}>
          关闭
        </button>
      </div>
    </div>
  );
}
