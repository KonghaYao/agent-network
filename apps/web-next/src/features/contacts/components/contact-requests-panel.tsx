import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, LoaderCircle, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { ContactRequestView } from '@/lib/api/types';
import { formatRelativeTime } from '@/lib/utils/format';
import { getInitials } from '@/lib/utils/initials';
import { queryKeys } from '@/lib/query/keys';
import { contactRequestsQueryOptions, respondContactRequest } from '../api/requests';
import { describeContactError } from '../lib/contact-errors';

type ResponseAction = 'accept' | 'decline' | 'cancel';

interface RespondVariables {
  readonly request: ContactRequestView;
  readonly action: ResponseAction;
}

export function ContactRequestsPanel() {
  const queryClient = useQueryClient();
  const incoming = useQuery(contactRequestsQueryOptions('incoming'));
  const outgoing = useQuery(contactRequestsQueryOptions('outgoing'));

  const respond = useMutation({
    mutationFn: ({ request, action }: RespondVariables) =>
      respondContactRequest(request.id, action),
    onSuccess: async (result, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.contacts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.contactAnnotations.all }),
      ]);
      const name =
        variables.action === 'accept'
          ? result.request.requesterDisplayName
          : variables.action === 'decline'
            ? result.request.requesterDisplayName
            : result.request.recipientDisplayName;
      toast.success(
        variables.action === 'accept'
          ? `已接受「${name}」的联系人请求`
          : variables.action === 'decline'
            ? `已拒绝「${name}」的联系人请求`
            : `已撤回发给「${name}」的请求`,
      );
    },
    onError: (error) => {
      toast.error(describeContactError(error, '处理联系人请求失败，请重试。'));
    },
  });

  const busyId = respond.isPending ? (respond.variables?.request.id ?? null) : null;

  return (
    <div className="flex flex-col gap-5">
      <RequestSection
        title="收到的请求"
        description="接受后双方自动成为联系人；拒绝不会通知对方具体理由。"
        direction="incoming"
        requests={incoming.data ?? []}
        pending={incoming.isPending}
        error={incoming.isError ? incoming.error.message : null}
        onRetry={() => void incoming.refetch()}
        emptyText="没有待处理的联系人请求"
        renderActions={(request) => (
          <>
            <Button
              size="sm"
              disabled={busyId !== null}
              onClick={() => {
                respond.mutate({ request, action: 'accept' });
              }}
            >
              {busyId === request.id && respond.variables?.action === 'accept' ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <Check aria-hidden="true" />
              )}
              接受
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busyId !== null}
              onClick={() => {
                respond.mutate({ request, action: 'decline' });
              }}
            >
              {busyId === request.id && respond.variables?.action === 'decline' ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <X aria-hidden="true" />
              )}
              拒绝
            </Button>
          </>
        )}
      />

      <RequestSection
        title="发出的请求"
        description="等待对方接受；可以撤回尚未处理的请求。"
        direction="outgoing"
        requests={outgoing.data ?? []}
        pending={outgoing.isPending}
        error={outgoing.isError ? outgoing.error.message : null}
        onRetry={() => void outgoing.refetch()}
        emptyText="没有等待中的发出请求"
        renderActions={(request) => (
          <Button
            variant="outline"
            size="sm"
            disabled={busyId !== null}
            onClick={() => {
              respond.mutate({ request, action: 'cancel' });
            }}
          >
            {busyId === request.id && respond.variables?.action === 'cancel' ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <X aria-hidden="true" />
            )}
            撤回
          </Button>
        )}
      />
    </div>
  );
}

interface RequestSectionProps {
  readonly title: string;
  readonly description: string;
  readonly direction: 'incoming' | 'outgoing';
  readonly requests: readonly ContactRequestView[];
  readonly pending: boolean;
  readonly error: string | null;
  readonly emptyText: string;
  readonly onRetry: () => void;
  readonly renderActions: (request: ContactRequestView) => ReactNode;
}

function RequestSection({
  title,
  description,
  direction,
  requests,
  pending,
  error,
  emptyText,
  onRetry,
  renderActions,
}: RequestSectionProps) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div>
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          <Badge variant="muted" className="h-5 rounded-full px-1.5 text-[10px] tabular-nums">
            {requests.length}
          </Badge>
        </div>
        <p className="mt-0.5 text-[11px] text-muted-foreground">{description}</p>
      </div>

      {pending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-16 w-full rounded-lg" />
          <Skeleton className="h-16 w-full rounded-lg" />
        </div>
      ) : error !== null ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-4">
          <p className="text-xs text-destructive">请求加载失败：{error}</p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            重试
          </Button>
        </div>
      ) : requests.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
          {emptyText}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {requests.map((request) => {
            const isIncoming = direction === 'incoming';
            const personName = isIncoming
              ? request.requesterDisplayName
              : request.recipientDisplayName;
            return (
              <li
                key={request.id}
                className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3 shadow-xs"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground">
                  {getInitials(personName)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-medium">{personName}</span>
                    <Badge
                      variant="outline"
                      className="h-5 rounded-full px-1.5 text-[10px] font-normal"
                    >
                      {isIncoming ? '想添加你' : '等待接受'}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {formatRelativeTime(request.createdAt)}
                    {request.message === null ? '' : ` · ${request.message}`}
                  </p>
                </div>
                <div className="flex items-center gap-2">{renderActions(request)}</div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
