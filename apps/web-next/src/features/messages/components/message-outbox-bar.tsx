import { AlertTriangle, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { OutboxEntry } from '../lib/message-outbox';

interface MessageOutboxBarProps {
  readonly entries: readonly OutboxEntry[];
  readonly sending: boolean;
  readonly onRetry: (clientMessageId: string) => Promise<void>;
  readonly onDismiss: (clientMessageId: string) => void;
}

const VISIBLE_LIMIT = 3;

function preview(entry: OutboxEntry): string {
  const body = entry.body.trim();
  if (body.length === 0 && entry.attachments.length > 0) {
    return `附件消息（${String(entry.attachments.length)} 个）`;
  }
  return body.length > 80 ? `${body.slice(0, 80)}…` : body;
}

/**
 * Durable failed/uncertain sends restored from localStorage. The composer
 * draft is intentionally not required: after a reload this bar owns retry for
 * the exact same clientMessageId.
 */
export function MessageOutboxBar({ entries, sending, onRetry, onDismiss }: MessageOutboxBarProps) {
  if (entries.length === 0) return null;
  return (
    <div
      className="shrink-0 border-t border-amber-300/50 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200"
      role="status"
      data-testid="message-outbox-bar"
    >
      {entries.slice(0, VISIBLE_LIMIT).map((entry) => (
        <div
          key={entry.id}
          className="flex items-center gap-2 py-0.5"
          data-outbox-id={entry.id}
          data-outbox-state={entry.state}
        >
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate" title={entry.body}>
            {preview(entry)}
            <span className="ml-1 opacity-80">
              · {entry.state === 'pending' ? '正在核对发送状态' : (entry.error ?? '发送失败')}
            </span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-[11px]"
            disabled={sending}
            onClick={() => {
              void onRetry(entry.id);
            }}
            aria-label={`重试发送 ${preview(entry)}`}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            重试
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-6 shrink-0"
            disabled={sending}
            onClick={() => {
              onDismiss(entry.id);
            }}
            aria-label={`丢弃发送 ${preview(entry)}`}
          >
            <X className="size-3" aria-hidden="true" />
          </Button>
        </div>
      ))}
      {entries.length > VISIBLE_LIMIT ? (
        <p className="pt-0.5 opacity-80">另有 {entries.length - VISIBLE_LIMIT} 条发送未完成</p>
      ) : null}
    </div>
  );
}
