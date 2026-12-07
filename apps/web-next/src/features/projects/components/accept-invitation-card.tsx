import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, LoaderCircle, MailPlus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { acceptProjectInvitation } from '@/features/projects/api';
import { describeProjectError } from '@/features/projects/lib/errors';
import { invalidateAcceptedInvitation } from '@/features/projects/lib/invalidation';
import { useState } from 'react';

interface AcceptInvitationCardProps {
  readonly projectId: string;
  readonly invitationId: string;
}

export function AcceptInvitationCard({ projectId, invitationId }: AcceptInvitationCardProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [accepted, setAccepted] = useState(false);
  const acceptMutation = useMutation({
    mutationFn: () => acceptProjectInvitation(projectId, invitationId),
    onSuccess: async () => {
      setAccepted(true);
      await invalidateAcceptedInvitation(queryClient, projectId);
      toast.success('已加入项目');
      await navigate(`/projects/${encodeURIComponent(projectId)}`, { replace: true });
    },
    onError: (error) => {
      toast.error(describeProjectError(error, '接受邀请失败，请重试。'));
    },
  });

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MailPlus className="size-4" aria-hidden="true" />
          加入项目
        </CardTitle>
        <CardDescription>
          这是一个项目邀请。接受后你会成为项目成员；邀请链接本身不会授予其他权限。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          已关联的项目群聊需要群管理员单独邀请，接受项目邀请不会自动加入群聊。
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => {
              acceptMutation.mutate();
            }}
            disabled={acceptMutation.isPending || accepted}
          >
            {acceptMutation.isPending ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <CircleCheck aria-hidden="true" />
            )}
            {accepted ? '已加入' : '接受邀请'}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              void navigate('/projects');
            }}
          >
            返回项目列表
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
