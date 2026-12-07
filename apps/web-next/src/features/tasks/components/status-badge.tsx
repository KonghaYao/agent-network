import { Badge } from '@/components/ui/badge';
import type { TaskStatus } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import { TASK_STATUS_META } from '@/features/tasks/lib/task-rules';

interface StatusBadgeProps {
  readonly status: TaskStatus;
  readonly hint?: boolean;
  readonly className?: string;
}

export function StatusBadge({ status, hint = false, className }: StatusBadgeProps) {
  const meta = TASK_STATUS_META[status];
  return (
    <Badge variant="muted" className={cn('gap-1 font-normal', className)}>
      <span className={cn('size-1.5 rounded-full', meta.dot)} aria-hidden="true" />
      {meta.label}
      {hint ? <span className="text-muted-foreground/80">· {meta.hint}</span> : null}
    </Badge>
  );
}
