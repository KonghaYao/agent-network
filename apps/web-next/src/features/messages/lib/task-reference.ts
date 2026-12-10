import type { TaskStatus } from '@/lib/api/types';
import { TASK_STATUS_META } from '@/features/tasks/lib/task-rules';
import type { ComposerTarget } from './composer-draft';

export interface TaskReference {
  readonly taskId: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly assigneeUserId: string | null;
  readonly assigneeDisplayName: string | null;
  readonly sourceRoomId: string | null;
}

export interface AppliedTaskReference {
  readonly task: TaskReference;
  readonly text: string;
  readonly insertion: string;
  readonly insertedMention: string | null;
  readonly addedMentionUserId: string | null;
  readonly assigneeMissing: boolean;
}

export function referenceLabel(value: string): string {
  // 引用元数据不能伪造正文中的 @，也不能通过换行或方向控制符伪装成另一条内容。
  return value
    .replace(/[\s\u200B-\u200F\u202A-\u202E\u2060-\u206F]+/gu, ' ')
    .replace(/@/g, '＠')
    .trim();
}

export function taskReferenceText(task: TaskReference): string {
  return `引用任务：${referenceLabel(task.title)} · ${TASK_STATUS_META[task.status].label} · 负责人：${referenceLabel(task.assigneeDisplayName ?? '未指派')}`;
}

export function removeTaskReference(
  body: string,
  targets: readonly ComposerTarget[],
  reference: AppliedTaskReference | null,
): { body: string; targets: readonly ComposerTarget[] } {
  if (reference === null) return { body, targets };
  let nextBody = body.replace(reference.insertion, '');
  if (reference.insertedMention !== null) {
    nextBody = nextBody.replace(reference.insertedMention, '');
  }
  return {
    body: nextBody,
    targets: targets
      .map((target) =>
        target.userId === reference.addedMentionUserId ? { ...target, mention: false } : target,
      )
      .filter((target) => target.mention || target.invoke),
  };
}
