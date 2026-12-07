import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/features/tasks/components/status-badge';
import type { TaskDetailView } from '@/lib/api/types';

interface TaskConflictPanelProps {
  readonly latest: TaskDetailView;
  readonly onAdopt: () => void;
  readonly onRetry: () => void;
}

export function TaskConflictPanel({ latest, onAdopt, onRetry }: TaskConflictPanelProps) {
  return (
    <section
      className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4"
      role="alert"
      aria-labelledby="task-conflict-title"
    >
      <h2
        id="task-conflict-title"
        className="flex items-center gap-1.5 text-sm font-semibold text-amber-800 dark:text-amber-300"
      >
        <AlertTriangle className="size-4" aria-hidden="true" />
        revision 冲突
      </h2>
      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
        其他人刚刚修改过这条任务。你的输入仍在表单里；下面是服务器最新值。
      </p>

      <dl className="mt-3 grid gap-2 rounded-lg border bg-background/70 p-3 text-[11px] sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">最新标题</dt>
          <dd className="mt-0.5 font-medium">{latest.title}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">最新状态</dt>
          <dd className="mt-0.5">
            <StatusBadge status={latest.status} />
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">最新负责人</dt>
          <dd className="mt-0.5">{latest.assigneeDisplayName ?? '未指派'}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">revision</dt>
          <dd className="mt-0.5 font-mono">{latest.revision}</dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" onClick={onAdopt}>
          采用最新值
        </Button>
        <Button size="sm" variant="outline" onClick={onRetry}>
          基于最新 revision 重试
        </Button>
      </div>
    </section>
  );
}
