import { Pin, PinOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { RoomPin } from '../api/types';
import { formatAbsoluteTime } from '@/lib/utils/format';

interface PinnedDialogProps {
  readonly open: boolean;
  readonly pins: readonly RoomPin[];
  readonly canPin: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onJump: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
}

function previewBody(pin: RoomPin): string {
  if (pin.message.tombstone) return '消息已撤回';
  const body = pin.message.body.replace(/\s+/g, ' ').trim();
  if (body.length === 0 && pin.message.attachments.length > 0) {
    return `[附件] ${pin.message.attachments[0]?.name ?? ''}`;
  }
  return body.length > 240 ? `${body.slice(0, 240)}…` : body || '（空消息）';
}

export function PinnedDialog({
  open,
  pins,
  canPin,
  busy,
  onClose,
  onJump,
  onUnpin,
}: PinnedDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] max-w-xl overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pin className="size-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            置顶消息
          </DialogTitle>
          <DialogDescription>
            群聊中仅群主可以置顶，每群最多 3 条；私聊不支持置顶。点击消息可跳转到原位置。
          </DialogDescription>
        </DialogHeader>

        {pins.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">当前没有置顶消息。</p>
        ) : (
          <ul className="min-h-0 divide-y overflow-y-auto rounded-lg border">
            {pins.map((pin) => (
              <li
                key={pin.messageId}
                className="flex items-start gap-2 p-2.5"
                data-testid={`pinned-row-${pin.messageId}`}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => {
                    onJump(pin.messageId);
                  }}
                  data-testid={`pinned-jump-${pin.messageId}`}
                >
                  <p className="flex items-center gap-1.5 text-[11px]">
                    <span className="font-medium">{pin.message.senderDisplayName}</span>
                    <span className="text-muted-foreground">
                      {formatAbsoluteTime(pin.message.createdAt)}
                    </span>
                  </p>
                  <p className="mt-0.5 line-clamp-3 text-xs leading-relaxed break-words">
                    {previewBody(pin)}
                  </p>
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    由 {pin.pinnedByDisplayName} 置顶于 {formatAbsoluteTime(pin.createdAt)}
                  </p>
                </button>
                {canPin ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 shrink-0 gap-1 px-1.5 text-[10px]"
                    disabled={busy}
                    onClick={() => {
                      onUnpin(pin.messageId);
                    }}
                    data-testid={`pinned-unpin-${pin.messageId}`}
                  >
                    <PinOff className="size-3" aria-hidden="true" />
                    取消
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
