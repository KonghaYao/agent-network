import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Link2, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { StatusBadge } from '@/features/tasks/components/status-badge';
import { addDependency, removeDependency } from '@/features/tasks/api';
import { invalidateTaskSurfaces } from '@/features/tasks/lib/invalidation';
import { describeDependencyError, shortTaskId } from '@/features/tasks/lib/task-rules';
import type { TaskDetailView, TaskView } from '@/lib/api/types';

interface DependencyListProps {
  readonly task: TaskDetailView;
  readonly candidates: readonly TaskView[];
  readonly canWrite: boolean;
}

export function DependencyList({ task, candidates, canWrite }: DependencyListProps) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const existing = new Set(task.dependsOn.map((dependency) => dependency.dependsOnTaskId));
  const options = candidates
    .filter((candidate) => candidate.id !== task.id && !existing.has(candidate.id))
    .sort((left, right) => left.title.localeCompare(right.title, 'zh-CN'));

  const invalidate = async () => {
    await invalidateTaskSurfaces(queryClient, task.projectId);
  };

  const addMutation = useMutation({
    mutationFn: (dependsOnTaskId: string) => addDependency(task.id, dependsOnTaskId),
    onSuccess: async () => {
      setSelected('');
      toast.success('依赖已添加');
      await invalidate();
    },
    onError: (error) => {
      toast.error(describeDependencyError(error));
    },
  });

  const removeMutation = useMutation({
    mutationFn: (dependsOnTaskId: string) => removeDependency(task.id, dependsOnTaskId),
    onSuccess: async () => {
      setConfirmRemove(null);
      toast.success('依赖已移除');
      await invalidate();
    },
    onError: (error) => {
      toast.error(describeDependencyError(error));
    },
  });

  const unmet = task.dependsOn.filter((dependency) => dependency.dependsOnStatus !== 'done');

  return (
    <section
      className="rounded-xl border bg-card p-4 shadow-xs"
      aria-labelledby="dependencies-title"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="dependencies-title" className="flex items-center gap-1.5 text-sm font-semibold">
          <Link2 className="size-3.5" aria-hidden="true" />
          依赖
        </h2>
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {task.dependsOn.length}
        </span>
        {unmet.length > 0 ? (
          <span className="ml-auto rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
            {unmet.length} 个依赖未完成，不能完成任务
          </span>
        ) : null}
      </div>

      {task.dependsOn.length === 0 ? (
        <p className="mt-3 text-[11px] text-muted-foreground">
          还没有依赖。依赖任务完成前，本任务不能标记为完成。
        </p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y">
          {task.dependsOn.map((dependency) => (
            <li key={dependency.dependsOnTaskId} className="flex items-center gap-2 py-2">
              <Link
                to={`/tasks/${encodeURIComponent(dependency.dependsOnTaskId)}`}
                className="min-w-0 flex-1 truncate text-[13px] hover:underline"
              >
                {dependency.dependsOnTitle}
              </Link>
              <StatusBadge status={dependency.dependsOnStatus} />
              <span className="hidden font-mono text-[10px] text-muted-foreground sm:inline">
                {shortTaskId(dependency.dependsOnTaskId)}
              </span>
              {canWrite ? (
                confirmRemove === dependency.dependsOnTaskId ? (
                  <span className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="destructive"
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      disabled={removeMutation.isPending}
                      onClick={() => removeMutation.mutate(dependency.dependsOnTaskId)}
                    >
                      确认
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      onClick={() => setConfirmRemove(null)}
                    >
                      取消
                    </Button>
                  </span>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                    aria-label={`移除依赖：${dependency.dependsOnTitle}`}
                    onClick={() => setConfirmRemove(dependency.dependsOnTaskId)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canWrite ? (
        <div className="mt-3 flex flex-col gap-2 border-t pt-3 sm:flex-row">
          <Select
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
            aria-label="添加依赖任务"
            className="h-8 text-xs"
            disabled={options.length === 0 || addMutation.isPending}
          >
            <option value="">{options.length === 0 ? '没有可选任务' : '选择同项目任务'}</option>
            {options.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.title}（{shortTaskId(candidate.id)}）
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            className="h-8 shrink-0"
            disabled={selected === '' || addMutation.isPending}
            onClick={() => addMutation.mutate(selected)}
          >
            {addMutation.isPending ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Plus aria-hidden="true" />
            )}
            添加依赖
          </Button>
        </div>
      ) : (
        <p className="mt-3 border-t pt-3 text-[11px] text-muted-foreground">
          只有任务创建者、负责人或项目管理员可以调整依赖。
        </p>
      )}
    </section>
  );
}
