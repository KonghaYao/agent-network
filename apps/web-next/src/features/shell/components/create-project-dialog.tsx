import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { useForm, useWatch } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { z } from 'zod';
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
import { Textarea } from '@/components/ui/textarea';
import { meQueryOptions } from '@/features/auth/api';
import { enableCoordinator } from '@/features/coordinator/api/coordinator';
import { invalidateCoordinatorBinding } from '@/features/coordinator/lib/invalidation';
import { directoryCandidatesQueryOptions } from '@/features/members/api/directory';
import { MemberPicker } from '@/features/members/components/member-picker';
import { createProject, type CreateProjectInput } from '@/features/projects/api';
import { projectWorkspaceSearch } from '@/features/projects/lib/project-rules';
import { describeActionError } from '@/features/shell/lib/errors';
import type { CreateProjectResult } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

const createProjectSchema = z.object({
  name: z
    .string()
    .max(200, '项目名称最多 200 个字符')
    .refine((value) => value.trim().length > 0, '请输入项目名称'),
  description: z.string().max(20000, '项目描述最多 20000 个字符'),
  memberUserIds: z
    .array(z.string())
    .min(1, '至少选择 1 名其他成员：创建者 + 1 = 2 人才能建立项目群。'),
});

type CreateProjectValues = z.infer<typeof createProjectSchema>;

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

interface CreateProjectDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

interface CreateOutcome {
  readonly result: CreateProjectResult;
  readonly coordinatorError: string | null;
}

function emptyValues(): CreateProjectValues {
  return {
    name: '',
    description: '',
    memberUserIds: [],
  };
}

/**
 * Projects always get a group named after the project. The group includes the
 * creator plus every selected project member, so at least one other member is
 * required. Coordinator is enabled right after creation but a failure does not
 * roll back the project: the project page exposes a retry path.
 */
async function createProjectWithDefaults(input: CreateProjectInput): Promise<CreateOutcome> {
  const result = await createProject(input);
  const projectId = result.project.project.id;
  try {
    await enableCoordinator(projectId);
    return { result, coordinatorError: null };
  } catch (error) {
    return {
      result,
      coordinatorError: describeActionError(error, 'Coordinator 自动启用失败，可在项目内重试。'),
    };
  }
}

export function CreateProjectDialog({ open, onOpenChange }: CreateProjectDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const directory = useQuery({
    ...directoryCandidatesQueryOptions,
    enabled: open,
  });
  const [requestMemory, setRequestMemory] = useState<RequestMemory>(() => ({
    signature: '',
    requestId: crypto.randomUUID(),
  }));
  const form = useForm<CreateProjectValues>({
    resolver: zodResolver(createProjectSchema),
    defaultValues: emptyValues(),
  });
  const memberUserIds = useWatch({ control: form.control, name: 'memberUserIds' });
  const candidates = directory.data?.candidates ?? [];
  const currentUserId = me.data?.user.id ?? null;

  const createMutation = useMutation({
    mutationFn: createProjectWithDefaults,
    onSuccess: async ({ result, coordinatorError }) => {
      const project = result.project.project;
      const firstRoomId = result.project.rooms[0]?.roomId ?? null;
      resetAndClose();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all }),
        invalidateCoordinatorBinding(queryClient, project.id),
      ]);
      toast.success(`项目「${project.name}」已创建，项目群已就绪`);
      if (coordinatorError === null) {
        toast.success('Coordinator 已自动开启');
      } else {
        toast.error(`项目已创建，但 Coordinator 未能自动开启：${coordinatorError}`, {
          description: '可在项目内的 Coordinator 标签重新启用，不影响项目与群聊。',
          duration: 10_000,
        });
      }
      await navigate(
        `/projects/${encodeURIComponent(project.id)}/board${projectWorkspaceSearch(firstRoomId)}`,
      );
    },
    onError: (error) => {
      toast.error(describeActionError(error, '创建项目失败，请重试。'));
    },
  });

  const isPending = createMutation.isPending;

  function resetAndClose(): void {
    form.reset(emptyValues());
    setRequestMemory({ signature: '', requestId: crypto.randomUUID() });
    onOpenChange(false);
  }

  function setDialogOpen(next: boolean): void {
    if (next) {
      onOpenChange(true);
      return;
    }
    if (isPending) return;
    resetAndClose();
  }

  function updateMemberSelection(rawIds: readonly string[]): void {
    const ids = [...new Set(rawIds.filter((id) => id !== currentUserId))];
    form.setValue('memberUserIds', ids, { shouldValidate: true });
  }

  const onSubmit = form.handleSubmit(async (values) => {
    if (createMutation.isPending) return;
    const name = values.name.trim();
    const description = values.description.trim();
    const payload = {
      name,
      ...(description.length === 0 ? {} : { description }),
      memberUserIds: values.memberUserIds,
      createGroup: {
        title: name,
        memberUserIds: values.memberUserIds,
      },
    };
    const signature = JSON.stringify(payload);
    let memory = requestMemory;
    if (memory.signature !== signature) {
      memory = { signature, requestId: crypto.randomUUID() };
      setRequestMemory(memory);
    }
    try {
      await createMutation.mutateAsync({
        requestId: memory.requestId,
        ...payload,
      });
    } catch {
      // The mutation's onError already surfaced a toast; keep the form open.
    }
  });

  const nameError = form.formState.errors.name?.message;
  const descriptionError = form.formState.errors.description?.message;
  const membersError = form.formState.errors.memberUserIds?.message;
  const excludedIds = currentUserId === null ? [] : [currentUserId];

  return (
    <Dialog open={open} onOpenChange={setDialogOpen}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>新建项目</DialogTitle>
          <DialogDescription>
            创建后你会成为项目所有者。选中的成员会直接加入项目，系统会自动建立一个以项目名命名的群聊，并默认开启
            Coordinator。至少选择 1 名其他成员。
          </DialogDescription>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={(event) => void onSubmit(event)} noValidate>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-project-name">项目名称</Label>
            <Input
              id="create-project-name"
              autoComplete="off"
              maxLength={200}
              placeholder="例如：移动端发布"
              aria-invalid={nameError === undefined ? undefined : true}
              disabled={isPending}
              {...form.register('name')}
            />
            {nameError === undefined ? null : (
              <p className="text-xs text-destructive">{nameError}</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-project-description">
              项目描述
              <span className="font-normal text-muted-foreground">（可选）</span>
            </Label>
            <Textarea
              id="create-project-description"
              rows={3}
              maxLength={20000}
              placeholder="目标、范围或交付物"
              aria-invalid={descriptionError === undefined ? undefined : true}
              disabled={isPending}
              {...form.register('description')}
            />
            {descriptionError === undefined ? null : (
              <p className="text-xs text-destructive">{descriptionError}</p>
            )}
          </div>

          <div className="rounded-lg border p-3">
            <MemberPicker
              idPrefix="create-project-members"
              label="项目成员（至少 1 名）"
              candidates={candidates}
              selectedIds={memberUserIds}
              excludeIds={excludedIds}
              disabled={isPending}
              onChange={updateMemberSelection}
              emptyText={directory.isPending ? '正在加载成员目录…' : '没有更多可添加的成员'}
            />
            {directory.isError ? (
              <p className="mt-2 text-xs text-muted-foreground">
                成员目录加载失败，可手动粘贴用户 ID；创建后仍可在项目成员页邀请。
              </p>
            ) : null}
            {directory.data?.fallback === true ? (
              <p className="mt-2 text-xs text-muted-foreground">
                组织目录接口不可用，已回退到联系人列表。
              </p>
            ) : null}
            <p className="mt-2 text-xs text-muted-foreground">
              群聊会自动包含你和以上全部成员；成员至少 2 人（含你）才能建群。
            </p>
            {membersError === undefined ? null : (
              <p className="mt-2 text-xs text-destructive">{membersError}</p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => {
                setDialogOpen(false);
              }}
            >
              取消
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
              创建项目
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
