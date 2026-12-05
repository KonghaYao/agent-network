import type { ReactNode } from 'react';
import { formatDateTime, roleLabel, shortId, STATUS_META } from '../lib/board-rules.ts';
import type { ActivityView, TaskStatus } from '../lib/project-api.ts';

interface ActionText {
  readonly verb: string;
  readonly object: string;
}

const ACTIONS: Readonly<Record<string, ActionText>> = {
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

export function ActivityList({
  items,
  memberNames,
  emptyLabel = '还没有活动记录。',
}: {
  readonly items: readonly ActivityView[];
  readonly memberNames: ReadonlyMap<string, string>;
  readonly emptyLabel?: string;
}) {
  if (items.length === 0) {
    return <p className="section-note">{emptyLabel}</p>;
  }
  return (
    <ol className="activity-list">
      {items.map((item) => (
        <li key={item.id} className="activity-item">
          <div className="activity-row">
            <span className="activity-actor">
              {item.actorDisplayName ?? '系统'}
            </span>
            <span className="activity-verb">
              {ACTIONS[item.action]?.verb ?? '更新了'}
              {ACTIONS[item.action]?.object ?? '项目'}
            </span>
            <time dateTime={item.createdAt} className="activity-time">
              {formatDateTime(item.createdAt)}
            </time>
          </div>
          {renderRef(item, memberNames)}
        </li>
      ))}
    </ol>
  );
}

function renderRef(
  item: ActivityView,
  memberNames: ReadonlyMap<string, string>,
): ReactNode {
  const ref = item.ref;
  const parts: ReactNode[] = [];
  const title = stringRef(ref, 'title');
  if (title !== null) {
    parts.push(<span key="title">“{title}”</span>);
  }

  const from = statusRef(ref, 'fromStatus');
  const to = statusRef(ref, 'status');
  if (to !== null) {
    parts.push(
      <span key="status">
        状态：{from === null ? '' : `${STATUS_META[from].label} → `}
        {STATUS_META[to].label}
      </span>,
    );
  }

  const assignee = stringRef(ref, 'assigneeUserId');
  if (assignee !== null) {
    parts.push(<span key="assignee">负责人：{memberNames.get(assignee) ?? shortId(assignee)}</span>);
  }

  const member = stringRef(ref, 'userId');
  if (member !== null) {
    parts.push(<span key="member">成员：{memberNames.get(member) ?? shortId(member)}</span>);
  }

  const role = stringRef(ref, 'role');
  if (role !== null) {
    parts.push(<span key="role">角色：{roleLabel(role)}</span>);
  }

  const dependsOn = stringRef(ref, 'dependsOnTaskId');
  if (dependsOn !== null) {
    parts.push(<span key="depends">依赖任务 {shortId(dependsOn)}</span>);
  }

  const sourceRoom = stringRef(ref, 'sourceRoomId');
  const linkedRoom = stringRef(ref, 'roomId');
  if (sourceRoom !== null) {
    parts.push(
      <a key="source" className="activity-source-link" href={`/messages/${sourceRoom}`}>
        来源群
      </a>,
    );
  } else if (item.action.startsWith('board.') && ref.sourceHidden === true) {
    parts.push(<span key="hidden">来源会话不可见</span>);
  } else if (item.action === 'project.room.linked' && linkedRoom !== null) {
    parts.push(
      <a key="room" className="activity-source-link" href={`/messages/${linkedRoom}`}>
        项目群
      </a>,
    );
  }

  if (parts.length === 0) {
    return item.taskId === null ? null : (
      <p className="activity-detail">
        <a href={`/tasks/${item.taskId}`}>查看任务 {shortId(item.taskId)}</a>
      </p>
    );
  }

  return (
    <p className="activity-detail">
      {parts.map((part, index) => (
        <span key={index}>
          {index === 0 ? null : ' · '}
          {part}
        </span>
      ))}
      {item.taskId === null ? null : (
        <a className="activity-task-link" href={`/tasks/${item.taskId}`}>
          任务 {shortId(item.taskId)}
        </a>
      )}
    </p>
  );
}

function stringRef(ref: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = ref[key];
  return typeof value === 'string' ? value : null;
}

function statusRef(
  ref: Readonly<Record<string, unknown>>,
  key: string,
): TaskStatus | null {
  const value = ref[key];
  return typeof value === 'string' && value in STATUS_META ? (value as TaskStatus) : null;
}
