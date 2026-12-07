import { useQuery } from '@tanstack/react-query';
import { Copy, MailPlus } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { roleLabel } from '@/features/members/lib/member-rules';
import { projectInvitationsQueryOptions } from '@/features/projects/api';
import type { ProjectInvitationStatus, ProjectInvitationView } from '@/lib/api/types';
import { formatAbsoluteTime } from '@/lib/utils/format';

const STATUS_LABELS: Readonly<Record<ProjectInvitationStatus, string>> = {
  pending: '待接受',
  accepted: '已接受',
  declined: '已拒绝',
  cancelled: '已取消',
  expired: '已过期',
};

interface InvitationListProps {
  readonly projectId: string;
  readonly enabled: boolean;
}

function InvitationRow({
  invitation,
  projectId,
  showStatus,
}: {
  readonly invitation: ProjectInvitationView;
  readonly projectId: string;
  readonly showStatus: boolean;
}) {
  const copyLink = () => {
    const link = `${window.location.origin}/projects/${encodeURIComponent(
      projectId,
    )}?invitation=${encodeURIComponent(invitation.id)}`;
    void navigator.clipboard
      .writeText(link)
      .then(() => {
        toast.success('邀请链接已复制');
      })
      .catch(() => {
        toast.error('复制失败，请手动复制邀请 ID。');
      });
  };

  return (
    <li className="flex flex-wrap items-center gap-2 py-2.5 text-xs">
      <span className="font-medium">{invitation.inviteeDisplayName}</span>
      <Badge variant="outline" className="h-5 px-1.5 font-normal">
        {roleLabel(invitation.role)}
      </Badge>
      {showStatus ? (
        <Badge variant="muted" className="h-5 px-1.5 font-normal">
          {STATUS_LABELS[invitation.status]}
        </Badge>
      ) : null}
      <span className="text-muted-foreground">{formatAbsoluteTime(invitation.createdAt)}</span>
      {invitation.expiresAt === null ? null : (
        <span className="text-muted-foreground">
          到期 {formatAbsoluteTime(invitation.expiresAt)}
        </span>
      )}
      {invitation.status === 'pending' ? (
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-7 px-2"
          aria-label={`复制 ${invitation.inviteeDisplayName} 的接受链接`}
          onClick={copyLink}
        >
          <Copy aria-hidden="true" />
          复制链接
        </Button>
      ) : null}
    </li>
  );
}

export function InvitationList({ projectId, enabled }: InvitationListProps) {
  const invitations = useQuery({
    ...projectInvitationsQueryOptions(projectId),
    enabled,
  });

  if (!enabled) return null;

  const pending = invitations.data?.filter((invitation) => invitation.status === 'pending') ?? [];
  const history = invitations.data?.filter((invitation) => invitation.status !== 'pending') ?? [];

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <MailPlus className="size-4" aria-hidden="true" />
          邀请记录
          {invitations.isSuccess ? (
            <span className="text-sm font-normal text-muted-foreground tabular-nums">
              {pending.length} 个待接受
            </span>
          ) : null}
        </CardTitle>
        <CardDescription>
          邀请链接本身不授予权限；对方接受后才加入项目。已关联的项目群仍需单独邀请。
          后端暂不提供拒绝或取消邀请，因此界面不显示这两个操作。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {invitations.isPending ? (
          <div className="flex flex-col gap-2" aria-busy="true">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : null}
        {invitations.isError ? (
          <p className="text-xs text-muted-foreground">
            邀请记录加载失败：{invitations.error.message}
          </p>
        ) : null}
        {invitations.isSuccess && invitations.data.length === 0 ? (
          <p className="rounded-md border border-dashed bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
            还没有邀请记录。
          </p>
        ) : null}

        {pending.length > 0 ? (
          <div>
            <h4 className="mb-1 text-xs font-medium text-muted-foreground">待接受</h4>
            <ul className="divide-y">
              {pending.map((invitation) => (
                <InvitationRow
                  key={invitation.id}
                  invitation={invitation}
                  projectId={projectId}
                  showStatus={false}
                />
              ))}
            </ul>
          </div>
        ) : null}

        {history.length > 0 ? (
          <details className="mt-2 rounded-md border px-3 py-2">
            <summary className="cursor-pointer text-xs text-muted-foreground">
              历史邀请（{history.length}）
            </summary>
            <ul className="divide-y">
              {history.map((invitation) => (
                <InvitationRow
                  key={invitation.id}
                  invitation={invitation}
                  projectId={projectId}
                  showStatus
                />
              ))}
            </ul>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}
