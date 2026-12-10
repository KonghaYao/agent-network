import type {
  ActivityView,
  DependencyView,
  ProjectDetailView,
  ProjectInvitationView,
  ProjectMemberView,
  ProjectRole,
  ProjectRoomView,
  ProjectView,
  TaskDetailView,
  TaskProgress,
  TaskStatus,
  TaskView,
  TodoStatus,
  TodoView,
} from '@/lib/api/types';
import { mockContacts, mockMe, mockProjects } from './fixtures';

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const CURRENT = {
  userId: mockMe.user.id,
  displayName: mockMe.user.displayName,
  kind: 'human' as const,
};

const LIN_KE = { userId: 'user_lin_ke', displayName: '林可', kind: 'human' as const };
const CHEN_MO = { userId: 'user_chen_mo', displayName: '陈默', kind: 'human' as const };
const MIRA = { userId: 'user_mira', displayName: 'Mira', kind: 'human' as const };
const PERI = { userId: 'agent_peri', displayName: 'Peri', kind: 'agent' as const };
const ORION = { userId: 'agent_orion', displayName: 'Orion', kind: 'agent' as const };
const OPS = { userId: 'agent_ops', displayName: 'Ops Agent', kind: 'agent' as const };

const DIRECTORY = new Map<
  string,
  { readonly displayName: string; readonly kind: 'human' | 'agent' }
>([
  [mockMe.user.id, { displayName: mockMe.user.displayName, kind: 'human' }],
  ...mockContacts.map(
    (contact) =>
      [contact.userId, { displayName: contact.displayName, kind: contact.kind }] as const,
  ),
]);

const MEMBERS_BY_PROJECT: Readonly<Record<string, readonly ProjectMemberView[]>> = {
  prj_peri_close: [
    { ...CURRENT, role: 'owner', joinedAt: minutesAgo(4_320) },
    { ...LIN_KE, role: 'admin', joinedAt: minutesAgo(4_200) },
    { ...CHEN_MO, role: 'member', joinedAt: minutesAgo(4_100) },
    { ...PERI, role: 'member', joinedAt: minutesAgo(3_900) },
    { ...ORION, role: 'viewer', joinedAt: minutesAgo(3_000) },
  ],
  prj_web_next: [
    { ...CURRENT, role: 'owner', joinedAt: minutesAgo(2_880) },
    { ...LIN_KE, role: 'member', joinedAt: minutesAgo(2_700) },
    { ...CHEN_MO, role: 'viewer', joinedAt: minutesAgo(2_000) },
  ],
  prj_agent_ops: [
    { ...LIN_KE, role: 'owner', joinedAt: minutesAgo(5_000) },
    { ...CURRENT, role: 'member', joinedAt: minutesAgo(2_400) },
    { ...CHEN_MO, role: 'admin', joinedAt: minutesAgo(2_300) },
    { ...OPS, role: 'member', joinedAt: minutesAgo(1_500) },
  ],
  prj_docs: [
    { ...LIN_KE, role: 'owner', joinedAt: minutesAgo(9_000) },
    { ...CURRENT, role: 'member', joinedAt: minutesAgo(4_000) },
  ],
  prj_design: [
    { ...CHEN_MO, role: 'owner', joinedAt: minutesAgo(12_000) },
    { ...LIN_KE, role: 'admin', joinedAt: minutesAgo(11_000) },
    { ...MIRA, role: 'member', joinedAt: minutesAgo(10_000) },
    { ...CURRENT, role: 'member', joinedAt: minutesAgo(9_000) },
    { ...PERI, role: 'member', joinedAt: minutesAgo(8_000) },
    { ...ORION, role: 'viewer', joinedAt: minutesAgo(7_000) },
  ],
};

function roomsForProject(projectId: string): readonly ProjectRoomView[] {
  if (projectId === 'prj_peri_close') {
    return [
      {
        roomId: 'room_peri_close',
        roomKind: 'group',
        title: 'Peri 近端收口（非 V6）',
        linkedAt: minutesAgo(4_000),
      },
    ];
  }
  if (projectId === 'prj_web_next') {
    return [
      {
        roomId: 'room_web_next',
        roomKind: 'group',
        title: 'WebNext 前端重写',
        linkedAt: minutesAgo(2_600),
      },
    ];
  }
  return [];
}

function task(input: {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly assignee: { readonly userId: string; readonly displayName: string } | null;
  readonly minutes: number;
  readonly sourceRoom?: { readonly roomId: string; readonly title: string };
  readonly blockedReason?: string;
  readonly closedReason?: string;
}): TaskView {
  return {
    id: input.id,
    projectId: input.projectId,
    projectName: input.projectName,
    title: input.title,
    description: null,
    status: input.status,
    createdBy: CURRENT.userId,
    assigneeUserId: input.assignee?.userId ?? null,
    assigneeDisplayName: input.assignee?.displayName ?? null,
    sourceRoomId: input.sourceRoom?.roomId ?? null,
    sourceRoomTitle: input.sourceRoom?.title ?? null,
    sourceMessageId: null,
    sourceHidden: false,
    personalHidden: false,
    resultSummary: null,
    resultFileRefId: null,
    blockedReason: input.blockedReason ?? null,
    closedReason: input.closedReason ?? null,
    sortKey: `a${String(10_000 - input.minutes)}`,
    revision: '1',
    assignmentRevision: '1',
    createdAt: minutesAgo(input.minutes + 60),
    updatedAt: minutesAgo(input.minutes),
    closedAt:
      input.status === 'closed' || input.status === 'done' ? minutesAgo(input.minutes) : null,
    progress: null,
    todos: [],
    todoCount: 0,
    doneTodoCount: 0,
  };
}

const TASKS_BY_PROJECT: Readonly<Record<string, readonly TaskView[]>> = {
  prj_peri_close: [
    task({
      id: 'task_migration_list',
      projectId: 'prj_peri_close',
      projectName: 'Peri 近端收口',
      title: '整理迁移清单',
      status: 'running',
      assignee: LIN_KE,
      minutes: 11,
      sourceRoom: { roomId: 'room_peri_close', title: 'Peri 近端收口（非 V6）' },
    }),
    task({
      id: 'task_acceptance_shots',
      projectId: 'prj_peri_close',
      projectName: 'Peri 近端收口',
      title: '补齐验收截图',
      status: 'pending',
      assignee: CHEN_MO,
      minutes: 28,
    }),
    task({
      id: 'task_close_old_ticket',
      projectId: 'prj_peri_close',
      projectName: 'Peri 近端收口',
      title: '关闭旧工单',
      status: 'done',
      assignee: CURRENT,
      minutes: 70,
    }),
    task({
      id: 'task_contract_review',
      projectId: 'prj_peri_close',
      projectName: 'Peri 近端收口',
      title: '数据保留条款复核',
      status: 'blocked',
      assignee: CURRENT,
      minutes: 55,
      blockedReason: '等待法务确认数据保留条款，确认后补验收说明。',
    }),
    task({
      id: 'task_release_notes',
      projectId: 'prj_peri_close',
      projectName: 'Peri 近端收口',
      title: '整理 #718 发布说明',
      status: 'closed',
      assignee: null,
      minutes: 240,
      closedReason: '已并入发布说明汇总，单条任务不再跟进。',
    }),
  ],
  prj_web_next: [
    task({
      id: 'task_message_timeline',
      projectId: 'prj_web_next',
      projectName: 'WeBots WebNext',
      title: '拆分消息时间线',
      status: 'pending',
      assignee: LIN_KE,
      minutes: 40,
    }),
    task({
      id: 'task_member_tests',
      projectId: 'prj_web_next',
      projectName: 'WeBots WebNext',
      title: '补项目成员页测试',
      status: 'running',
      assignee: CURRENT,
      minutes: 15,
    }),
  ],
  prj_agent_ops: [
    task({
      id: 'task_delivery_drill',
      projectId: 'prj_agent_ops',
      projectName: 'Agent 运行台',
      title: '投递回执故障演练',
      status: 'blocked',
      assignee: CHEN_MO,
      minutes: 120,
      blockedReason: '等待故障演练维护窗口，窗口确认后继续。',
    }),
  ],
};

interface TaskDetailSeed {
  readonly todos?: readonly { readonly title: string; readonly status: TodoStatus }[];
  readonly dependsOn?: readonly string[];
}

const TASK_DETAIL_SEEDS: Readonly<Record<string, TaskDetailSeed>> = {
  task_migration_list: {
    todos: [
      { title: '整理两端差异清单', status: 'done' },
      { title: '与 QA 对齐回归范围', status: 'pending' },
    ],
  },
  task_acceptance_shots: {
    todos: [
      { title: '补充桌面端截图', status: 'pending' },
      { title: '补充移动端截图', status: 'pending' },
    ],
    dependsOn: ['task_migration_list'],
  },
  task_close_old_ticket: {
    todos: [
      { title: '归档旧工单', status: 'done' },
      { title: '通知相关人', status: 'done' },
    ],
  },
  task_contract_review: {
    todos: [
      { title: '确认数据保留条款', status: 'blocked' },
      { title: '补验收说明', status: 'pending' },
    ],
  },
  task_release_notes: {
    todos: [{ title: '合并发布说明', status: 'done' }],
  },
  task_message_timeline: {
    todos: [{ title: '拆分虚拟列表时间线', status: 'pending' }],
  },
  task_member_tests: {
    todos: [
      { title: '覆盖邀请失败重试', status: 'pending' },
      { title: '覆盖只读权限', status: 'done' },
    ],
  },
  task_delivery_drill: {
    todos: [{ title: '准备演练脚本', status: 'done' }],
    dependsOn: [],
  },
};

function buildTaskDetail(
  base: TaskView,
  siblings: readonly TaskView[],
  projectRole: ProjectRole,
): TaskDetailView {
  const seed = TASK_DETAIL_SEEDS[base.id] ?? {};
  const todos: TodoView[] = (seed.todos ?? []).map((todo, index) => ({
    id: `todo_${base.id}_${String(index + 1)}`,
    taskId: base.id,
    title: todo.title,
    status: todo.status,
    assigneeUserId: base.assigneeUserId,
    assigneeDisplayName: base.assigneeDisplayName,
    createdBy: base.createdBy,
    sortKey: `a${String(index)}`,
    revision: '1',
    blockedReason: todo.status === 'blocked' ? '等待上游确认' : null,
    closedReason: todo.status === 'closed' ? '已关闭' : null,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    closedAt: todo.status === 'done' || todo.status === 'closed' ? base.updatedAt : null,
  }));
  const done = todos.filter((todo) => todo.status === 'done').length;
  const progress: TaskProgress | null =
    todos.length === 0
      ? null
      : { total: todos.length, done, percent: Math.round((done / todos.length) * 100) };

  const dependsOn: DependencyView[] = (seed.dependsOn ?? []).flatMap((dependencyId) => {
    const dependency = siblings.find((item) => item.id === dependencyId);
    if (dependency === undefined) return [];
    return [
      {
        taskId: base.id,
        dependsOnTaskId: dependency.id,
        dependsOnTitle: dependency.title,
        dependsOnStatus: dependency.status,
        createdAt: base.createdAt,
      },
    ];
  });

  return {
    ...base,
    todos,
    dependsOn,
    projectRole,
    progress,
    todoCount: todos.length,
    doneTodoCount: done,
  };
}

const ACTIVITY_BY_PROJECT: Readonly<Record<string, readonly ActivityView[]>> = {
  prj_peri_close: [
    {
      id: 'act_1',
      projectId: 'prj_peri_close',
      taskId: 'task_migration_list',
      actorUserId: LIN_KE.userId,
      actorDisplayName: LIN_KE.displayName,
      action: 'board.task.updated',
      ref: { title: '整理迁移清单', fromStatus: 'pending', status: 'running' },
      createdAt: minutesAgo(11),
    },
    {
      id: 'act_2',
      projectId: 'prj_peri_close',
      taskId: null,
      actorUserId: CURRENT.userId,
      actorDisplayName: CURRENT.displayName,
      action: 'project.member.invited',
      ref: { userId: 'agent_orion', role: 'viewer' },
      createdAt: minutesAgo(90),
    },
    {
      id: 'act_3',
      projectId: 'prj_peri_close',
      taskId: 'task_close_old_ticket',
      actorUserId: CHEN_MO.userId,
      actorDisplayName: CHEN_MO.displayName,
      action: 'board.task.completed',
      ref: { title: '关闭旧工单' },
      createdAt: minutesAgo(180),
    },
    {
      id: 'act_4',
      projectId: 'prj_peri_close',
      taskId: null,
      actorUserId: CURRENT.userId,
      actorDisplayName: CURRENT.displayName,
      action: 'project.created',
      ref: { title: 'Peri 近端收口' },
      createdAt: minutesAgo(4_320),
    },
  ],
  prj_web_next: [
    {
      id: 'act_w_1',
      projectId: 'prj_web_next',
      taskId: 'task_member_tests',
      actorUserId: CURRENT.userId,
      actorDisplayName: CURRENT.displayName,
      action: 'board.task.created',
      ref: { title: '补项目成员页测试' },
      createdAt: minutesAgo(120),
    },
  ],
};

interface MockProjectState {
  projects: ProjectView[];
  members: Map<string, ProjectMemberView[]>;
  invitations: Map<string, ProjectInvitationView[]>;
  activity: Map<string, ActivityView[]>;
  tasks: Map<string, TaskDetailView[]>;
  rooms: Map<string, ProjectRoomView[]>;
}

let state: MockProjectState = createInitialState();

function cloneProjects(): ProjectView[] {
  return mockProjects.map((project) => ({ ...project }));
}

function cloneMembers(projectId: string): ProjectMemberView[] {
  return (MEMBERS_BY_PROJECT[projectId] ?? []).map((member) => ({ ...member }));
}

function cloneActivity(projectId: string): ActivityView[] {
  return (ACTIVITY_BY_PROJECT[projectId] ?? []).map((item) => ({
    ...item,
    ref: { ...item.ref },
  }));
}

function cloneTasks(projectId: string, members: readonly ProjectMemberView[]): TaskDetailView[] {
  const base = (TASKS_BY_PROJECT[projectId] ?? []).map((item) => ({ ...item }));
  const role = members.find((member) => member.userId === CURRENT.userId)?.role ?? 'viewer';
  return base.map((item) => buildTaskDetail(item, base, role));
}

function createInitialState(): MockProjectState {
  const projects = cloneProjects();
  const members = new Map<string, ProjectMemberView[]>();
  const invitations = new Map<string, ProjectInvitationView[]>();
  const activity = new Map<string, ActivityView[]>();
  const tasks = new Map<string, TaskDetailView[]>();
  const rooms = new Map<string, ProjectRoomView[]>();

  for (const project of projects) {
    const projectMembers = cloneMembers(project.id);
    members.set(project.id, projectMembers);
    invitations.set(project.id, []);
    activity.set(project.id, cloneActivity(project.id));
    tasks.set(project.id, cloneTasks(project.id, projectMembers));
    rooms.set(project.id, [...roomsForProject(project.id)]);
  }

  return { projects, members, invitations, activity, tasks, rooms };
}

export function resetProjectState(): void {
  state = createInitialState();
}

export function listMockProjects(): readonly ProjectView[] {
  return state.projects;
}

export function getMockProjectDetail(projectId: string): ProjectDetailView | null {
  const project = state.projects.find((item) => item.id === projectId);
  if (project === undefined) return null;
  return {
    project,
    members: state.members.get(projectId) ?? [],
    rooms: state.rooms.get(projectId) ?? [],
  };
}

export interface MockProjectError {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly details?: readonly { readonly field?: string; readonly reason: string }[];
}

function error(
  status: number,
  code: string,
  message: string,
  details?: readonly { readonly field?: string; readonly reason: string }[],
): MockProjectError {
  return details === undefined ? { status, code, message } : { status, code, message, details };
}

function isError(value: unknown): value is MockProjectError {
  return typeof value === 'object' && value !== null && 'code' in value && 'status' in value;
}

function syncMemberCount(projectId: string): void {
  const count = state.members.get(projectId)?.length ?? 0;
  state.projects = state.projects.map((project) =>
    project.id === projectId ? { ...project, memberCount: count } : project,
  );
}

export function createMockProject(input: {
  readonly name: string;
  readonly description?: string | null;
  readonly memberUserIds?: readonly string[];
  readonly createGroup?: {
    readonly title?: string | null;
    readonly memberUserIds?: readonly string[];
  };
}): ProjectDetailView {
  const timestamp = new Date().toISOString();
  const projectId = `prj_${String(Date.now())}`;
  const selectedMemberIds = [
    ...new Set((input.memberUserIds ?? []).filter((id) => id !== CURRENT.userId)),
  ];
  const members: ProjectMemberView[] = [
    { ...CURRENT, role: 'owner', joinedAt: timestamp },
    ...selectedMemberIds.map((userId) => ({
      userId,
      displayName: DIRECTORY.get(userId)?.displayName ?? userId,
      kind: DIRECTORY.get(userId)?.kind ?? ('human' as const),
      role: 'member' as const,
      joinedAt: timestamp,
    })),
  ];
  const project: ProjectView = {
    id: projectId,
    organizationId: 'org_peri',
    name: input.name,
    description: input.description ?? null,
    status: 'active',
    createdBy: CURRENT.userId,
    membershipGeneration: '1',
    role: 'owner',
    memberCount: members.length,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const rooms: ProjectRoomView[] =
    input.createGroup === undefined
      ? []
      : [
          {
            roomId: `room_${projectId}`,
            roomKind: 'group',
            title: input.createGroup.title?.trim() || input.name,
            linkedAt: timestamp,
          },
        ];
  state.projects = [project, ...state.projects];
  state.members.set(project.id, members);
  state.invitations.set(project.id, []);
  state.activity.set(project.id, [
    {
      id: `act_${String(Date.now())}`,
      projectId: project.id,
      taskId: null,
      actorUserId: CURRENT.userId,
      actorDisplayName: CURRENT.displayName,
      action: 'project.created',
      ref: { title: project.name },
      createdAt: timestamp,
    },
    ...(rooms.length === 0
      ? []
      : [
          {
            id: `act_room_${String(Date.now())}`,
            projectId: project.id,
            taskId: null,
            actorUserId: CURRENT.userId,
            actorDisplayName: CURRENT.displayName,
            action: 'project.room.linked',
            ref: { roomId: rooms[0]?.roomId, created: true },
            createdAt: timestamp,
          },
        ]),
  ]);
  state.tasks.set(project.id, []);
  state.rooms.set(project.id, rooms);
  return { project, members, rooms };
}

export function updateMockMemberRole(
  projectId: string,
  userId: string,
  role: ProjectRole,
): ProjectMemberView | MockProjectError {
  const detail = getMockProjectDetail(projectId);
  if (detail === null) return error(404, 'NOT_FOUND', 'Project not found');
  const members = state.members.get(projectId) ?? [];
  const target = members.find((member) => member.userId === userId);
  if (target === undefined) return error(404, 'NOT_FOUND', 'Member not found');
  const actor = members.find((member) => member.userId === CURRENT.userId);
  const actorRole = actor?.role ?? detail.project.role;
  if (actorRole !== 'owner' && actorRole !== 'admin') {
    return error(403, 'FORBIDDEN', 'Only a project owner or admin can change roles');
  }
  if (actorRole === 'admin' && (target.role === 'owner' || role === 'owner' || role === 'admin')) {
    return error(403, 'FORBIDDEN', 'Only a project owner can change owner or admin roles');
  }
  if (target.role === 'owner' && role !== 'owner') {
    const owners = members.filter((member) => member.role === 'owner').length;
    if (owners <= 1) return error(409, 'CONFLICT', 'A project must keep at least one owner');
  }
  const updated = { ...target, role };
  state.members.set(
    projectId,
    members.map((member) => (member.userId === userId ? updated : member)),
  );
  state.projects = state.projects.map((item) =>
    item.id === projectId ? { ...item, updatedAt: new Date().toISOString() } : item,
  );
  state.activity.set(projectId, [
    {
      id: `act_${String(Date.now())}`,
      projectId,
      taskId: null,
      actorUserId: CURRENT.userId,
      actorDisplayName: CURRENT.displayName,
      action: 'project.member.role_changed',
      ref: { userId, role },
      createdAt: new Date().toISOString(),
    },
    ...(state.activity.get(projectId) ?? []),
  ]);
  return updated;
}

export function removeMockMember(
  projectId: string,
  userId: string,
): { ok: true } | MockProjectError {
  const detail = getMockProjectDetail(projectId);
  if (detail === null) return error(404, 'NOT_FOUND', 'Project not found');
  const members = state.members.get(projectId) ?? [];
  const target = members.find((member) => member.userId === userId);
  if (target === undefined) return error(404, 'NOT_FOUND', 'Member not found');
  const actor = members.find((member) => member.userId === CURRENT.userId);
  const actorRole = actor?.role ?? detail.project.role;
  if (actorRole !== 'owner' && actorRole !== 'admin') {
    return error(403, 'FORBIDDEN', 'Only a project owner or admin can remove members');
  }
  if (target.role === 'owner') {
    if (actorRole !== 'owner') {
      return error(403, 'FORBIDDEN', 'Only a project owner can remove an owner');
    }
    const owners = members.filter((member) => member.role === 'owner').length;
    if (owners <= 1) return error(409, 'CONFLICT', 'A project must keep at least one owner');
  }
  if (actorRole === 'admin' && (target.role === 'owner' || target.role === 'admin')) {
    return error(403, 'FORBIDDEN', 'Only a project owner can remove an owner or admin');
  }
  state.members.set(
    projectId,
    members.filter((member) => member.userId !== userId),
  );
  syncMemberCount(projectId);
  state.activity.set(projectId, [
    {
      id: `act_${String(Date.now())}`,
      projectId,
      taskId: null,
      actorUserId: CURRENT.userId,
      actorDisplayName: CURRENT.displayName,
      action: 'project.member.removed',
      ref: { userId },
      createdAt: new Date().toISOString(),
    },
    ...(state.activity.get(projectId) ?? []),
  ]);
  return { ok: true };
}

export function inviteMockMember(
  projectId: string,
  inviteeUserId: string,
  role: ProjectRole,
): ProjectInvitationView | MockProjectError {
  const detail = getMockProjectDetail(projectId);
  if (detail === null) return error(404, 'NOT_FOUND', 'Project not found');
  const members = state.members.get(projectId) ?? [];
  const actor = members.find((member) => member.userId === CURRENT.userId);
  const actorRole = actor?.role ?? detail.project.role;
  if (actorRole !== 'owner' && actorRole !== 'admin') {
    return error(403, 'FORBIDDEN', 'Only a project owner or admin can invite members');
  }
  if (actorRole === 'admin' && (role === 'owner' || role === 'admin')) {
    return error(403, 'FORBIDDEN', 'Only a project owner can grant owner or admin');
  }
  if (inviteeUserId === CURRENT.userId) {
    return error(400, 'INVALID_ARGUMENT', 'A project member cannot invite themselves');
  }
  if (members.some((member) => member.userId === inviteeUserId)) {
    return error(409, 'CONFLICT', 'The user is already an active project member');
  }
  const invitations = state.invitations.get(projectId) ?? [];
  if (
    invitations.some(
      (invitation) => invitation.inviteeUserId === inviteeUserId && invitation.status === 'pending',
    )
  ) {
    return error(409, 'CONFLICT', 'An invitation is already pending for this user');
  }
  const person = [...mockContacts, CURRENT].find((item) => item.userId === inviteeUserId);
  const invitation: ProjectInvitationView = {
    id: `inv_${String(Date.now())}`,
    projectId,
    inviterUserId: CURRENT.userId,
    inviterDisplayName: CURRENT.displayName,
    inviteeUserId,
    inviteeDisplayName: person?.displayName ?? inviteeUserId.slice(0, 8),
    role,
    status: 'pending',
    createdAt: new Date().toISOString(),
    expiresAt: minutesAgo(-10_080),
  };
  state.invitations.set(projectId, [invitation, ...invitations]);
  state.activity.set(projectId, [
    {
      id: `act_${String(Date.now())}`,
      projectId,
      taskId: null,
      actorUserId: CURRENT.userId,
      actorDisplayName: CURRENT.displayName,
      action: 'project.member.invited',
      ref: { userId: inviteeUserId, role },
      createdAt: new Date().toISOString(),
    },
    ...(state.activity.get(projectId) ?? []),
  ]);
  return invitation;
}

export function listMockInvitations(projectId: string): readonly ProjectInvitationView[] {
  return state.invitations.get(projectId) ?? [];
}

export function acceptMockInvitation(
  projectId: string,
  invitationId: string,
): ProjectMemberView | MockProjectError {
  const invitations = state.invitations.get(projectId) ?? [];
  const invitation = invitations.find((item) => item.id === invitationId);
  if (invitation === undefined) return error(404, 'NOT_FOUND', 'Invitation not found');
  if (invitation.status !== 'pending') {
    return error(409, 'CONFLICT', 'The invitation has already been handled');
  }
  const now = new Date().toISOString();
  state.invitations.set(
    projectId,
    invitations.map((item) => (item.id === invitationId ? { ...item, status: 'accepted' } : item)),
  );
  const member: ProjectMemberView = {
    userId: invitation.inviteeUserId,
    displayName: invitation.inviteeDisplayName,
    kind: 'human',
    role: invitation.role,
    joinedAt: now,
  };
  state.members.set(projectId, [...(state.members.get(projectId) ?? []), member]);
  syncMemberCount(projectId);
  return member;
}

export function listMockActivity(projectId: string): readonly ActivityView[] {
  return state.activity.get(projectId) ?? [];
}

export function listMockTasks(
  projectId: string,
  filters: {
    readonly status?: TaskStatus;
    readonly assigneeUserId?: string;
    readonly roomId?: string;
  } = {},
  limit = 200,
): readonly TaskView[] {
  return (state.tasks.get(projectId) ?? [])
    .filter(
      (task) =>
        !task.personalHidden &&
        (filters.status === undefined || task.status === filters.status) &&
        (filters.assigneeUserId === undefined || task.assigneeUserId === filters.assigneeUserId) &&
        (filters.roomId === undefined || task.sourceRoomId === filters.roomId),
    )
    .sort((left, right) => left.sortKey.localeCompare(right.sortKey))
    .slice(0, limit)
    .map(toTaskView);
}

export function listMockMyTasks(input: {
  readonly filter: 'assigned' | 'created';
  readonly status?: TaskStatus;
  readonly limit?: number;
}): readonly TaskView[] {
  const all = [...state.tasks.values()].flat();
  return all
    .filter(
      (task) =>
        !task.personalHidden &&
        (input.filter === 'assigned'
          ? task.assigneeUserId === CURRENT.userId
          : task.createdBy === CURRENT.userId) &&
        (input.status === undefined || task.status === input.status),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, input.limit ?? 200)
    .map(toTaskView);
}

export function getMockTaskDetail(taskId: string): TaskDetailView | null {
  const record = findTaskRecord(taskId);
  return record === null ? null : (state.tasks.get(record.projectId)?.[record.index] ?? null);
}

export interface MockCreateTaskInput {
  readonly title: string;
  readonly description?: string | null;
  readonly assigneeUserId?: string | null;
  readonly sourceRoomId?: string | null;
  readonly todos?: readonly { readonly title: string }[];
}

export function createMockTask(
  projectId: string,
  input: MockCreateTaskInput,
): TaskDetailView | MockProjectError {
  const detail = getMockProjectDetail(projectId);
  if (detail === null) return error(404, 'NOT_FOUND', 'Project not found');
  if (detail.project.role === 'viewer') {
    return error(403, 'FORBIDDEN', 'Project viewers cannot create tasks');
  }
  const title = input.title.trim();
  if (title.length === 0 || title.length > 200) {
    return error(400, 'INVALID_ARGUMENT', 'title must be 1-200 characters');
  }
  const assigneeUserId = input.assigneeUserId ?? null;
  const member =
    assigneeUserId === null
      ? undefined
      : detail.members.find((item) => item.userId === assigneeUserId);
  if (assigneeUserId !== null && member === undefined) {
    return error(409, 'TARGET_INVALID', 'Assignee must be an active project member');
  }
  const sourceRoomId = input.sourceRoomId ?? null;
  const room =
    sourceRoomId === null ? undefined : detail.rooms.find((item) => item.roomId === sourceRoomId);
  if (sourceRoomId !== null && room === undefined) {
    return error(409, 'TARGET_INVALID', 'Source room must be linked to the project');
  }
  const now = new Date().toISOString();
  const taskId = `task_${crypto.randomUUID().slice(0, 8)}`;
  const todos: TodoView[] = (input.todos ?? []).slice(0, 50).map((todo, index) => ({
    id: `todo_${taskId}_${String(index + 1)}`,
    taskId,
    title: todo.title,
    status: 'pending',
    assigneeUserId,
    assigneeDisplayName: member?.displayName ?? null,
    createdBy: CURRENT.userId,
    sortKey: `a${String(index)}`,
    revision: '1',
    blockedReason: null,
    closedReason: null,
    createdAt: now,
    updatedAt: now,
    closedAt: null,
  }));
  const created: TaskDetailView = {
    id: taskId,
    projectId,
    projectName: detail.project.name,
    title,
    description: input.description ?? null,
    status: 'pending',
    createdBy: CURRENT.userId,
    assigneeUserId,
    assigneeDisplayName: member?.displayName ?? null,
    sourceRoomId,
    sourceRoomTitle: room?.title ?? null,
    sourceMessageId: null,
    sourceHidden: false,
    personalHidden: false,
    resultSummary: null,
    resultFileRefId: null,
    blockedReason: null,
    closedReason: null,
    sortKey: `a${String(Date.now())}`,
    revision: '1',
    assignmentRevision: '1',
    createdAt: now,
    updatedAt: now,
    closedAt: null,
    progress: todos.length === 0 ? null : { total: todos.length, done: 0, percent: 0 },
    todoCount: todos.length,
    doneTodoCount: 0,
    todos,
    dependsOn: [],
    projectRole: detail.project.role,
  };
  state.tasks.set(projectId, [created, ...(state.tasks.get(projectId) ?? [])]);
  appendMockActivity(projectId, taskId, 'board.task.created', { title });
  return created;
}

export interface MockUpdateTaskInput {
  readonly revision: string;
  readonly title?: string;
  readonly description?: string | null;
  readonly status?: TaskStatus;
  readonly assigneeUserId?: string | null;
  readonly blockedReason?: string | null;
  readonly closedReason?: string | null;
  readonly expectedAssignmentRevision?: string;
}

export function updateMockTask(
  taskId: string,
  input: MockUpdateTaskInput,
): TaskDetailView | MockProjectError {
  const record = findTaskRecord(taskId);
  if (record === null) return error(404, 'NOT_FOUND', 'Task not found');
  const task = record.task;
  if (
    input.expectedAssignmentRevision !== undefined &&
    input.expectedAssignmentRevision !== task.assignmentRevision
  ) {
    return error(409, 'STALE_REVISION', 'The assignment changed; reload before retrying');
  }
  if (!isMockTaskWriter(task)) {
    return error(403, 'FORBIDDEN', 'Current role cannot update this task');
  }
  if (input.revision !== task.revision) {
    return error(409, 'STALE_REVISION', 'The record changed; reload before retrying');
  }
  const nextStatus = input.status ?? task.status;
  if (nextStatus !== task.status) {
    if (!MOCK_TRANSITIONS[task.status].includes(nextStatus)) {
      return error(409, 'CONFLICT', `Cannot move ${task.status} task directly to ${nextStatus}`);
    }
    if (nextStatus === 'done') {
      if (task.todos.some((todo) => todo.status !== 'done')) {
        return error(409, 'CONFLICT', 'All todos must be done before completing the task', [
          { field: 'todos', reason: 'unfinished_todos' },
        ]);
      }
      if (task.dependsOn.some((dependency) => dependency.dependsOnStatus !== 'done')) {
        return error(409, 'CONFLICT', 'Dependencies must be done before completing the task', [
          { field: 'dependencies', reason: 'unmet_dependencies' },
        ]);
      }
    }
  }
  if (nextStatus === 'blocked' && (input.blockedReason ?? task.blockedReason ?? '').trim() === '') {
    return error(400, 'INVALID_ARGUMENT', 'A blocked reason is required');
  }
  if (nextStatus === 'closed' && (input.closedReason ?? task.closedReason ?? '').trim() === '') {
    return error(400, 'INVALID_ARGUMENT', 'A closed reason is required');
  }

  const nextAssignee =
    input.assigneeUserId === undefined ? task.assigneeUserId : input.assigneeUserId;
  if (nextAssignee !== null && nextAssignee !== task.assigneeUserId) {
    const detail = getMockProjectDetail(task.projectId);
    const member = detail?.members.find((item) => item.userId === nextAssignee);
    if (member === undefined) {
      return error(409, 'TARGET_INVALID', 'Assignee must be an active project member');
    }
  }
  const assigneeChanged = nextAssignee !== task.assigneeUserId;
  const terminalChanged =
    (nextStatus === 'done' || nextStatus === 'closed') !==
    (task.status === 'done' || task.status === 'closed');
  const now = new Date().toISOString();
  const updated: TaskDetailView = {
    ...task,
    title: input.title === undefined ? task.title : input.title.trim(),
    description:
      input.description === undefined
        ? task.description
        : input.description === null || input.description.trim() === ''
          ? null
          : input.description,
    status: nextStatus,
    assigneeUserId: nextAssignee,
    assigneeDisplayName:
      nextAssignee === task.assigneeUserId
        ? task.assigneeDisplayName
        : nextAssignee === null
          ? null
          : (getMockProjectDetail(task.projectId)?.members.find(
              (item) => item.userId === nextAssignee,
            )?.displayName ?? null),
    blockedReason: nextStatus === 'blocked' ? (input.blockedReason ?? task.blockedReason) : null,
    closedReason: nextStatus === 'closed' ? (input.closedReason ?? task.closedReason) : null,
    closedAt: nextStatus === 'done' || nextStatus === 'closed' ? (task.closedAt ?? now) : null,
    revision: String(Number(task.revision) + 1),
    assignmentRevision:
      assigneeChanged || terminalChanged
        ? String(Number(task.assignmentRevision) + 1)
        : task.assignmentRevision,
    updatedAt: now,
  };
  replaceMockTask(record.projectId, record.index, updated);
  appendMockActivity(record.projectId, taskId, taskActionFor(updated), {
    title: updated.title,
    fromStatus: task.status,
    status: updated.status,
  });
  return updated;
}

export function setMockTaskHidden(
  taskId: string,
  hidden: boolean,
): TaskDetailView | MockProjectError {
  const record = findTaskRecord(taskId);
  if (record === null) return error(404, 'NOT_FOUND', 'Task not found');
  const updated: TaskDetailView = {
    ...record.task,
    personalHidden: hidden,
    updatedAt: new Date().toISOString(),
  };
  replaceMockTask(record.projectId, record.index, updated);
  return updated;
}

export function createMockTodo(
  taskId: string,
  input: { readonly title: string; readonly assigneeUserId?: string | null },
): TodoView | MockProjectError {
  const record = findTaskRecord(taskId);
  if (record === null) return error(404, 'NOT_FOUND', 'Task not found');
  if (isMockTerminal(record.task.status)) {
    return error(409, 'CONFLICT', 'Cannot add todos to a terminal task');
  }
  if (!isMockTaskWriter(record.task)) {
    return error(403, 'FORBIDDEN', 'Current role cannot add todos');
  }
  const title = input.title.trim();
  if (title.length === 0) return error(400, 'INVALID_ARGUMENT', 'title is required');
  const assigneeUserId = input.assigneeUserId ?? null;
  const member =
    assigneeUserId === null
      ? undefined
      : getMockProjectDetail(record.projectId)?.members.find(
          (item) => item.userId === assigneeUserId,
        );
  if (assigneeUserId !== null && member === undefined) {
    return error(409, 'TARGET_INVALID', 'Todo assignee must be a project member');
  }
  const now = new Date().toISOString();
  const todo: TodoView = {
    id: `todo_${crypto.randomUUID().slice(0, 8)}`,
    taskId,
    title,
    status: 'pending',
    assigneeUserId,
    assigneeDisplayName: member?.displayName ?? null,
    createdBy: CURRENT.userId,
    sortKey: `a${String(record.task.todos.length)}`,
    revision: '1',
    blockedReason: null,
    closedReason: null,
    createdAt: now,
    updatedAt: now,
    closedAt: null,
  };
  const updated = withMockTodos(record.task, [...record.task.todos, todo], now);
  replaceMockTask(record.projectId, record.index, updated);
  appendMockActivity(record.projectId, taskId, 'board.todo.created', { title });
  return todo;
}

export interface MockUpdateTodoInput {
  readonly revision: string;
  readonly title?: string;
  readonly status?: TodoStatus;
  readonly assigneeUserId?: string | null;
}

export function updateMockTodo(
  taskId: string,
  todoId: string,
  input: MockUpdateTodoInput,
): TodoView | MockProjectError {
  const record = findTaskRecord(taskId);
  if (record === null) return error(404, 'NOT_FOUND', 'Task not found');
  if (isMockTerminal(record.task.status)) {
    return error(409, 'CONFLICT', 'Cannot update todos on a terminal task');
  }
  const todo = record.task.todos.find((item) => item.id === todoId);
  if (todo === undefined) return error(404, 'NOT_FOUND', 'Todo not found');
  if (!isMockTodoWriter(record.task, todo)) {
    return error(403, 'FORBIDDEN', 'Current role cannot update this todo');
  }
  if (input.revision !== todo.revision) {
    return error(409, 'STALE_REVISION', 'The todo changed; reload before retrying');
  }
  const nextStatus = input.status ?? todo.status;
  if (nextStatus !== todo.status && !MOCK_TRANSITIONS[todo.status].includes(nextStatus)) {
    return error(409, 'CONFLICT', `Cannot move ${todo.status} todo directly to ${nextStatus}`);
  }
  const now = new Date().toISOString();
  const updatedTodo: TodoView = {
    ...todo,
    title: input.title === undefined ? todo.title : input.title.trim(),
    status: nextStatus,
    assigneeUserId: input.assigneeUserId === undefined ? todo.assigneeUserId : input.assigneeUserId,
    revision: String(Number(todo.revision) + 1),
    closedAt: nextStatus === 'done' || nextStatus === 'closed' ? (todo.closedAt ?? now) : null,
    updatedAt: now,
  };
  const todos = record.task.todos.map((item) => (item.id === todoId ? updatedTodo : item));
  replaceMockTask(record.projectId, record.index, withMockTodos(record.task, todos, now));
  appendMockActivity(record.projectId, taskId, 'board.todo.updated', {
    title: updatedTodo.title,
    fromStatus: todo.status,
    status: updatedTodo.status,
  });
  return updatedTodo;
}

export function deleteMockTodo(taskId: string, todoId: string): true | MockProjectError {
  const record = findTaskRecord(taskId);
  if (record === null) return error(404, 'NOT_FOUND', 'Task not found');
  if (isMockTerminal(record.task.status)) {
    return error(409, 'CONFLICT', 'Cannot delete todos on a terminal task');
  }
  const todo = record.task.todos.find((item) => item.id === todoId);
  if (todo === undefined) return error(404, 'NOT_FOUND', 'Todo not found');
  if (!isMockTodoWriter(record.task, todo)) {
    return error(403, 'FORBIDDEN', 'Current role cannot delete this todo');
  }
  const now = new Date().toISOString();
  replaceMockTask(
    record.projectId,
    record.index,
    withMockTodos(
      record.task,
      record.task.todos.filter((item) => item.id !== todoId),
      now,
    ),
  );
  appendMockActivity(record.projectId, taskId, 'board.todo.deleted', { title: todo.title });
  return true;
}

export function addMockDependency(
  taskId: string,
  dependsOnTaskId: string,
): DependencyView | MockProjectError {
  const record = findTaskRecord(taskId);
  if (record === null) return error(404, 'NOT_FOUND', 'Task not found');
  if (!isMockTaskWriter(record.task)) {
    return error(403, 'FORBIDDEN', 'Current role cannot change dependencies');
  }
  if (taskId === dependsOnTaskId) {
    return error(409, 'CONFLICT', 'A task cannot depend on itself');
  }
  const target = findTaskRecord(dependsOnTaskId);
  if (target === null || target.projectId !== record.projectId) {
    return error(404, 'NOT_FOUND', 'Dependency task must be in the same project');
  }
  if (record.task.dependsOn.some((item) => item.dependsOnTaskId === dependsOnTaskId)) {
    return error(409, 'CONFLICT', 'Dependency already exists');
  }
  if (wouldCreateCycle(taskId, dependsOnTaskId)) {
    return error(409, 'CONFLICT', 'Dependency would create a cycle');
  }
  const dependency: DependencyView = {
    taskId,
    dependsOnTaskId,
    dependsOnTitle: target.task.title,
    dependsOnStatus: target.task.status,
    createdAt: new Date().toISOString(),
  };
  const updated: TaskDetailView = {
    ...record.task,
    dependsOn: [...record.task.dependsOn, dependency],
    updatedAt: dependency.createdAt,
  };
  replaceMockTask(record.projectId, record.index, updated);
  appendMockActivity(record.projectId, taskId, 'board.dependency.added', {
    dependsOnTaskId,
    title: target.task.title,
  });
  return dependency;
}

export function removeMockDependency(
  taskId: string,
  dependsOnTaskId: string,
): true | MockProjectError {
  const record = findTaskRecord(taskId);
  if (record === null) return error(404, 'NOT_FOUND', 'Task not found');
  if (!isMockTaskWriter(record.task)) {
    return error(403, 'FORBIDDEN', 'Current role cannot change dependencies');
  }
  if (!record.task.dependsOn.some((item) => item.dependsOnTaskId === dependsOnTaskId)) {
    return error(404, 'NOT_FOUND', 'Dependency not found');
  }
  const removed = record.task.dependsOn.find((item) => item.dependsOnTaskId === dependsOnTaskId);
  const updated: TaskDetailView = {
    ...record.task,
    dependsOn: record.task.dependsOn.filter((item) => item.dependsOnTaskId !== dependsOnTaskId),
    updatedAt: new Date().toISOString(),
  };
  replaceMockTask(record.projectId, record.index, updated);
  appendMockActivity(record.projectId, taskId, 'board.dependency.removed', {
    dependsOnTaskId,
    title: removed?.dependsOnTitle ?? dependsOnTaskId,
  });
  return true;
}

const MOCK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  pending: ['running', 'blocked', 'done', 'closed'],
  running: ['blocked', 'done', 'closed'],
  blocked: ['running', 'done', 'closed'],
  done: ['pending', 'running', 'closed'],
  closed: ['pending', 'running'],
};

function isMockTerminal(status: TaskStatus): boolean {
  return status === 'done' || status === 'closed';
}

function toTaskView(task: TaskDetailView): TaskView {
  return {
    id: task.id,
    projectId: task.projectId,
    projectName: task.projectName,
    title: task.title,
    description: task.description,
    status: task.status,
    createdBy: task.createdBy,
    assigneeUserId: task.assigneeUserId,
    assigneeDisplayName: task.assigneeDisplayName,
    sourceRoomId: task.sourceRoomId,
    sourceRoomTitle: task.sourceRoomTitle,
    sourceMessageId: task.sourceMessageId,
    sourceHidden: task.sourceHidden,
    personalHidden: task.personalHidden,
    resultSummary: task.resultSummary,
    resultFileRefId: task.resultFileRefId,
    blockedReason: task.blockedReason,
    closedReason: task.closedReason,
    sortKey: task.sortKey,
    revision: task.revision,
    assignmentRevision: task.assignmentRevision,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    closedAt: task.closedAt,
    progress: task.progress,
    todos: [...task.todos],
    todoCount: task.todoCount,
    doneTodoCount: task.doneTodoCount,
  };
}

function findTaskRecord(
  taskId: string,
): { readonly projectId: string; readonly index: number; readonly task: TaskDetailView } | null {
  for (const [projectId, tasks] of state.tasks) {
    const index = tasks.findIndex((item) => item.id === taskId);
    if (index >= 0) {
      const task = tasks[index];
      if (task !== undefined) return { projectId, index, task };
    }
  }
  return null;
}

function replaceMockTask(projectId: string, index: number, task: TaskDetailView): void {
  const tasks = [...(state.tasks.get(projectId) ?? [])];
  tasks[index] = task;
  state.tasks.set(projectId, tasks);
}

function withMockTodos(
  task: TaskDetailView,
  todos: readonly TodoView[],
  updatedAt: string,
): TaskDetailView {
  const done = todos.filter((todo) => todo.status === 'done').length;
  return {
    ...task,
    todos,
    updatedAt,
    progress:
      todos.length === 0
        ? null
        : { total: todos.length, done, percent: Math.round((done / todos.length) * 100) },
    todoCount: todos.length,
    doneTodoCount: done,
  };
}

function isMockTaskWriter(task: TaskDetailView): boolean {
  if (task.projectRole === 'viewer') return false;
  if (task.projectRole === 'owner' || task.projectRole === 'admin') return true;
  return task.createdBy === CURRENT.userId || task.assigneeUserId === CURRENT.userId;
}

function isMockTodoWriter(task: TaskDetailView, todo: TodoView): boolean {
  if (isMockTerminal(task.status)) return false;
  if (task.projectRole === 'viewer') return false;
  if (task.projectRole === 'owner' || task.projectRole === 'admin') return true;
  return (
    task.createdBy === CURRENT.userId ||
    task.assigneeUserId === CURRENT.userId ||
    todo.assigneeUserId === CURRENT.userId
  );
}

function wouldCreateCycle(taskId: string, dependsOnTaskId: string): boolean {
  const seen = new Set<string>();
  const stack = [dependsOnTaskId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    if (current === taskId) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    const record = findTaskRecord(current);
    if (record !== null) {
      for (const dependency of record.task.dependsOn) {
        stack.push(dependency.dependsOnTaskId);
      }
    }
  }
  return false;
}

function taskActionFor(task: TaskDetailView): string {
  if (task.status === 'blocked') return 'board.task.blocked';
  if (task.status === 'done') return 'board.task.completed';
  if (task.status === 'closed') return 'board.task.closed';
  if (task.status === 'pending' || task.status === 'running') return 'board.task.reopened';
  return 'board.task.updated';
}

function appendMockActivity(
  projectId: string,
  taskId: string,
  action: string,
  ref: Readonly<Record<string, unknown>>,
): void {
  const activity = state.activity.get(projectId) ?? [];
  state.activity.set(projectId, [
    {
      id: `act_${crypto.randomUUID()}`,
      projectId,
      taskId,
      actorUserId: CURRENT.userId,
      actorDisplayName: CURRENT.displayName,
      action,
      ref,
      createdAt: new Date().toISOString(),
    },
    ...activity,
  ]);
}

export function isMockProjectError(value: unknown): value is MockProjectError {
  return isError(value);
}
