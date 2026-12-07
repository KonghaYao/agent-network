import { useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { BoardLane } from '@/features/tasks/components/board-lane';
import { TaskCardContent } from '@/features/tasks/components/task-card';
import { allowedTargetStatuses } from '@/features/tasks/lib/task-rules';
import type { TaskReceiptView, TaskStatus, TaskView } from '@/lib/api/types';

interface BoardDndProps {
  readonly lanes: Readonly<Record<TaskStatus, readonly TaskView[]>>;
  readonly canWrite: boolean;
  readonly receipts: ReadonlyMap<string, TaskReceiptView>;
  readonly onMoveTask: (task: TaskView, status: TaskStatus) => void;
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return (
    value === 'pending' ||
    value === 'running' ||
    value === 'blocked' ||
    value === 'done' ||
    value === 'closed'
  );
}

function taskFromDragData(data: unknown): TaskView | null {
  if (typeof data !== 'object' || data === null || !('task' in data)) return null;
  const task = (data as { task?: unknown }).task;
  if (typeof task !== 'object' || task === null) return null;
  const candidate = task as Partial<TaskView>;
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.title !== 'string' ||
    typeof candidate.status !== 'string' ||
    !isTaskStatus(candidate.status) ||
    typeof candidate.revision !== 'string'
  ) {
    return null;
  }
  return candidate as TaskView;
}

export function BoardDnd({ lanes, canWrite, receipts, onMoveTask }: BoardDndProps) {
  const [activeTask, setActiveTask] = useState<TaskView | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const onDragStart = (event: DragStartEvent) => {
    setActiveTask(taskFromDragData(event.active.data.current));
  };

  const onDragEnd = (event: DragEndEvent) => {
    const task = taskFromDragData(event.active.data.current);
    const target = event.over?.id;
    setActiveTask(null);
    if (task === null || !isTaskStatus(target)) return;
    onMoveTask(task, target);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragCancel={() => setActiveTask(null)}
      onDragEnd={onDragEnd}
    >
      <div className="scrollbar-subtle flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2">
        {(Object.keys(lanes) as TaskStatus[]).map((status) => (
          <BoardLane
            key={status}
            status={status}
            tasks={lanes[status]}
            canWrite={canWrite}
            activeStatus={activeTask?.status ?? null}
            receipts={receipts}
            onMoveTask={onMoveTask}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={null}>
        {activeTask === null ? null : (
          <TaskCardContent
            task={activeTask}
            receipt={receipts.get(activeTask.id)}
            canWrite={false}
            targets={allowedTargetStatuses(activeTask.status)}
            onMove={() => undefined}
            overlay
          />
        )}
      </DragOverlay>
    </DndContext>
  );
}
