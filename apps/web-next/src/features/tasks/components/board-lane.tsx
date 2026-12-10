import { useDraggable, useDroppable } from '@dnd-kit/core';
import { GripVertical, Inbox } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { TaskCardContent } from '@/features/tasks/components/task-card';
import {
  allowedTargetStatuses,
  TASK_STATUS_META,
  type TaskStatusMeta,
} from '@/features/tasks/lib/task-rules';
import type { TaskReceiptView, TaskStatus, TaskView } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';

interface BoardLaneProps {
  readonly status: TaskStatus;
  readonly tasks: readonly TaskView[];
  readonly canWrite: boolean;
  readonly activeStatus: TaskStatus | null;
  readonly receipts: ReadonlyMap<string, TaskReceiptView>;
  readonly hidePendingId: string | null;
  readonly onMoveTask: (task: TaskView, status: TaskStatus) => void;
  readonly onHideTask?: (task: TaskView) => void;
}

function DraggableTaskCard({
  task,
  status,
  canWrite,
  receipts,
  hidePendingId,
  onMoveTask,
  onHideTask,
}: {
  readonly task: TaskView;
  readonly status: TaskStatus;
  readonly canWrite: boolean;
  readonly receipts: ReadonlyMap<string, TaskReceiptView>;
  readonly hidePendingId: string | null;
  readonly onMoveTask: (task: TaskView, status: TaskStatus) => void;
  readonly onHideTask?: (task: TaskView) => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: task.id,
    data: { task },
    disabled: !canWrite,
  });
  const targets = canWrite ? allowedTargetStatuses(status) : [];

  return (
    <div ref={setNodeRef}>
      <TaskCardContent
        task={task}
        receipt={receipts.get(task.id)}
        canWrite={canWrite}
        targets={targets}
        onMove={(target) => onMoveTask(task, target)}
        onHide={onHideTask}
        hideDisabled={hidePendingId === task.id}
        dragging={isDragging}
        dragHandle={
          canWrite ? (
            <button
              type="button"
              ref={setActivatorNodeRef}
              {...attributes}
              {...listeners}
              aria-label={`拖动任务：${task.title}`}
              className="-mt-1 -ml-1 grid size-7 shrink-0 cursor-grab touch-none place-items-center rounded-md text-muted-foreground/70 hover:bg-accent hover:text-foreground active:cursor-grabbing"
            >
              <GripVertical className="size-3.5" aria-hidden="true" />
            </button>
          ) : null
        }
      />
    </div>
  );
}

export function BoardLane({
  status,
  tasks,
  canWrite,
  activeStatus,
  receipts,
  hidePendingId,
  onMoveTask,
  onHideTask,
}: BoardLaneProps) {
  const meta: TaskStatusMeta = TASK_STATUS_META[status];
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const acceptsDrop = activeStatus === null || allowedTargetStatuses(activeStatus).includes(status);

  return (
    <section
      ref={setNodeRef}
      aria-label={`${meta.label}泳道`}
      className={cn(
        'flex min-w-[260px] flex-1 snap-start flex-col rounded-xl border border-t-2 bg-muted/25',
        meta.lane,
        isOver && acceptsDrop && 'ring-2 ring-primary/40',
        isOver && !acceptsDrop && 'ring-2 ring-destructive/40',
      )}
    >
      <header className="sticky top-0 z-10 flex items-center gap-2 rounded-t-xl bg-background/95 px-3 py-2 backdrop-blur-sm">
        <span className={cn('size-2 rounded-full', meta.dot)} aria-hidden="true" />
        <h3 className="text-[13px] font-semibold">{meta.label}</h3>
        <Badge variant="muted" className="h-5 rounded-full px-1.5 text-[10px] tabular-nums">
          {tasks.length}
        </Badge>
        <span className="ml-auto hidden text-[10px] text-muted-foreground sm:inline">
          {meta.hint}
        </span>
      </header>

      <div className="flex min-h-40 flex-1 flex-col gap-2 px-2 pb-2">
        {tasks.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-3 py-6 text-center">
            <Inbox className="size-3.5 text-muted-foreground" aria-hidden="true" />
            <p className="text-[11px] text-muted-foreground">没有任务</p>
          </div>
        ) : (
          tasks.map((task) => (
            <DraggableTaskCard
              key={task.id}
              task={task}
              status={status}
              canWrite={canWrite}
              receipts={receipts}
              hidePendingId={hidePendingId}
              onMoveTask={onMoveTask}
              onHideTask={onHideTask}
            />
          ))
        )}
      </div>
    </section>
  );
}
