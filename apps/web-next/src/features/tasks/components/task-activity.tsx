import { useQuery } from '@tanstack/react-query';
import { Activity, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { projectTaskActivityQueryOptions } from '@/features/projects/api';
import { activityDetails, formatActivityAction } from '@/features/projects/lib/activity-format';
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/utils/format';

interface TaskActivityProps {
  readonly projectId: string;
  readonly taskId: string;
  readonly memberNames: ReadonlyMap<string, string>;
}

export function TaskActivity({ projectId, taskId, memberNames }: TaskActivityProps) {
  const activity = useQuery(projectTaskActivityQueryOptions(projectId, taskId));

  return (
    <section
      className="rounded-xl border bg-card p-4 shadow-xs"
      aria-labelledby="task-activity-title"
    >
      <div className="flex items-center gap-2">
        <h2 id="task-activity-title" className="flex items-center gap-1.5 text-sm font-semibold">
          <Activity className="size-3.5" aria-hidden="true" />
          任务活动
        </h2>
        <span className="text-[10px] text-muted-foreground tabular-nums">
          {activity.data?.length ?? '·'}
        </span>
      </div>

      {activity.isPending ? (
        <div className="mt-3 flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : null}

      {activity.isError ? (
        <div className="mt-3">
          <p className="text-[11px] text-muted-foreground">任务活动暂时无法读取。</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2 h-7"
            onClick={() => void activity.refetch()}
          >
            {activity.isFetching ? (
              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            ) : null}
            重试
          </Button>
        </div>
      ) : null}

      {activity.isSuccess && activity.data.length === 0 ? (
        <p className="mt-3 text-[11px] text-muted-foreground">这条任务还没有活动记录。</p>
      ) : null}

      {activity.isSuccess && activity.data.length > 0 ? (
        <ol className="mt-2 flex flex-col gap-2">
          {activity.data.map((item) => (
            <li key={item.id} className="border-b pb-2 last:border-b-0 last:pb-0">
              <div className="flex flex-wrap items-baseline gap-x-1.5 text-[11px]">
                <span className="font-medium">{item.actorDisplayName ?? '系统'}</span>
                <span className="text-muted-foreground">{formatActivityAction(item.action)}</span>
                <time
                  dateTime={item.createdAt}
                  title={formatAbsoluteTime(item.createdAt)}
                  className="ml-auto text-[10px] text-muted-foreground"
                >
                  {formatRelativeTime(item.createdAt)}
                </time>
              </div>
              {activityDetails(item, memberNames).length > 0 ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {activityDetails(item, memberNames).map((detail) => (
                    <span
                      key={`${detail.label}:${detail.value}`}
                      className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                    >
                      {detail.label}：{detail.value}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
