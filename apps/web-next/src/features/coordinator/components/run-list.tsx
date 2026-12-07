import { Ban, Clock, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { CoordinatorRun } from '@/features/coordinator/api/types';
import {
  RUN_SOURCE_LABELS,
  RUN_STATUS_META,
  type RunStatusMeta,
  canCancelRun,
  canRetryRun,
} from '@/features/coordinator/lib/coordinator-rules';
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/utils/format';
import { cn } from '@/lib/utils/cn';

function toneVariant(
  tone: RunStatusMeta['tone'],
): 'secondary' | 'destructive' | 'outline' | 'muted' {
  if (tone === 'danger') return 'destructive';
  if (tone === 'success' || tone === 'progress') return 'secondary';
  if (tone === 'warning') return 'outline';
  if (tone === 'muted') return 'muted';
  return 'outline';
}

export function RunStatusBadge({ status }: { readonly status: CoordinatorRun['status'] }) {
  const meta = RUN_STATUS_META[status];
  return (
    <Badge variant={toneVariant(meta.tone)} className="font-normal">
      {meta.label}
    </Badge>
  );
}

interface RunListProps {
  readonly runs: readonly CoordinatorRun[];
  readonly selectedRunId: string | null;
  readonly onSelect: (runId: string) => void;
  readonly canWrite: boolean;
  readonly hasActive: boolean;
  readonly busyRunId: string | null;
  readonly onCancel: (run: CoordinatorRun) => void;
  readonly onRetry: (run: CoordinatorRun) => void;
}

export function RunList({
  runs,
  selectedRunId,
  onSelect,
  canWrite,
  hasActive,
  busyRunId,
  onCancel,
  onRetry,
}: RunListProps) {
  if (runs.length === 0) {
    return (
      <section className="rounded-xl border bg-card p-4" aria-labelledby="coordinator-runs-title">
        <h3 id="coordinator-runs-title" className="text-sm font-semibold">
          运行记录
        </h3>
        <p className="mt-2 rounded-md border border-dashed bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
          还没有运行。发送一次请求后会在这里显示状态、错误与重试入口。
        </p>
      </section>
    );
  }

  const selected = runs.find((run) => run.id === selectedRunId) ?? runs[0] ?? null;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="coordinator-runs-title">
      <div className="flex items-center justify-between gap-2">
        <h3 id="coordinator-runs-title" className="text-sm font-semibold">
          运行记录
          <span className="ml-1 text-xs font-normal text-muted-foreground">
            最近 {runs.length} 条
          </span>
        </h3>
        {hasActive ? (
          <span className="text-[11px] text-amber-700 dark:text-amber-300">
            有活跃运行，页面每 5 秒刷新
          </span>
        ) : null}
      </div>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <ul className="flex max-h-[26rem] flex-col gap-1.5 overflow-y-auto pr-1">
          {runs.map((run) => {
            const meta = RUN_STATUS_META[run.status];
            const active = selected?.id === run.id;
            return (
              <li key={run.id}>
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onSelect(run.id);
                  }}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left text-xs transition-colors',
                    active ? 'border-primary/50 bg-accent/60' : 'hover:bg-accent/40',
                  )}
                >
                  <span className="flex flex-wrap items-center gap-1.5">
                    <RunStatusBadge status={run.status} />
                    <Badge variant="muted" className="h-5 px-1.5 font-normal">
                      {RUN_SOURCE_LABELS[run.sourceKind]}
                    </Badge>
                    <span className="ml-auto text-[11px] text-muted-foreground">
                      {formatRelativeTime(run.createdAt)}
                    </span>
                  </span>
                  <span className="line-clamp-1 text-[11px] text-muted-foreground">
                    {run.errorCode === null ? meta.hint : `错误：${run.errorCode}`}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        {selected === null ? null : (
          <div className="flex flex-col gap-2 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <RunStatusBadge status={selected.status} />
              <Badge variant="outline" className="font-normal">
                {RUN_SOURCE_LABELS[selected.sourceKind]}
              </Badge>
              <span className="ml-auto text-[11px] text-muted-foreground">
                ID {selected.id.slice(0, 8)}
              </span>
            </div>
            <p
              className={cn(
                'rounded-md px-3 py-2 text-xs',
                selected.status === 'unknown'
                  ? 'border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                  : 'bg-muted/30 text-muted-foreground',
              )}
            >
              {RUN_STATUS_META[selected.status].hint}
            </p>
            <dl className="grid gap-1.5 text-[11px] sm:grid-cols-2">
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">创建</dt>
                <dd>{formatAbsoluteTime(selected.createdAt)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">开始</dt>
                <dd>{formatAbsoluteTime(selected.startedAt)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">完成</dt>
                <dd>{formatAbsoluteTime(selected.completedAt ?? selected.cancelledAt)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">更新</dt>
                <dd>{formatAbsoluteTime(selected.updatedAt)}</dd>
              </div>
            </dl>
            {selected.errorCode === null && selected.errorClass === null ? null : (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {selected.errorCode ?? selected.errorClass}
                {selected.errorClass !== null && selected.errorCode !== null
                  ? ` · ${selected.errorClass}`
                  : ''}
              </p>
            )}
            {Object.keys(selected.result).length > 0 ? (
              <details className="rounded-md border px-3 py-2 text-xs">
                <summary className="cursor-pointer text-muted-foreground">结果 JSON</summary>
                <pre className="mt-2 max-h-48 overflow-auto text-[11px] break-words whitespace-pre-wrap">
                  {JSON.stringify(selected.result, null, 2)}
                </pre>
              </details>
            ) : null}
            {canWrite ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {canCancelRun(selected) ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    disabled={busyRunId === selected.id}
                    onClick={() => {
                      onCancel(selected);
                    }}
                  >
                    <Ban aria-hidden="true" />
                    取消运行
                  </Button>
                ) : null}
                {canRetryRun(selected, hasActive) ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busyRunId === selected.id}
                    onClick={() => {
                      onRetry(selected);
                    }}
                  >
                    <RotateCcw aria-hidden="true" />
                    重试
                  </Button>
                ) : null}
                {selected.status === 'unknown' ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-300">
                    <Clock className="size-3" aria-hidden="true" />
                    可恢复/需重试：状态未知不是成功
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
