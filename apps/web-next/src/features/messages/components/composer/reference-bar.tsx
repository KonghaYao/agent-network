import { ClipboardList, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TASK_STATUS_META } from '@/features/tasks/lib/task-rules';
import { referenceLabel, type AppliedTaskReference } from '../../lib/task-reference';

export function ReferenceBar({
  reference,
  onCancel,
}: {
  readonly reference: AppliedTaskReference;
  readonly onCancel: () => void;
}) {
  const { task, assigneeMissing } = reference;
  return (
    <div
      className="flex min-w-0 items-center gap-2 overflow-hidden border-b px-3 py-1.5 text-[11px]"
      data-testid="reference-bar"
    >
      <ClipboardList className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{referenceLabel(task.title)}</p>
        <p className="truncate text-muted-foreground">
          {TASK_STATUS_META[task.status].label} · 负责人：
          {referenceLabel(task.assigneeDisplayName ?? '未指派')}
        </p>
        {assigneeMissing ? (
          <p className="break-words text-muted-foreground">负责人不在本会话，未 @</p>
        ) : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        onClick={onCancel}
        aria-label="取消任务引用"
      >
        <X />
      </Button>
    </div>
  );
}
