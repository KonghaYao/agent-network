import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Plus, Search, UserPlus, X } from 'lucide-react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { assignableInviteRoles, PROJECT_ROLE_LABELS } from '@/features/members/lib/member-rules';
import { directoryCandidatesQueryOptions } from '@/features/members/api/directory';
import { inviteProjectMember } from '@/features/projects/api';
import { describeProjectError } from '@/features/projects/lib/errors';
import { invalidateProjectMembership } from '@/features/projects/lib/invalidation';
import type { DirectoryCandidate, ProjectMemberView, ProjectRole } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';

const inviteSchema = z.object({
  role: z.enum(['owner', 'admin', 'member', 'viewer']),
  inviteeUserIds: z.array(z.string().min(1)).min(1, '请至少选择一位成员'),
});

type InviteValues = z.infer<typeof inviteSchema>;

interface InviteMemberDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projectId: string;
  readonly actorRole: ProjectRole;
  readonly currentUserId: string | null;
  readonly members: readonly ProjectMemberView[];
}

export function InviteMemberDialog({
  open,
  onOpenChange,
  projectId,
  actorRole,
  currentUserId,
  members,
}: InviteMemberDialogProps) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [manualId, setManualId] = useState('');
  const directory = useQuery({
    ...directoryCandidatesQueryOptions,
    enabled: open,
  });
  const form = useForm<InviteValues>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { role: 'member', inviteeUserIds: [] },
  });
  const inviteeUserIds = useWatch({ control: form.control, name: 'inviteeUserIds' });

  const closeAndReset = () => {
    form.reset({ role: 'member', inviteeUserIds: [] });
    setSearch('');
    setManualId('');
    onOpenChange(false);
  };

  const inviteMutation = useMutation({
    mutationFn: (values: InviteValues) =>
      Promise.allSettled(
        values.inviteeUserIds.map((inviteeUserId) =>
          inviteProjectMember(projectId, {
            inviteeUserId,
            role: values.role,
          }),
        ),
      ),
    onSuccess: async (results, values) => {
      const failedIds: string[] = [];
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          failedIds.push(values.inviteeUserIds[index] ?? '');
        }
      });
      const succeeded = results.length - failedIds.length;
      await invalidateProjectMembership(queryClient, projectId);

      if (succeeded > 0) {
        toast.success(succeeded === 1 ? '邀请已发送' : `${String(succeeded)} 个邀请已发送`);
      }
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          const id = values.inviteeUserIds[index] ?? '';
          toast.error(
            `${labelFor(id, directory.data?.candidates ?? [])}：${describeProjectError(
              result.reason,
              '邀请失败，请重试。',
            )}`,
          );
        }
      });

      if (failedIds.length === 0) {
        closeAndReset();
      } else {
        form.setValue('inviteeUserIds', failedIds, { shouldValidate: true });
      }
    },
  });

  const setOpen = (next: boolean) => {
    if (next) {
      onOpenChange(true);
      return;
    }
    if (inviteMutation.isPending) return;
    closeAndReset();
  };

  const memberIds = new Set(members.map((member) => member.userId));
  const candidates = (directory.data?.candidates ?? []).filter(
    (candidate) =>
      !memberIds.has(candidate.userId) &&
      candidate.userId !== currentUserId &&
      !inviteeUserIds.includes(candidate.userId),
  );
  const normalizedSearch = search.trim().toLocaleLowerCase('zh-CN');
  const visibleCandidates =
    normalizedSearch.length === 0
      ? candidates
      : candidates.filter((candidate) =>
          `${candidate.displayName} ${candidate.userId}`
            .toLocaleLowerCase('zh-CN')
            .includes(normalizedSearch),
        );

  const toggleCandidate = (candidate: DirectoryCandidate) => {
    if (inviteeUserIds.includes(candidate.userId)) {
      form.setValue(
        'inviteeUserIds',
        inviteeUserIds.filter((id) => id !== candidate.userId),
        { shouldValidate: true },
      );
      return;
    }
    form.setValue('inviteeUserIds', [...inviteeUserIds, candidate.userId], {
      shouldValidate: true,
    });
  };

  const addManualId = () => {
    const id = manualId.trim();
    if (id.length === 0) return;
    if (!inviteeUserIds.includes(id)) {
      form.setValue('inviteeUserIds', [...inviteeUserIds, id], {
        shouldValidate: true,
      });
    }
    setManualId('');
  };

  const onSubmit = form.handleSubmit((values) => {
    if (inviteMutation.isPending) return;
    inviteMutation.mutate(values);
  });

  const roleOptions = assignableInviteRoles(actorRole);
  const selectionError = form.formState.errors.inviteeUserIds?.message;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="size-4" aria-hidden="true" />
            邀请成员
          </DialogTitle>
          <DialogDescription>
            邀请发送后会出现在待接受列表；对方接受后才成为项目成员。
            {actorRole === 'admin' ? '管理员只能邀请成员或只读角色。' : ''}
          </DialogDescription>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={(event) => void onSubmit(event)} noValidate>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="invite-role">邀请角色</Label>
            <select
              id="invite-role"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50"
              disabled={inviteMutation.isPending}
              {...form.register('role')}
            >
              {roleOptions.map((role) => (
                <option key={role} value={role}>
                  {PROJECT_ROLE_LABELS[role]}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="invite-search">
              选择成员
              <span className="font-normal text-muted-foreground">
                已选 {inviteeUserIds.length}
              </span>
            </Label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="invite-search"
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
                placeholder="搜索姓名或用户 ID"
                className="pl-8"
                disabled={inviteMutation.isPending}
              />
            </div>

            {inviteeUserIds.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {inviteeUserIds.map((id) => (
                  <Badge key={id} variant="secondary" className="gap-1 font-normal">
                    {labelFor(id, directory.data?.candidates ?? [])}
                    <button
                      type="button"
                      aria-label={`移除邀请对象 ${labelFor(id, directory.data?.candidates ?? [])}`}
                      onClick={() => {
                        form.setValue(
                          'inviteeUserIds',
                          inviteeUserIds.filter((selected) => selected !== id),
                          { shouldValidate: true },
                        );
                      }}
                      disabled={inviteMutation.isPending}
                      className="rounded-full p-0.5 hover:bg-background/60"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}

            {directory.isPending ? (
              <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                正在读取成员目录…
              </p>
            ) : null}
            {directory.isError ? (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-muted-foreground">
                无法读取组织成员目录：{directory.error.message}。仍可手动输入成员 ID。
              </p>
            ) : null}
            {directory.data?.fallback === true ? (
              <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                当前账号无法读取完整组织目录，已回退到联系人；也可以手动输入成员 ID。
              </p>
            ) : null}

            <ul
              aria-label="可邀请成员"
              className={cn(
                'scrollbar-subtle flex max-h-52 flex-col gap-0.5 overflow-y-auto rounded-md border p-1',
                !directory.isPending && visibleCandidates.length === 0 && 'hidden',
              )}
            >
              {visibleCandidates.map((candidate) => (
                <li key={candidate.userId}>
                  <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent">
                    <input
                      type="checkbox"
                      aria-label={`选择 ${candidate.displayName}`}
                      checked={inviteeUserIds.includes(candidate.userId)}
                      disabled={inviteMutation.isPending}
                      onChange={() => {
                        toggleCandidate(candidate);
                      }}
                      className="size-4 accent-foreground"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate">{candidate.displayName}</span>
                        <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">
                          {candidate.kind === 'agent' ? 'Agent' : '人类'}
                        </Badge>
                      </span>
                      <span className="block truncate font-mono text-[10px] text-muted-foreground">
                        {candidate.userId}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {!directory.isPending && !directory.isError && visibleCandidates.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {candidates.length === 0 ? '没有更多可邀请的成员。' : '没有匹配的成员。'}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="invite-manual-id">
              手动输入成员 ID
              <span className="font-normal text-muted-foreground">（可选）</span>
            </Label>
            <div className="flex gap-2">
              <Input
                id="invite-manual-id"
                value={manualId}
                onChange={(event) => {
                  setManualId(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addManualId();
                  }
                }}
                placeholder="用户或 Agent 的 UUID"
                disabled={inviteMutation.isPending}
              />
              <Button
                type="button"
                variant="outline"
                onClick={addManualId}
                disabled={manualId.trim().length === 0 || inviteMutation.isPending}
              >
                <Plus aria-hidden="true" />
                加入
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              目录里找不到成员时使用；服务端仍会校验对方是否为活跃组织成员。
            </p>
          </div>

          {selectionError === undefined ? null : (
            <p role="alert" className="text-xs text-destructive">
              {selectionError}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={inviteMutation.isPending}
              onClick={() => {
                setOpen(false);
              }}
            >
              取消
            </Button>
            <Button type="submit" disabled={inviteMutation.isPending}>
              {inviteMutation.isPending ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <UserPlus aria-hidden="true" />
              )}
              发送邀请
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function labelFor(id: string, candidates: readonly DirectoryCandidate[]): string {
  return candidates.find((candidate) => candidate.userId === id)?.displayName ?? id.slice(0, 8);
}
