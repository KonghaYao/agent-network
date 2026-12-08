import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, LoaderCircle, RefreshCw, ShieldAlert } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { meQueryOptions } from '@/features/auth/api';
import {
  cancelCoordinatorRun,
  disableCoordinator,
  enableCoordinator,
  retryCoordinatorRun,
  sendCoordinatorMessage,
  setCoordinatorProactive,
  setCoordinatorWatch,
} from '@/features/coordinator/api/coordinator';
import { coordinatorSnapshotQueryOptions } from '@/features/coordinator/api/query-options';
import type {
  CoordinatorRun,
  CoordinatorSnapshot,
  CoordinatorWatch,
  CoordinatorWatchMode,
} from '@/features/coordinator/api/types';
import { CoordinatorBindingCard } from '@/features/coordinator/components/binding-card';
import { CoordinatorChat } from '@/features/coordinator/components/coordinator-chat';
import { CoordinatorProactiveCard } from '@/features/coordinator/components/proactive-card';
import { RunList } from '@/features/coordinator/components/run-list';
import { CoordinatorWatchList } from '@/features/coordinator/components/watch-list';
import { describeCoordinatorError } from '@/features/coordinator/lib/coordinator-errors';
import { canWriteCoordinator, findActiveRun } from '@/features/coordinator/lib/coordinator-rules';
import {
  invalidateCoordinatorBinding,
  invalidateCoordinatorSnapshot,
} from '@/features/coordinator/lib/invalidation';
import { useProjectContext } from '@/features/projects/lib/context';
import { queryKeys } from '@/lib/query/keys';

function snapshotWithRun(
  snapshot: CoordinatorSnapshot,
  run: CoordinatorRun,
  mode: 'prepend' | 'replace',
): CoordinatorSnapshot {
  const without = snapshot.runs.filter((item) => item.id !== run.id);
  return {
    ...snapshot,
    runs:
      mode === 'prepend'
        ? [run, ...without].slice(0, 20)
        : snapshot.runs.map((item) => (item.id === run.id ? run : item)),
  };
}

export function CoordinatorPage() {
  const { detail, projectId } = useProjectContext();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const snapshotQuery = useQuery(coordinatorSnapshotQueryOptions(projectId));
  const [searchParams, setSearchParams] = useSearchParams();
  const [disableOpen, setDisableOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<CoordinatorRun | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [watchPendingRoomId, setWatchPendingRoomId] = useState<string | null>(null);
  const [proactivePending, setProactivePending] = useState(false);

  const snapshot = snapshotQuery.data ?? null;
  const canWrite =
    me.data === undefined ? false : canWriteCoordinator(detail.project.role, me.data.scopes);
  const permissionHint = me.isPending
    ? '正在读取账号权限…'
    : me.isError
      ? '无法读取当前账号权限，Coordinator 操作已禁用。'
      : detail.project.role === 'viewer'
        ? '只读成员不能操作 Coordinator。'
        : me.data !== undefined && !me.data.scopes.includes('network:write')
          ? '当前账号缺少 network:write 权限。'
          : null;
  const interactive = canWrite && snapshot?.binding?.status === 'active';
  const activeRun = snapshot === null ? null : findActiveRun(snapshot.runs);
  const selectedRunId = searchParams.get('run');

  const selectRun = (runId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('run', runId);
    setSearchParams(next, { replace: true });
  };

  const enableMutation = useMutation({
    mutationFn: () => enableCoordinator(projectId),
    onSuccess: async (result) => {
      toast.success(result.replayed ? 'Coordinator 已就绪' : 'Coordinator 已启用');
      await invalidateCoordinatorBinding(queryClient, projectId);
    },
    onError: (error) => {
      toast.error(describeCoordinatorError(error, '启用 Coordinator 失败，请重试。'));
    },
  });

  const disableMutation = useMutation({
    mutationFn: () => disableCoordinator(projectId),
    onSuccess: async () => {
      setDisableOpen(false);
      toast.success('Coordinator 已停用');
      await invalidateCoordinatorBinding(queryClient, projectId);
    },
    onError: (error) => {
      toast.error(describeCoordinatorError(error, '停用 Coordinator 失败，请重试。'));
    },
  });

  const sendMutation = useMutation({
    mutationFn: (input: { readonly body: string; readonly requestKey: string }) =>
      sendCoordinatorMessage(projectId, input),
    onSuccess: (result) => {
      queryClient.setQueryData<CoordinatorSnapshot>(
        queryKeys.coordinator.snapshot(projectId),
        (current) =>
          current === null || current === undefined
            ? current
            : { ...snapshotWithRun(current, result.run, 'prepend'), binding: result.binding },
      );
      selectRun(result.run.id);
      toast.success(result.replayed ? '该请求已提交过，已恢复原运行' : '请求已提交');
      void snapshotQuery.refetch();
    },
    onError: (error) => {
      toast.error(describeCoordinatorError(error, '发送请求失败，请重试。'));
      void snapshotQuery.refetch();
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (input: { readonly run: CoordinatorRun; readonly reason: string }) =>
      cancelCoordinatorRun(projectId, input.run.id, input.reason.trim() || null),
    onSuccess: (run) => {
      setCancelTarget(null);
      setCancelReason('');
      queryClient.setQueryData<CoordinatorSnapshot>(
        queryKeys.coordinator.snapshot(projectId),
        (current) =>
          current === null || current === undefined
            ? current
            : snapshotWithRun(current, run, 'replace'),
      );
      toast.success('已请求取消运行');
      void invalidateCoordinatorSnapshot(queryClient, projectId);
    },
    onError: (error) => {
      toast.error(describeCoordinatorError(error, '取消运行失败，请重试。'));
    },
  });

  const retryMutation = useMutation({
    mutationFn: (run: CoordinatorRun) => retryCoordinatorRun(projectId, run.id),
    onSuccess: (result) => {
      queryClient.setQueryData<CoordinatorSnapshot>(
        queryKeys.coordinator.snapshot(projectId),
        (current) =>
          current === null || current === undefined
            ? current
            : { ...snapshotWithRun(current, result.run, 'prepend'), binding: result.binding },
      );
      selectRun(result.run.id);
      toast.success('已重新提交运行');
      void invalidateCoordinatorSnapshot(queryClient, projectId);
    },
    onError: (error) => {
      toast.error(describeCoordinatorError(error, '重试失败，请重试。'));
    },
  });

  const watchMutation = useMutation({
    mutationFn: (input: {
      readonly roomId: string;
      readonly enabled: boolean;
      readonly mode: CoordinatorWatchMode;
    }) =>
      setCoordinatorWatch(projectId, input.roomId, {
        enabled: input.enabled,
        mode: input.mode,
      }),
    onMutate: (input) => {
      setWatchPendingRoomId(input.roomId);
    },
    onSuccess: (watches: readonly CoordinatorWatch[]) => {
      queryClient.setQueryData<CoordinatorSnapshot>(
        queryKeys.coordinator.snapshot(projectId),
        (current) =>
          current === null || current === undefined ? current : { ...current, watches },
      );
    },
    onError: (error) => {
      toast.error(describeCoordinatorError(error, '更新观察设置失败，请重试。'));
    },
    onSettled: () => {
      setWatchPendingRoomId(null);
    },
  });

  const proactiveMutation = useMutation({
    mutationFn: (enabled: boolean) => setCoordinatorProactive(projectId, enabled),
    onMutate: () => {
      setProactivePending(true);
    },
    onSuccess: (result) => {
      queryClient.setQueryData<CoordinatorSnapshot>(
        queryKeys.coordinator.snapshot(projectId),
        (current) =>
          current === null || current === undefined
            ? current
            : {
                ...current,
                binding: result.binding,
                proactive: result.proactive,
              },
      );
      toast.success(result.proactive.enabled ? '已开启 Board 自动整理' : '已关闭 Board 自动整理');
    },
    onError: (error) => {
      toast.error(describeCoordinatorError(error, '更新自动整理设置失败，请重试。'));
    },
    onSettled: () => {
      setProactivePending(false);
    },
  });

  const busyRunId = cancelMutation.isPending
    ? (cancelMutation.variables?.run.id ?? null)
    : retryMutation.isPending
      ? (retryMutation.variables?.id ?? null)
      : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Bot className="size-4" aria-hidden="true" />
          Coordinator
          <Badge variant="outline" className="font-normal">
            仅 binding 发起人可管理
          </Badge>
        </h2>
        <Button
          variant="outline"
          size="sm"
          disabled={snapshotQuery.isFetching}
          onClick={() => void snapshotQuery.refetch()}
        >
          <RefreshCw
            className={snapshotQuery.isFetching ? 'animate-spin' : undefined}
            aria-hidden="true"
          />
          刷新
        </Button>
      </div>

      {permissionHint === null ? null : (
        <p className="flex items-center gap-1.5 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
          {permissionHint}
        </p>
      )}

      {snapshotQuery.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : null}

      {snapshotQuery.isError ? (
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle>Coordinator 加载失败</CardTitle>
            <CardDescription>
              {describeCoordinatorError(snapshotQuery.error, '请稍后重试。')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" onClick={() => void snapshotQuery.refetch()}>
              重试
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {snapshot === null ? null : (
        <>
          <CoordinatorBindingCard
            binding={snapshot.binding}
            coordinator={snapshot.coordinator}
            canWrite={canWrite}
            permissionHint={permissionHint}
            enablePending={enableMutation.isPending}
            onEnable={() => {
              enableMutation.mutate();
            }}
            onRequestDisable={() => {
              setDisableOpen(true);
            }}
          />

          {interactive ? (
            <div className="grid gap-3 lg:grid-cols-2">
              <CoordinatorChat
                activeRun={activeRun}
                canWrite={canWrite}
                pending={sendMutation.isPending}
                onSend={async (body, requestKey) => {
                  await sendMutation.mutateAsync({ body, requestKey });
                }}
              />
              <CoordinatorWatchList
                rooms={detail.rooms}
                watches={snapshot.watches}
                canWrite={canWrite}
                pendingRoomId={watchPendingRoomId}
                onSetWatch={(roomId, enabled, mode) => {
                  watchMutation.mutate({ roomId, enabled, mode });
                }}
              />
              <CoordinatorProactiveCard
                status={snapshot.proactive}
                canWrite={canWrite}
                pending={proactivePending}
                onSetEnabled={(enabled) => {
                  proactiveMutation.mutate(enabled);
                }}
              />
            </div>
          ) : null}

          {snapshot.runs.length === 0 ? null : (
            <RunList
              runs={snapshot.runs}
              selectedRunId={selectedRunId}
              onSelect={selectRun}
              canWrite={interactive}
              hasActive={activeRun !== null}
              busyRunId={busyRunId}
              onCancel={(run) => {
                setCancelTarget(run);
                setCancelReason('');
              }}
              onRetry={(run) => {
                retryMutation.mutate(run);
              }}
            />
          )}

          {interactive && snapshot.runs.length === 0 ? (
            <RunList
              runs={snapshot.runs}
              selectedRunId={null}
              onSelect={selectRun}
              canWrite
              hasActive={false}
              busyRunId={null}
              onCancel={() => undefined}
              onRetry={() => undefined}
            />
          ) : null}
        </>
      )}

      <Dialog open={disableOpen} onOpenChange={setDisableOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>停用 Coordinator</DialogTitle>
            <DialogDescription>
              停用会撤销当前 binding，Coordinator Agent
              不再接收新请求。已有运行记录会保留，但不会恢复运行。 之后可以重新启用一个新的
              Coordinator。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={disableMutation.isPending}
              onClick={() => {
                setDisableOpen(false);
              }}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={disableMutation.isPending}
              onClick={() => {
                disableMutation.mutate();
              }}
            >
              {disableMutation.isPending ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : null}
              确认停用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={cancelTarget !== null}
        onOpenChange={(open) => {
          if (!open && !cancelMutation.isPending) {
            setCancelTarget(null);
            setCancelReason('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>取消运行</DialogTitle>
            <DialogDescription>
              取消会请求停止当前运行。取消完成后才能发送新的请求；运行记录和错误信息会保留。
            </DialogDescription>
          </DialogHeader>
          <Textarea
            aria-label="取消原因（可选）"
            rows={2}
            maxLength={1000}
            value={cancelReason}
            placeholder="可选：说明为什么取消"
            disabled={cancelMutation.isPending}
            onChange={(event) => {
              setCancelReason(event.target.value);
            }}
          />
          <DialogFooter>
            <Button
              variant="outline"
              disabled={cancelMutation.isPending}
              onClick={() => {
                setCancelTarget(null);
                setCancelReason('');
              }}
            >
              返回
            </Button>
            <Button
              variant="destructive"
              disabled={cancelMutation.isPending}
              onClick={() => {
                if (cancelTarget === null) return;
                cancelMutation.mutate({ run: cancelTarget, reason: cancelReason });
              }}
            >
              {cancelMutation.isPending ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : null}
              确认取消
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
