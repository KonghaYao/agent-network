import type { NetworkRoomSummary, ProjectSummary } from '@/lib/api/types';
import { getRoomTitle } from '@/features/messages/api';

export type ShellSection = 'projects' | 'messages' | 'tasks' | 'contacts' | 'settings';

export interface ShellOutletContext {
  readonly openNav: () => void;
}

export interface ShellContext {
  readonly section: ShellSection;
  readonly title: string;
  readonly eyebrow: string;
  readonly description: string;
  readonly isProjectRoute: boolean;
  readonly project: ProjectSummary | null;
  readonly room: NetworkRoomSummary | null;
  readonly projectId: string | null;
  readonly roomId: string | null;
}

const FALLBACK: ShellContext = {
  section: 'projects',
  title: '工作空间',
  eyebrow: 'WeBots',
  description: '项目、会话、任务与资料的统一工作空间。',
  isProjectRoute: false,
  project: null,
  room: null,
  projectId: null,
  roomId: null,
};

export function deriveShellContext(
  pathname: string,
  projects: readonly ProjectSummary[],
  rooms: readonly NetworkRoomSummary[],
): ShellContext {
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  const section = segments[0];

  if (section === 'projects') {
    const projectId = segments[1] ?? null;
    const project =
      projectId === null ? null : (projects.find((item) => item.id === projectId) ?? null);
    return {
      ...FALLBACK,
      section: 'projects',
      title: project?.name ?? '项目',
      eyebrow: project === null ? '工作空间' : '项目',
      description: project?.description ?? '项目、任务、资料库与交付回执的统一入口。',
      isProjectRoute: true,
      project,
      projectId,
    };
  }

  if (section === 'messages') {
    const roomId = segments[1] ?? null;
    const room = roomId === null ? null : (rooms.find((item) => item.id === roomId) ?? null);
    return {
      ...FALLBACK,
      section: 'messages',
      title: room === null ? '消息' : getRoomTitle(room),
      eyebrow: room?.kind === 'group' ? '群聊' : room === null ? '工作空间' : '直接消息',
      description:
        room === null
          ? '与人类成员和 Agent 的实时协作。'
          : `${String(room.memberCount)} 位成员 · 消息、提及与投递回执`,
      room,
      roomId,
    };
  }

  if (section === 'tasks') {
    return {
      ...FALLBACK,
      section: 'tasks',
      title: '任务',
      eyebrow: '工作空间',
      description: '跨项目任务、状态泳道与负责人。',
      isProjectRoute: false,
    };
  }

  if (section === 'contacts') {
    return {
      ...FALLBACK,
      section: 'contacts',
      title: '联系人',
      eyebrow: '工作空间',
      description: '人类成员、Agent 与协作关系。',
      isProjectRoute: false,
    };
  }

  if (section === 'settings') {
    return {
      ...FALLBACK,
      section: 'settings',
      title: '设置',
      eyebrow: '账号',
      description: '个人资料、外观与工作空间偏好。',
      isProjectRoute: false,
    };
  }

  return FALLBACK;
}
