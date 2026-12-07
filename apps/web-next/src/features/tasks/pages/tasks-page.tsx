import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EyeOff, ListTodo, LoaderCircle, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { meQueryOptions } from '@/features/auth/api';
import { hideTask, myTasksQueryOptions, unhideTask, MY_TASKS_LIMIT } from '@/features/tasks/api';
import { StatusBadge } from '@/features/tasks/components/status-badge';
import { invalidateTaskLists } from '@/features/tasks/lib/invalidation';
import {
  describeTaskError,
  progressLabel,
  TASK_STATUSES,
  TASK_STATUS_META,
} from '@/features/tasks/lib/task-rules';
import type { TaskStatus, TaskView } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import { formatRelativeTime } from '@/lib/utils/format';

type TaskTab = 'assigned' | 'created' | 'blocked' | 'finished';

const TABS: readonly { readonly key: TaskTab; readonly label: string; readonly hint: string }[] = [
  { key: 'assigned', label: '分配给我', hint: '跨项目、所有状态' },
  { key: 'created', label: '我创建', hint: '跨项目、所有状态' },
  { key: 'blocked', label: '受阻', hint: '分配给我且状态为受阻' },
  { key: 'finished', label: '已结束', hint: '分配给我的已完成与已关闭' },
];

export function TasksPage() {
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const [tab, setTab] = useState<TaskTab>('assigned');
  const [projectFilter, setProjectFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | TaskStatus>('all');

  const assigned = useQuery({
    ...myTasksQueryOptions({ filter: 'assigned' }),
    enabled: tab === 'assigned',
  });
  const created = useQuery({
    ...myTasksQueryOptions({ filter: 'created' }),
    enabled: tab === 'created',
  });
  const blocked = useQuery({
    ...myTasksQueryOptions({ filter: 'assigned', status: 'blocked' }),
    enabled: tab === 'blocked',
  });
  const done = useQuery({
    ...myTasksQueryOptions({ filter: 'assigned', status: 'done' }),
    enabled: tab === 'finished',
  });
  const closed = useQuery({
    ...myTasksQueryOptions({ filter: 'assigned', status: 'closed' }),
    enabled: tab === 'finished',
  });

  const activeQuery =
    tab === 'assigned'
      ? assigned
      : tab === 'created'
        ? created
        : tab === 'blocked'
          ? blocked
          : done;

  const sourceTasks: readonly TaskView[] = useMemo(() => {
    if (tab === 'finished') {
      return [...(done.data ?? []), ...(closed.data ?? [])].sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt),
      );
    }
    return activeQuery.data ?? [];
  }, [activeQuery.data, closed.data, done.data, tab]);

  const projects = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of sourceTasks) {
      map.set(task.projectId, task.projectName ?? task.projectId);
    }
    return [...map.entries()].sort((left, right) => left[1].localeCompare(right[1], 'zh-CN'));
  }, [sourceTasks]);

  const tasks = useMemo(
    () =>
      sourceTasks.filter(
        (task) =>
          (projectFilter === 'all' || task.projectId === projectFilter) &&
          (statusFilter === 'all' || task.status === statusFilter),
      ),
    [projectFilter, sourceTasks, statusFilter],
  );

  const canHide = me.data?.scopes.includes('task:write') ?? false;
  const showStatusFilter = tab === 'assigned' || tab === 'created';
  const limitHit =
    (tab === 'finished' ? (done.data?.length ?? 0) : 0) >= MY_TASKS_LIMIT ||
    (tab === 'finished' ? (closed.data?.length ?? 0) : 0) >= MY_TASKS_LIMIT ||
    (tab !== 'finished' ? sourceTasks.length : 0) >= MY_TASKS_LIMIT;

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

  const isPending = tab === 'finished' ? done.isPending || closed.isPending : activeQuery.isPending;
  const isError = tab === 'finished' ? done.isError || closed.isError : activeQuery.isError;
  const error = tab === 'finished' ? (done.error ?? closed.error) : activeQuery.error;
  const isFetching =
    tab === 'finished' ? done.isFetching || closed.isFetching : activeQuery.isFetching;

  const refresh = () => {
    if (tab === 'finished') {
      void done.refetch();
      void closed.refetch();
    } else {
      void activeQuery.refetch();
    }
  };

  const activeHint = TABS.find((item) => item.key === tab)?.hint ?? '';

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-5 p-5 sm:p-7">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-card text-muted-foreground shadow-xs">
            <ListTodo className="size-5" aria-hidden="true" />
          </span>
          <div>
            <p className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
              My Tasks
            </p>
            <h1 className="mt-0.5 text-2xl font-semibold tracking-tight">我的任务</h1>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
              跨授权项目汇总；列表、Board 和任务详情共用同一个任务 ID。个人隐藏只影响你自己。
            </p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={refresh} disabled={isFetching}>
          {isFetching ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw aria-hidden="true" />
          )}
          刷新
        </Button>
      </header>

      <div className="flex flex-col gap-3">
        <div
          role="tablist"
          aria-label="我的任务范围"
          className="flex flex-wrap gap-1 rounded-lg border bg-muted/30 p-1"
        >
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => {
                setTab(item.key);
                setStatusFilter('all');
                setProjectFilter('all');
              }}
              className={cn(
                'rounded-md px-2.5 py-1.5 text-[12px] transition-colors',
                tab === item.key
                  ? 'bg-background font-medium text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-muted-foreground">{activeHint}</span>
          <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
            {tasks.length} 条
          </span>
          <Select
            value={projectFilter}
            onChange={(event) => setProjectFilter(event.target.value)}
            aria-label="按项目筛选"
            className="h-8 w-auto min-w-[140px] text-xs"
          >
            <option value="all">全部项目</option>
            {projects.map(([projectId, projectName]) => (
              <option key={projectId} value={projectId}>
                {projectName}
              </option>
            ))}
          </Select>
          {showStatusFilter ? (
            <Select
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(
                  event.target.value === 'all' ? 'all' : (event.target.value as TaskStatus),
                )
              }
              aria-label="按状态筛选"
              className="h-8 w-auto min-w-[120px] text-xs"
            >
              <option value="all">全部状态</option>
              {TASK_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {TASK_STATUS_META[status].label}
                </option>
              ))}
            </Select>
          ) : null}
        </div>

        {limitHit ? (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
            当前最多加载 {MY_TASKS_LIMIT} 条任务，可能还有更多未显示。请用项目或状态筛选缩小范围。
          </p>
        ) : null}
      </div>

      {isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
        </div>
      ) : null}

      {isError ? (
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="text-sm">我的任务加载失败</CardTitle>
            <CardDescription>{error?.message}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" size="sm" onClick={refresh}>
              重试
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {!isPending && !isError && tasks.length === 0 ? (
        <Card className="shadow-none">
          <CardContent className="flex flex-col items-center gap-2 px-6 py-12 text-center">
            <ListTodo className="size-5 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium">没有符合条件的任务</p>
            <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
              {sourceTasks.length === 0
                ? '当前范围没有任务。分配给你或由你创建的任务会出现在这里。'
                : '调整项目或状态筛选后再试。'}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {!isPending && !isError && tasks.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {tasks.map((task) => (
            <li
              key={task.id}
              className="flex items-start gap-3 rounded-xl border bg-card px-4 py-3 shadow-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/tasks/${encodeURIComponent(task.id)}`}
                    className="min-w-0 truncate text-[13px] font-medium hover:underline"
                  >
                    {task.title}
                  </Link>
                  <StatusBadge status={task.status} />
                  {task.personalHidden ? (
                    <Badge variant="outline" className="font-normal">
                      仅自己隐藏
                    </Badge>
                  ) : null}
                </div>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
                  <Link
                    to={`/projects/${encodeURIComponent(task.projectId)}/board`}
                    className="hover:underline"
                  >
                    {task.projectName ?? task.projectId}
                  </Link>
                  <span aria-hidden="true">·</span>
                  <span>{task.assigneeDisplayName ?? '未指派'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{progressLabel(task.progress)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatRelativeTime(task.updatedAt)}</span>
                </p>
                {task.status === 'blocked' && task.blockedReason !== null ? (
                  <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-300">
                    受阻：{task.blockedReason}
                  </p>
                ) : null}
              </div>
              {canHide ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-7 shrink-0 text-muted-foreground"
                  aria-label={`仅对自己隐藏：${task.title}`}
                  disabled={hideMutation.isPending && hideMutation.variables?.id === task.id}
                  onClick={() => hideMutation.mutate(task)}
                >
                  <EyeOff aria-hidden="true" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
