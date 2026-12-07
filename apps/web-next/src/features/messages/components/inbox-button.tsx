import { Inbox } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';
import { useInboxPendingCount } from '../hooks/use-inbox';

interface InboxButtonProps {
  readonly onClick: () => void;
  readonly className?: string;
}

/** Header/page entry point; the badge follows the server's pending_count. */
export function InboxButton({ onClick, className }: InboxButtonProps) {
  const pending = useInboxPendingCount();
  const count = pending.data ?? 0;
  const label = count > 0 ? `收件箱（${String(count)} 条待处理）` : '收件箱';

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={cn('relative shrink-0', className)}
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid="open-inbox"
    >
      <Inbox />
      {count > 0 ? (
        <span
          className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-destructive px-1 text-[9px] leading-4 font-semibold text-white"
          aria-hidden="true"
        >
          {count > 99 ? '99+' : String(count)}
        </span>
      ) : null}
    </Button>
  );
}
