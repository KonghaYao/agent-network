import type { NetworkRoomSummary, PersonKind } from '@/lib/api/types';
import type {
  ChatMessage,
  DissolveRoomResult,
  InboxCategory,
  InboxEvent,
  InboxPage,
  LeaveRoomResult,
  MessageAttachment,
  MessageDelivery,
  MessageDeliveryStates,
  MessagePage,
  MessageSearchHit,
  MessageSearchMode,
  MessageSearchPage,
  MessageSearchScope,
  MessageTargetView,
  RoomAttachmentUpload,
  RoomAnnouncement,
  RoomDetail,
  RoomInvitation,
  RoomInvitationStatus,
  RoomJoinRequest,
  RoomJoinRequestStatus,
  RoomMember,
  RoomPin,
  RoomPolicies,
  SendMessageInput,
  SendMessageResult,
  TransferRoomOwnershipResult,
} from '@/features/messages/api/types';
import { mockContacts, mockMeetingEligibleAgents, mockMeetingSeeds, mockRooms } from './fixtures';
import type {
  EligibleAgent,
  MeetingDetailView,
  MeetingParticipant,
  MeetingSummary,
  MeetingView,
} from '@/features/meetings/api/types';
import type { CreateMeetingInput } from '@/features/meetings/api/types';
import {
  buildMessageSearchSnippet,
  findMessageSearchRanges,
} from '@/features/messages/lib/message-search-match';

interface MockPerson {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
}

const CURRENT_USER: MockPerson = {
  userId: 'user_grok_build',
  displayName: 'Grok Build',
  kind: 'human',
};

const LIN_KE: MockPerson = { userId: 'user_lin_ke', displayName: '林可', kind: 'human' };
const CHEN_MO: MockPerson = { userId: 'user_chen_mo', displayName: '陈默', kind: 'human' };
const PERI: MockPerson = { userId: 'agent_peri', displayName: 'Peri', kind: 'agent' };
const ORION: MockPerson = { userId: 'agent_orion', displayName: 'Orion', kind: 'agent' };
const MIRA: MockPerson = { userId: 'user_mira', displayName: 'Mira', kind: 'human' };
const OPS: MockPerson = { userId: 'agent_ops', displayName: 'Ops Agent', kind: 'agent' };

const ROOM_PEOPLE: Record<string, readonly MockPerson[]> = {
  room_peri_close: [CURRENT_USER, LIN_KE, CHEN_MO, PERI, ORION],
  room_peri_agent: [CURRENT_USER, PERI],
  room_web_next: [CURRENT_USER, LIN_KE, CHEN_MO],
  room_lin_ke: [CURRENT_USER, LIN_KE],
  room_design_system: [CURRENT_USER, MIRA, LIN_KE, CHEN_MO],
  room_ops_agent: [CURRENT_USER, OPS],
  room_library: [CURRENT_USER, LIN_KE, CHEN_MO],
};

const ROOM_MESSAGE_COUNT: Record<string, number> = {
  room_peri_close: 120,
  room_peri_agent: 54,
  room_web_next: 31,
  room_lin_ke: 18,
  room_design_system: 20,
  room_ops_agent: 9,
  room_library: 0,
};

const ROOM_LAST_SENDER: Record<string, MockPerson> = {
  room_peri_close: PERI,
  room_peri_agent: PERI,
  room_web_next: LIN_KE,
  room_lin_ke: LIN_KE,
  room_design_system: MIRA,
  room_ops_agent: OPS,
};

const ROOM_INTERVAL_MS: Record<string, number> = {
  room_peri_close: 18 * 60_000,
  room_peri_agent: 12 * 60_000,
  room_web_next: 10 * 60_000,
  room_lin_ke: 15 * 60_000,
};

const ROOM_BODIES: Record<string, readonly string[]> = {
  room_peri_close: [
    '项目管理页的验收清单我更新好了，麻烦看一下。',
    '收到，我先把 CI 的两个失败用例分离出来。',
    '本地跑完 typecheck 和协议验收，暂时没有发现回归。',
    '两端数据校准完成，差异只剩时间戳格式。',
    '我把截图和命令输出都放进验收目录了。',
    '如果今天能合并，明天就可以开始消息模块的只读时间线。',
    '先别急着动后端，把前端轮询的边界条件补齐。',
    '#719 的端到端用例还差移动端返回路径。',
    '移动端单栏已经确认，不会出现横向滚动。',
    '刚刚又看了一遍缓存合并逻辑，重复消息会被 clientMessageId 挡住。',
    '好，等这轮 CI 绿了我们就收口。',
    '两边 CI 都绿了，正在先合 #718。明天上午我再看一下 #719 的端到端结果。',
  ],
  room_peri_agent: [
    '任务拆成三步：基座、时间线、移动端。',
    '基座已经完成，正在核对 CSRF 的失败重试。',
    '分页接口支持 beforeSeq 和 afterSeq，二选一。',
    '虚拟化用 TanStack 的聊天模式，向上加载不会跳。',
    '轮询只在页面可见时运行，失败会退避。',
    '未读分隔线按 headSeq 减 unreadCount 计算。',
    '已更新验收清单，等你确认。',
  ],
  room_web_next: [
    '新版 Shell 的三栏比例已经定下来了。',
    '消息路由需要整高布局，不能再套一层滚动容器。',
    '移动端列表和聊天之间用返回箭头切换。',
    '时间线先做只读，输入框只放一个禁用占位。',
    '我把 120 条历史写进 mock，向上翻页可以测完整性。',
    'Shell 截图我已经放到验收目录。',
  ],
  room_lin_ke: [
    '消息模块的第一阶段文档我看过了。',
    '分页大小 30/50 和轮询 3 秒都合理。',
    '移动端回到列表的手势要补上。',
    '深链跳转先支持 ?message=<id>。',
    '下午三点方便一起过一下消息时间线的验收吗？',
  ],
};

const ROOM_LAST_BODY: Record<string, string> = {
  room_peri_close: '两边 CI 都绿了，正在先合 #718。#719 的端到端结果我明天上午再看。',
  room_peri_agent: '已更新验收清单，等你确认。',
  room_web_next: 'Shell 截图我已经放到验收目录。',
  room_lin_ke: '下午三点方便一起过一下消息时间线的验收吗？',
};

interface MockMeetingRecord {
  readonly id: string;
  readonly parentRoomId: string;
  readonly roomId: string;
  readonly projectId: string | null;
  title: string;
  status: 'active' | 'archived';
  readonly createdByUserId: string;
  readonly createdByName: string;
  readonly startedAt: string;
  endedAt: string | null;
  endedByUserId: string | null;
  endedByName: string | null;
  endReason: string | null;
  participants: MeetingParticipant[];
  summary: MeetingSummary;
  summaryMarkdown: string | null;
  notificationMessageId: string | null;
}

interface MockNetworkState {
  rooms: NetworkRoomSummary[];
  messages: Map<string, ChatMessage[]>;
  members: Map<string, RoomMember[]>;
  meetings: MockMeetingRecord[];
  meetingRequests: Map<string, string>;
  policies: Map<string, RoomPolicies>;
  announcements: Map<string, RoomAnnouncement>;
  readPositions: Map<string, string>;
  deliveries: MessageDelivery[];
  pins: RoomPin[];
  attachments: Map<string, MessageAttachment>;
  uploads: Map<string, RoomAttachmentUpload>;
  invitations: RoomInvitation[];
  joinRequests: RoomJoinRequest[];
  inboxEvents: InboxEvent[];
}

const DEFAULT_MOCK_POLICIES: RoomPolicies = {
  memberMessage: 'members',
  memberInvite: 'owner_admin',
  memberHistory: 'full',
  memberJoin: 'open',
  memberProfile: 'owner_admin',
  memberMentionAll: 'owner_admin',
};

function buildMembers(people: readonly MockPerson[]): RoomMember[] {
  return people.map((person, index) => ({
    userId: person.userId,
    displayName: person.displayName,
    kind: person.kind,
    role: person.userId === CURRENT_USER.userId ? 'owner' : index === 1 ? 'admin' : 'member',
    generation: '1',
    roleRevision: '1',
    joinedAt: new Date(Date.now() - (30 + index) * 86_400_000).toISOString(),
  }));
}

function buildMessages(
  room: NetworkRoomSummary,
  people: readonly MockPerson[],
  count: number,
): ChatMessage[] {
  const interval = ROOM_INTERVAL_MS[room.id] ?? 10 * 60_000;
  const bodies = ROOM_BODIES[room.id] ?? ['这是一条示例消息。'];
  const others = people.filter((person) => person.userId !== CURRENT_USER.userId);
  const lastSender = ROOM_LAST_SENDER[room.id] ?? others[0] ?? CURRENT_USER;
  const base = Date.now() - 90_000;
  const messages: ChatMessage[] = [];

  for (let seq = 1; seq <= count; seq += 1) {
    const isLast = seq === count;
    const isUnread = seq > count - room.unreadCount;
    const sender = isLast
      ? lastSender
      : isUnread
        ? (others[seq % Math.max(1, others.length)] ?? lastSender)
        : seq % 4 === 0
          ? CURRENT_USER
          : (people[seq % people.length] ?? CURRENT_USER);
    const sample = bodies[(seq - 1) % bodies.length] ?? bodies[0] ?? '这是一条示例消息。';
    const body = isLast ? (ROOM_LAST_BODY[room.id] ?? sample) : sample;

    messages.push({
      id: `msg_${room.id}_${String(seq)}`,
      roomId: room.id,
      senderUserId: sender.userId,
      senderDisplayName: sender.displayName,
      senderKind: sender.kind,
      roomSeq: String(seq),
      clientMessageId: `client_${room.id}_${String(seq)}`,
      body,
      bodyFormat: sender.kind === 'agent' ? 'markdown' : 'text',
      replyToMessageId: null,
      tombstone: false,
      pinned: false,
      recalledAt: null,
      recalledByUserId: null,
      createdAt: new Date(base - (count - seq) * interval).toISOString(),
      targets: [],
      attachments: [],
      systemKind: null,
      meetingId: null,
    });
  }

  return messages;
}

function preview(body: string): string {
  const oneLine = body.replace(/\s+/g, ' ').trim();
  return oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine;
}

function personName(userId: string): string | null {
  for (const people of Object.values(ROOM_PEOPLE)) {
    const person = people.find((item) => item.userId === userId);
    if (person !== undefined) return person.displayName;
  }
  return null;
}

function emptyMeetingSummary(): MeetingSummary {
  return {
    status: 'pending',
    storage: null,
    fileRefId: null,
    fileId: null,
    libraryPath: null,
    versionId: null,
    readyAt: null,
    errorCode: null,
    errorMessage: null,
    attempts: 0,
  };
}

function seedMeeting(seed: (typeof mockMeetingSeeds)[number]): MockMeetingRecord {
  const participants: MeetingParticipant[] = seed.participantUserIds.map((userId) => {
    const person = Object.values(ROOM_PEOPLE)
      .flat()
      .find((item) => item.userId === userId);
    return {
      userId,
      displayName: person?.displayName ?? personName(userId) ?? userId,
      kind: person?.kind ?? (userId.startsWith('agent_') ? 'agent' : 'human'),
      role: userId === seed.createdByUserId ? 'creator' : 'participant',
      joinedAt: seed.startedAt,
      leftAt: null,
    };
  });
  return {
    ...seed,
    participants,
    summary: {
      ...emptyMeetingSummary(),
      status: seed.summaryStatus,
      storage: seed.summaryStorage,
      readyAt: seed.summaryStatus === 'ready' ? (seed.endedAt ?? seed.startedAt) : null,
      attempts: seed.summaryStatus === 'ready' ? 1 : 0,
    },
    summaryMarkdown: seed.summaryMarkdown,
    notificationMessageId: null,
  };
}

function meetingMembers(record: MockMeetingRecord): RoomMember[] {
  return record.participants
    .filter((participant) => participant.leftAt === null)
    .map((participant) => ({
      userId: participant.userId,
      displayName: participant.displayName,
      kind: participant.kind,
      role: participant.userId === record.createdByUserId ? 'owner' : 'member',
      generation: '1',
      roleRevision: '1',
      joinedAt: participant.joinedAt,
    }));
}

function meetingMessages(record: MockMeetingRecord): ChatMessage[] {
  const agents = record.participants.filter(
    (participant) => participant.leftAt === null && participant.kind === 'agent',
  );
  if (agents.length === 0) return [];
  const bodies =
    record.status === 'archived'
      ? ['回归结论已经整理完，纪要稍后同步。', '移动端路径也复测过了。']
      : ['先确认今天要收口的两个验收点。', '我先把时间线和回执再看一遍。'];
  return bodies.map((body, index) => {
    const sender = agents[index % agents.length] ?? agents[0]!;
    const seq = index + 1;
    return {
      id: `msg_${record.roomId}_${String(seq)}`,
      roomId: record.roomId,
      senderUserId: sender.userId,
      senderDisplayName: sender.displayName,
      senderKind: 'agent',
      roomSeq: String(seq),
      clientMessageId: `client_${record.roomId}_${String(seq)}`,
      body,
      bodyFormat: 'markdown',
      replyToMessageId: null,
      tombstone: false,
      pinned: false,
      recalledAt: null,
      recalledByUserId: null,
      createdAt: new Date(Date.parse(record.startedAt) + seq * 60_000).toISOString(),
      targets: [],
      attachments: [],
      systemKind: null,
      meetingId: record.id,
    };
  });
}

function meetingRoomSummary(record: MockMeetingRecord): NetworkRoomSummary {
  const messages = meetingMessages(record);
  const last = messages[messages.length - 1];
  return {
    id: record.roomId,
    organizationId: 'org_peri',
    kind: 'meeting',
    meeting: {
      meetingId: record.id,
      parentRoomId: record.parentRoomId,
      title: record.title,
      status: record.status,
      endedAt: record.endedAt,
      summaryStatus: record.summary.status,
    },
    title: record.title,
    status: 'active',
    headSeq: String(messages.length),
    lastMessageSeq: String(messages.length),
    lastMessageAt: last?.createdAt ?? null,
    membershipGeneration: '1',
    unreadCount: 0,
    memberCount: meetingMembers(record).length,
    directPeer: null,
    lastMessagePreview: last === undefined ? null : preview(last.body),
    lastMessageSenderName: last?.senderDisplayName ?? null,
    createdAt: record.startedAt,
  };
}

function defaultMeetingTitle(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `会议 ${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function createNetworkState(): MockNetworkState {
  const messages = new Map<string, ChatMessage[]>();
  const members = new Map<string, RoomMember[]>();
  const rooms: NetworkRoomSummary[] = [];

  for (const baseRoom of mockRooms) {
    const people = ROOM_PEOPLE[baseRoom.id] ?? [CURRENT_USER];
    const roomMembers = buildMembers(people);
    const count = ROOM_MESSAGE_COUNT[baseRoom.id] ?? 12;
    const roomMessages = buildMessages(baseRoom, people, count);
    const last = roomMessages[roomMessages.length - 1];
    members.set(baseRoom.id, roomMembers);
    messages.set(baseRoom.id, roomMessages);

    rooms.push({
      ...baseRoom,
      headSeq: String(count),
      lastMessageSeq: String(count),
      lastMessageAt: last?.createdAt ?? null,
      lastMessagePreview: last === undefined ? null : preview(last.body),
      lastMessageSenderName: last?.senderDisplayName ?? null,
      memberCount: roomMembers.length,
      unreadCount: Math.min(baseRoom.unreadCount, count),
    });
  }

  const meetings = mockMeetingSeeds.map(seedMeeting);
  for (const meeting of meetings) {
    const room = meetingRoomSummary(meeting);
    rooms.push(room);
    members.set(meeting.roomId, meetingMembers(meeting));
    messages.set(meeting.roomId, meetingMessages(meeting));
  }

  const inboxEvents: InboxEvent[] = [
    {
      id: 'evt_mock_pending_review',
      streamKey: `inbox:${CURRENT_USER.userId}`,
      seq: '1',
      type: 'delivery.created',
      entityType: 'delivery',
      entityId: 'delivery_mock_pending_review',
      payload: {
        deliveryId: 'delivery_mock_pending_review',
        roomId: 'room_peri_close',
        status: 'pending',
      },
      createdAt: new Date(Date.now() - 8 * 60_000).toISOString(),
    },
    {
      id: 'evt_mock_claimed_task',
      streamKey: `inbox:${CURRENT_USER.userId}`,
      seq: '2',
      type: 'delivery.claimed',
      entityType: 'delivery',
      entityId: 'delivery_task_member_tests',
      payload: {
        deliveryId: 'delivery_task_member_tests',
        status: 'claimed',
      },
      createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    },
    {
      id: 'evt_mock_completed_web_next',
      streamKey: `inbox:${CURRENT_USER.userId}`,
      seq: '3',
      type: 'delivery.completed',
      entityType: 'delivery',
      entityId: 'delivery_mock_completed_web_next',
      payload: {
        deliveryId: 'delivery_mock_completed_web_next',
        roomId: 'room_web_next',
        messageId: 'msg_room_web_next_31',
        status: 'completed',
        report: '已检查时间线渲染与移动端返回路径，结果见验收目录。',
      },
      createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
    },
  ];

  return {
    rooms,
    messages,
    members,
    meetings,
    meetingRequests: new Map<string, string>(),
    policies: new Map(),
    announcements: new Map(),
    readPositions: new Map(),
    pins: [],
    attachments: new Map(),
    uploads: new Map(),
    invitations: [],
    joinRequests: [],
    inboxEvents,
    deliveries: [
      {
        id: 'delivery_task_member_tests',
        recipientUserId: CURRENT_USER.userId,
        originKind: 'task_assignment',
        originId: 'task_member_tests',
        sourceMessageId: null,
        roomId: null,
        status: 'claimed',
        attempt: 1,
        maxAttempts: 3,
        claimId: 'claim_mock_task_member_tests',
        claimedByUserId: CURRENT_USER.userId,
        claimedByDeviceId: null,
        claimedByConnectionId: null,
        claimedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        leaseExpiresAt: null,
        nextAttemptAt: null,
        lastError: null,
        completedAt: null,
        cancelledAt: null,
        createdAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
      {
        id: 'delivery_mock_pending_review',
        recipientUserId: CURRENT_USER.userId,
        originKind: 'task_assignment',
        originId: 'task_mock_pending_review',
        sourceMessageId: null,
        roomId: 'room_peri_close',
        status: 'pending',
        attempt: 0,
        maxAttempts: 3,
        claimId: null,
        claimedByUserId: null,
        claimedByDeviceId: null,
        claimedByConnectionId: null,
        claimedAt: null,
        leaseExpiresAt: null,
        nextAttemptAt: null,
        lastError: null,
        completedAt: null,
        cancelledAt: null,
        createdAt: new Date(Date.now() - 8 * 60_000).toISOString(),
        updatedAt: new Date(Date.now() - 8 * 60_000).toISOString(),
      },
    ],
  };
}

export function listMockDeliveries(
  status?: MessageDelivery['status'],
  limit = 200,
): readonly MessageDelivery[] {
  return state.deliveries
    .filter(
      (delivery) =>
        delivery.recipientUserId === CURRENT_USER.userId &&
        (status === undefined || delivery.status === status),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, limit);
}

let state = createNetworkState();

export function getNetworkState(): MockNetworkState {
  return state;
}

export function resetNetworkState(): void {
  state = createNetworkState();
}

function meetingView(record: MockMeetingRecord): MeetingView {
  const parent = state.rooms.find((room) => room.id === record.parentRoomId);
  const activeParticipants = record.participants.filter(
    (participant) => participant.leftAt === null,
  );
  const isParticipant = activeParticipants.some(
    (participant) => participant.userId === CURRENT_USER.userId,
  );
  const isCreator = record.createdByUserId === CURRENT_USER.userId;
  return {
    id: record.id,
    organizationId: 'org_peri',
    parentRoomId: record.parentRoomId,
    parentRoomTitle: parent?.title ?? null,
    roomId: record.roomId,
    projectId: record.projectId,
    title: record.title,
    status: record.status,
    createdByUserId: record.createdByUserId,
    createdByName: record.createdByName,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    endedByUserId: record.endedByUserId,
    endedByName: record.endedByName,
    endReason: record.endReason,
    participantCount: activeParticipants.length,
    agentCount: activeParticipants.filter((participant) => participant.kind === 'agent').length,
    unreadCount: state.rooms.find((room) => room.id === record.roomId)?.unreadCount ?? 0,
    lastMessageAt: state.rooms.find((room) => room.id === record.roomId)?.lastMessageAt ?? null,
    summary: record.summary,
    capabilities: {
      canReadTranscript: isParticipant,
      canSend: isParticipant && record.status === 'active',
      canEnd: isCreator && record.status === 'active',
      canManageParticipants: isCreator && record.status === 'active',
      canRetrySummary:
        isCreator &&
        record.status === 'archived' &&
        (record.summary.status === 'failed' || record.summary.storage === 'inline'),
    },
  };
}

function meetingDetail(record: MockMeetingRecord): MeetingDetailView {
  const view = meetingView(record);
  return {
    ...view,
    participants: record.participants,
    summaryMarkdown: record.summaryMarkdown,
    notificationMessageId: record.notificationMessageId,
  };
}

export function listMockMeetings(
  parentRoomId: string,
  status: 'active' | 'archived' | 'all',
  limit: number,
  cursor?: string | null,
): { meetings: MeetingView[]; nextCursor: string | null; hasMore: boolean } | null {
  if (!state.rooms.some((room) => room.id === parentRoomId)) return null;
  const matching = state.meetings
    .filter(
      (meeting) =>
        meeting.parentRoomId === parentRoomId && (status === 'all' || meeting.status === status),
    )
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  const offset = cursor === null || cursor === undefined ? 0 : Number(cursor);
  const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
  const page = matching.slice(start, start + limit);
  const next = start + page.length;
  return {
    meetings: page.map(meetingView),
    nextCursor: next < matching.length ? String(next) : null,
    hasMore: next < matching.length,
  };
}

export function getMockMeeting(meetingId: string): MeetingDetailView | null {
  const meeting = state.meetings.find((item) => item.id === meetingId);
  return meeting === undefined ? null : meetingDetail(meeting);
}

export function listMockMeetingEligibleAgents(parentRoomId: string): EligibleAgent[] | null {
  const members = state.members.get(parentRoomId);
  if (members === undefined) return null;
  const configured = mockMeetingEligibleAgents[parentRoomId];
  if (configured !== undefined) return [...configured];
  return members
    .filter((member) => member.kind === 'agent')
    .map((member) => ({ userId: member.userId, displayName: member.displayName }));
}

export type MockMeetingMutationResult =
  | { readonly kind: 'ok'; readonly meeting: MeetingDetailView }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'limit' }
  | { readonly kind: 'archived' };

function syncMeetingRoom(record: MockMeetingRecord): void {
  const room = meetingRoomSummary(record);
  state.rooms = state.rooms.map((item) => (item.id === record.roomId ? room : item));
  state.members.set(record.roomId, meetingMembers(record));
}

export function createMockMeeting(input: CreateMeetingInput): MockMeetingMutationResult {
  const existingId = state.meetingRequests.get(input.requestId);
  if (existingId !== undefined) {
    const existing = getMockMeeting(existingId);
    if (existing !== null) return { kind: 'ok', meeting: existing };
  }
  const parent = state.rooms.find((room) => room.id === input.parentRoomId);
  if (parent === undefined) return { kind: 'not-found' };
  if (parent.kind !== 'group' || parent.status !== 'active') return { kind: 'invalid' };
  const eligible = listMockMeetingEligibleAgents(input.parentRoomId) ?? [];
  const participantIds = [...new Set(input.participantUserIds)];
  if (participantIds.length < 1 || participantIds.length > 8) return { kind: 'invalid' };
  if (participantIds.some((userId) => !eligible.some((agent) => agent.userId === userId))) {
    return { kind: 'invalid' };
  }
  const activeCount = state.meetings.filter(
    (meeting) => meeting.parentRoomId === input.parentRoomId && meeting.status === 'active',
  ).length;
  if (activeCount >= 5) return { kind: 'limit' };

  const id = `meeting_mock_${crypto.randomUUID()}`;
  const startedAt = new Date().toISOString();
  const participants: MeetingParticipant[] = [
    {
      userId: CURRENT_USER.userId,
      displayName: CURRENT_USER.displayName,
      kind: 'human',
      role: 'creator',
      joinedAt: startedAt,
      leftAt: null,
    },
    ...participantIds.map((userId) => {
      const agent = eligible.find((item) => item.userId === userId)!;
      return {
        userId,
        displayName: agent.displayName,
        kind: 'agent' as const,
        role: 'participant',
        joinedAt: startedAt,
        leftAt: null,
      };
    }),
  ];
  const record: MockMeetingRecord = {
    id,
    parentRoomId: input.parentRoomId,
    roomId: `room_${id}`,
    projectId: null,
    title: input.title?.trim() || defaultMeetingTitle(),
    status: 'active',
    createdByUserId: CURRENT_USER.userId,
    createdByName: CURRENT_USER.displayName,
    startedAt,
    endedAt: null,
    endedByUserId: null,
    endedByName: null,
    endReason: null,
    participants,
    summary: emptyMeetingSummary(),
    summaryMarkdown: null,
    notificationMessageId: null,
  };
  state.meetings = [record, ...state.meetings];
  state.meetingRequests.set(input.requestId, id);
  const room = meetingRoomSummary(record);
  state.rooms.push(room);
  state.members.set(record.roomId, meetingMembers(record));
  state.messages.set(record.roomId, []);
  return { kind: 'ok', meeting: meetingDetail(record) };
}

export function endMockMeeting(meetingId: string): MockMeetingMutationResult {
  const record = state.meetings.find((meeting) => meeting.id === meetingId);
  if (record === undefined) return { kind: 'not-found' };
  if (record.createdByUserId !== CURRENT_USER.userId) return { kind: 'forbidden' };
  if (record.status === 'archived') return { kind: 'ok', meeting: meetingDetail(record) };

  const endedAt = new Date().toISOString();
  record.status = 'archived';
  record.endedAt = endedAt;
  record.endedByUserId = CURRENT_USER.userId;
  record.endedByName = CURRENT_USER.displayName;
  record.endReason = 'manual';
  record.summary = {
    ...emptyMeetingSummary(),
    status: 'ready',
    storage: 'inline',
    readyAt: endedAt,
    attempts: 1,
  };
  record.summaryMarkdown = record.summaryMarkdown ?? '本次会议没有发言记录';
  syncMeetingRoom(record);

  const parent = state.rooms.find((room) => room.id === record.parentRoomId);
  const parentMessages = state.messages.get(record.parentRoomId);
  if (parent !== undefined && parentMessages !== undefined) {
    const seq = String((parseSeq(parent.headSeq) ?? 0n) + 1n);
    const notification: ChatMessage = {
      id: `msg_${record.parentRoomId}_meeting_${record.id}`,
      roomId: record.parentRoomId,
      senderUserId: CURRENT_USER.userId,
      senderDisplayName: CURRENT_USER.displayName,
      senderKind: 'human',
      roomSeq: seq,
      clientMessageId: `client_meeting_${record.id}`,
      body: `会议「${record.title}」已结束。\n\n${record.summaryMarkdown}`,
      bodyFormat: 'markdown',
      replyToMessageId: null,
      tombstone: false,
      pinned: false,
      recalledAt: null,
      recalledByUserId: null,
      createdAt: endedAt,
      targets: [],
      attachments: [],
      systemKind: 'meeting_summary',
      meetingId: record.id,
    };
    parentMessages.push(notification);
    state.rooms = state.rooms.map((room) =>
      room.id === record.parentRoomId
        ? {
            ...room,
            headSeq: seq,
            lastMessageSeq: seq,
            lastMessageAt: endedAt,
            lastMessagePreview: preview(notification.body),
            lastMessageSenderName: CURRENT_USER.displayName,
            unreadCount: 0,
          }
        : room,
    );
    record.notificationMessageId = notification.id;
    state.messages.set(record.parentRoomId, parentMessages);
  }
  return { kind: 'ok', meeting: meetingDetail(record) };
}

export function addMockMeetingParticipant(
  meetingId: string,
  userId: string,
): MockMeetingMutationResult {
  const record = state.meetings.find((meeting) => meeting.id === meetingId);
  if (record === undefined) return { kind: 'not-found' };
  if (record.createdByUserId !== CURRENT_USER.userId) return { kind: 'forbidden' };
  if (record.status !== 'active') return { kind: 'archived' };
  const eligible = listMockMeetingEligibleAgents(record.parentRoomId) ?? [];
  const agent = eligible.find((item) => item.userId === userId);
  if (agent === undefined) return { kind: 'invalid' };
  if (record.participants.some((person) => person.userId === userId && person.leftAt === null)) {
    return { kind: 'ok', meeting: meetingDetail(record) };
  }
  const agentCount = record.participants.filter(
    (person) => person.leftAt === null && person.kind === 'agent',
  ).length;
  if (agentCount >= 8) return { kind: 'limit' };
  record.participants = [
    ...record.participants,
    {
      userId,
      displayName: agent.displayName,
      kind: 'agent',
      role: 'participant',
      joinedAt: new Date().toISOString(),
      leftAt: null,
    },
  ];
  syncMeetingRoom(record);
  return { kind: 'ok', meeting: meetingDetail(record) };
}

export function removeMockMeetingParticipant(
  meetingId: string,
  userId: string,
): MockMeetingMutationResult {
  const record = state.meetings.find((meeting) => meeting.id === meetingId);
  if (record === undefined) return { kind: 'not-found' };
  if (record.createdByUserId !== CURRENT_USER.userId) return { kind: 'forbidden' };
  if (record.status !== 'active') return { kind: 'archived' };
  if (userId === record.createdByUserId) return { kind: 'invalid' };
  record.participants = record.participants.map((person) =>
    person.userId === userId && person.leftAt === null
      ? { ...person, leftAt: new Date().toISOString() }
      : person,
  );
  syncMeetingRoom(record);
  return { kind: 'ok', meeting: meetingDetail(record) };
}

export function retryMockMeetingSummary(meetingId: string): MockMeetingMutationResult {
  const record = state.meetings.find((meeting) => meeting.id === meetingId);
  if (record === undefined) return { kind: 'not-found' };
  if (record.createdByUserId !== CURRENT_USER.userId) return { kind: 'forbidden' };
  if (record.status !== 'archived') return { kind: 'invalid' };
  record.summary = {
    ...record.summary,
    status: 'generating',
    storage: null,
    errorCode: null,
    errorMessage: null,
    attempts: record.summary.attempts + 1,
  };
  syncMeetingRoom(record);
  return { kind: 'ok', meeting: meetingDetail(record) };
}

export function getRoomDetail(roomId: string): RoomDetail | null {
  const room = state.rooms.find((item) => item.id === roomId);
  if (room === undefined) return null;
  const members = state.members.get(roomId) ?? [];
  const head = parseSeq(room.headSeq) ?? 0n;
  const boundary = head - BigInt(room.unreadCount) + 1n;
  const me = members.find((member) => member.userId === CURRENT_USER.userId);
  const role = me?.role ?? 'member';
  const manager = role === 'owner' || role === 'admin';
  return {
    ...room,
    meeting: room.meeting ?? null,
    members,
    readableFromSeq: '1',
    unreadFromSeq: room.unreadCount > 0 ? (boundary > 1n ? boundary : 1n).toString() : null,
    projectId: null,
    policies: state.policies.get(roomId) ?? DEFAULT_MOCK_POLICIES,
    policyRevision: '1',
    myRoleRevision: me?.roleRevision ?? '1',
    announcement: state.announcements.get(roomId) ?? {
      body: '',
      revision: '1',
      updatedAt: null,
      updatedByUserId: null,
    },
    capabilities: {
      managePolicy: room.kind === 'group' && role === 'owner',
      manageAnnouncement: room.kind === 'group' && manager,
      mentionAll: room.kind === 'direct' || manager,
    },
  };
}

export interface MessageQuery {
  readonly beforeSeq?: string;
  readonly afterSeq?: string;
  readonly limit: number;
}

export type MessageQueryResult =
  | { readonly kind: 'ok'; readonly page: MessagePage }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'invalid' };

function parseSeq(value: string): bigint | null {
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function projectMessageDeliveryStates(message: ChatMessage): ChatMessage {
  if (message.senderUserId !== CURRENT_USER.userId) return message;
  const deliveries = state.deliveries.filter(
    (delivery) => delivery.sourceMessageId === message.id && delivery.originKind === 'message',
  );
  const counts = { pending: 0, claimed: 0, completed: 0, failed: 0, cancelled: 0 };
  let claimedAt: string | null = null;
  let updatedAt: string | null = null;
  const recipients = deliveries.map((delivery) => {
    counts[delivery.status] += 1;
    if (delivery.status === 'claimed') {
      if (claimedAt === null || (delivery.claimedAt !== null && delivery.claimedAt < claimedAt)) {
        claimedAt = delivery.claimedAt;
      }
      if (updatedAt === null || delivery.updatedAt > updatedAt) updatedAt = delivery.updatedAt;
    }
    return {
      deliveryId: delivery.id,
      recipientUserId: delivery.recipientUserId,
      status: delivery.status,
      attempt: delivery.attempt,
      claimedAt: delivery.claimedAt,
      updatedAt: delivery.updatedAt,
    };
  });
  const deliveryStates: MessageDeliveryStates = {
    total: deliveries.length,
    ...counts,
    claimedAt,
    updatedAt,
    recipients,
  };
  return { ...message, deliveryStates };
}

export function queryRoomMessages(roomId: string, query: MessageQuery): MessageQueryResult {
  const room = state.rooms.find((item) => item.id === roomId);
  const messages = state.messages.get(roomId);
  if (room === undefined || messages === undefined) return { kind: 'not-found' };

  let page: ChatMessage[];
  let hasMore: boolean;
  let nextCursor: string | null;

  if (query.afterSeq !== undefined) {
    const cursor = parseSeq(query.afterSeq);
    if (cursor === null) return { kind: 'invalid' };
    const newer = messages.filter((message) => BigInt(message.roomSeq) > cursor);
    page = newer.slice(0, query.limit);
    hasMore = newer.length > query.limit;
    const newest = page[page.length - 1];
    nextCursor = hasMore && newest !== undefined ? newest.roomSeq : null;
  } else if (query.beforeSeq !== undefined) {
    const cursor = parseSeq(query.beforeSeq);
    if (cursor === null) return { kind: 'invalid' };
    const older = messages.filter((message) => BigInt(message.roomSeq) < cursor);
    page = older.slice(Math.max(0, older.length - query.limit));
    hasMore = older.length > query.limit;
    nextCursor = hasMore ? (page[0]?.roomSeq ?? null) : null;
  } else {
    page = messages.slice(Math.max(0, messages.length - query.limit));
    hasMore = messages.length > query.limit;
    nextCursor = hasMore ? (page[0]?.roomSeq ?? null) : null;
  }

  return {
    kind: 'ok',
    page: {
      messages: page.map(projectMessageDeliveryStates),
      nextCursor,
      hasMore,
      watermark: room.headSeq,
      // MessagePage.membershipGeneration is the caller's member generation,
      // not the room-level counter.
      membershipGeneration:
        state.members.get(room.id)?.find((member) => member.userId === CURRENT_USER.userId)
          ?.generation ?? '1',
      resetRequired: false,
    },
  };
}

export interface MockMessageSearchInput {
  readonly query: string;
  readonly mode: MessageSearchMode;
  readonly scope: MessageSearchScope;
  /** Inclusive ISO instant; absent or null means unbounded. */
  readonly from?: string | null;
  /** Exclusive ISO instant; absent or null means unbounded. */
  readonly to?: string | null;
  readonly senderUserIds?: readonly string[];
  readonly cursor?: string | null;
  readonly limit: number;
}

export type MockMessageSearchResult =
  | { readonly kind: 'ok'; readonly page: MessageSearchPage }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'invalid' };

interface MockSearchCursor {
  readonly q: string;
  readonly mode: MessageSearchMode;
  readonly scope: MessageSearchScope;
  readonly roomId: string;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly senderUserIds?: readonly string[];
  readonly snapshotAt: string;
  readonly headSeq: string;
  readonly beforeSeq?: string;
  readonly beforeCreatedAt?: string;
  readonly beforeMessageId?: string;
}

function encodeMockSearchCursor(cursor: MockSearchCursor): string {
  return btoa(JSON.stringify(cursor));
}

function decodeMockSearchCursor(raw: string): MockSearchCursor | null {
  try {
    const parsed = JSON.parse(atob(raw)) as Partial<MockSearchCursor>;
    if (
      typeof parsed.q !== 'string' ||
      (parsed.mode !== 'exact' && parsed.mode !== 'fuzzy') ||
      (parsed.scope !== 'room' && parsed.scope !== 'all') ||
      typeof parsed.roomId !== 'string' ||
      typeof parsed.snapshotAt !== 'string' ||
      typeof parsed.headSeq !== 'string'
    ) {
      return null;
    }
    return parsed as MockSearchCursor;
  } catch {
    return null;
  }
}

export function searchMockMessages(
  roomId: string,
  input: MockMessageSearchInput,
): MockMessageSearchResult {
  const anchor = state.rooms.find((room) => room.id === roomId);
  if (anchor === undefined) return { kind: 'not-found' };
  const cursor =
    input.cursor === undefined || input.cursor === null
      ? null
      : decodeMockSearchCursor(input.cursor);
  if (input.cursor !== undefined && input.cursor !== null && cursor === null) {
    return { kind: 'invalid' };
  }
  const from = input.from ?? null;
  const to = input.to ?? null;
  const senderUserIds = input.senderUserIds ?? [];
  if (
    cursor !== null &&
    (cursor.q !== input.query ||
      cursor.mode !== input.mode ||
      cursor.scope !== input.scope ||
      cursor.roomId !== roomId ||
      (cursor.from ?? null) !== from ||
      (cursor.to ?? null) !== to ||
      (cursor.senderUserIds ?? []).join(',') !== senderUserIds.join(','))
  ) {
    return { kind: 'invalid' };
  }

  const snapshotAt = cursor?.snapshotAt ?? new Date().toISOString();
  const headSeq = cursor?.headSeq ?? anchor.headSeq;
  const rooms =
    input.scope === 'all' ? state.rooms.filter((room) => room.kind !== 'meeting') : [anchor];
  const candidates: { message: ChatMessage; room: NetworkRoomSummary }[] = [];
  for (const room of rooms) {
    for (const message of state.messages.get(room.id) ?? []) {
      if (message.tombstone) continue;
      if (input.scope === 'room') {
        if (BigInt(message.roomSeq) > BigInt(headSeq)) continue;
        if (
          cursor?.beforeSeq !== undefined &&
          BigInt(message.roomSeq) >= BigInt(cursor.beforeSeq)
        ) {
          continue;
        }
      } else {
        if (message.createdAt > snapshotAt) continue;
        if (
          cursor?.beforeCreatedAt !== undefined &&
          cursor.beforeMessageId !== undefined &&
          (message.createdAt > cursor.beforeCreatedAt ||
            (message.createdAt === cursor.beforeCreatedAt && message.id >= cursor.beforeMessageId))
        ) {
          continue;
        }
      }
      candidates.push({ message, room });
    }
  }
  candidates.sort((left, right) => {
    if (input.scope === 'room') {
      return Number(BigInt(right.message.roomSeq) - BigInt(left.message.roomSeq));
    }
    const byTime = right.message.createdAt.localeCompare(left.message.createdAt);
    return byTime !== 0 ? byTime : right.message.id.localeCompare(left.message.id);
  });

  const matches: { hit: MessageSearchHit; message: ChatMessage }[] = [];
  for (const candidate of candidates) {
    if (senderUserIds.length > 0 && !senderUserIds.includes(candidate.message.senderUserId)) {
      continue;
    }
    const createdMs = Date.parse(candidate.message.createdAt);
    if (!Number.isNaN(createdMs)) {
      if (from !== null && createdMs < Date.parse(from)) continue;
      if (to !== null && createdMs >= Date.parse(to)) continue;
    }
    const ranges = findMessageSearchRanges(candidate.message.body, input.query, input.mode);
    if (ranges.length === 0) continue;
    const snippet = buildMessageSearchSnippet(candidate.message.body, ranges);
    matches.push({
      message: candidate.message,
      hit: {
        messageId: candidate.message.id,
        roomId: candidate.room.id,
        roomKind: candidate.room.kind,
        roomTitle: candidate.room.title ?? candidate.room.directPeer?.displayName ?? null,
        roomSeq: candidate.message.roomSeq,
        senderUserId: candidate.message.senderUserId,
        senderDisplayName: candidate.message.senderDisplayName,
        senderKind: candidate.message.senderKind,
        createdAt: candidate.message.createdAt,
        snippet: snippet.snippet,
        matchRanges: snippet.ranges,
      },
    });
  }

  const pageHits = matches.slice(0, input.limit);
  const hasMore = matches.length > input.limit;
  const last = pageHits[pageHits.length - 1];
  const nextCursor =
    hasMore && last !== undefined
      ? encodeMockSearchCursor({
          q: input.query,
          mode: input.mode,
          scope: input.scope,
          roomId,
          from,
          to,
          senderUserIds,
          snapshotAt,
          headSeq,
          ...(input.scope === 'room'
            ? { beforeSeq: last.hit.roomSeq }
            : {
                beforeCreatedAt: last.hit.createdAt,
                beforeMessageId: last.hit.messageId,
              }),
        })
      : null;

  return {
    kind: 'ok',
    page: {
      hits: pageHits.map((entry) => entry.hit),
      nextCursor,
      hasMore: hasMore && nextCursor !== null,
      scanned: candidates.length,
      scanLimited: false,
      mode: input.mode,
      scope: input.scope,
      snapshot: { headSeq, snapshotAt },
    },
  };
}

export function markMockRoomRead(
  roomId: string,
  lastReadSeq: string,
): { roomId: string; lastReadSeq: string } | null {
  const room = state.rooms.find((item) => item.id === roomId);
  if (room === undefined) return null;
  const requested = parseSeq(lastReadSeq);
  const head = parseSeq(room.headSeq);
  if (requested === null || head === null) return null;

  const previous = parseSeq(state.readPositions.get(roomId) ?? '0') ?? 0n;
  const next = requested > head ? head : requested > previous ? requested : previous;
  state.readPositions.set(roomId, next.toString());
  const unread = head - next;
  state.rooms = state.rooms.map((item) =>
    item.id === roomId ? { ...item, unreadCount: unread > 0n ? Number(unread) : 0 } : item,
  );
  return { roomId, lastReadSeq: next.toString() };
}

export function createMockDirectRoom(peerUserId: string): RoomDetail | null {
  const peer = mockContacts.find((contact) => contact.userId === peerUserId);
  if (peer === undefined) return null;

  const existing = state.rooms.find(
    (room) => room.kind === 'direct' && room.directPeer?.userId === peerUserId,
  );
  if (existing !== undefined) return getRoomDetail(existing.id);

  const roomId = `room_direct_${peerUserId}`;
  const roomMembers = buildMembers([CURRENT_USER, peer]);
  const room: NetworkRoomSummary = {
    id: roomId,
    organizationId: 'org_peri',
    kind: 'direct',
    meeting: null,
    title: null,
    status: 'active',
    headSeq: '0',
    lastMessageSeq: '0',
    lastMessageAt: null,
    membershipGeneration: '1',
    unreadCount: 0,
    memberCount: roomMembers.length,
    directPeer: peer,
    lastMessagePreview: null,
    lastMessageSenderName: null,
    createdAt: new Date().toISOString(),
  };

  state.rooms = [room, ...state.rooms];
  state.members.set(roomId, roomMembers);
  state.messages.set(roomId, []);
  return getRoomDetail(roomId);
}

export function leaveMockRoom(roomId: string): LeaveRoomResult | null {
  const room = state.rooms.find((item) => item.id === roomId);
  if (room === undefined) return null;
  const members = state.members.get(roomId) ?? [];
  const me = members.find((member) => member.userId === CURRENT_USER.userId);
  let transferredToUserId: string | null = null;
  if (me?.role === 'owner') {
    const successor = members
      .filter((member) => member.userId !== CURRENT_USER.userId)
      .sort((left, right) => {
        if (left.role !== right.role) return left.role === 'admin' ? -1 : 1;
        return left.joinedAt.localeCompare(right.joinedAt);
      })[0];
    transferredToUserId = successor?.userId ?? null;
  }
  state.rooms = state.rooms.filter((item) => item.id !== roomId);
  state.members.delete(roomId);
  return {
    roomId,
    left: true,
    transferredToUserId,
    replayed: false,
  };
}

function findMockPerson(userId: string): MockPerson | null {
  const contact = mockContacts.find((item) => item.userId === userId);
  if (contact !== undefined) return contact;
  for (const members of state.members.values()) {
    const member = members.find((item) => item.userId === userId);
    if (member !== undefined) {
      return { userId: member.userId, displayName: member.displayName, kind: member.kind };
    }
  }
  return null;
}

export function listMockMyInvitations(
  status: RoomInvitationStatus = 'pending',
): readonly RoomInvitation[] {
  return state.invitations
    .filter(
      (invitation) =>
        invitation.inviteeUserId === CURRENT_USER.userId && invitation.status === status,
    )
    .slice()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function listMockRoomInvitations(
  roomId: string,
  status: RoomInvitationStatus = 'pending',
): readonly RoomInvitation[] {
  return state.invitations
    .filter((invitation) => invitation.roomId === roomId && invitation.status === status)
    .slice()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

function updateInvitation(
  invitationId: string,
  patch: Partial<RoomInvitation>,
): RoomInvitation | null {
  const existing = state.invitations.find((invitation) => invitation.id === invitationId);
  if (existing === undefined) return null;
  const updated: RoomInvitation = { ...existing, ...patch };
  state.invitations = state.invitations.map((invitation) =>
    invitation.id === invitationId ? updated : invitation,
  );
  return updated;
}

export function acceptMockInvitation(invitationId: string): RoomDetail | null {
  const invitation = state.invitations.find(
    (item) => item.id === invitationId && item.status === 'pending',
  );
  if (invitation === undefined) return null;
  const room = state.rooms.find((item) => item.id === invitation.roomId);
  if (room === undefined) return null;

  const members = state.members.get(room.id) ?? [];
  if (!members.some((member) => member.userId === CURRENT_USER.userId)) {
    members.push({
      userId: CURRENT_USER.userId,
      displayName: CURRENT_USER.displayName,
      kind: CURRENT_USER.kind,
      role: invitation.role,
      generation: '1',
      roleRevision: '1',
      joinedAt: new Date().toISOString(),
    });
    state.members.set(room.id, members);
    state.rooms = state.rooms.map((item) =>
      item.id === room.id ? { ...item, memberCount: members.length } : item,
    );
  }
  updateInvitation(invitationId, {
    status: 'accepted',
    respondedAt: new Date().toISOString(),
  });
  return getRoomDetail(room.id);
}

export function declineMockInvitation(invitationId: string): RoomInvitation | null {
  return updateInvitation(invitationId, {
    status: 'declined',
    respondedAt: new Date().toISOString(),
  });
}

export function inviteMockRoomMember(
  roomId: string,
  inviteeUserId: string,
  role: 'admin' | 'member',
): { readonly invitation: RoomInvitation; readonly replayed: boolean } | null {
  const room = state.rooms.find((item) => item.id === roomId);
  if (room === undefined) return null;
  const existing = state.invitations.find(
    (invitation) =>
      invitation.roomId === roomId &&
      invitation.inviteeUserId === inviteeUserId &&
      invitation.status === 'pending',
  );
  if (existing !== undefined) return { invitation: existing, replayed: true };
  const invitee = findMockPerson(inviteeUserId);
  if (invitee === null) return null;
  const now = new Date();
  const invitation: RoomInvitation = {
    id: `invitation_${crypto.randomUUID()}`,
    roomId,
    roomTitle: room.title,
    inviterUserId: CURRENT_USER.userId,
    inviterDisplayName: CURRENT_USER.displayName,
    inviteeUserId,
    inviteeDisplayName: invitee.displayName,
    role,
    status: 'pending',
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
    respondedAt: null,
  };
  state.invitations = [invitation, ...state.invitations];
  return { invitation, replayed: false };
}

export function cancelMockInvitation(invitationId: string): RoomInvitation | null {
  return updateInvitation(invitationId, {
    status: 'cancelled',
    respondedAt: new Date().toISOString(),
  });
}

export function listMockJoinRequests(
  roomId: string,
  status: RoomJoinRequestStatus = 'pending',
): readonly RoomJoinRequest[] {
  return state.joinRequests
    .filter((request) => request.roomId === roomId && request.status === status)
    .slice()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function approveMockJoinRequest(roomId: string, requestId: string): RoomMember | null {
  const request = state.joinRequests.find(
    (item) => item.id === requestId && item.roomId === roomId && item.status === 'pending',
  );
  if (request === undefined) return null;
  const members = state.members.get(roomId) ?? [];
  const existing = members.find((member) => member.userId === request.userId);
  const member: RoomMember =
    existing ??
    ({
      userId: request.userId,
      displayName: request.displayName,
      kind: 'human',
      role: 'member',
      generation: '1',
      roleRevision: '1',
      joinedAt: new Date().toISOString(),
    } satisfies RoomMember);
  if (existing === undefined) {
    members.push(member);
    state.members.set(roomId, members);
    state.rooms = state.rooms.map((room) =>
      room.id === roomId ? { ...room, memberCount: members.length } : room,
    );
  }
  const respondedAt = new Date().toISOString();
  state.joinRequests = state.joinRequests.map((item) =>
    item.id === requestId
      ? {
          ...item,
          status: 'approved',
          respondedAt,
          respondedByUserId: CURRENT_USER.userId,
        }
      : item,
  );
  return member;
}

export function rejectMockJoinRequest(roomId: string, requestId: string): RoomJoinRequest | null {
  const existing = state.joinRequests.find(
    (item) => item.id === requestId && item.roomId === roomId,
  );
  if (existing === undefined) return null;
  const updated: RoomJoinRequest = {
    ...existing,
    status: 'rejected',
    respondedAt: new Date().toISOString(),
    respondedByUserId: CURRENT_USER.userId,
  };
  state.joinRequests = state.joinRequests.map((item) => (item.id === requestId ? updated : item));
  return updated;
}

export function setMockMemberRole(
  roomId: string,
  userId: string,
  role: 'admin' | 'member',
): RoomMember | null {
  const members = state.members.get(roomId);
  const member = members?.find((item) => item.userId === userId);
  if (members === undefined || member === undefined || member.role === 'owner') return null;
  const updated: RoomMember = {
    ...member,
    role,
    roleRevision: String(Number(member.roleRevision) + 1),
  };
  state.members.set(
    roomId,
    members.map((item) => (item.userId === userId ? updated : item)),
  );
  state.rooms = state.rooms.map((room) =>
    room.id === roomId
      ? { ...room, membershipGeneration: String(Number(room.membershipGeneration) + 1) }
      : room,
  );
  return updated;
}

export function setMockRoomPolicies(
  roomId: string,
  patch: Partial<RoomPolicies>,
): RoomDetail | null {
  const room = state.rooms.find((item) => item.id === roomId);
  if (room === undefined) return null;
  state.policies.set(roomId, { ...DEFAULT_MOCK_POLICIES, ...patch });
  return getRoomDetail(roomId);
}

export function setMockRoomAnnouncement(roomId: string, body: string): RoomDetail | null {
  const room = state.rooms.find((item) => item.id === roomId);
  if (room === undefined) return null;
  const previous = state.announcements.get(roomId);
  state.announcements.set(roomId, {
    body,
    revision: String(Number(previous?.revision ?? '1') + 1),
    updatedAt: new Date().toISOString(),
    updatedByUserId: CURRENT_USER.userId,
  });
  return getRoomDetail(roomId);
}

export function removeMockRoomMember(roomId: string, userId: string): boolean {
  const members = state.members.get(roomId);
  if (members === undefined) return false;
  const target = members.find((member) => member.userId === userId);
  if (target === undefined || target.role === 'owner') return false;
  const next = members.filter((member) => member.userId !== userId);
  state.members.set(roomId, next);
  state.rooms = state.rooms.map((room) =>
    room.id === roomId
      ? {
          ...room,
          memberCount: next.length,
          membershipGeneration: String(Number(room.membershipGeneration) + 1),
        }
      : room,
  );
  return true;
}

export function transferMockOwnership(
  roomId: string,
  targetUserId: string,
): TransferRoomOwnershipResult | null {
  const room = state.rooms.find((item) => item.id === roomId);
  const members = state.members.get(roomId);
  const target = members?.find((member) => member.userId === targetUserId);
  const owner = members?.find((member) => member.role === 'owner');
  if (room === undefined || members === undefined || target === undefined) return null;
  const next = members.map((member) => {
    if (member.userId === targetUserId) return { ...member, role: 'owner' as const };
    if (member.userId === owner?.userId) return { ...member, role: 'admin' as const };
    return member;
  });
  state.members.set(roomId, next);
  state.rooms = state.rooms.map((item) =>
    item.id === roomId
      ? { ...item, membershipGeneration: String(Number(item.membershipGeneration) + 1) }
      : item,
  );
  const detail = getRoomDetail(roomId);
  if (detail === null) return null;
  return {
    room: detail,
    previousOwnerUserId: owner?.userId ?? CURRENT_USER.userId,
    newOwnerUserId: targetUserId,
    replayed: false,
  };
}

export function dissolveMockRoom(roomId: string): DissolveRoomResult | null {
  const room = state.rooms.find((item) => item.id === roomId);
  if (room === undefined) return null;
  const memberUserIds = (state.members.get(roomId) ?? []).map((member) => member.userId);
  state.rooms = state.rooms.filter((item) => item.id !== roomId);
  state.members.delete(roomId);
  state.messages.delete(roomId);
  state.pins = state.pins.filter((pin) => pin.roomId !== roomId);
  state.invitations = state.invitations.map((invitation) =>
    invitation.roomId === roomId && invitation.status === 'pending'
      ? { ...invitation, status: 'cancelled', respondedAt: new Date().toISOString() }
      : invitation,
  );
  return { roomId, dissolved: true, memberUserIds, replayed: false };
}

const RECEIPT_TYPES = new Set([
  'delivery.claimed',
  'delivery.completed',
  'delivery.failed',
  'delivery.retried',
  'delivery.cancelled',
  'delivery.released',
]);

export function listMockInbox(
  category: InboxCategory,
  afterSeq: string | undefined,
  limit: number,
): InboxPage {
  const after = afterSeq === undefined ? 0n : BigInt(afterSeq);
  const activeDeliveryIds = new Set(
    state.deliveries
      .filter(
        (delivery) =>
          delivery.recipientUserId === CURRENT_USER.userId &&
          (delivery.status === 'pending' || delivery.status === 'claimed'),
      )
      .map((delivery) => delivery.id),
  );
  const filtered = state.inboxEvents
    .filter((event) => BigInt(event.seq) > after)
    .filter((event) =>
      category === 'all'
        ? true
        : category === 'receipt'
          ? RECEIPT_TYPES.has(event.type)
          : event.type === 'delivery.created' &&
            (category === 'notification' ||
              (event.entityId !== null && activeDeliveryIds.has(event.entityId))),
    )
    .slice()
    .sort((left, right) => Number(BigInt(left.seq) - BigInt(right.seq)));
  const page = filtered.slice(0, limit);
  const hasMore = filtered.length > limit;
  const watermark = state.inboxEvents.reduce(
    (max, event) => (BigInt(event.seq) > BigInt(max) ? event.seq : max),
    '0',
  );
  return {
    events: page,
    nextCursor: page[page.length - 1]?.seq ?? null,
    hasMore,
    watermark,
    pendingCount: state.deliveries.filter(
      (delivery) =>
        delivery.recipientUserId === CURRENT_USER.userId && delivery.status === 'pending',
    ).length,
  };
}

export function seedMockInvitation(overrides: Partial<RoomInvitation> = {}): RoomInvitation {
  const roomId = overrides.roomId ?? 'room_peri_close';
  const room = state.rooms.find((item) => item.id === roomId);
  const inviter = mockContacts[0] ?? { userId: 'user_lin_ke', displayName: '林可' };
  const invitation: RoomInvitation = {
    id: `invitation_${crypto.randomUUID()}`,
    roomId,
    roomTitle: room?.title ?? null,
    inviterUserId: inviter.userId,
    inviterDisplayName: inviter.displayName,
    inviteeUserId: CURRENT_USER.userId,
    inviteeDisplayName: CURRENT_USER.displayName,
    role: 'member',
    status: 'pending',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    respondedAt: null,
    ...overrides,
  };
  state.invitations = [invitation, ...state.invitations];
  return invitation;
}

export function seedMockJoinRequest(overrides: Partial<RoomJoinRequest> = {}): RoomJoinRequest {
  const roomId = overrides.roomId ?? 'room_peri_close';
  const request: RoomJoinRequest = {
    id: `join_${crypto.randomUUID()}`,
    roomId,
    userId: 'user_mira',
    displayName: 'Mira',
    message: '想加入这个群跟进前端验收。',
    status: 'pending',
    createdAt: new Date().toISOString(),
    respondedAt: null,
    respondedByUserId: null,
    ...overrides,
  };
  state.joinRequests = [request, ...state.joinRequests];
  return request;
}

export type SendMockResult =
  | { readonly kind: 'ok'; readonly result: SendMessageResult }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'limit' }
  | { readonly kind: 'target-invalid' }
  | { readonly kind: 'meeting-archived' };

function targetSignature(input: SendMessageInput): string {
  const targets = [...(input.targets ?? [])]
    .map((target) => ({
      userId: target.userId,
      mention: target.mention === true,
      invoke: target.invoke === true,
    }))
    .sort((left, right) => left.userId.localeCompare(right.userId));
  const attachments = (input.attachments ?? []).map((attachment) => ({
    fileId: attachment.fileId,
    versionId: attachment.versionId,
  }));
  return JSON.stringify({
    body: input.body ?? '',
    bodyFormat: input.bodyFormat ?? 'markdown',
    replyToMessageId: input.replyToMessageId ?? null,
    targets,
    attachments,
  });
}

export function sendMockMessage(roomId: string, input: SendMessageInput): SendMockResult {
  const room = state.rooms.find((item) => item.id === roomId);
  const messages = state.messages.get(roomId);
  const members = state.members.get(roomId);
  if (room === undefined || messages === undefined || members === undefined) {
    return { kind: 'not-found' };
  }
  const meeting = state.meetings.find((item) => item.roomId === roomId);
  if (meeting?.status === 'archived') return { kind: 'meeting-archived' };
  if (meeting !== undefined && (input.attachments?.length ?? 0) > 0) return { kind: 'invalid' };

  const signature = targetSignature(input);
  const existing = messages.find((message) => message.clientMessageId === input.clientMessageId);
  if (existing !== undefined) {
    if (
      targetSignature({
        ...input,
        body: existing.body,
        bodyFormat: existing.bodyFormat,
        replyToMessageId: existing.replyToMessageId,
        targets: existing.targets,
      }) !== signature
    ) {
      return { kind: 'conflict' };
    }
    return { kind: 'ok', result: { message: existing, deliveries: [], replayed: true } };
  }

  if ((input.targets?.length ?? 0) > 50) return { kind: 'limit' };

  const targetViews: MessageTargetView[] = [];
  for (const target of input.targets ?? []) {
    const member = members.find((item) => item.userId === target.userId);
    if (member === undefined) return { kind: 'target-invalid' };
    targetViews.push({
      userId: member.userId,
      displayName: member.displayName,
      kind: member.kind,
      mention: target.mention === true,
      invoke: target.invoke === true,
    });
  }

  if (
    input.replyToMessageId !== undefined &&
    input.replyToMessageId !== null &&
    !messages.some((message) => message.id === input.replyToMessageId)
  ) {
    return { kind: 'invalid' };
  }

  const sender = members.find((member) => member.userId === CURRENT_USER.userId) ?? members[0];
  if (sender === undefined) return { kind: 'not-found' };

  const attachments: MessageAttachment[] = [];
  for (const attachmentInput of input.attachments ?? []) {
    const stored = state.attachments.get(`${attachmentInput.fileId}:${attachmentInput.versionId}`);
    if (stored === undefined) return { kind: 'invalid' };
    attachments.push(stored);
  }

  const seq = String((parseSeq(room.headSeq) ?? BigInt(messages.length)) + 1n);
  const message: ChatMessage = {
    id: `msg_${roomId}_${seq}`,
    roomId,
    senderUserId: sender.userId,
    senderDisplayName: sender.displayName,
    senderKind: sender.kind,
    roomSeq: seq,
    clientMessageId: input.clientMessageId,
    body: input.body ?? '',
    bodyFormat: input.bodyFormat ?? 'markdown',
    replyToMessageId: input.replyToMessageId ?? null,
    tombstone: false,
    pinned: false,
    recalledAt: null,
    recalledByUserId: null,
    createdAt: new Date().toISOString(),
    targets: targetViews,
    attachments,
    systemKind: null,
    meetingId: meeting?.id ?? null,
  };

  messages.push(message);
  const now = message.createdAt;
  state.rooms = state.rooms.map((item) =>
    item.id === roomId
      ? {
          ...item,
          headSeq: seq,
          lastMessageSeq: seq,
          lastMessageAt: now,
          lastMessagePreview: preview(message.body),
          lastMessageSenderName: sender.displayName,
          unreadCount: 0,
        }
      : item,
  );
  state.messages.set(roomId, messages);

  const deliveries: MessageDelivery[] = targetViews
    .filter((target) => target.invoke)
    .map((target) => ({
      id: `delivery_${message.id}_${target.userId}`,
      recipientUserId: target.userId,
      originKind: 'message',
      originId: message.id,
      sourceMessageId: message.id,
      roomId,
      status: 'pending',
      attempt: 0,
      maxAttempts: 3,
      claimId: null,
      claimedByUserId: null,
      claimedByDeviceId: null,
      claimedByConnectionId: null,
      claimedAt: null,
      leaseExpiresAt: null,
      nextAttemptAt: null,
      lastError: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: now,
      updatedAt: now,
    }));

  if (deliveries.length > 0) {
    state.deliveries = [...state.deliveries, ...deliveries];
  }

  return {
    kind: 'ok',
    result: { message: projectMessageDeliveryStates(message), deliveries, replayed: false },
  };
}

/** Sender-side reconciliation used by the persistent outbox tests/UI. */
export function getMockSendStatus(
  roomId: string,
  clientMessageId: string,
): SendMessageResult | null {
  const messages = state.messages.get(roomId);
  const message = messages?.find((item) => item.clientMessageId === clientMessageId);
  if (message === undefined) return null;
  const deliveries = state.deliveries.filter((delivery) => delivery.sourceMessageId === message.id);
  return {
    message: projectMessageDeliveryStates(message),
    deliveries,
    replayed: true,
  };
}

function findMessageLocation(
  messageId: string,
): { readonly roomId: string; readonly message: ChatMessage } | null {
  for (const [roomId, messages] of state.messages) {
    const message = messages.find((item) => item.id === messageId);
    if (message !== undefined) return { roomId, message };
  }
  return null;
}

export function listMockPins(roomId: string): readonly RoomPin[] {
  return state.pins
    .filter((pin) => pin.roomId === roomId)
    .slice()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function pinMockMessage(messageId: string): { pin: RoomPin; replayed: boolean } | null {
  const location = findMessageLocation(messageId);
  if (location === null) return null;
  const existing = state.pins.find((pin) => pin.messageId === messageId);
  if (existing !== undefined) return { pin: existing, replayed: true };

  const updated: ChatMessage = { ...location.message, pinned: true };
  state.messages.set(
    location.roomId,
    (state.messages.get(location.roomId) ?? []).map((message) =>
      message.id === messageId ? updated : message,
    ),
  );
  const pin: RoomPin = {
    roomId: location.roomId,
    messageId,
    pinnedByUserId: CURRENT_USER.userId,
    pinnedByDisplayName: CURRENT_USER.displayName,
    createdAt: new Date().toISOString(),
    message: updated,
  };
  state.pins = [pin, ...state.pins];
  return { pin, replayed: false };
}

export function unpinMockMessage(
  messageId: string,
): { roomId: string; messageId: string; unpinned: boolean } | null {
  const location = findMessageLocation(messageId);
  if (location === null) return null;
  const existed = state.pins.some((pin) => pin.messageId === messageId);
  state.pins = state.pins.filter((pin) => pin.messageId !== messageId);
  state.messages.set(
    location.roomId,
    (state.messages.get(location.roomId) ?? []).map((message) =>
      message.id === messageId ? { ...message, pinned: false } : message,
    ),
  );
  return { roomId: location.roomId, messageId, unpinned: existed };
}

export function recallMockMessage(messageId: string): ChatMessage | null {
  const location = findMessageLocation(messageId);
  if (location === null) return null;
  if (location.message.tombstone) return location.message;

  const recalled: ChatMessage = {
    ...location.message,
    body: '',
    tombstone: true,
    pinned: false,
    recalledAt: new Date().toISOString(),
    recalledByUserId: CURRENT_USER.userId,
  };
  state.messages.set(
    location.roomId,
    (state.messages.get(location.roomId) ?? []).map((message) =>
      message.id === messageId ? recalled : message,
    ),
  );
  state.pins = state.pins.filter((pin) => pin.messageId !== messageId);
  state.deliveries = state.deliveries.map((delivery) =>
    delivery.sourceMessageId === messageId && delivery.status !== 'completed'
      ? {
          ...delivery,
          status: 'cancelled',
          cancelledAt: recalled.recalledAt,
          updatedAt: recalled.recalledAt ?? delivery.updatedAt,
        }
      : delivery,
  );
  return recalled;
}

export function listMockSentDeliveries(roomId: string): readonly MessageDelivery[] {
  return state.deliveries
    .filter((delivery) => delivery.roomId === roomId && delivery.sourceMessageId !== null)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function uploadMockRoomAttachment(
  roomId: string,
  file: { readonly name: string; readonly type: string; readonly size: number },
  requestId: string,
): RoomAttachmentUpload {
  const existing = state.uploads.get(requestId);
  if (existing !== undefined) return existing;

  const fileId = `file_${crypto.randomUUID()}`;
  const versionId = `version_${crypto.randomUUID()}`;
  const upload: RoomAttachmentUpload = {
    space: { id: `space_${roomId}`, roomId, status: 'ready' },
    fileId,
    versionId,
    path: `/rooms/${roomId}/${file.name}`,
    name: file.name,
    mimeType: file.type.length > 0 ? file.type : 'application/octet-stream',
    sizeBytes: file.size,
    versionSeq: 1,
    hash: `sha256_${requestId.replaceAll('-', '').slice(0, 16)}`,
    authorUserId: CURRENT_USER.userId,
    authorName: CURRENT_USER.displayName,
  };
  state.uploads.set(requestId, upload);
  state.attachments.set(`${fileId}:${versionId}`, {
    fileRefId: `ref_${versionId}`,
    fileId,
    versionId,
    versionSeq: 1,
    name: upload.name,
    mimeType: upload.mimeType,
    sizeBytes: upload.sizeBytes,
    hash: upload.hash,
    authorUserId: upload.authorUserId,
    authorName: upload.authorName,
    createdAt: new Date().toISOString(),
  });
  return upload;
}

export function getMockAttachment(roomId: string, fileRefId: string): MessageAttachment | null {
  for (const [key, attachment] of state.attachments) {
    if (attachment.fileRefId !== fileRefId) continue;
    const upload = [...state.uploads.values()].find(
      (item) => `${item.fileId}:${item.versionId}` === key,
    );
    if (upload === undefined || upload.space.roomId !== roomId) return null;
    return attachment;
  }
  return null;
}
