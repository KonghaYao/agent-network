import { lazy, Suspense } from 'react';
import { LoaderCircle } from 'lucide-react';

const TasksPage = lazy(async () => {
  const module = await import('@/features/tasks/pages/tasks-page');
  return { default: module.TasksPage };
});

const TaskDetailPage = lazy(async () => {
  const module = await import('@/features/tasks/pages/task-detail-page');
  return { default: module.TaskDetailPage };
});

function TaskRouteFallback({ label }: { readonly label: string }) {
  return (
    <div
      className="flex min-h-full flex-col items-center justify-center gap-3 p-8 text-center"
      aria-busy="true"
    >
      <LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
      <p className="text-xs text-muted-foreground">正在加载{label}…</p>
    </div>
  );
}

export function TasksRoute() {
  return (
    <Suspense fallback={<TaskRouteFallback label="我的任务" />}>
      <TasksPage />
    </Suspense>
  );
}

export function TaskDetailRoute() {
  return (
    <Suspense fallback={<TaskRouteFallback label="任务详情" />}>
      <TaskDetailPage />
    </Suspense>
  );
}
