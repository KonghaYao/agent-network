import { z } from 'zod';
import type { TaskDetailView, TaskStatus } from '@/lib/api/types';

export interface TaskDraft {
  readonly title: string;
  readonly description: string;
  readonly status: TaskStatus;
  readonly assigneeUserId: string;
  readonly blockedReason: string;
  readonly closedReason: string;
}

const taskDraftSchema = z
  .object({
    title: z.string().trim().min(1, '任务标题不能为空').max(200, '标题不能超过 200 个字符'),
    description: z.string().max(20_000, '描述不能超过 20000 个字符'),
    status: z.enum(['pending', 'running', 'blocked', 'done', 'closed']),
    assigneeUserId: z.string(),
    blockedReason: z.string().max(2_000, '受阻原因不能超过 2000 个字符'),
    closedReason: z.string().max(2_000, '关闭原因不能超过 2000 个字符'),
  })
  .superRefine((value, context) => {
    if (value.status === 'blocked' && value.blockedReason.trim().length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['blockedReason'],
        message: '进入受阻状态必须填写原因与下一步',
      });
    }
    if (value.status === 'closed' && value.closedReason.trim().length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['closedReason'],
        message: '关闭任务必须填写原因',
      });
    }
  });

export function taskDraftFrom(task: TaskDetailView): TaskDraft {
  return {
    title: task.title,
    description: task.description ?? '',
    status: task.status,
    assigneeUserId: task.assigneeUserId ?? '',
    blockedReason: task.blockedReason ?? '',
    closedReason: task.closedReason ?? '',
  };
}

export function taskDraftEquals(left: TaskDraft, right: TaskDraft): boolean {
  return (
    left.title === right.title &&
    left.description === right.description &&
    left.status === right.status &&
    left.assigneeUserId === right.assigneeUserId &&
    left.blockedReason === right.blockedReason &&
    left.closedReason === right.closedReason
  );
}

export function validateTaskDraft(draft: TaskDraft): string | null {
  const parsed = taskDraftSchema.safeParse(draft);
  if (!parsed.success) {
    return parsed.error.issues[0]?.message ?? '请检查表单内容';
  }
  return null;
}
