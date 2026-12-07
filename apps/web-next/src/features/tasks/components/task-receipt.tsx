import { LoaderCircle, ReceiptText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMyDeliveries } from '@/features/tasks/hooks/use-my-deliveries';
import { DELIVERY_STATUS_LABELS, deliveryTone } from '@/features/tasks/lib/task-rules';
import type { TaskDetailView, TaskReceiptView } from '@/lib/api/types';
import { ApiError } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/utils/format';

interface TaskReceiptProps {
  readonly task: TaskDetailView;
  readonly currentUserId: string;
  readonly scopes: readonly string[];
}

function latestTaskReceipt(
  deliveries: readonly TaskReceiptView[],
  taskId: string,
): TaskReceiptView | null {
  let latest: TaskReceiptView | null = null;
  for (const delivery of deliveries) {
    if (delivery.originKind !== 'task_assignment' || delivery.originId !== taskId) continue;
    if (latest === null || latest.updatedAt < delivery.updatedAt) latest = delivery;
  }
  return latest;
}

export function TaskReceipt({ task, currentUserId, scopes }: TaskReceiptProps) {
  const isAssignee = task.assigneeUserId === currentUserId;
  const canRead = scopes.includes('network:read');
  const deliveries = useMyDeliveries(scopes, isAssignee);

  if (!isAssignee || !canRead) return null;

  if (deliveries.isPending) {
    return (
      <section className="rounded-xl border bg-card p-4 shadow-xs" aria-busy="true">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <ReceiptText className="size-3.5" aria-hidden="true" />
          派发回执
        </h2>
        <div className="mt-3 flex items-center gap-2 text-[11px] text-muted-foreground">
          <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
          正在读取你的派发回执…
        </div>
      </section>
    );
  }

  if (deliveries.isError) {
    if (deliveries.error instanceof ApiError && deliveries.error.status === 403) return null;
    return (
      <section className="rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="text-sm font-semibold">派发回执</h2>
        <p className="mt-2 text-[11px] text-muted-foreground">回执暂时无法读取。</p>
        <Button
          variant="outline"
          size="sm"
          className="mt-2 h-7"
          onClick={() => void deliveries.refetch()}
        >
          重试
        </Button>
      </section>
    );
  }

  const receipt = latestTaskReceipt(deliveries.data ?? [], task.id);

  return (
    <section
      className="rounded-xl border bg-card p-4 shadow-xs"
      aria-labelledby="task-receipt-title"
    >
      <h2 id="task-receipt-title" className="flex items-center gap-1.5 text-sm font-semibold">
        <ReceiptText className="size-3.5" aria-hidden="true" />
        派发回执
      </h2>
      <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
        只展示当前账号作为负责人的派发回执；其他成员的回执不可见。此区域只读。
      </p>

      {receipt === null ? (
        <p className="mt-3 rounded-md border border-dashed bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground">
          暂无派发回执。任务改派或重开后会生成新的回执记录。
        </p>
      ) : (
        <dl className="mt-3 flex flex-col gap-2 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">状态</dt>
            <dd className={cn('font-medium', deliveryTone(receipt.status))}>
              {DELIVERY_STATUS_LABELS[receipt.status]}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">尝试次数</dt>
            <dd className="tabular-nums">
              {receipt.attempt} / {receipt.maxAttempts}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">最近更新</dt>
            <dd title={formatAbsoluteTime(receipt.updatedAt)}>
              {formatRelativeTime(receipt.updatedAt)}
            </dd>
          </div>
          {receipt.claimedAt === null ? null : (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">领取时间</dt>
              <dd>{formatAbsoluteTime(receipt.claimedAt)}</dd>
            </div>
          )}
          {receipt.completedAt === null ? null : (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">完成时间</dt>
              <dd>{formatAbsoluteTime(receipt.completedAt)}</dd>
            </div>
          )}
          {receipt.lastError === null ? null : (
            <div className="rounded-md border border-destructive/25 bg-destructive/5 px-2 py-1.5 text-destructive">
              {receipt.lastError}
            </div>
          )}
        </dl>
      )}
    </section>
  );
}
