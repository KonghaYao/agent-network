import { useState } from 'react';
import { Check, LoaderCircle, MailOpen, RotateCcw, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatAbsoluteTime } from '@/lib/utils/format';
import { invitationRoleLabel } from '../lib/inbox-format';
import { describeGovernanceError } from '../lib/governance-errors';
import { useMyInvitations, useRespondToInvitation } from '../hooks/use-governance';

interface MyInvitationsListProps {
  readonly enabled: boolean;
  readonly onOpenRoom: (roomId: string) => void;
}

export function MyInvitationsList({ enabled, onOpenRoom }: MyInvitationsListProps) {
  const invitations = useMyInvitations(enabled);
  const respond = useRespondToInvitation();
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleRespond = async (invitationId: string, action: 'accept' | 'decline') => {
    setBusyId(invitationId);
    try {
      const room = await respond.mutateAsync({ invitationId, action });
      if (action === 'accept' && room !== null) {
        toast.success('已加入群聊');
        onOpenRoom(room.id);
      } else {
        toast.success('已拒绝邀请');
      }
    } catch (error) {
      toast.error(describeGovernanceError(error, '处理邀请失败，请重试。'));
    } finally {
      setBusyId(null);
    }
  };

  if (!enabled) return null;

  if (invitations.isPending) {
    return (
      <div className="space-y-2 py-2" aria-busy="true">
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-16 w-full rounded-lg" />
      </div>
    );
  }

  if (invitations.isError) {
    return (
      <div className="py-8 text-center">
        <p className="text-sm font-medium">邀请加载失败</p>
        <p className="mt-1 text-xs text-muted-foreground">请检查网络后重试。</p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => void invitations.refetch()}
        >
          <RotateCcw />
          重试
        </Button>
      </div>
    );
  }

  const rows = invitations.data ?? [];

  if (rows.length === 0) {
    return (
      <div className="py-10 text-center">
        <div className="mx-auto grid size-11 place-items-center rounded-xl border bg-muted text-muted-foreground">
          <MailOpen className="size-5" aria-hidden="true" />
        </div>
        <p className="mt-3 text-sm font-medium">没有待处理的邀请</p>
        <p className="mt-1 text-xs text-muted-foreground">有人邀请你加入群聊时会显示在这里。</p>
      </div>
    );
  }

  return (
    <ul className="space-y-1.5" aria-label="我的群聊邀请">
      {rows.map((invitation) => {
        const busy = busyId === invitation.id;
        return (
          <li
            key={invitation.id}
            className="rounded-lg border bg-card px-3 py-2.5"
            data-testid={`invitation-row-${invitation.id}`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13px] font-semibold">
                {invitation.roomTitle?.trim() || '未命名群聊'}
              </span>
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px] font-normal">
                {invitationRoleLabel(invitation.role)}
              </Badge>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              {invitation.inviterDisplayName} 邀请你加入 ·{' '}
              {formatAbsoluteTime(invitation.createdAt)}
              {invitation.expiresAt === null
                ? ''
                : ` · 有效期至 ${formatAbsoluteTime(invitation.expiresAt)}`}
            </p>
            <div className="mt-2 flex items-center gap-2">
              <Button
                size="sm"
                className="h-7 px-2 text-[11px]"
                disabled={busy}
                onClick={() => void handleRespond(invitation.id, 'accept')}
                data-testid={`accept-invitation-${invitation.id}`}
              >
                {busy ? <LoaderCircle className="animate-spin" /> : <Check />}
                接受
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                disabled={busy}
                onClick={() => void handleRespond(invitation.id, 'decline')}
                data-testid={`decline-invitation-${invitation.id}`}
              >
                <X />
                拒绝
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
