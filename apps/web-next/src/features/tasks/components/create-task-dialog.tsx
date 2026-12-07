import { useEffect, useRef } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Plus } from 'lucide-react';
import { useForm } from 'react-hook-form';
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
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { createTask } from '@/features/tasks/api';
import { invalidateTaskSurfaces } from '@/features/tasks/lib/invalidation';
import { describeTaskError } from '@/features/tasks/lib/task-rules';
import type { ProjectDetailView } from '@/lib/api/types';

const createTaskSchema = z.object({
  title: z.string().trim().min(1, '请输入任务标题').max(200, '标题不能超过 200 个字符'),
  description: z.string().max(20_000, '描述不能超过 20000 个字符'),
  assigneeUserId: z.string(),
  sourceRoomId: z.string(),
  todosText: z.string().max(10_000, '初始 Todo 过长'),
});

type CreateTaskValues = z.infer<typeof createTaskSchema>;

interface CreateTaskDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly detail: ProjectDetailView;
}

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

function parseTodoLines(text: string): readonly { readonly title: string }[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 50)
    .map((title) => ({ title }));
}

export function CreateTaskDialog({ open, onOpenChange, detail }: CreateTaskDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const requestMemory = useRef<RequestMemory | null>(null);
  const form = useForm<CreateTaskValues>({
    resolver: zodResolver(createTaskSchema),
    defaultValues: {
      title: '',
      description: '',
      assigneeUserId: '',
      sourceRoomId: '',
      todosText: '',
    },
  });

  useEffect(() => {
    if (!open) {
      form.reset();
      requestMemory.current = null;
    }
  }, [form, open]);

  const mutation = useMutation({
    mutationFn: (values: CreateTaskValues) => {
      const payload = {
        title: values.title.trim(),
        description: values.description.trim().length === 0 ? null : values.description.trim(),
        assigneeUserId: values.assigneeUserId === '' ? null : values.assigneeUserId,
        sourceRoomId: values.sourceRoomId === '' ? null : values.sourceRoomId,
        todos: parseTodoLines(values.todosText),
      };
      const signature = JSON.stringify(payload);
      if (requestMemory.current?.signature !== signature) {
        requestMemory.current = { signature, requestId: crypto.randomUUID() };
      }
      return createTask(detail.project.id, {
        requestId: requestMemory.current.requestId,
        ...payload,
      });
    },
    onSuccess: async (task) => {
      await invalidateTaskSurfaces(queryClient, detail.project.id);
      toast.success('任务已创建', { description: task.title });
      onOpenChange(false);
      void navigate(`/tasks/${encodeURIComponent(task.id)}`);
    },
    onError: (error) => {
      toast.error(describeTaskError(error, '创建任务失败，请重试。'));
    },
  });

  const submit = form.handleSubmit((values) => mutation.mutate(values));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (mutation.isPending) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>新建任务</DialogTitle>
          <DialogDescription>
            任务创建后进入「待处理」；优先级暂未由接口支持。创建成功后会打开任务详情。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-task-title">
              任务标题 <span className="text-destructive">*</span>
            </Label>
            <Input
              id="create-task-title"
              maxLength={200}
              placeholder="要完成什么？"
              aria-invalid={form.formState.errors.title !== undefined}
              {...form.register('title')}
            />
            {form.formState.errors.title === undefined ? null : (
              <p className="text-xs text-destructive" role="alert">
                {form.formState.errors.title.message}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-task-description">描述</Label>
            <Textarea
              id="create-task-description"
              rows={3}
              maxLength={20_000}
              placeholder="背景、验收标准或约束"
              {...form.register('description')}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="create-task-assignee">负责人</Label>
              <Select id="create-task-assignee" {...form.register('assigneeUserId')}>
                <option value="">未指派</option>
                {detail.members.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.displayName}
                    {member.kind === 'agent' ? '（Agent）' : ''}
                  </option>
                ))}
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="create-task-source">来源群</Label>
              <Select id="create-task-source" {...form.register('sourceRoomId')}>
                <option value="">不关联</option>
                {detail.rooms.map((room) => (
                  <option key={room.roomId} value={room.roomId}>
                    {room.title ?? '未命名群聊'}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-task-todos">初始 Todo</Label>
            <Textarea
              id="create-task-todos"
              rows={2}
              maxLength={10_000}
              placeholder="每行一条，最多 50 条；也可以创建后在详情页添加"
              {...form.register('todosText')}
            />
          </div>

          {mutation.isError ? (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              {describeTaskError(mutation.error, '创建任务失败，请重试。')}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={mutation.isPending}
            >
              取消
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <Plus aria-hidden="true" />
              )}
              创建任务
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
