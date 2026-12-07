import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ReplyTarget } from '../../lib/composer-draft';

interface ReplyBarProps {
  readonly replyTo: ReplyTarget;
  readonly onCancel: () => void;
}

const REPLY_PREVIEW_MAX = 100;

function preview(body: string): string {
  const oneLine = body.replace(/\s+/g, ' ').trim();
  if (oneLine.length === 0) return '（空消息）';
  return oneLine.length > REPLY_PREVIEW_MAX ? `${oneLine.slice(0, REPLY_PREVIEW_MAX)}…` : oneLine;
}

export function ReplyBar({ replyTo, onCancel }: ReplyBarProps) {
  return (
    <div
      className="flex items-center gap-2 border-b px-3 py-1.5 text-[11px]"
      data-testid="reply-bar"
    >
      <div className="min-w-0 flex-1 border-l-2 border-primary/50 pl-2">
        <p className="truncate font-medium text-foreground">回复 {replyTo.senderDisplayName}</p>
        <p className="truncate text-muted-foreground">{preview(replyTo.body)}</p>
      </div>
      <Button type="button" variant="ghost" size="icon-sm" onClick={onCancel} aria-label="取消回复">
        <X />
      </Button>
    </div>
  );
}
