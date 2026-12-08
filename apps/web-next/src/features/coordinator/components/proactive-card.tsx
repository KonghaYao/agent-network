import { ListChecks } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { CoordinatorProactiveStatus } from '@/features/coordinator/api/types';
import { formatRelativeTime } from '@/lib/utils/format';

interface CoordinatorProactiveCardProps {
  readonly status: CoordinatorProactiveStatus | null;
  readonly canWrite: boolean;
  readonly pending: boolean;
  readonly onSetEnabled: (enabled: boolean) => void;
}

/**
 * Event-driven triage is the only automatic Coordinator trigger that does not
 * need a human message. The card exposes the bound, window and budget so a
 * requester can see why a run did or did not start.
 */
export function CoordinatorProactiveCard({
  status,
  canWrite,
  pending,
  onSetEnabled,
}: CoordinatorProactiveCardProps) {
  const enabled = status?.enabled === true;
  return (
    <section
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      aria-labelledby="coordinator-proactive-title"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3
            id="coordinator-proactive-title"
            className="flex items-center gap-1.5 text-sm font-semibold"
          >
            <ListChecks className="size-4" aria-hidden="true" />
            Board 自动整理
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            任务创建、更新、状态移动、分配、依赖和项目成员变化会自动触发一次整理， 不需要先给
            Coordinator 发消息。
          </p>
        </div>
        <Badge variant={enabled ? 'secondary' : 'muted'} className="h-5 px-1.5 font-normal">
          {enabled ? '已开启' : '已关闭'}
        </Badge>
      </div>

      <dl className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg border bg-muted/20 px-2.5 py-2">
          <dt className="text-muted-foreground">合并窗口</dt>
          <dd className="mt-0.5 font-medium">{status?.windowSeconds ?? 20} 秒</dd>
        </div>
        <div className="rounded-lg border bg-muted/20 px-2.5 py-2">
          <dt className="text-muted-foreground">最近一小时</dt>
          <dd className="mt-0.5 font-medium">
            {status?.runsLastHour ?? 0}/{status?.runsPerHour ?? 6}
          </dd>
        </div>
        <div className="rounded-lg border bg-muted/20 px-2.5 py-2">
          <dt className="text-muted-foreground">待整理事件</dt>
          <dd className="mt-0.5 font-medium">{status?.pendingEvents ?? 0}</dd>
        </div>
        <div className="rounded-lg border bg-muted/20 px-2.5 py-2">
          <dt className="text-muted-foreground">最近自动运行</dt>
          <dd className="mt-0.5 font-medium">
            {status?.lastRunAt === null || status?.lastRunAt === undefined
              ? '还没有'
              : formatRelativeTime(status.lastRunAt)}
          </dd>
        </div>
      </dl>

      <p className="rounded-md border border-dashed bg-muted/20 px-2.5 py-2 text-[11px] text-muted-foreground">
        同一窗口只产生一次运行，每个项目同时最多一个；Coordinator 自己的 Board
        写入不会再次触发，也不会向群聊或私聊发送消息。
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={enabled ? 'outline' : 'secondary'}
          size="sm"
          disabled={!canWrite || pending}
          onClick={() => onSetEnabled(!enabled)}
        >
          {pending ? '正在保存…' : enabled ? '关闭自动整理' : '开启自动整理'}
        </Button>
        <span className="text-[11px] text-muted-foreground">
          只有 binding 发起人可以修改；关闭期间的事件不会补跑。
        </span>
      </div>
    </section>
  );
}
