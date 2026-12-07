import { useQuery } from '@tanstack/react-query';
import { Activity, LoaderCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { projectActivityQueryOptions } from '@/features/projects/api';
import { activityDetails, formatActivityAction } from '@/features/projects/lib/activity-format';
import { useProjectContext } from '@/features/projects/lib/context';
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/utils/format';

export function ProjectActivityPage() {
  const { detail, projectId } = useProjectContext();
  const activity = useQuery(projectActivityQueryOptions(projectId));
  const memberNames = new Map(detail.members.map((member) => [member.userId, member.displayName]));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Activity className="size-4" aria-hidden="true" />
            Activity
            <span className="text-sm font-normal text-muted-foreground tabular-nums">
              {activity.data?.length ?? '·'}
            </span>
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            项目、任务与成员事件按时间倒序记录；资料库操作不进入项目活动。
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void activity.refetch()}
          disabled={activity.isFetching}
        >
          {activity.isFetching ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw aria-hidden="true" />
          )}
          刷新
        </Button>
      </div>

      {activity.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
        </div>
      ) : null}

      {activity.isError ? (
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="text-sm">Activity 加载失败</CardTitle>
            <CardDescription>{activity.error.message}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" size="sm" onClick={() => void activity.refetch()}>
              重试
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {activity.isSuccess && activity.data.length === 0 ? (
        <Card className="shadow-none">
          <CardContent className="px-6 py-12 text-center">
            <p className="text-sm font-medium">这个项目还没有任务或成员事件。</p>
            <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted-foreground">
              创建任务、调整成员或关联群聊后，事件会出现在这里。当前阶段 Board 与资料库尚未接入，
              因此 Activity 可能暂时为空。
            </p>
          </CardContent>
        </Card>
      ) : null}

      {activity.isSuccess && activity.data.length > 0 ? (
        <ol className="flex flex-col gap-2">
          {activity.data.map((item) => (
            <li key={item.id} className="rounded-xl border bg-card px-4 py-3 shadow-xs">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
                <span className="font-medium">{item.actorDisplayName ?? '系统'}</span>
                <span className="text-muted-foreground">{formatActivityAction(item.action)}</span>
                <time
                  dateTime={item.createdAt}
                  title={formatAbsoluteTime(item.createdAt)}
                  className="ml-auto text-[11px] text-muted-foreground"
                >
                  {formatRelativeTime(item.createdAt)}
                </time>
              </div>
              {activityDetails(item, memberNames).length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {activityDetails(item, memberNames).map((detailItem) => (
                    <span
                      key={`${detailItem.label}:${detailItem.value}`}
                      className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground"
                    >
                      <span className="opacity-70">{detailItem.label}</span>
                      <span className="text-foreground/80">{detailItem.value}</span>
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
