import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDndContext,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { boardCollisionDetection } from '@/features/tasks/components/board-collision';
import { BoardLane } from '@/features/tasks/components/board-lane';
import { TaskCardContent } from '@/features/tasks/components/task-card';
import { allowedTargetStatuses } from '@/features/tasks/lib/task-rules';
import type { TaskReceiptView, TaskStatus, TaskView } from '@/lib/api/types';

interface BoardDndProps {
  readonly lanes: Readonly<Record<TaskStatus, readonly TaskView[]>>;
  readonly canWrite: boolean;
  readonly receipts: ReadonlyMap<string, TaskReceiptView>;
  readonly hidePendingId: string | null;
  readonly onMoveTask: (task: TaskView, status: TaskStatus) => void;
  readonly onHideTask?: (task: TaskView) => void;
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

const BOARD_LANE_IDS: readonly TaskStatus[] = ['pending', 'running', 'blocked', 'done', 'closed'];

/**
 * dnd-kit measures droppables when the drag starts. The board scrolls
 * horizontally, so refresh those rectangles whenever the pane scrolls or
 * resizes; otherwise a drop onto an off-screen lane uses stale coordinates.
 */
function DroppableRectSync({
  container,
}: {
  readonly container: RefObject<HTMLDivElement | null>;
}) {
  const dnd = useDndContext();

  useEffect(() => {
    const node = container.current;
    if (node === null) return undefined;
    const refresh = () => {
      dnd.measureDroppableContainers([...BOARD_LANE_IDS]);
    };
    node.addEventListener('scroll', refresh, { passive: true });
    window.addEventListener('resize', refresh);
    return () => {
      node.removeEventListener('scroll', refresh);
      window.removeEventListener('resize', refresh);
    };
  }, [container, dnd]);

  return null;
}

export function BoardDnd({
  lanes,
  canWrite,
  receipts,
  hidePendingId,
  onMoveTask,
  onHideTask,
}: BoardDndProps) {
  const [activeTask, setActiveTask] = useState<TaskView | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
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
      collisionDetection={boardCollisionDetection}
      onDragStart={onDragStart}
      onDragCancel={() => setActiveTask(null)}
      onDragEnd={onDragEnd}
    >
      <DroppableRectSync container={scrollerRef} />
      <div
        ref={scrollerRef}
        className="scrollbar-subtle flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2"
      >
        {(Object.keys(lanes) as TaskStatus[]).map((status) => (
          <BoardLane
            key={status}
            status={status}
            tasks={lanes[status]}
            canWrite={canWrite}
            activeStatus={activeTask?.status ?? null}
            receipts={receipts}
            hidePendingId={hidePendingId}
            onMoveTask={onMoveTask}
            onHideTask={onHideTask}
          />
        ))}
      </div>

      {createPortal(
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
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
