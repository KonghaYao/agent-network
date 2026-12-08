import { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type {
  DeliveryStatus,
  MessageDeliveryRecipientState,
  MessageDeliveryStates,
} from '../api/types';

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
  cancelled: 'bg-muted text-muted-foreground',
};

/** V1 parity: a claim without report/complete/fail for two minutes is stale. */
export const DELIVERY_CLAIM_STALE_MS = 2 * 60 * 1000;

interface DeliveryActions {
  readonly onCancel: (deliveryId: string) => void;
  readonly onRetry: (deliveryId: string, attempt: number) => void;
  readonly busy: boolean;
}

interface MessageDeliveriesProps {
  readonly states: MessageDeliveryStates;
  readonly recipientNames: ReadonlyMap<string, string>;
  /** Present on the sender's own messages; cancel/retry call the BFF. */
  readonly actions?: DeliveryActions;
  readonly now?: number;
}

function isClaimStale(delivery: MessageDeliveryRecipientState, now: number): boolean {
  if (delivery.status !== 'claimed') return false;
  const updated = Date.parse(delivery.updatedAt);
  return Number.isFinite(updated) && now - updated >= DELIVERY_CLAIM_STALE_MS;
}

/**
 * Sender-only dispatch receipts. The server has no per-message read state, so
 * this never claims “已读”; cancelled means the source message was recalled or
 * the sender/owner cancelled the work. Controls use the delivery id projected
 * with the message, so even old history can be retried without a 200-row
 * receipt window.
 */
export function MessageDeliveries({
  states,
  recipientNames,
  actions,
  now,
}: MessageDeliveriesProps) {
  const [clock, setClock] = useState(0);
  useEffect(() => {
    if (now !== undefined) return;
    // Kick off after paint so the first render stays pure; a 30s cadence is
    // enough to surface the 2-minute stale hint without a per-second timer.
    const kickoff = setTimeout(() => {
      setClock(Date.now());
    }, 0);
    const timer = setInterval(() => {
      setClock(Date.now());
    }, 30_000);
    return () => {
      clearTimeout(kickoff);
      clearInterval(timer);
    };
  }, [now]);
  if (states.total === 0) return null;
  const currentTime = now ?? clock;
  const reconciled = states.pending + states.claimed === 0;
  const recipients = states.recipients ?? [];

  return (
    <div
      className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]"
      data-testid="message-deliveries"
      aria-label="派发回执"
    >
      <span className="rounded bg-primary-foreground/15 px-1.5 py-0.5 text-primary-foreground">
        派发 {states.completed}/{states.total}
        {reconciled ? '' : ' · 处理中'}
      </span>

      {recipients.length === 0 ? (
        <>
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
        </>
      ) : null}

      {recipients.map((delivery) => {
        const name = recipientNames.get(delivery.recipientUserId) ?? '未知成员';
        const stale = currentTime > 0 && isClaimStale(delivery, currentTime);
        const canCancel = delivery.status === 'pending' || delivery.status === 'claimed';
        const canRetry = delivery.status === 'failed' || delivery.status === 'cancelled';
        return (
          <span
            key={delivery.deliveryId}
            data-testid={`delivery-${delivery.deliveryId}`}
            data-status={delivery.status}
            className={cn(
              'inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5',
              STATUS_CLASS[delivery.status],
            )}
            title={stale ? '处理中超过 2 分钟未更新' : undefined}
          >
            <span className="max-w-24 truncate">{name}</span>
            <span>{` · ${STATUS_LABEL[delivery.status]}`}</span>
            {stale ? <span className="font-medium">· 处理中未更新</span> : null}
            {actions !== undefined && canCancel ? (
              <button
                type="button"
                disabled={actions.busy}
                onClick={() => {
                  actions.onCancel(delivery.deliveryId);
                }}
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-black/10 disabled:opacity-50 dark:hover:bg-white/10"
                aria-label={`取消给 ${name} 的派发`}
                title="取消这次派发"
              >
                <X className="size-2.5" aria-hidden="true" />
                取消
              </button>
            ) : null}
            {actions !== undefined && canRetry ? (
              <button
                type="button"
                disabled={actions.busy}
                onClick={() => {
                  actions.onRetry(delivery.deliveryId, delivery.attempt);
                }}
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-black/10 disabled:opacity-50 dark:hover:bg-white/10"
                aria-label={`重试给 ${name} 的派发`}
                title="重新派发"
              >
                <RotateCcw className="size-2.5" aria-hidden="true" />
                重试
              </button>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}
