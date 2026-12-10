import type {
  MeResponse,
  NetworkContact,
  NetworkRoomSummary,
  ProjectSummary,
  ProjectsResponse,
  RoomsResponse,
} from '@/lib/api/types';
import type {
  EligibleAgent,
  MeetingStatus,
  MeetingSummaryStatus,
  MeetingSummaryStorage,
} from '@/features/meetings/api/types';

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

export const mockMe: MeResponse = {
  user: {
    id: 'user_grok_build',
    displayName: 'Grok Build',
    avatarUrl: null,
  },
  organization: {
    id: 'org_peri',
    name: 'Peri',
    roles: ['owner'],
  },
  organizations: [
    {
      id: 'org_peri',
      name: 'Peri',
      roles: ['owner'],
    },
    {
      id: 'org_labs',
      name: 'Peri Labs',
      roles: ['member'],
    },
  ],
  scopes: ['network:read', 'network:write', 'task:read', 'task:write', 'file:read', 'file:write'],
};

function project(
  id: string,
  name: string,
  description: string,
  status: ProjectSummary['status'],
  role: ProjectSummary['role'],
  memberCount: number,
  updatedMinutes: number,
  createdBy: string,
): ProjectSummary {
  return {
    id,
    organizationId: 'org_peri',
    name,
    description,
    status,
    createdBy,
    membershipGeneration: '3',
    role,
    memberCount,
    createdAt: minutesAgo(updatedMinutes + 4_320),
    updatedAt: minutesAgo(updatedMinutes),
  };
}

export const mockProjects: readonly ProjectSummary[] = [
  project(
    'prj_peri_close',
    'Peri 近端收口',
    '收口 #718 / #719 的 CI、验收记录与合并说明。',
    'active',
    'owner',
    5,
    17,
    'user_grok_build',
  ),
  project(
    'prj_web_next',
    'WeBots WebNext',
    '前端全量重写：工程基线、Shell 与后续业务模块。',
    'active',
    'owner',
    3,
    42,
    'user_grok_build',
  ),
  project(
    'prj_agent_ops',
    'Agent 运行台',
    '运行时、投递回执、故障演练与可观测性。',
    'active',
    'member',
    4,
    180,
    'user_lin_ke',
  ),
  project(
    'prj_docs',
    '协议与文档',
    'MCP、身份、部署与验收文档的持续整理。',
    'archived',
    'member',
    2,
    1_440,
    'user_lin_ke',
  ),
  project(
    'prj_design',
    '设计系统',
    '颜色、间距、组件密度与暗色主题基线。',
    'active',
    'member',
    6,
    2_880,
    'user_chen_mo',
  ),
];

export const mockProjectsResponse: ProjectsResponse = {
  organizationId: 'org_peri',
  projects: mockProjects,
};

export const mockContacts: readonly NetworkContact[] = [
  { userId: 'user_lin_ke', displayName: '林可', kind: 'human' },
  { userId: 'user_chen_mo', displayName: '陈默', kind: 'human' },
  { userId: 'agent_peri', displayName: 'Peri', kind: 'agent' },
  { userId: 'agent_orion', displayName: 'Orion', kind: 'agent' },
];

export const mockRooms: readonly NetworkRoomSummary[] = [
  {
    id: 'room_peri_close',
    organizationId: 'org_peri',
    kind: 'group',
    meeting: null,
    title: 'Peri 近端收口（非 V6）',
    status: 'active',
    headSeq: '128',
    lastMessageSeq: '128',
    lastMessageAt: minutesAgo(4),
    membershipGeneration: '7',
    unreadCount: 0,
    memberCount: 5,
    directPeer: null,
    lastMessagePreview: '两边 CI 都绿了，正在先合 #718。',
    lastMessageSenderName: 'Peri',
    createdAt: minutesAgo(20_160),
  },
  {
    id: 'room_peri_agent',
    organizationId: 'org_peri',
    kind: 'direct',
    meeting: null,
    title: null,
    status: 'active',
    headSeq: '54',
    lastMessageSeq: '54',
    lastMessageAt: minutesAgo(9),
    membershipGeneration: '3',
    unreadCount: 2,
    memberCount: 2,
    directPeer: {
      userId: 'agent_peri',
      displayName: 'Peri',
      kind: 'agent',
    },
    lastMessagePreview: '已更新验收清单，等你确认。',
    lastMessageSenderName: 'Peri',
    createdAt: minutesAgo(10_080),
  },
  {
    id: 'room_web_next',
    organizationId: 'org_peri',
    kind: 'group',
    meeting: null,
    title: 'WebNext 前端重写',
    status: 'active',
    headSeq: '31',
    lastMessageSeq: '31',
    lastMessageAt: minutesAgo(26),
    membershipGeneration: '2',
    unreadCount: 4,
    memberCount: 3,
    directPeer: null,
    lastMessagePreview: 'Shell 截图我已经放到验收目录。',
    lastMessageSenderName: '林可',
    createdAt: minutesAgo(5_760),
  },
  {
    id: 'room_lin_ke',
    organizationId: 'org_peri',
    kind: 'direct',
    meeting: null,
    title: null,
    status: 'active',
    headSeq: '18',
    lastMessageSeq: '18',
    lastMessageAt: minutesAgo(55),
    membershipGeneration: '4',
    unreadCount: 1,
    memberCount: 2,
    directPeer: {
      userId: 'user_lin_ke',
      displayName: '林可',
      kind: 'human',
    },
    lastMessagePreview: '明天的评审我改到 10:30。',
    lastMessageSenderName: '林可',
    createdAt: minutesAgo(8_640),
  },
  {
    id: 'room_design_system',
    organizationId: 'org_peri',
    kind: 'group',
    meeting: null,
    title: '设计系统重写',
    status: 'active',
    headSeq: '76',
    lastMessageSeq: '76',
    lastMessageAt: minutesAgo(180),
    membershipGeneration: '5',
    unreadCount: 0,
    memberCount: 4,
    directPeer: null,
    lastMessagePreview: '暗色 token 需要再对齐一次。',
    lastMessageSenderName: 'Mira',
    createdAt: minutesAgo(43_200),
  },
  {
    id: 'room_ops_agent',
    organizationId: 'org_peri',
    kind: 'direct',
    meeting: null,
    title: null,
    status: 'active',
    headSeq: '9',
    lastMessageSeq: '9',
    lastMessageAt: minutesAgo(1_440),
    membershipGeneration: '1',
    unreadCount: 0,
    memberCount: 2,
    directPeer: {
      userId: 'agent_ops',
      displayName: 'Ops Agent',
      kind: 'agent',
    },
    lastMessagePreview: '部署窗口已确认：周四 21:00。',
    lastMessageSenderName: 'Ops Agent',
    createdAt: minutesAgo(28_800),
  },
  {
    id: 'room_library',
    organizationId: 'org_peri',
    kind: 'group',
    meeting: null,
    title: '资料库整理',
    status: 'active',
    headSeq: '0',
    lastMessageSeq: '0',
    lastMessageAt: null,
    membershipGeneration: '1',
    unreadCount: 0,
    memberCount: 3,
    directPeer: null,
    lastMessagePreview: null,
    lastMessageSenderName: null,
    createdAt: minutesAgo(120),
  },
];

export const mockRoomsResponse: RoomsResponse = {
  rooms: mockRooms,
};

/** Agent candidates grouped by their parent room. Coordinator Agents are excluded. */
export const mockMeetingEligibleAgents: Readonly<Record<string, readonly EligibleAgent[]>> = {
  room_peri_close: [
    { userId: 'agent_peri', displayName: 'Peri' },
    { userId: 'agent_orion', displayName: 'Orion' },
  ],
  room_web_next: [],
  room_design_system: [],
  room_library: [],
};

export interface MockMeetingSeed {
  readonly id: string;
  readonly parentRoomId: string;
  readonly roomId: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly status: MeetingStatus;
  readonly createdByUserId: string;
  readonly createdByName: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly endedByUserId: string | null;
  readonly endedByName: string | null;
  readonly endReason: string | null;
  readonly participantUserIds: readonly string[];
  readonly summaryStatus: MeetingSummaryStatus;
  readonly summaryStorage: MeetingSummaryStorage | null;
  readonly summaryMarkdown: string | null;
}

export const mockMeetingSeeds: readonly MockMeetingSeed[] = [
  {
    id: 'meeting_active_peri',
    parentRoomId: 'room_peri_close',
    roomId: 'room_meeting_active_peri',
    projectId: 'prj_peri_close',
    title: 'Peri 近端收口 · 验收会议',
    status: 'active',
    createdByUserId: 'user_grok_build',
    createdByName: 'Grok Build',
    startedAt: minutesAgo(35),
    endedAt: null,
    endedByUserId: null,
    endedByName: null,
    endReason: null,
    participantUserIds: ['user_grok_build', 'agent_peri', 'agent_orion'],
    summaryStatus: 'pending',
    summaryStorage: null,
    summaryMarkdown: null,
  },
  {
    id: 'meeting_archived_peri',
    parentRoomId: 'room_peri_close',
    roomId: 'room_meeting_archived_peri',
    projectId: 'prj_peri_close',
    title: '发布前回归检查',
    status: 'archived',
    createdByUserId: 'user_grok_build',
    createdByName: 'Grok Build',
    startedAt: minutesAgo(180),
    endedAt: minutesAgo(120),
    endedByUserId: 'user_grok_build',
    endedByName: 'Grok Build',
    endReason: 'manual',
    participantUserIds: ['user_grok_build', 'agent_peri'],
    summaryStatus: 'ready',
    summaryStorage: 'inline',
    summaryMarkdown: '## 结论\n\n- 回归通过\n- 继续观察移动端返回路径',
  },
  {
    id: 'meeting_archived_observer',
    parentRoomId: 'room_peri_close',
    roomId: 'room_meeting_archived_observer',
    projectId: null,
    title: 'Agent 投递复盘',
    status: 'archived',
    createdByUserId: 'user_lin_ke',
    createdByName: '林可',
    startedAt: minutesAgo(300),
    endedAt: minutesAgo(260),
    endedByUserId: 'user_lin_ke',
    endedByName: '林可',
    endReason: 'manual',
    participantUserIds: ['agent_peri', 'agent_orion'],
    summaryStatus: 'ready',
    summaryStorage: 'inline',
    summaryMarkdown: '## 复盘\n\n参与者完成了投递链路检查。',
  },
];
