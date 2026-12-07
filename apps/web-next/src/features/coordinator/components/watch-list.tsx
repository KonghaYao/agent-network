import { Eye } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { CoordinatorWatch, CoordinatorWatchMode } from '@/features/coordinator/api/types';
import { WATCH_MODE_LABELS } from '@/features/coordinator/lib/coordinator-rules';
import type { ProjectRoomView } from '@/lib/api/types';
import { formatRelativeTime } from '@/lib/utils/format';

interface CoordinatorWatchListProps {
  readonly rooms: readonly ProjectRoomView[];
  readonly watches: readonly CoordinatorWatch[];
  readonly canWrite: boolean;
  readonly pendingRoomId: string | null;
  readonly onSetWatch: (roomId: string, enabled: boolean, mode: CoordinatorWatchMode) => void;
}

const MODES: readonly CoordinatorWatchMode[] = ['mentions', 'digest'];

export function CoordinatorWatchList({
  rooms,
  watches,
  canWrite,
  pendingRoomId,
  onSetWatch,
}: CoordinatorWatchListProps) {
  return (
    <section
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      aria-labelledby="coordinator-watch-title"
    >
      <div>
        <h3
          id="coordinator-watch-title"
          className="flex items-center gap-1.5 text-sm font-semibold"
        >
          <Eye className="size-4" aria-hidden="true" />
          群聊观察
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          观察项只对 binding 发起人可见、可改。项目其他成员看不到这份列表。
        </p>
      </div>

      {rooms.length === 0 ? (
        <p className="rounded-md border border-dashed bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
          项目还没有关联群聊。创建项目群后，这里会出现可观察的房间。
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rooms.map((room) => {
            const watch = watches.find((item) => item.roomId === room.roomId) ?? null;
            const enabled = watch?.enabled === true;
            const mode = watch?.mode ?? 'mentions';
            const pending = pendingRoomId === room.roomId;
            const title = room.title ?? '未命名项目群';
            return (
              <li
                key={room.roomId}
                className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5"
              >
                <label className="flex min-w-0 flex-1 items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="size-4 rounded border-input accent-primary"
                    aria-label={`观察 ${title}`}
                    checked={enabled}
                    disabled={!canWrite || pending}
                    onChange={(event) => {
                      onSetWatch(room.roomId, event.target.checked, mode);
                    }}
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{title}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {watch?.lastObservedAt === null || watch?.lastObservedAt === undefined
                        ? '还没有观察记录'
                        : `上次观察 ${formatRelativeTime(watch.lastObservedAt)}`}
                    </span>
                  </span>
                </label>
                <Badge variant={enabled ? 'secondary' : 'muted'} className="h-5 px-1.5 font-normal">
                  {enabled ? '已观察' : '未观察'}
                </Badge>
                <select
                  aria-label={`${title} 观察模式`}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50"
                  value={mode}
                  disabled={!canWrite || !enabled || pending}
                  onChange={(event) => {
                    onSetWatch(room.roomId, true, event.target.value as CoordinatorWatchMode);
                  }}
                >
                  {MODES.map((option) => (
                    <option key={option} value={option}>
                      {WATCH_MODE_LABELS[option]}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
