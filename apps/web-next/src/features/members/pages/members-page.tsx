import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, RefreshCw, ShieldCheck, UserPlus, UsersRound } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { meQueryOptions } from '@/features/auth/api';
import { InvitationList } from '@/features/members/components/invitation-list';
import { InviteMemberDialog } from '@/features/members/components/invite-member-dialog';
import { MemberTable } from '@/features/members/components/member-table';
import {
  AnnotationDialog,
  type AnnotationTarget,
} from '@/features/contacts/components/annotation-dialog';
import { useContactAnnotations } from '@/features/contacts/hooks/use-annotations';
import { countTagUsage } from '@/features/contacts/lib/annotations';
import { RemoveMemberDialog } from '@/features/members/components/remove-member-dialog';
import { canManageMembers, countOwners, roleLabel } from '@/features/members/lib/member-rules';
import {
  changeProjectMemberRole,
  projectDetailQueryOptions,
  removeProjectMember,
} from '@/features/projects/api';
import { describeProjectError } from '@/features/projects/lib/errors';
import { useProjectContext } from '@/features/projects/lib/context';
import {
  invalidateProjectMemberRemoval,
  invalidateProjectMembership,
} from '@/features/projects/lib/invalidation';
import type { ProjectMemberView, ProjectRole } from '@/lib/api/types';

export function MembersPage() {
  const { detail, projectId } = useProjectContext();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<ProjectMemberView | null>(null);
  const [annotationTarget, setAnnotationTarget] = useState<AnnotationTarget | null>(null);
  const memberIds = useMemo(() => detail.members.map((member) => member.userId), [detail.members]);
  const annotations = useContactAnnotations(memberIds);
  const tagUsageById = useMemo(() => countTagUsage(annotations.byUserId), [annotations.byUserId]);

  const actorRole = detail.project.role;
  const currentUserId = me.data?.user.id ?? null;
  const canManage = me.data !== undefined && canManageMembers(actorRole, me.data.scopes);
  const ownerCount = countOwners(detail.members);

  const roleMutation = useMutation({
    mutationFn: (input: { member: ProjectMemberView; role: ProjectRole }) =>
      changeProjectMemberRole(projectId, input.member.userId, input.role),
    onSuccess: async (updated) => {
      toast.success(`已将「${updated.displayName}」设为${roleLabel(updated.role)}`);
      await invalidateProjectMembership(queryClient, projectId);
    },
    onError: (error) => {
      toast.error(describeProjectError(error, '修改成员角色失败，请重试。'));
    },
  });

  const removeMutation = useMutation({
    mutationFn: (member: ProjectMemberView) => removeProjectMember(projectId, member.userId),
    onSuccess: async (_result, member) => {
      setRemoveTarget(null);
      toast.success(`已移除「${member.displayName}」`);
      await invalidateProjectMemberRemoval(queryClient, projectId);
    },
    onError: (error) => {
      toast.error(describeProjectError(error, '移除成员失败，请重试。'));
    },
  });

  const busyUserId = roleMutation.isPending
    ? (roleMutation.variables?.member.userId ?? null)
    : removeMutation.isPending
      ? (removeMutation.variables?.userId ?? null)
      : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <UsersRound className="size-4" aria-hidden="true" />
            成员
            <span className="text-sm font-normal text-muted-foreground tabular-nums">
              {detail.members.length}
            </span>
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>你的项目角色：{roleLabel(actorRole)}</span>
            <Badge variant="outline" className="h-5 px-1.5 font-normal">
              <ShieldCheck className="size-3" aria-hidden="true" />
              {canManage ? '可管理成员' : '只读'}
            </Badge>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void queryClient.invalidateQueries({
                queryKey: projectDetailQueryOptions(projectId).queryKey,
              });
            }}
          >
            <RefreshCw aria-hidden="true" />
            刷新
          </Button>
          {canManage ? (
            <Button
              size="sm"
              onClick={() => {
                setInviteOpen(true);
              }}
            >
              <UserPlus aria-hidden="true" />
              邀请成员
            </Button>
          ) : null}
        </div>
      </div>

      {me.isError ? (
        <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          无法读取当前账号权限，成员管理已暂时禁用：{me.error.message}
        </p>
      ) : null}
      {me.isSuccess && actorRole !== 'member' && actorRole !== 'viewer' && !canManage ? (
        <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          当前账号缺少 task:write 权限，成员管理已禁用；成员列表仍可查看。
        </p>
      ) : null}

      <MemberTable
        members={detail.members}
        actorRole={actorRole}
        currentUserId={currentUserId}
        ownerCount={ownerCount}
        canManage={canManage}
        busyUserId={busyUserId}
        annotations={annotations.byUserId}
        onEditAnnotation={(member) => {
          setAnnotationTarget({
            userId: member.userId,
            displayName: member.displayName,
            kind: member.kind,
          });
        }}
        onRoleChange={(member, role) => {
          roleMutation.mutate({ member, role });
        }}
        onRemove={(member) => {
          setRemoveTarget(member);
        }}
      />

      <InvitationList projectId={projectId} enabled={canManage} />

      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        {roleMutation.isPending || removeMutation.isPending ? (
          <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
        ) : null}
        所有者可管理全部成员；管理员只能调整成员/只读角色。最后一位所有者不能降级或移除。
      </p>

      {canManage ? (
        <InviteMemberDialog
          open={inviteOpen}
          onOpenChange={setInviteOpen}
          projectId={projectId}
          actorRole={actorRole}
          currentUserId={currentUserId}
          members={detail.members}
        />
      ) : null}

      <AnnotationDialog
        open={annotationTarget !== null}
        target={annotationTarget}
        annotation={
          annotationTarget === null ? undefined : annotations.byUserId.get(annotationTarget.userId)
        }
        annotationPending={annotations.isPending}
        tagUsageById={tagUsageById}
        onOpenChange={(open) => {
          if (!open) setAnnotationTarget(null);
        }}
      />

      <RemoveMemberDialog
        member={removeTarget}
        pending={removeMutation.isPending}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        onConfirm={(member) => {
          removeMutation.mutate(member);
        }}
      />
    </div>
  );
}
