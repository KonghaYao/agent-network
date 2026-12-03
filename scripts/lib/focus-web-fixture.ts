/**
 * Focus Web 验收共享 fixture。
 *
 * 负责构建 web、启动隔离服务、注册 Human/Agent、创建房间与消息，并通过 SQL
 * 种入 owner 的看板数据。`verify-focus-web.ts` 与
 * `verify-focus-web-quick-ask.ts` 共用同一套 setup，业务断言仍留在各自脚本。
 */

import { Database } from 'bun:sqlite';
import { join, resolve } from 'node:path';

import type { Page } from 'playwright';

import { focusTodoProgress } from '../../src/domain/focus/progress';
import { rawTool, startServer } from './web-test-fixture';

const ROOT = resolve(import.meta.dir, '../..');
const AT = Date.now();

export interface Actor {
  actor_id: string;
  name: string;
  kind: string;
}

interface RoomDetail {
  room: { room_id: string; title?: string };
}

interface FocusStatusView {
  enabled: boolean;
  status: string;
  counts: { needs_me: number; tracking: number; done: number; archived: number };
  secretary_actor_id: string | null;
  runtime_ready: boolean;
}

interface MessageIds {
  gate: string;
  regression: string;
  design: string;
  rota: string;
  retro: string;
  pack: string;
  delivered: string;
  private: string;
}

interface Seeded {
  gateRoom: string;
  otherRoom: string;
  privateRoom: string;
  agentRoom: string;
  agentMessage: string;
  gateEvidenceMessage: string;
  messages: MessageIds;
}

export interface FocusWebFixture {
  server: { base: string; dataDir: string; stop: () => Promise<void> };
  db: Database;
  tokenA: string;
  tokenB: string;
  tokenC: string;
  tokenD: string;
  tokenE: string;
  humanA: Actor;
  humanB: Actor;
  humanC: Actor;
  humanD: Actor;
  agentE: Actor;
  gateRoom: string;
  otherRoom: string;
  privateRoom: string;
  agentRoom: string;
  agentMessage: string;
  close: () => Promise<void>;
}

export function requestId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
}

async function befriend(requesterToken: string, targetToken: string, targetId: string): Promise<void> {
  const requested = await rawTool<{
    status: string;
    request: { contact_request_id: string } | null;
  }>(requesterToken, 'network_contact_request', {
    request_id: requestId('contact_request'),
    actor_id: targetId,
  });
  if (requested.status === 'accepted') return;
  if (!requested.request) throw new Error(`好友申请未进入 pending: ${requested.status}`);
  await rawTool(targetToken, 'network_contact_request_respond', {
    request_id: requestId('contact_accept'),
    contact_request_id: requested.request.contact_request_id,
    action: 'accept',
  });
}

async function send(token: string, roomId: string, body: string): Promise<string> {
  const sent = await rawTool<{ message: { message_id: string } }>(token, 'network_message_send', {
    request_id: requestId('send'),
    client_message_id: crypto.randomUUID(),
    room_id: roomId,
    body,
    invoke: [],
  });
  return sent.message.message_id;
}

async function createRoom(token: string, members: string[], title: string): Promise<string> {
  const created = await rawTool<RoomDetail>(token, 'network_room_create', {
    request_id: requestId('room'),
    kind: 'group',
    members,
    title,
  });
  return created.room.room_id;
}

/** 接受指定 token 在该群的全部待确认邀请，让 Agent 能向来源群发送。 */
async function acceptRoomInvites(token: string, roomId: string): Promise<number> {
  const listing = await rawTool<{
    items: { invitation_id: string; room_id: string; can_respond: boolean }[];
  }>(token, 'network_room_invite_get', { limit: 100 });
  let accepted = 0;
  for (const item of listing.items) {
    if (item.room_id !== roomId || !item.can_respond) continue;
    await rawTool(token, 'network_room_invite_respond', {
      request_id: requestId('invite'),
      invitation_id: item.invitation_id,
      action: 'accept',
    });
    accepted += 1;
  }
  return accepted;
}

async function enableAndActivate(token: string, ownerId: string, db: Database): Promise<string> {
  const status = await rawTool<FocusStatusView>(token, 'network_focus_enable', {
    request_id: requestId('focus_enable'),
  });
  if (!status.secretary_actor_id) throw new Error('开启后缺少秘书 actor');
  db.prepare(
    "UPDATE focus_bindings SET status = 'active', enabled_at = ?, updated_at = ? WHERE owner_actor_id = ?",
  ).run(AT, AT, ownerId);
  return status.secretary_actor_id;
}

function seedItem(
  db: Database,
  input: {
    itemId: string;
    owner: string;
    secretary: string;
    title: string;
    column: 'needs_me' | 'tracking' | 'done';
    nextStep?: string;
    waitingOn?: string | null;
    dueText?: string | null;
    dueAt?: number | null;
    summary?: string;
    todos?: { id: string; text: string; state: 'todo' | 'doing' | 'done' }[];
    version?: number;
    archivedAt?: number | null;
    updatedAt?: number;
  },
): void {
  db.prepare(
    `INSERT INTO focus_items
       (item_id, owner_actor_id, secretary_actor_id, title, column_key, next_step,
        waiting_on, due_at, due_text, summary, progress, todos_json, version, archived_at, archived_by,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.itemId,
    input.owner,
    input.secretary,
    input.title,
    input.column,
    input.nextStep ?? '',
    input.waitingOn ?? null,
    input.dueAt ?? null,
    input.dueText ?? null,
    input.summary ?? '',
    focusTodoProgress(input.todos ?? []),
    JSON.stringify(input.todos ?? []),
    input.version ?? 1,
    input.archivedAt ?? null,
    input.archivedAt ? input.owner : null,
    AT,
    input.updatedAt ?? AT,
  );
}

function seedEvidence(
  db: Database,
  input: {
    evidenceId: string;
    itemId: string;
    owner: string;
    roomId: string;
    messageId: string;
    purpose?: string;
    createdAt?: number;
  },
): void {
  db.prepare(
    `INSERT INTO focus_evidence
       (evidence_id, item_id, owner_actor_id, source_kind, source_key, room_id, message_id,
        delivery_id, source_revision, purpose, occurred_at, created_at)
     VALUES (?, ?, ?, 'message', ?, ?, ?, NULL, 1, ?, ?, ?)`,
  ).run(
    input.evidenceId,
    input.itemId,
    input.owner,
    `message:${input.messageId}`,
    input.roomId,
    input.messageId,
    input.purpose ?? 'source',
    input.createdAt ?? AT,
    input.createdAt ?? AT,
  );
}

function seed(db: Database, owner: Actor, other: Actor, secretary: string, data: Seeded): void {
  const m = data.messages;
  const base = {
    gateEvidenceMessage: data.gateEvidenceMessage,
  };
  seedItem(db, {
    itemId: 'fit_gate',
    owner: owner.actor_id,
    secretary,
    title: '确认 RC2 灰度放行',
    column: 'needs_me',
    nextStep: '确认是否放行，回复发布群',
    waitingOn: '我来决定',
    dueText: '今天 16:00',
    summary: '回归 32/32 通过，周敏已私聊交付 RC2，轮到你确认是否放行。',
    todos: Array.from({ length: 5 }, (_, index) => ({
      id: `gate_todo_${index}`, text: index === 0 ? '已核对回归' : `放行步骤 ${index + 1}`,
      state: index < 3 ? 'done' : index === 3 ? 'doing' : 'todo',
    })),
    version: 3,
    updatedAt: AT + 100,
  });
  seedEvidence(db, {
    evidenceId: 'fev_gate_old',
    itemId: 'fit_gate',
    owner: owner.actor_id,
    roomId: data.gateRoom,
    messageId: m.gate,
    createdAt: AT + 1,
  });
  seedEvidence(db, {
    evidenceId: 'fev_gate_delivery',
    itemId: 'fit_gate',
    owner: owner.actor_id,
    roomId: data.otherRoom,
    messageId: base.gateEvidenceMessage,
    purpose: 'delivery',
    createdAt: AT + 2,
  });
  db.prepare(
    `INSERT INTO focus_revisions
       (revision_id, item_id, version, decision_id, changes_json, reason, evidence_json, created_at)
     VALUES (?, 'fit_gate', 3, ?, '{}', '周敏交付安装包', '[]', ?)`,
  ).run('frev_gate_3', 'dec_gate_3', AT + 3);

  seedItem(db, {
    itemId: 'fit_retro',
    owner: owner.actor_id,
    secretary,
    title: '整理本轮灰度复盘',
    column: 'needs_me',
    nextStep: '把一页灰度复盘发给阿宁',
    waitingOn: '我的交付',
    dueText: '明天 10:00',
    summary: '阿宁另行委托你整理一页复盘，包含放行决定和交付时间。',
    todos: [
      { id: 'retro_prepared', text: '准备复盘材料', state: 'done' },
      { id: 'retro_send', text: '整理并发送复盘', state: 'doing' },
      { id: 'retro_confirm', text: '确认复盘回执', state: 'todo' },
    ],
    version: 1,
    updatedAt: AT + 90,
  });
  seedEvidence(db, {
    evidenceId: 'fev_retro',
    itemId: 'fit_retro',
    owner: owner.actor_id,
    roomId: data.gateRoom,
    messageId: m.retro,
  });
  // 最新来源来自 Agent：快速询问应走 invoke 而不是 mentions。
  seedEvidence(db, {
    evidenceId: 'fev_retro_agent',
    itemId: 'fit_retro',
    owner: owner.actor_id,
    roomId: data.agentRoom,
    messageId: data.agentMessage,
    createdAt: AT + 20,
  });

  seedItem(db, {
    itemId: 'fit_restricted',
    owner: owner.actor_id,
    secretary,
    title: '失去来源的旧事项',
    column: 'needs_me',
    nextStep: '旧的下一次动作',
    summary: '这条内容不应出现在界面上。',
    version: 1,
    updatedAt: AT + 80,
  });
  seedEvidence(db, {
    evidenceId: 'fev_restricted_visible',
    itemId: 'fit_restricted',
    owner: owner.actor_id,
    roomId: data.gateRoom,
    messageId: m.pack,
  });
  seedEvidence(db, {
    evidenceId: 'fev_restricted_hidden',
    itemId: 'fit_restricted',
    owner: owner.actor_id,
    roomId: data.privateRoom,
    messageId: m.private,
  });

  const trackingTitles = [
    '等周敏交付 RC2 安装包',
    '跟进事项 01',
    '跟进事项 02',
    '跟进事项 03',
    '跟进事项 04',
    '跟进事项 05',
    '跟进事项 06',
    '跟进事项 07',
    '跟进事项 08',
  ];
  trackingTitles.forEach((title, index) => {
    const itemId = index === 0 ? 'fit_wait' : `fit_track_${index}`;
    seedItem(db, {
      itemId,
      owner: owner.actor_id,
      secretary,
      title,
      column: 'tracking',
      nextStep: title === '等周敏交付 RC2 安装包' ? '等周敏确认' : '等待对方进展',
      waitingOn: index === 0 ? '周敏' : '对方',
      summary: '测试跟进列。',
      updatedAt: AT - index,
    });
    seedEvidence(db, {
      evidenceId: `fev_${itemId}`,
      itemId,
      owner: owner.actor_id,
      roomId: index === 0 ? data.otherRoom : data.gateRoom,
      messageId: index === 0 ? m.delivered : m.regression,
      createdAt: AT + index,
    });
  });

  seedItem(db, {
    itemId: 'fit_done',
    owner: owner.actor_id,
    secretary,
    title: '选定移动端导航方案',
    column: 'done',
    nextStep: '',
    summary: '你已确认第二版，乔伊可以进稿。',
    version: 1,
    updatedAt: AT - 20,
  });
  seedEvidence(db, {
    evidenceId: 'fev_done',
    itemId: 'fit_done',
    owner: owner.actor_id,
    roomId: data.gateRoom,
    messageId: m.design,
  });

  seedItem(db, {
    itemId: 'fit_archived',
    owner: owner.actor_id,
    secretary,
    title: '交周末值班排班表',
    column: 'needs_me',
    nextStep: '',
    summary: '已完成并归档。',
    version: 2,
    archivedAt: AT - 100,
    updatedAt: AT - 100,
  });
  seedEvidence(db, {
    evidenceId: 'fev_archived',
    itemId: 'fit_archived',
    owner: owner.actor_id,
    roomId: data.gateRoom,
    messageId: m.rota,
  });

  // 另一位 owner 的卡：A 的看板与快速跳转都不得出现。
  seedItem(db, {
    itemId: 'fit_other_owner',
    owner: other.actor_id,
    secretary: 'agt_other_secretary_placeholder',
    title: '周敏的私事：整理值班表',
    column: 'needs_me',
    nextStep: '只给周敏看',
    summary: '另一 owner 的内容。',
    version: 1,
  });
}

export async function waitText(
  page: Page,
  selector: string,
  text: string,
  timeout = 15_000,
): Promise<void> {
  await page.locator(selector).filter({ hasText: text }).first().waitFor({ timeout });
}

export async function openEntryBoard(page: Page): Promise<void> {
  await page.locator('#focus-entry').waitFor({ state: 'visible' });
  await page.locator('#focus-entry').click();
  await page.locator('#focus-board').waitFor({ state: 'visible' });
}

export interface EntryRowLayout {
  sameRow: boolean;
  entryRightOfName: boolean;
  sameLine: boolean;
  rowScrollWidth: number;
  rowClientWidth: number;
  entryRight: number;
  rowRight: number;
}

/** 入口必须嵌在账号名称行内、位于名称右侧，且不把名称行撑出横向溢出。 */
export async function entryRowLayout(page: Page): Promise<EntryRowLayout | null> {
  return page.evaluate(() => {
    const entry = document.getElementById('focus-entry');
    const name = document.getElementById('account-name');
    const row = entry?.closest('.account-name-row');
    if (!entry || !name || !(row instanceof HTMLElement)) return null;
    const entryBox = entry.getBoundingClientRect();
    const nameBox = name.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const insideRow = (box: DOMRect): boolean =>
      box.top >= rowBox.top - 0.5 && box.bottom <= rowBox.bottom + 0.5;
    return {
      sameRow: row === name.closest('.account-name-row'),
      entryRightOfName: entryBox.left >= nameBox.right - 0.5,
      sameLine: insideRow(entryBox) && insideRow(nameBox),
      rowScrollWidth: row.scrollWidth,
      rowClientWidth: row.clientWidth,
      entryRight: entryBox.right,
      rowRight: rowBox.right,
    };
  });
}

export async function entryIsHitTarget(page: Page): Promise<boolean> {
  return page.locator('#focus-entry').evaluate((node) => {
    const box = node.getBoundingClientRect();
    const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return target === node || node.contains(target);
  });
}

/** 构建 web；两个验收脚本各自可独立运行。 */
async function buildWeb(): Promise<void> {
  const build = Bun.spawnSync(['bun', 'run', 'build:web'], {
    cwd: ROOT,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (build.exitCode !== 0) throw new Error('构建 web 失败');
}

export async function startFocusWebFixture(): Promise<FocusWebFixture> {
  await buildWeb();
  const server = await startServer();
  process.env.AGENTNET_URL = server.base;
  let db: Database | undefined;
  try {
    const tokenA = crypto.randomUUID();
    const tokenB = crypto.randomUUID();
    const tokenC = crypto.randomUUID();
    const tokenD = crypto.randomUUID();
    const humanA = await rawTool<Actor>(tokenA, 'network_register', {
      request_id: requestId('reg'),
      kind: 'human',
      name: '林舟',
    });
    const humanB = await rawTool<Actor>(tokenB, 'network_register', {
      request_id: requestId('reg'),
      kind: 'human',
      name: '周敏',
    });
    const humanC = await rawTool<Actor>(tokenC, 'network_register', {
      request_id: requestId('reg'),
      kind: 'human',
      name: '空看板',
    });
    const humanD = await rawTool<Actor>(tokenD, 'network_register', {
      request_id: requestId('reg'),
      kind: 'human',
      name: '宋青',
    });
    const tokenE = crypto.randomUUID();
    const agentE = await rawTool<Actor>(tokenE, 'network_register', {
      request_id: requestId('reg'),
      kind: 'agent',
      name: '放行助手',
      agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
    });
    await befriend(tokenA, tokenB, humanB.actor_id);
    await befriend(tokenB, tokenD, humanD.actor_id);
    await befriend(tokenA, tokenE, agentE.actor_id);

    const gateRoom = await createRoom(tokenA, [humanB.actor_id], '版本发布群');
    const otherRoom = await createRoom(tokenA, [humanB.actor_id], '灰度验收群');
    const privateRoom = await createRoom(tokenB, [humanD.actor_id], '周敏的私事');
    const agentRoom = await createRoom(tokenA, [agentE.actor_id], '发布协作群');
    await acceptRoomInvites(tokenE, agentRoom);
    const agentMessage = await send(tokenE, agentRoom, '回归已经通过，建议按计划放行。');

    const messages = {
      gate: await send(
        tokenA,
        gateRoom,
        '本轮 RC2 灰度，等回归结果和安装包都齐了，由我拍板。周敏负责交包。',
      ),
      regression: await send(tokenB, gateRoom, '回归 32/32 通过，结果已核对。'),
      design: await send(tokenA, gateRoom, '空状态插画第二版已确认。'),
      rota: await send(tokenA, gateRoom, '周末排班表我先整理。'),
      retro: await send(tokenA, gateRoom, '阿宁请你明天 10:00 前交一页灰度复盘。'),
      pack: await send(tokenB, gateRoom, 'RC2 安装包已准备好。'),
      delivered: await send(
        tokenB,
        otherRoom,
        '发布群约定的 RC2 安装包已经交付，版本 rc2。林舟，轮到你确认灰度了。',
      ),
      private: await send(tokenB, privateRoom, '这里只有周敏能看到。'),
    };

    const openDb = new Database(join(server.dataDir, 'agent-network.sqlite'));
    db = openDb;
    openDb.exec('PRAGMA busy_timeout = 5000;');
    const secretaryA = await enableAndActivate(tokenA, humanA.actor_id, openDb);
    const secretaryB = await enableAndActivate(tokenB, humanB.actor_id, openDb);
    seed(openDb, humanA, humanB, secretaryA, {
      gateRoom,
      otherRoom,
      privateRoom,
      agentRoom,
      agentMessage,
      gateEvidenceMessage: messages.delivered,
      messages,
    });
    // B 自己的卡使用 B 的秘书；A 永远读不到。
    openDb
      .prepare('UPDATE focus_items SET secretary_actor_id = ? WHERE item_id = ?')
      .run(secretaryB, 'fit_other_owner');

    let closed = false;
    return {
      server,
      db: openDb,
      tokenA,
      tokenB,
      tokenC,
      tokenD,
      tokenE,
      humanA,
      humanB,
      humanC,
      humanD,
      agentE,
      gateRoom,
      otherRoom,
      privateRoom,
      agentRoom,
      agentMessage,
      async close() {
        if (closed) return;
        closed = true;
        openDb.close();
        await server.stop();
      },
    };
  } catch (error) {
    db?.close();
    await server.stop();
    throw error;
  }
}
