import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/features/tasks/components/status-badge';
import type { TaskDraft } from '@/features/tasks/lib/task-draft';
import {
  allowedTargetStatuses,
  TASK_STATUS_META,
  unfinishedTodoCount,
  unmetDependencyCount,
} from '@/features/tasks/lib/task-rules';
import type { ProjectMemberView, TaskDetailView } from '@/lib/api/types';

interface TaskFormProps {
  readonly task: TaskDetailView;
  readonly draft: TaskDraft;
  readonly members: readonly ProjectMemberView[];
  readonly canWrite: boolean;
  readonly memberDataReady: boolean;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onChange: (draft: TaskDraft) => void;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
}

export function TaskForm({
  task,
  draft,
  members,
  canWrite,
  memberDataReady,
  dirty,
  saving,
  error,
  onChange,
  onSave,
  onDiscard,
}: TaskFormProps) {
  const statuses = [task.status, ...allowedTargetStatuses(task.status)];
  const openTodos = unfinishedTodoCount(task);
  const openDependencies = unmetDependencyCount(task);
  const disabled = !canWrite || saving;

  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs" aria-labelledby="task-form-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="task-form-title" className="text-sm font-semibold">
          任务信息
        </h2>
        {dirty ? (
          <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
            未保存的更改
          </span>
        ) : (
          <span className="text-[10px] text-muted-foreground">revision {task.revision}</span>
        )}
      </div>

      <div className="mt-3 flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="task-title">标题</Label>
          <Input
            id="task-title"
            value={draft.title}
            disabled={disabled}
            maxLength={200}
            onChange={(event) => onChange({ ...draft, title: event.target.value })}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="task-description">描述</Label>
          <Textarea
            id="task-description"
            value={draft.description}
            disabled={disabled}
            rows={4}
            maxLength={20_000}
            placeholder="背景、验收标准或约束"
            onChange={(event) => onChange({ ...draft, description: event.target.value })}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="task-status">状态</Label>
            <Select
              id="task-status"
              value={draft.status}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...draft, status: event.target.value as TaskDraft['status'] })
              }
            >
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {TASK_STATUS_META[status].label} · {TASK_STATUS_META[status].hint}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="task-assignee">负责人</Label>
            <Select
              id="task-assignee"
              value={draft.assigneeUserId}
              disabled={disabled || !memberDataReady}
              onChange={(event) => onChange({ ...draft, assigneeUserId: event.target.value })}
            >
              <option value="">未指派</option>
              {members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.displayName}
                  {member.kind === 'agent' ? '（Agent）' : ''}
                </option>
              ))}
            </Select>
            {memberDataReady ? null : (
              <p className="text-[10px] text-muted-foreground">成员列表未加载，暂时不能改派。</p>
            )}
          </div>
        </div>

        {draft.status === 'blocked' ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="task-blocked-reason">
              受阻原因与下一步 <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="task-blocked-reason"
              value={draft.blockedReason}
              disabled={disabled}
              rows={2}
              maxLength={2_000}
              placeholder="说明阻塞点、需要谁处理、下一步是什么"
              onChange={(event) => onChange({ ...draft, blockedReason: event.target.value })}
            />
          </div>
        ) : task.blockedReason !== null ? (
          <p className="text-[11px] text-muted-foreground">上次受阻原因：{task.blockedReason}</p>
        ) : null}

        {draft.status === 'closed' ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="task-closed-reason">
              关闭原因 <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="task-closed-reason"
              value={draft.closedReason}
              disabled={disabled}
              rows={2}
              maxLength={2_000}
              placeholder="说明为什么关闭这条任务"
              onChange={(event) => onChange({ ...draft, closedReason: event.target.value })}
            />
          </div>
        ) : task.closedReason !== null ? (
          <p className="text-[11px] text-muted-foreground">上次关闭原因：{task.closedReason}</p>
        ) : null}

        {draft.status === 'done' && (openTodos > 0 || openDependencies > 0) ? (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
            {openTodos > 0 ? `还有 ${String(openTodos)} 个未完成 Todo。` : ''}
            {openDependencies > 0 ? `还有 ${String(openDependencies)} 个未完成依赖。` : ''}
            完成前必须先处理它们，否则服务端会拒绝保存。
          </div>
        ) : null}

        {canWrite ? null : (
          <p className="rounded-md border border-dashed bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground">
            {task.projectRole === 'viewer'
              ? '项目只读成员只能查看任务。'
              : '只有任务创建者、负责人或项目管理员可以编辑。'}
          </p>
        )}

        {error === null ? null : (
          <p
            className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <Button type="button" size="sm" onClick={onSave} disabled={disabled || !dirty}>
            {saving ? '正在保存…' : '保存修改'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onDiscard}
            disabled={disabled || !dirty}
          >
            放弃修改
          </Button>
          <span className="ml-auto inline-flex items-center gap-1.5 text-[10px] text-muted-foreground">
            当前状态 <StatusBadge status={task.status} />
          </span>
        </div>
      </div>
    </section>
  );
}
