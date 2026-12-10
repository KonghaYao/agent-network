import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { createDb, runMigrations, type Db } from '@webots/db';
import { createNetworkService, type NetworkService, type NetworkPrincipal } from '@webots/network';
import type {
  MeetingCoordinatorPort,
  MeetingCoordinatorRun,
  MeetingCoordinatorSubmitInput,
} from './coordinator-port.ts';
import type { MeetingLibraryPort } from './library.ts';
import { MeetingService } from './service.ts';

const url = process.env.TEST_DATABASE_URL;
const describeDb = url && /\/webots_meetings_test(\?|$)/.test(url) ? describe : describe.skip;
let db: Db;
let network: NetworkService;
let meetings: MeetingService;
const orgId = `summary-${crypto.randomUUID()}`;
const human = crypto.randomUUID();
const observer = crypto.randomUUID();
const agent = crypto.randomUUID();
const actor = (userId = human): NetworkPrincipal => ({ userId, organizationId: orgId, kind: 'human', scopes: ['network:read', 'network:write'] });
let parentId: string;
let projectId = '';

class FakeCoordinator implements MeetingCoordinatorPort {
  readonly submitted: MeetingCoordinatorSubmitInput[] = [];
  readonly cancelled: string[] = [];
  mode: 'success' | 'invalid' | 'failure' | 'timeout' | 'conflict' = 'success';
  readonly fileRefId = crypto.randomUUID();
  async submit(input: MeetingCoordinatorSubmitInput): Promise<MeetingCoordinatorRun> {
    this.submitted.push(input);
    if (this.mode === 'conflict') throw new AppError('CONFLICT', 'active run');
    if (this.mode === 'failure') throw new AppError('UNAVAILABLE', 'coordinator failed');
    return {
      id: crypto.randomUUID(), status: this.mode === 'timeout' ? 'running' : 'succeeded', errorCode: null,
      resultFileRefs: this.mode === 'invalid'
        ? [{ ...fileRef('wrong', input.context.meetingId), path: '/Research/wrong.md' }]
        : [fileRef(this.fileRefId, input.context.meetingId)],
      unexpectedMessageIds: [],
    };
  }
  async getRun(runId: string): Promise<MeetingCoordinatorRun> {
    return { id: runId, status: 'running', errorCode: null, resultFileRefs: [], unexpectedMessageIds: [] };
  }
  async requestCancel(runId: string): Promise<void> { this.cancelled.push(runId); }
  classifyError(error: unknown): 'active_run' | 'timeout' | 'failed' | 'unavailable' | 'invalid_result' {
    if (error instanceof AppError && error.code === 'CONFLICT') return 'active_run';
    if (error instanceof AppError && error.code === 'UNAVAILABLE') return this.mode === 'timeout' ? 'timeout' : 'unavailable';
    return 'failed';
  }
}

function fileRef(fileRefId: string, meetingId: string) {
  return {
    fileRefId, spaceId: crypto.randomUUID(), projectId, spacePurpose: 'library', path: '/Deliverables/meeting-test.md',
    mediaType: 'text/markdown', sizeBytes: 100, metadata: { kind: 'meeting_minutes', meeting_id: meetingId },
    contentText: '# Coordinator minutes', fileId: crypto.randomUUID(), versionId: crypto.randomUUID(),
  };
}

class FailingLibrary implements MeetingLibraryPort {
  async writeMinutes(): Promise<never> { throw new AppError('FORBIDDEN', 'library write denied'); }
}
async function create() {
  return (await meetings.create(actor(), { parentRoomId: parentId, title: '系统纪要', participantUserIds: [agent], requestId: crypto.randomUUID() })).meeting;
}

describeDb('本地纪要与主群通知（隔离 PostgreSQL）', () => {
  beforeAll(async () => {
    db = createDb(url!, { onnotice: false });
    const [name] = await db`select current_database() as name`;
    if (name?.name !== 'webots_meetings_test') throw new Error('拒绝使用非会议测试库');
    await runMigrations(db);
    network = createNetworkService(db);
    meetings = new MeetingService(db, network);
    // 隔离库保留重复运行的数据，先通过正式 worker 清空上轮尚未处理的任务。
    for (let batch = 0; batch < 100; batch += 1) {
      const result = await meetings.summary.runOnce();
      if (result.generated === 0) break;
      if (batch === 99) throw new Error('纪要测试前置队列未清空');
    }
    await db`insert into organizations (id, name, status, synced_at) values (${orgId}, '纪要测试', 'active', now())`;
    for (const [id, kind, name] of [[human, 'human', '创建者'], [observer, 'human', '旁观者'], [agent, 'agent', 'Agent']]) {
      await db`insert into users (id, kind, display_name, status) values (${id!}, ${kind!}, ${name!}, 'active')`;
      await db`insert into organization_members (organization_id, user_id, roles, status, synced_at) values (${orgId}, ${id!}, array['Member'], 'active', now())`;
    }
    parentId = (await network.rooms.createGroup(actor(), { title: '纪要主群', memberUserIds: [observer, agent] })).id;
  });
  afterAll(async () => { await db?.end({ timeout: 3 }); });

  test('runOnce 确定性 inline、通知唯一、无 targets/delivery、不受后来收紧的群发言策略影响', async () => {
    const meeting = await create();
    await network.messages.sendMessage(actor(), meeting.roomId, { body: '私密正文不应公开', clientMessageId: crypto.randomUUID(), targets: [] });
    await meetings.end(actor(), meeting.id);
    await db`update rooms set member_message_policy = 'owner_admin' where id = ${parentId}`;
    await Promise.all([meetings.summary.runOnce(), meetings.summary.runOnce()]);
    const ready = await meetings.get(actor(observer), meeting.id);
    expect(ready.summary.status).toBe('ready');
    expect(ready.summary.storage).toBe('inline');
    expect(ready.summaryMarkdown).toContain('消息 1 条');
    expect(ready.summaryMarkdown).not.toContain('私密正文不应公开');
    const notifications = await db`select * from messages where meeting_id = ${meeting.id}`;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.system_kind).toBe('meeting_summary');
    expect(notifications[0]?.body_format).toBe('text');
    expect(notifications[0]?.room_id).toBe(parentId);
    expect(notifications[0]?.sender_user_id).toBe(human);
    const notification = await network.messages.getMessage(actor(observer), parentId, notifications[0]!.id);
    expect(notification.systemKind).toBe('meeting_summary');
    expect(notification.meetingId).toBe(meeting.id);
    expect(notification.targets).toHaveLength(0);
    const targets = await db`select * from message_targets where message_id = ${notification.id}`;
    const deliveries = await db`select * from deliveries where source_message_id = ${notification.id}`;
    expect(targets).toHaveLength(0);
    expect(deliveries).toHaveLength(0);
    const markdown = ready.summaryMarkdown;
    await meetings.summary.runOnce();
    expect((await meetings.get(actor(), meeting.id)).summaryMarkdown).toBe(markdown);
    expect((await db`select id from messages where meeting_id = ${meeting.id}`).length).toBe(1);
    const events = await db`select stream_key from events where entity_id = ${meeting.id} and type = 'meeting.summary.ready'`;
    expect(events.map((row) => row.stream_key).sort()).toEqual([`room:${parentId}`, `room:${meeting.roomId}`].sort());
  });

  test('空会议有纪要，失败重试保留旧内容，权限和尝试上限受控', async () => {
    const meeting = await create();
    await meetings.end(actor(), meeting.id);
    await meetings.summary.runOnce();
    const ready = await meetings.get(actor(), meeting.id);
    expect(ready.summaryMarkdown).toContain('本次会议没有发言记录');
    await db`update meetings set summary_status = 'failed' where id = ${meeting.id}`;
    const denied = await meetings.summary.retry(actor(observer), meeting.id).catch((error: unknown) => error);
    expect(denied).toBeInstanceOf(AppError);
    expect((denied as AppError).code).toBe('FORBIDDEN');
    const retried = await meetings.summary.retry(actor(), meeting.id);
    expect(retried.summary.status).toBe('pending');
    expect(retried.summaryMarkdown).toBe(ready.summaryMarkdown);
    await meetings.summary.runOnce();
    expect((await meetings.get(actor(), meeting.id)).summaryMarkdown).toBe(ready.summaryMarkdown);
    expect((await db`select id from messages where meeting_id = ${meeting.id}`).length).toBe(1);
    await db`update meetings set summary_status = 'failed', summary_attempts = 10 where id = ${meeting.id}`;
    const limit = await meetings.summary.retry(actor(), meeting.id).catch((error: unknown) => error);
    expect((limit as AppError).code).toBe('LIMIT');
  });

  test('创建者已离开主群时记录永久通知错误，不伪造发送者或重复重试', async () => {
    const isolated = await network.rooms.createGroup(actor(observer), { title: '通知权限', memberUserIds: [human, agent] });
    const { meeting } = await meetings.create(actor(), { parentRoomId: isolated.id, participantUserIds: [agent], requestId: crypto.randomUUID() });
    await meetings.end(actor(), meeting.id);
    await network.governance.leave(actor(), isolated.id);
    await meetings.summary.runOnce();
    const [row] = await db`select summary_status, notification_error, summary_next_attempt_at from meetings where id = ${meeting.id}`;
    expect(row?.summary_status).toBe('ready');
    expect(row?.notification_error).toBe('NOT_FOUND');
    expect(row?.summary_next_attempt_at).toBeNull();
    expect((await db`select id from messages where meeting_id = ${meeting.id}`).length).toBe(0);
    await meetings.summary.runOnce();
    expect((await db`select id from messages where meeting_id = ${meeting.id}`).length).toBe(0);
  });
});
