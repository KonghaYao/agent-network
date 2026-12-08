import { cn } from '@/lib/utils/cn';
import type { DeliveryStatus, MessageDelivery, MessageDeliveryStates } from '../api/types';

const STATUS_LABEL: Readonly<Record<DeliveryStatus, string>> = {
  pending: '等待处理',
  claimed: '处理中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

const STATUS_CLASS: Readonly<Record<DeliveryStatus, string>> = {
  pending: 'bg-muted text-muted-foreground',
  claimed: 'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200',
  completed: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200',
  failed: 'bg-destructive/10 text-destructive',
  cancelled: 'bg-muted text-muted-foreground line-through',
};

interface MessageDeliveriesProps {
  readonly deliveries: readonly MessageDelivery[];
  readonly recipientNames: ReadonlyMap<string, string>;
}

/**
 * Sender-only dispatch receipts. The server has no per-message read state, so
 * this never claims “已读”; cancelled means the source message was recalled.
 */
export function MessageDeliveries({ deliveries, recipientNames }: MessageDeliveriesProps) {
  if (deliveries.length === 0) return null;

  const completed = deliveries.filter((delivery) => delivery.status === 'completed').length;
  const reconciled = deliveries.every(
    (delivery) =>
      delivery.status === 'completed' ||
      delivery.status === 'failed' ||
      delivery.status === 'cancelled',
  );

  return (
    <div
      className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]"
      data-testid="message-deliveries"
      aria-label="派发回执"
    >
      <span className="rounded bg-primary-foreground/15 px-1.5 py-0.5 text-primary-foreground">
        派发 {completed}/{deliveries.length}
        {reconciled ? '' : ' · 处理中'}
      </span>
      {deliveries.map((delivery) => (
        <span
          key={delivery.id}
          data-testid={`delivery-${delivery.id}`}
          data-status={delivery.status}
          className={cn(
            'inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5',
            STATUS_CLASS[delivery.status],
          )}
          title={delivery.lastError ?? undefined}
        >
          <span className="max-w-24 truncate">
            {recipientNames.get(delivery.recipientUserId) ?? '未知成员'}
          </span>
          <span>{` · ${STATUS_LABEL[delivery.status]}`}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * G11 fallback for messages whose per-recipient rows predate the 200-row
 * `/sent-deliveries` window. The message view still carries aggregate counts,
 * so older history is auditable instead of showing "状态未知".
 */
export function MessageDeliverySummary({ states }: { readonly states: MessageDeliveryStates }) {
  if (states.total === 0) return null;
  const reconciled = states.pending + states.claimed === 0;
  return (
    <div
      className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]"
      data-testid="message-deliveries-summary"
      aria-label="派发回执"
    >
      <span className="rounded bg-primary-foreground/15 px-1.5 py-0.5 text-primary-foreground">
        派发 {states.completed}/{states.total}
        {reconciled ? '' : ' · 处理中'}
      </span>
      {states.failed > 0 ? (
        <span className={cn('rounded px-1.5 py-0.5', STATUS_CLASS.failed)}>
          {`失败 ${states.failed}`}
        </span>
      ) : null}
      {states.cancelled > 0 ? (
        <span className={cn('rounded px-1.5 py-0.5', STATUS_CLASS.cancelled)}>
          {`已取消 ${states.cancelled}`}
        </span>
      ) : null}
    </div>
  );
}
