import type { ReactNode } from 'react';
import { CalendarClock, CircleDot, EyeOff, Link2, MoreHorizontal, UserRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  DELIVERY_STATUS_LABELS,
  TASK_STATUS_META,
  progressLabel,
} from '@/features/tasks/lib/task-rules';
import type { TaskReceiptView, TaskStatus, TaskView } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import { formatRelativeTime } from '@/lib/utils/format';

interface TaskCardMenuProps {
  readonly task: TaskView;
  readonly targets: readonly TaskStatus[];
  readonly onMove: (status: TaskStatus) => void;
  readonly onHide?: (task: TaskView) => void;
  readonly hideDisabled?: boolean;
  readonly triggerClassName?: string;
}

export function TaskCardMenu({
  task,
  targets,
  onMove,
  onHide,
  hideDisabled = false,
  triggerClassName,
}: TaskCardMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn('-mt-1 -mr-1 size-7 shrink-0 text-muted-foreground', triggerClassName)}
          aria-label={`任务操作：${task.title}`}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem asChild>
          <Link to={`/tasks/${encodeURIComponent(task.id)}`}>打开详情</Link>
        </DropdownMenuItem>
        {targets.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>移动到…</DropdownMenuLabel>
            {targets.map((status) => (
              <DropdownMenuItem key={status} onSelect={() => onMove(status)}>
                <span
                  className={cn('size-1.5 rounded-full', TASK_STATUS_META[status].dot)}
                  aria-hidden="true"
                />
                {TASK_STATUS_META[status].label}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
        {onHide === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => onHide(task)}
              disabled={hideDisabled}
              className="text-muted-foreground"
            >
              <EyeOff aria-hidden="true" />
              仅自己隐藏
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface TaskCardContentProps {
  readonly task: TaskView;
  readonly receipt: TaskReceiptView | undefined;
  readonly canWrite: boolean;
  readonly targets: readonly TaskStatus[];
  readonly onMove: (status: TaskStatus) => void;
  readonly onHide?: (task: TaskView) => void;
  readonly hideDisabled?: boolean;
  readonly dragHandle?: ReactNode;
  readonly dragging?: boolean;
  readonly overlay?: boolean;
}

export function TaskCardContent({
  task,
  receipt,
  canWrite,
  targets,
  onMove,
  onHide,
  hideDisabled = false,
  dragHandle,
  dragging = false,
  overlay = false,
}: TaskCardContentProps) {
  const meta = TASK_STATUS_META[task.status];
  const progress = progressLabel(task.progress);

  return (
    <article
      className={cn(
        'group flex flex-col gap-2 rounded-lg border bg-card p-3 shadow-xs transition-shadow',
        dragging && 'opacity-40',
        overlay && 'w-[280px] rotate-1 shadow-lg',
        task.status === 'blocked' && 'border-amber-500/35',
      )}
    >
      <div className="flex items-start gap-1.5">
        {dragHandle}
        <div className="min-w-0 flex-1">
          <Link
            to={`/tasks/${encodeURIComponent(task.id)}`}
            className="line-clamp-2 text-[13px] leading-5 font-medium hover:underline"
          >
            {task.title}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <CircleDot className="size-2.5" aria-hidden="true" />
              {meta.label}
            </span>
            <span className="inline-flex items-center gap-1">
              <UserRound className="size-2.5" aria-hidden="true" />
              {task.assigneeDisplayName ?? '未指派'}
            </span>
          </div>
        </div>
        {canWrite ? (
          <TaskCardMenu
            task={task}
            targets={targets}
            onMove={onMove}
            onHide={onHide}
            hideDisabled={hideDisabled}
          />
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
        <Badge variant="outline" className="h-5 gap-1 px-1.5 font-normal">
          {progress}
        </Badge>
        {task.sourceRoomTitle === null ? null : (
          <Badge variant="outline" className="h-5 max-w-full gap-1 px-1.5 font-normal">
            <Link2 className="size-2.5" aria-hidden="true" />
            <span className="max-w-[120px] truncate">{task.sourceRoomTitle}</span>
          </Badge>
        )}
        {receipt === undefined ? null : (
          <Badge variant="muted" className="h-5 px-1.5 font-normal">
            回执：{DELIVERY_STATUS_LABELS[receipt.status]}
          </Badge>
        )}
        <span className="ml-auto inline-flex items-center gap-1">
          <CalendarClock className="size-2.5" aria-hidden="true" />
          <time dateTime={task.updatedAt}>{formatRelativeTime(task.updatedAt)}</time>
        </span>
      </div>

      {task.status === 'blocked' && task.blockedReason !== null ? (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
          受阻：{task.blockedReason}
        </p>
      ) : null}

      {task.personalHidden ? (
        <p className="text-[10px] text-muted-foreground">仅自己可见的隐藏任务</p>
      ) : null}
    </article>
  );
}
