import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarClock,
  Copy,
  EyeOff,
  FolderKanban,
  LoaderCircle,
  RefreshCw,
  UserRound,
} from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { meQueryOptions } from '@/features/auth/api';
import { projectDetailQueryOptions } from '@/features/projects/api';
import { DependencyList } from '@/features/tasks/components/dependency-list';
import { StatusBadge } from '@/features/tasks/components/status-badge';
import { StatusReasonDialog } from '@/features/tasks/components/status-reason-dialog';
import { TaskActivity } from '@/features/tasks/components/task-activity';
import { TaskConflictPanel } from '@/features/tasks/components/task-conflict-panel';
import { TaskForm } from '@/features/tasks/components/task-form';
import { TaskReceipt } from '@/features/tasks/components/task-receipt';
import { TodoList } from '@/features/tasks/components/todo-list';
import { hideTask, taskDetailQueryOptions, unhideTask, updateTask } from '@/features/tasks/api';
import { projectTasksQueryOptions } from '@/features/tasks/api';
import { invalidateTaskLists, invalidateTaskSurfaces } from '@/features/tasks/lib/invalidation';
import {
  taskDraftEquals,
  taskDraftFrom,
  validateTaskDraft,
  type TaskDraft,
} from '@/features/tasks/lib/task-draft';
import {
  allowedTargetStatuses,
  assignmentChanged,
  canWriteTask,
  describeTaskError,
  isTerminalStatus,
  shortTaskId,
  unfinishedTodoCount,
  unmetDependencyCount,
} from '@/features/tasks/lib/task-rules';
import type { ProjectMemberView, TaskDetailView, TaskStatus } from '@/lib/api/types';
import { ApiError } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/utils/format';

export function TaskDetailPage() {
  const { taskId } = useParams<{ taskId: string }>();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const taskQuery = useQuery({
    ...taskDetailQueryOptions(taskId ?? ''),
    enabled: taskId !== undefined,
  });
  const task = taskQuery.data;
  const project = useQuery({
    ...projectDetailQueryOptions(task?.projectId ?? ''),
    enabled: task !== undefined,
  });
  const projectTasks = useQuery({
    ...projectTasksQueryOptions(task?.projectId ?? ''),
    enabled: task !== undefined && task.projectId.length > 0,
  });
  const [edit, setEdit] = useState<{ readonly draft: TaskDraft; readonly base: TaskDraft } | null>(
    null,
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<TaskDetailView | null>(null);
  const [closeOpen, setCloseOpen] = useState(false);

  const serverDraft = task === undefined ? null : taskDraftFrom(task);
  const editDirty = edit !== null && !taskDraftEquals(edit.draft, edit.base);
  const draft = editDirty ? edit.draft : serverDraft;
  const base = editDirty ? edit.base : serverDraft;
  const dirty = editDirty;

  const currentUserId = me.data?.user.id ?? '';
  const scopes = me.data?.scopes ?? [];
  const canWrite =
    task !== undefined && me.data !== undefined ? canWriteTask(task, currentUserId, scopes) : false;
  const canHide = scopes.includes('task:write');
  const members: readonly ProjectMemberView[] = project.data?.members ?? [];
  const memberNames = new Map(members.map((member) => [member.userId, member.displayName]));

  const changeDraft = (next: TaskDraft) => {
    setEdit({ draft: next, base: base ?? next });
  };

  const updateMutation = useMutation({
    mutationFn: (input: Parameters<typeof updateTask>[1]) => updateTask(taskId ?? '', input),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.tasks.detail(updated.id), updated);
      setEdit(null);
      setConflict(null);
      setFormError(null);
      setNotice('已保存任务的最新更改。');
      setCloseOpen(false);
      toast.success('任务已保存');
      await invalidateTaskSurfaces(queryClient, updated.projectId);
    },
    onError: async (error) => {
      if (error instanceof ApiError && error.code === 'STALE_REVISION') {
        const refreshed = await taskQuery.refetch();
        if (refreshed.data !== undefined) {
          setConflict(refreshed.data);
          setFormError('其他人刚刚修改过这条任务，请采用最新值或基于最新值重试。');
        } else {
          setFormError('revision 冲突，但最新值加载失败，请稍后重试。');
        }
        return;
      }
      const message = describeTaskError(error, '保存任务失败，请重试。');
      setFormError(message);
      toast.error(message);
    },
  });

  const hideMutation = useMutation({
    mutationFn: (hidden: boolean) => (hidden ? hideTask(taskId ?? '') : unhideTask(taskId ?? '')),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.tasks.detail(updated.id), updated);
      setNotice(
        updated.personalHidden
          ? '已仅对你隐藏：Board 与我的任务不再显示这条任务；其他成员与 Activity 不受影响。'
          : '已取消隐藏，这条任务重新出现在你的 Board 与我的任务中。',
      );
      toast.success(updated.personalHidden ? '已仅对自己隐藏' : '已取消隐藏');
      await invalidateTaskLists(queryClient);
    },
    onError: (error) => {
      toast.error(describeTaskError(error, '更新隐藏状态失败。'));
    },
  });

  const buildPayload = (values: TaskDraft, latest: TaskDetailView) => {
    const assigneeUserId = values.assigneeUserId === '' ? null : values.assigneeUserId;
    return {
      revision: latest.revision,
      title: values.title.trim(),
      description: values.description.trim().length === 0 ? null : values.description,
      status: values.status,
      assigneeUserId,
      blockedReason: values.status === 'blocked' ? values.blockedReason.trim() : null,
      closedReason: values.status === 'closed' ? values.closedReason.trim() : null,
      ...(assignmentChanged(latest, assigneeUserId)
        ? { expectedAssignmentRevision: latest.assignmentRevision }
        : {}),
    };
  };

  const submitDraft = (
    values: TaskDraft,
    latest: TaskDetailView,
    callbacks?: {
      readonly onSuccess?: () => void;
      readonly onError?: (error: unknown) => void;
    },
  ) => {
    const validation = validateTaskDraft(values);
    if (validation !== null) {
      setFormError(validation);
      return;
    }
    if (values.status === 'done') {
      const openTodos = unfinishedTodoCount(latest);
      const openDependencies = unmetDependencyCount(latest);
      if (openTodos > 0 || openDependencies > 0) {
        setFormError(
          `完成任务前必须处理：${openTodos > 0 ? `${String(openTodos)} 个未完成 Todo` : ''}${
            openTodos > 0 && openDependencies > 0 ? '、' : ''
          }${openDependencies > 0 ? `${String(openDependencies)} 个未完成依赖` : ''}。`,
        );
        return;
      }
    }
    setFormError(null);
    setNotice(null);
    updateMutation.mutate(buildPayload(values, latest), {
      onSuccess: callbacks?.onSuccess,
      onError: callbacks?.onError,
    });
  };

  const saveCurrent = () => {
    if (task === undefined || draft === null) return;
    submitDraft(draft, task);
  };

  const quickStatus = (status: TaskStatus) => {
    if (task === undefined || draft === null) return;
    if (dirty) {
      toast.error('请先保存或放弃表单修改，再执行快捷操作。');
      return;
    }
    if (status === 'done') {
      const openTodos = unfinishedTodoCount(task);
      const openDependencies = unmetDependencyCount(task);
      if (openTodos > 0 || openDependencies > 0) {
        const message = `完成任务前必须处理：${
          openTodos > 0 ? `${String(openTodos)} 个未完成 Todo` : ''
        }${openTodos > 0 && openDependencies > 0 ? '、' : ''}${
          openDependencies > 0 ? `${String(openDependencies)} 个未完成依赖` : ''
        }。`;
        setFormError(message);
        toast.error(message);
        return;
      }
    }
    submitDraft({ ...draft, status }, task);
  };

  const adoptLatest = () => {
    if (conflict === null) return;
    setEdit(null);
    setConflict(null);
    setFormError(null);
    setNotice('已采用服务器最新值。');
  };

  const retryOnLatest = () => {
    if (conflict === null || draft === null) return;
    submitDraft(draft, conflict);
  };

  const copyTaskId = async () => {
    if (task === undefined) return;
    try {
      await navigator.clipboard.writeText(task.id);
      toast.success('任务 ID 已复制');
    } catch {
      toast.error('复制失败，请手动选择任务 ID。');
    }
  };

  if (taskId === undefined) {
    return <TaskErrorCard title="任务不存在或你无权访问" />;
  }

  if (taskQuery.isPending) {
    return <TaskDetailSkeleton />;
  }

  if (taskQuery.isError) {
    if (taskQuery.error instanceof ApiError && taskQuery.error.status === 404) {
      return (
        <TaskErrorCard
          title="任务不存在或你无权访问"
          description="任务可能已删除，或你已不再是所属项目的成员。深链接不会授予访问权。"
        />
      );
    }
    return (
      <TaskErrorCard
        title="任务加载失败"
        description={taskQuery.error.message}
        onRetry={() => void taskQuery.refetch()}
      />
    );
  }

  if (task === undefined || draft === null) {
    return <TaskErrorCard title="任务不存在或你无权访问" />;
  }

  const canComplete = allowedTargetStatuses(task.status).includes('done');
  const canReopen = isTerminalStatus(task.status);

  return (
    <div className="mx-auto w-full max-w-[1280px] px-4 py-5 sm:px-6">
      <nav className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <Link to="/tasks" className="inline-flex items-center gap-1 hover:text-foreground">
          <ArrowLeft className="size-3" aria-hidden="true" />
          我的任务
        </Link>
        <span aria-hidden="true">/</span>
        <Link
          to={`/projects/${encodeURIComponent(task.projectId)}/board`}
          className="inline-flex items-center gap-1 hover:text-foreground"
        >
          <FolderKanban className="size-3" aria-hidden="true" />
          {task.projectName ?? '项目 Board'}
        </Link>
        <span aria-hidden="true">/</span>
        <span className="font-mono">{shortTaskId(task.id)}</span>
      </nav>

      <header className="mt-3 flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{task.title}</h1>
            <StatusBadge status={task.status} hint />
            {task.personalHidden ? (
              <Badge variant="outline" className="font-normal">
                <EyeOff className="size-3" aria-hidden="true" />
                仅自己隐藏
              </Badge>
            ) : null}
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>revision {task.revision}</span>
            <span aria-hidden="true">·</span>
            <span title={formatAbsoluteTime(task.updatedAt)}>
              更新于 {formatRelativeTime(task.updatedAt)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{task.assigneeDisplayName ?? '未指派'}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canWrite && canComplete ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => quickStatus('done')}
              disabled={updateMutation.isPending}
              title={dirty ? '请先保存或放弃表单修改' : undefined}
            >
              完成任务
            </Button>
          ) : null}
          {canWrite && !isTerminalStatus(task.status) ? (
            <Button size="sm" variant="outline" onClick={() => setCloseOpen(true)}>
              关闭任务
            </Button>
          ) : null}
          {canWrite && canReopen ? (
            <Button size="sm" variant="outline" onClick={() => quickStatus('pending')}>
              重开为待处理
            </Button>
          ) : null}
          {canHide ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => hideMutation.mutate(!task.personalHidden)}
              disabled={hideMutation.isPending}
            >
              <EyeOff aria-hidden="true" />
              {task.personalHidden ? '取消隐藏' : '仅自己隐藏'}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void taskQuery.refetch()}
            disabled={taskQuery.isFetching}
            aria-label="刷新任务"
          >
            {taskQuery.isFetching ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>

      {task.personalHidden ? (
        <p className="mt-3 rounded-lg border border-dashed bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground">
          这条任务仅对你隐藏。其他成员的 Board、My Tasks、Activity
          与回执不受影响；共享任务本身没有被修改。
        </p>
      ) : null}

      {notice === null ? null : (
        <p className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300">
          {notice}
        </p>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          {conflict === null ? null : (
            <TaskConflictPanel latest={conflict} onAdopt={adoptLatest} onRetry={retryOnLatest} />
          )}

          <TaskForm
            task={task}
            draft={draft}
            members={members}
            canWrite={canWrite}
            memberDataReady={!project.isPending && !project.isError}
            dirty={dirty}
            saving={updateMutation.isPending}
            error={formError}
            onChange={changeDraft}
            onSave={saveCurrent}
            onDiscard={() => {
              setEdit(null);
              setFormError(null);
              setNotice(null);
            }}
          />

          <TodoList task={task} members={members} currentUserId={currentUserId} scopes={scopes} />

          <DependencyList task={task} candidates={projectTasks.data ?? []} canWrite={canWrite} />
        </div>

        <aside className="flex min-w-0 flex-col gap-4">
          <MetadataCard task={task} memberNames={memberNames} onCopy={copyTaskId} />

          <TaskReceipt task={task} currentUserId={currentUserId} scopes={scopes} />

          <TaskActivity projectId={task.projectId} taskId={task.id} memberNames={memberNames} />
        </aside>
      </div>

      <StatusReasonDialog
        key={closeOpen ? 'close-open' : 'close-idle'}
        open={closeOpen}
        title="关闭任务"
        description="关闭任务会结束当前的派发回执；请说明原因。"
        label="关闭原因"
        placeholder="说明为什么关闭这条任务"
        confirmLabel="关闭任务"
        busy={updateMutation.isPending}
        onOpenChange={(open) => {
          if (!updateMutation.isPending) setCloseOpen(open);
        }}
        onConfirm={(reason) => {
          if (task === undefined || draft === null) return;
          submitDraft({ ...draft, status: 'closed', closedReason: reason }, task, {
            onSuccess: () => setCloseOpen(false),
          });
        }}
      />
    </div>
  );
}

function MetadataCard({
  task,
  memberNames,
  onCopy,
}: {
  readonly task: TaskDetailView;
  readonly memberNames: ReadonlyMap<string, string>;
  readonly onCopy: () => void;
}) {
  const source =
    task.sourceHidden || task.sourceRoomId === null || task.sourceRoomTitle === null ? null : (
      <Link to={`/messages/${encodeURIComponent(task.sourceRoomId)}`} className="hover:underline">
        {task.sourceRoomTitle}
      </Link>
    );

  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs" aria-labelledby="task-meta-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="task-meta-title" className="text-sm font-semibold">
          任务信息
        </h2>
        <Button variant="ghost" size="sm" className="h-7 px-2 text-[10px]" onClick={onCopy}>
          <Copy aria-hidden="true" />
          复制 ID
        </Button>
      </div>

      <dl className="mt-3 flex flex-col gap-2 text-[11px]">
        <MetaRow label="任务 ID">
          <code className="text-[10px] break-all">{task.id}</code>
        </MetaRow>
        <MetaRow label="项目">
          <Link
            to={`/projects/${encodeURIComponent(task.projectId)}/board`}
            className="hover:underline"
          >
            {task.projectName ?? task.projectId}
          </Link>
        </MetaRow>
        <MetaRow label="状态">
          <StatusBadge status={task.status} />
        </MetaRow>
        <MetaRow label="负责人">
          <span className="inline-flex items-center gap-1">
            <UserRound className="size-3" aria-hidden="true" />
            {task.assigneeDisplayName ?? '未指派'}
          </span>
        </MetaRow>
        <MetaRow label="创建者">
          {memberNames.get(task.createdBy) ?? shortTaskId(task.createdBy)}
        </MetaRow>
        <MetaRow label="来源会话">
          {task.sourceHidden ? '来源会话不可见' : (source ?? '无')}
        </MetaRow>
        <MetaRow label="指派代数">{task.assignmentRevision}</MetaRow>
        <MetaRow label="创建时间">
          <span title={task.createdAt}>{formatAbsoluteTime(task.createdAt)}</span>
        </MetaRow>
        <MetaRow label="更新时间">
          <span className="inline-flex items-center gap-1" title={task.updatedAt}>
            <CalendarClock className="size-3" aria-hidden="true" />
            {formatAbsoluteTime(task.updatedAt)}
          </span>
        </MetaRow>
        {task.closedAt === null ? null : (
          <MetaRow label="结束时间">{formatAbsoluteTime(task.closedAt)}</MetaRow>
        )}
      </dl>
    </section>
  );
}

function MetaRow({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

function TaskErrorCard({
  title,
  description,
  onRetry,
}: {
  readonly title: string;
  readonly description?: string;
  readonly onRetry?: () => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-10 sm:px-6">
      <Card className="shadow-none">
        <CardHeader>
          <CardTitle className="text-base">{title}</CardTitle>
          <CardDescription>
            {description ?? '任务可能已删除，或你已不再是所属项目的成员。'}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to="/tasks">返回我的任务</Link>
          </Button>
          {onRetry === undefined ? null : (
            <Button variant="outline" size="sm" onClick={onRetry}>
              重试
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function TaskDetailSkeleton() {
  return (
    <div
      className="mx-auto flex w-full max-w-[1280px] flex-col gap-4 px-4 py-5 sm:px-6"
      aria-busy="true"
    >
      <Skeleton className="h-4 w-56" />
      <Skeleton className="h-9 w-2/3" />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex flex-col gap-4">
          <Skeleton className="h-72 rounded-xl" />
          <Skeleton className="h-48 rounded-xl" />
        </div>
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  );
}
