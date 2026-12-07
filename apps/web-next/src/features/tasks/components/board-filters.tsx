import { Search, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import type { BoardFilters } from '@/features/tasks/lib/board-filters';
import { hasBoardFilters } from '@/features/tasks/lib/board-filters';
import type { ProjectMemberView, ProjectRoomView } from '@/lib/api/types';

interface BoardFiltersBarProps {
  readonly filters: BoardFilters;
  readonly members: readonly ProjectMemberView[];
  readonly rooms: readonly ProjectRoomView[];
  readonly visibleCount: number;
  readonly totalCount: number;
  readonly onChange: (next: BoardFilters) => void;
}

export function BoardFiltersBar({
  filters,
  members,
  rooms,
  visibleCount,
  totalCount,
  onChange,
}: BoardFiltersBarProps) {
  const active = hasBoardFilters(filters);

  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card px-3 py-2.5 shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <SlidersHorizontal className="size-3.5" aria-hidden="true" />
          筛选
        </span>

        <div className="relative min-w-[180px] flex-1 sm:max-w-[260px]">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={filters.query}
            onChange={(event) => onChange({ ...filters, query: event.target.value })}
            placeholder="搜索标题、负责人或来源群"
            aria-label="搜索任务"
            className="h-8 pl-8 text-xs"
          />
        </div>

        <Select
          aria-label="按负责人筛选"
          value={filters.assignee}
          onChange={(event) => onChange({ ...filters, assignee: event.target.value })}
          className="h-8 w-auto min-w-[130px] text-xs"
        >
          <option value="all">全部负责人</option>
          <option value="unassigned">未指派</option>
          {members.map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.displayName}
              {member.kind === 'agent' ? '（Agent）' : ''}
            </option>
          ))}
        </Select>

        <Select
          aria-label="按来源筛选"
          value={filters.sourceRoom}
          onChange={(event) => onChange({ ...filters, sourceRoom: event.target.value })}
          className="h-8 w-auto min-w-[130px] text-xs"
        >
          <option value="all">全部来源</option>
          {rooms.map((room) => (
            <option key={room.roomId} value={room.roomId}>
              {room.title ?? '未命名群聊'}
            </option>
          ))}
        </Select>

        {active ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-[11px]"
            onClick={() =>
              onChange({
                assignee: 'all',
                sourceRoom: 'all',
                query: '',
              })
            }
          >
            <X aria-hidden="true" />
            清除
          </Button>
        ) : null}

        <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
          {active ? (
            <>
              显示 {visibleCount} / 共 {totalCount}
            </>
          ) : (
            <>共 {totalCount} 条任务</>
          )}
        </span>
      </div>
    </div>
  );
}
