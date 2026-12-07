import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, ShieldOff, UserRound, Bot } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { BlockView } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { formatRelativeTime } from '@/lib/utils/format';
import { getInitials } from '@/lib/utils/initials';
import { blocksQueryOptions, unblockUser } from '../api/requests';
import { describeContactError } from '../lib/contact-errors';

export function BlockedContactsPanel() {
  const queryClient = useQueryClient();
  const blocks = useQuery(blocksQueryOptions);

  const unblock = useMutation({
    mutationFn: (block: BlockView) => unblockUser(block.userId),
    onSuccess: async (_removed, block) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.contacts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.contactAnnotations.all }),
      ]);
      toast.success(`已解除对「${block.displayName}」的拉黑`);
    },
    onError: (error) => {
      toast.error(describeContactError(error, '解除拉黑失败，请重试。'));
    },
  });

  return (
    <section className="flex flex-col gap-2" aria-label="已拉黑的用户">
      <div>
        <h3 className="text-sm font-semibold">已拉黑的用户</h3>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          拉黑会解除联系人关系并阻止新的联系人请求。解除后可重新添加。
        </p>
      </div>

      {blocks.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-16 w-full rounded-lg" />
          <Skeleton className="h-16 w-full rounded-lg" />
        </div>
      ) : blocks.isError ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-4">
          <p className="text-xs text-destructive">拉黑列表加载失败：{blocks.error.message}</p>
          <Button variant="outline" size="sm" onClick={() => void blocks.refetch()}>
            重试
          </Button>
        </div>
      ) : (blocks.data ?? []).length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
          没有拉黑的用户
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {(blocks.data ?? []).map((block) => (
            <li
              key={block.userId}
              className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3 shadow-xs"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground">
                {getInitials(block.displayName)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13px] font-medium">{block.displayName}</span>
                  <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">
                    {block.kind === 'agent' ? (
                      <Bot className="size-3" aria-hidden="true" />
                    ) : (
                      <UserRound className="size-3" aria-hidden="true" />
                    )}
                    {block.kind === 'agent' ? 'Agent' : '人类'}
                  </Badge>
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {formatRelativeTime(block.createdAt)}
                  {block.reason === null ? '' : ` · ${block.reason}`}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={unblock.isPending}
                onClick={() => {
                  unblock.mutate(block);
                }}
              >
                {unblock.isPending && unblock.variables?.userId === block.userId ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldOff aria-hidden="true" />
                )}
                解除拉黑
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
