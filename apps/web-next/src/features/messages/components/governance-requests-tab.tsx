import { LoaderCircle, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatAbsoluteTime } from '@/lib/utils/format';
import type { RoomJoinRequest } from '../api/types';
import { useJoinRequests } from '../hooks/use-governance';

interface GovernanceRequestsTabProps {
  readonly roomId: string;
  readonly enabled: boolean;
  readonly busyKey: string | null;
  readonly onApprove: (request: RoomJoinRequest) => Promise<void>;
  readonly onReject: (request: RoomJoinRequest) => Promise<void>;
}

export function GovernanceRequestsTab({
  roomId,
  enabled,
  busyKey,
  onApprove,
  onReject,
}: GovernanceRequestsTabProps) {
  const requests = useJoinRequests(roomId, enabled);

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-semibold">加入申请</h3>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            批准前服务端会再次校验拉黑、项目成员与群成员上限；失败原因会以 toast 显示。
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2 text-[11px]"
          onClick={() => void requests.refetch()}
          disabled={requests.isFetching}
        >
          <RotateCcw className={requests.isFetching ? 'animate-spin' : ''} />
          刷新
        </Button>
      </div>

      {requests.isPending ? (
        <div className="space-y-1.5" aria-busy="true">
          <Skeleton className="h-16 w-full rounded-lg" />
          <Skeleton className="h-16 w-full rounded-lg" />
        </div>
      ) : requests.isError ? (
        <p className="py-6 text-center text-xs text-destructive" role="alert">
          加入申请加载失败，请重试。
        </p>
      ) : (requests.data ?? []).length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-8 text-center text-[11px] text-muted-foreground">
          没有待处理的加入申请。
        </p>
      ) : (
        <ul className="space-y-1.5" aria-label="入群申请">
          {(requests.data ?? []).map((request) => {
            const approving = busyKey === `approve:${request.id}`;
            const rejecting = busyKey === `reject:${request.id}`;
            const busy = approving || rejecting;
            return (
              <li
                key={request.id}
                className="rounded-lg border bg-card px-3 py-2.5"
                data-testid={`join-request-${request.id}`}
              >
                <p className="text-[12px] font-medium">{request.displayName}</p>
                <p className="text-[10px] text-muted-foreground">
                  申请于 {formatAbsoluteTime(request.createdAt)}
                </p>
                {request.message === null || request.message.trim().length === 0 ? null : (
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {request.message}
                  </p>
                )}
                <div className="mt-1.5 flex items-center gap-2">
                  <Button
                    size="sm"
                    className="h-7 px-2 text-[11px]"
                    disabled={busy}
                    onClick={() => void onApprove(request)}
                    data-testid={`approve-join-${request.id}`}
                  >
                    {approving ? <LoaderCircle className="animate-spin" /> : null}
                    批准
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-[11px]"
                    disabled={busy}
                    onClick={() => void onReject(request)}
                    data-testid={`reject-join-${request.id}`}
                  >
                    {rejecting ? <LoaderCircle className="animate-spin" /> : null}
                    拒绝
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
