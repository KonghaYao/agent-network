import { Pin, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { RoomPin } from '../api/types';

interface PinnedBarProps {
  readonly pins: readonly RoomPin[];
  readonly canPin: boolean;
  readonly busy: boolean;
  readonly onOpen: () => void;
  readonly onJump: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
}

function pinPreview(pin: RoomPin): string {
  if (pin.message.tombstone) return '消息已撤回';
  const body = pin.message.body.replace(/\s+/g, ' ').trim();
  if (body.length > 0) return body.length > 80 ? `${body.slice(0, 80)}…` : body;
  if (pin.message.attachments.length > 0) {
    return `[附件] ${pin.message.attachments[0]?.name ?? ''}`;
  }
  return '（空消息）';
}

/** Compact pinned-message bar above the timeline. */
export function PinnedBar({ pins, canPin, busy, onOpen, onJump, onUnpin }: PinnedBarProps) {
  const first = pins[0];
  if (first === undefined) return null;

  return (
    <div
      className="flex h-9 shrink-0 items-center gap-2 border-b bg-background/90 px-3 text-[11px]"
      data-testid="pinned-bar"
    >
      <Pin className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        onClick={() => {
          onJump(first.messageId);
        }}
        aria-label={`跳转到 ${first.message.senderDisplayName} 的置顶消息`}
        data-testid="pinned-preview"
      >
        <span className="shrink-0 font-medium text-muted-foreground">
          {first.message.senderDisplayName}
        </span>
        <span className="truncate">{pinPreview(first)}</span>
      </button>
      {pins.length > 1 ? (
        <span className="shrink-0 text-[10px] text-muted-foreground">{pins.length} 条</span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 shrink-0 px-1.5 text-[10px]"
        onClick={onOpen}
        data-testid="pinned-open"
      >
        查看全部
      </Button>
      {canPin ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-6 shrink-0"
          onClick={() => {
            onUnpin(first.messageId);
          }}
          disabled={busy}
          aria-label="取消置顶第一条消息"
          data-testid="pinned-unpin"
        >
          <X className="size-3" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
