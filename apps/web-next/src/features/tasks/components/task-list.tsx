import { useState } from 'react';
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  Link2,
  Quote,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useChatReference } from '@/features/projects/lib/chat-reference-context';
import { TaskCardMenu } from '@/features/tasks/components/task-card';
import { TaskRowTodos } from '@/features/tasks/components/task-row-todos';
import type { TaskLanes } from '@/features/tasks/lib/task-groups';
import {
  allowedTargetStatuses,
  DELIVERY_STATUS_LABELS,
  progressLabel,
  TASK_STATUSES,
  TASK_STATUS_META,
} from '@/features/tasks/lib/task-rules';
import type { ProjectRole, TaskReceiptView, TaskStatus, TaskView } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import { formatRelativeTime } from '@/lib/utils/format';

const STATUS_ICONS: Readonly<Record<TaskStatus, LucideIcon>> = {
  pending: CircleDashed,
  running: CircleDot,
  blocked: CircleAlert,
  done: CircleCheck,
  closed: CircleX,
};

const STATUS_ICON_TONES: Readonly<Record<TaskStatus, string>> = {
  pending: 'text-slate-400',
  running: 'text-sky-500',
  blocked: 'text-amber-500',
  done: 'text-emerald-500',
  closed: 'text-muted-foreground/50',
};

interface TaskRowProps {
  readonly task: TaskView;
  readonly receipt: TaskReceiptView | undefined;
  readonly canWrite: boolean;
  readonly hideDisabled: boolean;
  readonly projectRole: ProjectRole;
  readonly currentUserId: string;
  readonly scopes: readonly string[];
  readonly onMoveTask: (task: TaskView, status: TaskStatus) => void;
  readonly onHideTask?: (task: TaskView) => void;
}

function reasonLabel(task: TaskView): string | null {
  if (task.status === 'blocked' && task.blockedReason !== null) {
    return `受阻：${task.blockedReason}`;
  }
  if (task.status === 'closed' && task.closedReason !== null) {
    return `关闭：${task.closedReason}`;
  }
  return null;
}

function TaskRow({
  task,
  receipt,
  canWrite,
  hideDisabled,
  projectRole,
  currentUserId,
  scopes,
  onMoveTask,
  onHideTask,
}: TaskRowProps) {
  const chatReference = useChatReference();
  const Icon = STATUS_ICONS[task.status];
  const reason = reasonLabel(task);
  const todoProgress = task.todoCount > 0 ? `${task.doneTodoCount}/${task.todoCount}` : null;
  const targets = canWrite ? allowedTargetStatuses(task.status) : [];

  return (
    <li className="relative flex min-w-0 flex-col">
      <div className="flex min-w-0 items-stretch">
        <Link
          to={`/tasks/${encodeURIComponent(task.id)}`}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-2 py-1.5 pr-1.5 pl-2.5 transition-colors outline-none hover:bg-accent/50 focus-visible:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring/40 focus-visible:ring-inset"
        >
          <Icon
            className={cn('size-4 shrink-0', STATUS_ICON_TONES[task.status])}
            aria-hidden="true"
          />

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13px] leading-5 font-medium">{task.title}</span>
              {task.personalHidden ? (
                <Badge variant="outline" className="h-4 shrink-0 px-1 text-[9px] font-normal">
                  仅自己隐藏
                </Badge>
              ) : null}
            </div>

            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden text-[10px] leading-4 text-muted-foreground">
              <span className="inline-flex min-w-0 items-center gap-1">
                <UserRound className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{task.assigneeDisplayName ?? '未指派'}</span>
              </span>

              {task.sourceRoomTitle === null ? null : (
                <span className="hidden min-w-0 items-center gap-1 @min-[400px]:inline-flex">
                  <span aria-hidden="true">·</span>
                  <Link2 className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{task.sourceRoomTitle}</span>
                </span>
              )}

              {reason === null ? null : (
                <span
                  title={reason}
                  className={cn(
                    'inline-flex max-w-[45%] min-w-0 shrink items-center rounded border px-1 py-px text-[9px] leading-4',
                    task.status === 'blocked'
                      ? 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300'
                      : 'border-border bg-muted/40 text-muted-foreground',
                  )}
                >
                  <span className="truncate">{reason}</span>
                </span>
              )}

              {receipt === undefined ? null : (
                <span className="hidden shrink-0 items-center gap-1 @min-[430px]:inline-flex">
                  <span aria-hidden="true">·</span>
                  <span>回执：{DELIVERY_STATUS_LABELS[receipt.status]}</span>
                </span>
              )}

              <time className="ml-auto shrink-0 tabular-nums" dateTime={task.updatedAt}>
                {formatRelativeTime(task.updatedAt)}
              </time>
            </div>
          </div>

          {todoProgress === null ? null : (
            <Badge
              variant="outline"
              className="h-5 shrink-0 px-1.5 text-[10px] font-normal tabular-nums"
              title={progressLabel(task.progress)}
              aria-label={`Todo 进度 ${todoProgress}`}
            >
              {todoProgress}
            </Badge>
          )}
        </Link>

        <div className="flex shrink-0 items-center pr-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-1 px-2 text-[11px]"
            aria-label={`引用任务：${task.title}`}
            onClick={() => chatReference?.referenceTask(task)}
          >
            <Quote className="size-3.5" aria-hidden="true" />
            引用
          </Button>
        </div>
        {canWrite ? (
          <div className="flex shrink-0 items-center pr-1">
            <TaskCardMenu
              task={task}
              targets={targets}
              onMove={(target) => onMoveTask(task, target)}
              onHide={onHideTask}
              hideDisabled={hideDisabled}
              triggerClassName="mt-0 mr-0"
            />
          </div>
        ) : null}
      </div>

      <TaskRowTodos
        task={task}
        projectRole={projectRole}
        currentUserId={currentUserId}
        scopes={scopes}
      />
    </li>
  );
}

function TaskGroup({
  status,
  tasks,
  receipts,
  canWrite,
  hidePendingId,
  projectRole,
  currentUserId,
  scopes,
  onMoveTask,
  onHideTask,
}: {
  readonly status: TaskStatus;
  readonly tasks: readonly TaskView[];
  readonly receipts: ReadonlyMap<string, TaskReceiptView>;
  readonly canWrite: boolean;
  readonly hidePendingId: string | null;
  readonly projectRole: ProjectRole;
  readonly currentUserId: string;
  readonly scopes: readonly string[];
  readonly onMoveTask: (task: TaskView, status: TaskStatus) => void;
  readonly onHideTask?: (task: TaskView) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const meta = TASK_STATUS_META[status];
  const Icon = STATUS_ICONS[status];
  const listId = `task-group-${status}`;

  return (
    <section
      aria-label={`${meta.label}分组`}
      className="overflow-hidden rounded-lg border bg-card shadow-xs"
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        onClick={() => setExpanded((current) => !current)}
        className={cn(
          'flex w-full items-center gap-2 bg-muted/50 px-2.5 py-2 text-left transition-colors hover:bg-muted/70 focus-visible:ring-1 focus-visible:ring-ring/40 focus-visible:outline-none focus-visible:ring-inset',
          expanded && 'border-b border-border/60',
        )}
      >
        <ChevronDown
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform',
            !expanded && '-rotate-90',
          )}
          aria-hidden="true"
        />
        <Icon className={cn('size-4 shrink-0', STATUS_ICON_TONES[status])} aria-hidden="true" />
        <span className="text-[13px] font-semibold">{meta.label}</span>
        <span className="text-[11px] text-muted-foreground tabular-nums">{tasks.length}</span>
      </button>

      {expanded ? (
        <ul id={listId} className="divide-y divide-border/50">
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              receipt={receipts.get(task.id)}
              canWrite={canWrite}
              hideDisabled={hidePendingId === task.id}
              projectRole={projectRole}
              currentUserId={currentUserId}
              scopes={scopes}
              onMoveTask={onMoveTask}
              onHideTask={onHideTask}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

interface TaskGroupListProps {
  readonly lanes: TaskLanes;
  readonly receipts: ReadonlyMap<string, TaskReceiptView>;
  readonly canWrite: boolean;
  readonly hidePendingId: string | null;
  readonly projectRole: ProjectRole;
  readonly currentUserId: string;
  readonly scopes: readonly string[];
  readonly onMoveTask: (task: TaskView, status: TaskStatus) => void;
  readonly onHideTask?: (task: TaskView) => void;
}

/**
 * Dense Linear-style grouped list for the project context pane. Groups keep
 * their own expanded state; empty groups stay hidden so a filtered view never
 * renders five empty headers in a 520px pane.
 */
export function TaskGroupList({
  lanes,
  receipts,
  canWrite,
  hidePendingId,
  projectRole,
  currentUserId,
  scopes,
  onMoveTask,
  onHideTask,
}: TaskGroupListProps) {
  return (
    <div className="@container flex flex-col gap-2.5">
      {TASK_STATUSES.map((status) =>
        lanes[status].length === 0 ? null : (
          <TaskGroup
            key={status}
            status={status}
            tasks={lanes[status]}
            receipts={receipts}
            canWrite={canWrite}
            hidePendingId={hidePendingId}
            projectRole={projectRole}
            currentUserId={currentUserId}
            scopes={scopes}
            onMoveTask={onMoveTask}
            onHideTask={onHideTask}
          />
        ),
      )}
    </div>
  );
}
