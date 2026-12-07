import type { ActivityView, ProjectRole, TaskStatus } from '@/lib/api/types';
import { PROJECT_ROLE_LABELS } from '@/features/members/lib/member-rules';

interface ActionText {
  readonly verb: string;
  readonly object: string;
}

const ACTION_TEXT: Readonly<Record<string, ActionText>> = {
  'project.created': { verb: '创建了', object: '项目' },
  'project.member.invited': { verb: '邀请了', object: '项目成员' },
  'project.member.added': { verb: '加入了', object: '项目' },
  'project.member.role_changed': { verb: '调整了', object: '成员角色' },
  'project.member.removed': { verb: '移除了', object: '项目成员' },
  'project.room.linked': { verb: '关联了', object: '项目群' },
  'board.task.created': { verb: '创建了', object: '任务' },
  'board.task.updated': { verb: '更新了', object: '任务' },
  'board.task.assigned': { verb: '改派了', object: '任务' },
  'board.task.claimed': { verb: '接手了', object: '任务' },
  'board.task.blocked': { verb: '将任务设为', object: '受阻' },
  'board.task.completed': { verb: '完成了', object: '任务' },
  'board.task.closed': { verb: '关闭了', object: '任务' },
  'board.task.reopened': { verb: '重开了', object: '任务' },
  'board.todo.created': { verb: '创建了', object: 'Todo' },
  'board.todo.updated': { verb: '更新了', object: 'Todo' },
  'board.todo.assigned': { verb: '改派了', object: 'Todo' },
  'board.todo.blocked': { verb: '将 Todo 设为', object: '受阻' },
  'board.todo.completed': { verb: '完成了', object: 'Todo' },
  'board.todo.closed': { verb: '关闭了', object: 'Todo' },
  'board.todo.reopened': { verb: '重开了', object: 'Todo' },
  'board.todo.deleted': { verb: '删除了', object: 'Todo' },
  'board.dependency.added': { verb: '添加了', object: '任务依赖' },
  'board.dependency.removed': { verb: '移除了', object: '任务依赖' },
};

export const STATUS_LABELS: Readonly<Record<TaskStatus, string>> = {
  pending: '待处理',
  running: '进行中',
  blocked: '受阻',
  done: '已完成',
  closed: '已关闭',
};

export function actionText(action: string): ActionText {
  return ACTION_TEXT[action] ?? { verb: '更新了', object: '项目' };
}

export function formatActivityAction(action: string): string {
  const text = actionText(action);
  return `${text.verb}${text.object}`;
}

export interface ActivityDetail {
  readonly label: string;
  readonly value: string;
}

function stringRef(ref: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = ref[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function statusRef(ref: Readonly<Record<string, unknown>>, key: string): TaskStatus | null {
  const value = stringRef(ref, key);
  return value !== null && value in STATUS_LABELS ? (value as TaskStatus) : null;
}

function roleRef(ref: Readonly<Record<string, unknown>>): ProjectRole | null {
  const value = stringRef(ref, 'role');
  return value !== null && value in PROJECT_ROLE_LABELS ? (value as ProjectRole) : null;
}

export function activityDetails(
  item: ActivityView,
  memberNames: ReadonlyMap<string, string>,
): readonly ActivityDetail[] {
  const ref = item.ref;
  const details: ActivityDetail[] = [];

  const title = stringRef(ref, 'title');
  if (title !== null) details.push({ label: '标题', value: `“${title}”` });

  const fromStatus = statusRef(ref, 'fromStatus');
  const status = statusRef(ref, 'status');
  if (status !== null) {
    details.push({
      label: '状态',
      value:
        fromStatus === null
          ? STATUS_LABELS[status]
          : `${STATUS_LABELS[fromStatus]} → ${STATUS_LABELS[status]}`,
    });
  }

  const assignee = stringRef(ref, 'assigneeUserId');
  if (assignee !== null) {
    details.push({
      label: '负责人',
      value: memberNames.get(assignee) ?? assignee.slice(0, 8),
    });
  }

  const member = stringRef(ref, 'userId');
  if (member !== null) {
    details.push({
      label: '成员',
      value: memberNames.get(member) ?? member.slice(0, 8),
    });
  }

  const role = roleRef(ref);
  if (role !== null) details.push({ label: '角色', value: PROJECT_ROLE_LABELS[role] });

  const dependsOn = stringRef(ref, 'dependsOnTaskId');
  if (dependsOn !== null) {
    details.push({ label: '依赖任务', value: dependsOn.slice(0, 8) });
  }

  const sourceRoom = stringRef(ref, 'sourceRoomId');
  const linkedRoom = stringRef(ref, 'roomId');
  if (sourceRoom !== null) details.push({ label: '来源会话', value: sourceRoom.slice(0, 8) });
  if (linkedRoom !== null) details.push({ label: '项目群', value: linkedRoom.slice(0, 8) });

  if (item.taskId !== null) {
    details.push({ label: '任务', value: item.taskId.slice(0, 8) });
  }

  return details;
}
