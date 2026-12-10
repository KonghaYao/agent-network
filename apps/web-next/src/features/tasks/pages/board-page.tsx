import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutDashboard, ListChecks, LoaderCircle, Plus, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { meQueryOptions } from '@/features/auth/api';
import { BoardDnd } from '@/features/tasks/components/board-dnd';
import { BoardFiltersBar } from '@/features/tasks/components/board-filters';
import { CreateTaskDialog } from '@/features/tasks/components/create-task-dialog';
import { StatusReasonDialog } from '@/features/tasks/components/status-reason-dialog';
import { TaskGroupList } from '@/features/tasks/components/task-list';
import {
  hideTask,
  PROJECT_TASKS_LIMIT,
  projectTasksQueryOptions,
  unhideTask,
} from '@/features/tasks/api';
import { useBoardStatusMutation } from '@/features/tasks/hooks/use-board-status-mutation';
import { useReceiptMap } from '@/features/tasks/hooks/use-my-deliveries';
import {
  EMPTY_BOARD_FILTERS,
  filterBoardTasks,
  groupTasksByStatus,
  hasBoardFilters,
  type BoardFilters,
} from '@/features/tasks/lib/board-filters';
import { invalidateTaskLists } from '@/features/tasks/lib/invalidation';
import {
  allowedTargetStatuses,
  canCreateTask,
  completionPrecheck,
  describeTaskError,
  TASK_STATUS_META,
} from '@/features/tasks/lib/task-rules';
import { useProjectContext } from '@/features/projects/lib/context';
import type { TaskStatus, TaskView } from '@/lib/api/types';
import { roleLabel } from '@/features/members/lib/member-rules';
import { cn } from '@/lib/utils/cn';

type BoardView = 'list' | 'board';

interface PendingReason {
  readonly task: TaskView;
  readonly target: TaskStatus;
}

export function BoardPage() {
  const { detail, projectId } = useProjectContext();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const tasks = useQuery(projectTasksQueryOptions(projectId));
  const [filters, setFilters] = useState<BoardFilters>(EMPTY_BOARD_FILTERS);
  const [view, setView] = useState<BoardView>('list');
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingReason, setPendingReason] = useState<PendingReason | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const mutation = useBoardStatusMutation(projectId);
  const scopes = me.data?.scopes ?? [];
  const receipts = useReceiptMap(scopes);
  const canWrite = canCreateTask(detail.project.role, scopes);

  const hideMutation = useMutation({
    mutationFn: (task: TaskView) => hideTask(task.id),
    onSuccess: async (task) => {
      toast.success('已仅对你隐藏', {
        description: task.title,
        action: {
          label: '撤销',
          onClick: () => {
            unhideMutation.mutate(task.id);
          },
        },
      });
      await invalidateTaskLists(queryClient);
    },
    onError: (error) => {
      toast.error(describeTaskError(error, '隐藏任务失败。'));
    },
  });

  const unhideMutation = useMutation({
    mutationFn: (taskId: string) => unhideTask(taskId),
    onSuccess: async () => {
      toast.success('已取消隐藏');
      await invalidateTaskLists(queryClient);
    },
    onError: (error) => {
      toast.error(describeTaskError(error, '取消隐藏失败。'));
    },
  });

  const filtered = useMemo(
    () => filterBoardTasks(tasks.data ?? [], filters),
    [tasks.data, filters],
  );
  const lanes = useMemo(() => groupTasksByStatus(filtered), [filtered]);
  const total = tasks.data?.length ?? 0;
  const hitLimit = total >= PROJECT_TASKS_LIMIT;
  const filtering = hasBoardFilters(filters);

  const moveTask = (task: TaskView, target: TaskStatus) => {
    if (task.status === target) return;
    if (!canWrite) {
      toast.error('当前角色没有修改任务的权限。');
      return;
    }
    if (!allowedTargetStatuses(task.status).includes(target)) {
      toast.error(
        `不能从「${TASK_STATUS_META[task.status].label}」直接移动到「${TASK_STATUS_META[target].label}」。`,
      );
      return;
    }
    if (target === 'done') {
      const precheck = completionPrecheck(task);
      if (precheck !== null) {
        toast.error(precheck);
        return;
      }
    }
    if (target === 'blocked' || target === 'closed') {
      setReasonError(null);
      setPendingReason({ task, target });
      return;
    }
    mutation.mutate({
      taskId: task.id,
      revision: task.revision,
      status: target,
    });
  };

  const confirmReason = (reason: string) => {
    if (pendingReason === null) return;
    const target = pendingReason.target;
    mutation.mutate(
      {
        taskId: pendingReason.task.id,
        revision: pendingReason.task.revision,
        status: target,
        ...(target === 'blocked' ? { blockedReason: reason } : { closedReason: reason }),
      },
      {
        onSuccess: () => setPendingReason(null),
        onError: (error) => setReasonError(describeTaskError(error, '状态更新失败，请重试。')),
      },
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            {view === 'list' ? (
              <ListChecks className="size-4" aria-hidden="true" />
            ) : (
              <LayoutDashboard className="size-4" aria-hidden="true" />
            )}
            Board
            <span className="text-sm font-normal text-muted-foreground tabular-nums">
              {tasks.isSuccess ? total : '·'}
            </span>
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {view === 'list' ? '5 个状态分组' : '5 个状态泳道'} · 你的角色：
            {roleLabel(detail.project.role)}
            {canWrite ? '' : ' · 只读'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BoardViewToggle view={view} onChange={setView} />
          <Button
            variant="outline"
            size="sm"
            onClick={() => void tasks.refetch()}
            disabled={tasks.isFetching}
          >
            {tasks.isFetching ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
            刷新
          </Button>
          {canWrite ? (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus aria-hidden="true" />
              新建任务
            </Button>
          ) : (
            <Badge variant="outline" className="h-8 px-2.5 font-normal text-muted-foreground">
              只读成员不能创建或修改任务
            </Badge>
          )}
        </div>
      </div>

      {tasks.isPending ? (
        view === 'list' ? (
          <div className="flex flex-col gap-2" aria-busy="true">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-24 rounded-lg" />
            ))}
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5" aria-busy="true">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-72 rounded-xl" />
            ))}
          </div>
        )
      ) : null}

      {tasks.isError ? (
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="text-sm">Board 加载失败</CardTitle>
            <CardDescription>{tasks.error.message}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" size="sm" onClick={() => void tasks.refetch()}>
              重试
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {tasks.isSuccess ? (
        <>
          <BoardFiltersBar
            filters={filters}
            members={detail.members}
            rooms={detail.rooms}
            visibleCount={filtered.length}
            totalCount={total}
            onChange={setFilters}
          />

          {hitLimit ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
              当前最多加载 {PROJECT_TASKS_LIMIT}{' '}
              条任务，可能还有更多未显示。服务端暂未提供游标分页， 请用负责人或来源筛选缩小范围。
            </div>
          ) : null}

          {total === 0 ? (
            <Card className="shadow-none">
              <CardContent className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                <LayoutDashboard className="size-5 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium">这个项目还没有任务</p>
                <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                  {canWrite
                    ? `创建第一条任务后，它会出现在「待处理」${view === 'list' ? '分组' : '泳道'}。`
                    : '只读成员可以查看任务，但不能创建或修改。'}
                </p>
                {canWrite ? (
                  <Button size="sm" className="mt-1" onClick={() => setCreateOpen(true)}>
                    <Plus aria-hidden="true" />
                    新建任务
                  </Button>
                ) : null}
              </CardContent>
            </Card>
          ) : filtered.length === 0 ? (
            <Card className="shadow-none">
              <CardContent className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                <p className="text-sm font-medium">没有匹配的任务</p>
                <p className="text-xs text-muted-foreground">
                  调整负责人、来源或搜索关键字后再试。
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-1"
                  onClick={() => setFilters(EMPTY_BOARD_FILTERS)}
                >
                  清除筛选
                </Button>
              </CardContent>
            </Card>
          ) : view === 'list' ? (
            <TaskGroupList
              lanes={lanes}
              receipts={receipts}
              canWrite={canWrite}
              hidePendingId={hideMutation.isPending ? (hideMutation.variables?.id ?? null) : null}
              projectRole={detail.project.role}
              currentUserId={me.data?.user.id ?? ''}
              scopes={scopes}
              onMoveTask={moveTask}
              onHideTask={
                canWrite
                  ? (task) => {
                      hideMutation.mutate(task);
                    }
                  : undefined
              }
            />
          ) : (
            <BoardDnd
              lanes={lanes}
              canWrite={canWrite}
              receipts={receipts}
              hidePendingId={hideMutation.isPending ? (hideMutation.variables?.id ?? null) : null}
              onMoveTask={moveTask}
              onHideTask={
                canWrite
                  ? (task) => {
                      hideMutation.mutate(task);
                    }
                  : undefined
              }
            />
          )}

          {filtering && total > 0 && filtered.length > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              筛选只作用于已加载的 {total} 条任务；
              {view === 'board' ? '拖拽与菜单移动不受筛选影响。' : '菜单移动不受筛选影响。'}
            </p>
          ) : null}
        </>
      ) : null}

      <CreateTaskDialog open={createOpen} onOpenChange={setCreateOpen} detail={detail} />

      <StatusReasonDialog
        key={
          pendingReason === null
            ? 'status-reason-idle'
            : `${pendingReason.task.id}:${pendingReason.target}`
        }
        open={pendingReason !== null}
        title={pendingReason?.target === 'closed' ? '关闭任务' : '标记为受阻'}
        description={
          pendingReason === null
            ? ''
            : `将「${pendingReason.task.title}」移动到「${
                TASK_STATUS_META[pendingReason.target].label
              }」，请填写原因。`
        }
        label={pendingReason?.target === 'closed' ? '关闭原因' : '受阻原因与下一步'}
        placeholder={
          pendingReason?.target === 'closed'
            ? '说明为什么关闭这条任务'
            : '说明阻塞点、需要谁处理、下一步是什么'
        }
        confirmLabel={pendingReason?.target === 'closed' ? '关闭任务' : '标记受阻'}
        busy={mutation.isPending}
        error={reasonError}
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) {
            setPendingReason(null);
            setReasonError(null);
          }
        }}
        onConfirm={confirmReason}
      />
    </div>
  );
}

const BOARD_VIEW_OPTIONS: readonly {
  readonly view: BoardView;
  readonly label: string;
  readonly icon: typeof ListChecks;
}[] = [
  { view: 'list', label: '列表', icon: ListChecks },
  { view: 'board', label: '看板', icon: LayoutDashboard },
];

function BoardViewToggle({
  view,
  onChange,
}: {
  readonly view: BoardView;
  readonly onChange: (next: BoardView) => void;
}) {
  return (
    <div
      role="group"
      aria-label="视图切换"
      className="inline-flex h-8 shrink-0 items-center rounded-md border bg-muted/40 p-0.5"
    >
      {BOARD_VIEW_OPTIONS.map((option) => {
        const Icon = option.icon;
        const active = option.view === view;
        return (
          <button
            key={option.view}
            type="button"
            aria-pressed={active}
            title={`切换到${option.label}视图`}
            onClick={() => onChange(option.view)}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors focus-visible:ring-1 focus-visible:ring-ring/40 focus-visible:outline-none',
              active
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
