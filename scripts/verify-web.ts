/**
 * 浏览器验收：SPA 路由、状态缓存、加载/错误收口与响应式布局。
 *
 * 脚本自托管一个临时 Bun 实例（随机端口 + 临时 DATA_DIR，启用 MCPP Files），用 rawRpc
 * 创建人类/Agent/房间 fixture，文件模块使用真实上传与 room_files 工具；只对失败与
 * 延迟场景做请求级故障注入，不替换成功响应。然后由 Playwright 驱动真实页面。
 * 首次运行前如本机没有 Chromium，执行 `bunx playwright install chromium`。
 * 运行：bun run test:web
 */

import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import { Database } from 'bun:sqlite';
import { strToU8, zipSync } from 'fflate';
import { chromium, type Browser, type Locator, type Page } from 'playwright';

import { extractMessageFileLinks } from '../src/contracts/file-links';
import { LIMITS } from '../src/contracts/limits';
import { maskSecrets } from '../src/web/features/memory/mask';
import { FenixApiError } from '../src/web/features/memory/fenix/api';
import { toHindsightFailure } from '../src/web/features/memory/fenix/failure';
import { logFenixError } from '../src/web/features/memory/fenix/log-error';
import {
  appendMention,
  buildSendPlan,
  needsLatestMentionProbe,
  resolveReplyAgentTarget,
  type HistoryItem,
  type HistoryMessage,
  type RoomMember,
  type RoomView,
} from '../src/web/lib/chat';
import {
  callTool,
  check,
  checkEqual,
  checksPassed,
  connectClient,
  newToken,
  openSubscription,
  sleep,
} from './lib/harness';
import { messageFileLinkFixtures } from './lib/room-file-archive';
import { initScript, makeContext, rawTool, startServer } from './lib/web-test-fixture';
import { runPresenceRestartAcceptance } from './lib/presence-restart';
import { runPresenceIdleNotificationCheck } from './lib/presence-idle';
import { runFileTicketSecretChecks } from './lib/file-ticket-secret-check';

export { makeContext, rawTool, startServer };

interface Actor {
  actor_id: string;
  agent_session_id?: string | null;
  name: string;
}

interface RoomDetail {
  room: {
    room_id: string;
    kind: string;
    title?: string;
    head_seq: string;
    my_last_read_seq?: string;
    updated_at: string;
    member_count?: number;
  };
  members: { actor_id: string; kind: string; name: string }[];
}

interface McpCall {
  method: string | null;
  name: string | null;
  body: unknown;
  aborted: boolean;
}

function streamCallsExpression(): string {
  return `(window.__mcpCalls || []).filter(function (call) { return call.stream === true; })`;
}

function roomHeadSubscriptionsExpression(): string {
  return `(window.__mcpCalls || []).filter(function (call) {
    return call.method === 'subscriptions/listen' &&
      JSON.stringify(call.subscriptions || []).indexOf('agentnet://rooms/') >= 0;
  }).length`;
}

const DEPRECATED_PROMPT_SCRIPTS = ['agentnet.sh', 'agent_tasks.sh', '-watch.sh'];
const REMOVED_PROMPT_TEXT = ['群聊 @ 规则', 'share_url', 'AGENTNET_MCP_URL', '身份名称：'];

interface RawContactRequestView {
  status: string;
  request: { contact_request_id: string } | null;
}

/** 建立双向好友：申请后由目标本人接受，绝不因 kind=agent 自动同意。 */
async function rawBefriend(
  requesterToken: string,
  targetToken: string,
  target: { actor_id?: string; agent_session_id?: string },
): Promise<void> {
  const requested = await rawTool<RawContactRequestView>(requesterToken, 'network_contact_request', {
    request_id: requestId('contact_request'),
    ...(target.actor_id
      ? { actor_id: target.actor_id }
      : { agent_session_id: target.agent_session_id }),
  });
  if (requested.status === 'accepted') return;
  if (!requested.request) throw new Error(`好友申请未进入 pending: ${requested.status}`);
  await rawTool(targetToken, 'network_contact_request_respond', {
    request_id: requestId('contact_accept'),
    contact_request_id: requested.request.contact_request_id,
    action: 'accept',
  });
}

/** 管理者向自有 Agent 申请会自动接受；用于网络 Agent 创建后的建联。 */
async function rawOwnAgentLink(
  requesterToken: string,
  target: { actor_id?: string; agent_session_id?: string },
): Promise<void> {
  const requested = await rawTool<RawContactRequestView>(requesterToken, 'network_contact_request', {
    request_id: requestId('contact_request'),
    ...(target.actor_id
      ? { actor_id: target.actor_id }
      : { agent_session_id: target.agent_session_id }),
  });
  if (requested.status !== 'accepted') {
    throw new Error(`自有 Agent 未自动建立关系: ${requested.status}`);
  }
}

function requestId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
}

function parseRgbColor(value: string): [number, number, number] {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/u.exec(value);
  if (!match) throw new Error(`无法解析颜色：${value}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance(color: string): number {
  const [r, g, b] = parseRgbColor(color);
  const channel = (value: number): number => {
    const unit = value / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 对比度；用于断言 danger 按钮的文字与背景始终可读。 */
function contrastRatio(foreground: string, background: string): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

function roomLink(roomId: string): string {
  return `#room-list a.room-item[href="/c/${encodeURIComponent(roomId)}"]`;
}

async function lensoSecondaryColor(page: Page): Promise<string> {
  return page.evaluate(() => {
    const sample = document.createElement('span');
    sample.style.color = 'var(--lenso-label-secondary)';
    document.body.append(sample);
    const color = getComputedStyle(sample).color;
    sample.remove();
    return color;
  });
}

async function lensoBackgroundColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const sample = document.createElement('span');
    sample.style.backgroundColor = `var(--lenso-${name})`;
    document.body.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return color;
  }, token);
}

/** 读取应用页语义色（`--wx-*`），避免把柔和红等覆盖值写死成 Lenso 默认色。 */
async function appBackgroundColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const sample = document.createElement('span');
    sample.style.backgroundColor = `var(--${name})`;
    document.body.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return color;
  }, token);
}

/** 等待左侧会话列表出现指定名称的条目（direct 名称会由后台补全）。 */
async function waitRoomListName(page: Page, name: string): Promise<void> {
  await page.waitForFunction(
    `(function () {
      const items = Array.from(document.querySelectorAll('#room-list a.room-item'));
      return items.some(function (item) {
        const label = item.querySelector('.room-name');
        return label && label.textContent === ${JSON.stringify(name)};
      });
    })()`,
  );
}

async function waitRoom(page: Page, roomId: string, expectedTitle: string): Promise<void> {
  await page.waitForURL(`**/c/${roomId}`);
  try {
    await page.waitForFunction(
      `document.getElementById('title') && document.getElementById('title').textContent === ${JSON.stringify(expectedTitle)} && document.getElementById('chat-body').getAttribute('aria-busy') === 'false'`,
    );
  } catch (error) {
    console.log('DEBUG waitRoom failed', {
      roomId,
      expectedTitle,
      url: page.url(),
      title: await page.locator('#title').textContent(),
      subtitle: await page.locator('#subtitle').textContent(),
      loading: await page.locator('#chat-loading').isVisible(),
      errorText: await page.locator('#chat-error-text').textContent(),
      calls: await page.evaluate(
        `(window.__mcpCalls || []).slice(-10).map(function (call) { return call.name || call.method; }).join(',')`,
      ),
      fetchLog: await page.evaluate(
        `(window.__fetchLog || []).slice(-18).map(function (entry) {
          return entry.phase + ':' + (entry.name || '') + ':' + (entry.roomId || '') + ':' + (entry.detail || '');
        }).join(' | ')`,
      ),
    });
    throw error;
  }
}

/** 已加载消息数来自时间线数据窗口；虚拟列表只挂载可见项。 */
async function messageCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const node = document.getElementById('messages');
    const loaded = node?.getAttribute('data-loaded-message-count');
    if (loaded !== null && loaded !== undefined) return Number(loaded);
    return document.querySelectorAll('#messages .msg').length;
  });
}

/**
 * 逐屏采样已挂载消息的展开入口。
 * 虚拟列表只挂载视口附近条目；截断预览在自动展开完成前会隐藏按钮，
 * 因此把“自动展开中”也视为可展开状态，只断言预览态不丢入口。
 */
async function sampleMessageExpandButtons(page: Page): Promise<{
  sampled: number;
  truncated: number;
  missing: number;
}> {
  const seen = new Map<string, { truncated: boolean; expandable: boolean }>();
  const collect = async (): Promise<void> => {
    const rows = (await page.evaluate(`(() => {
      return Array.from(document.querySelectorAll('#messages .msg[data-message-id]'))
        .map(function (node) {
          return {
            id: node.getAttribute('data-message-id') || '',
            truncated: Boolean(node.querySelector('.msg-plain-preview')),
            expandable: Boolean(node.querySelector('.expand')) ||
              node.getAttribute('data-auto-pending') === 'true'
          };
        });
    })()`)) as { id: string; truncated: boolean; expandable: boolean }[];
    for (const row of rows) {
      if (!row.id) continue;
      const previous = seen.get(row.id);
      seen.set(row.id, {
        truncated: row.truncated || Boolean(previous?.truncated),
        expandable: row.expandable || Boolean(previous?.expandable),
      });
    }
  };
  await collect();
  const startTop = (await page.evaluate(
    `document.getElementById('messages')?.scrollTop ?? 0`,
  )) as number;
  let steps = 0;
  for (let step = 0; step < 80; step += 1) {
    const moved = (await page.evaluate(`(() => {
      const node = document.getElementById('messages');
      if (!node) return false;
      const before = node.scrollTop;
      node.dispatchEvent(new WheelEvent('wheel', { deltaY: 600, bubbles: true }));
      node.scrollTop = Math.min(node.scrollHeight - node.clientHeight, before + 1000);
      return node.scrollTop > before + 1;
    })()`)) as boolean;
    await sleep(120);
    await collect();
    steps += 1;
    if (!moved) break;
  }
  const rows = Array.from(seen.values());
  const endTop = (await page.evaluate(
    `document.getElementById('messages')?.scrollTop ?? 0`,
  )) as number;
  console.log(
    `LONG_HISTORY_EXPAND_SAMPLE ${JSON.stringify({ sampled: rows.length, startTop, endTop, steps })}`,
  );
  return {
    sampled: rows.length,
    truncated: rows.filter((row) => row.truncated).length,
    missing: rows.filter((row) => row.truncated && !row.expandable).length,
  };
}

/** 当前挂载的截断预览是否都有展开入口（自动展开中除外）。 */
async function mountedTruncatedMissingExpand(page: Page): Promise<{
  truncated: number;
  missing: number;
}> {
  const rows = (await page.evaluate(`(() => {
    return Array.from(document.querySelectorAll('#messages .msg[data-message-id]'))
      .map(function (node) {
        return {
          truncated: Boolean(node.querySelector('.msg-plain-preview')),
          expandable: Boolean(node.querySelector('.expand')) ||
            node.getAttribute('data-auto-pending') === 'true'
        };
      });
  })()`)) as { truncated: boolean; expandable: boolean }[];
  return {
    truncated: rows.filter((row) => row.truncated).length,
    missing: rows.filter((row) => row.truncated && !row.expandable).length,
  };
}

async function sendRoomMessage(token: string, roomId: string, body: string): Promise<void> {
  await rawTool(token, 'network_message_send', {
    request_id: requestId('msg'),
    client_message_id: crypto.randomUUID(),
    room_id: roomId,
    body,
  });
}

/** 成员操作在读取好友期间禁用；测试先等 icon 可用再展开菜单。 */
async function openMemberRowMenu(row: Locator): Promise<Locator> {
  const menu = row.locator('.member-menu');
  if (await menu.isVisible()) return menu;
  const toggle = row.locator('.member-menu-toggle');
  await toggle.waitFor();
  await waitUntil(async () => !(await toggle.isDisabled()), '成员操作可用', 10_000);
  await toggle.click();
  await menu.waitFor({ state: 'visible' });
  return menu;
}

/** 刷新/滚动可能在点击前收起菜单；重开后再点，模拟用户重新操作。 */
async function clickMemberMenuItem(row: Locator, label: string): Promise<void> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const menu = await openMemberRowMenu(row);
    try {
      await menu.locator('.member-menu-item').filter({ hasText: label }).click({ timeout: 3_000 });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** 发送带 invoke 的消息并返回 message_id，用于投递回执验收。 */
async function sendInvokeMessage(
  token: string,
  roomId: string,
  body: string,
  invoke: string[],
): Promise<string> {
  const sent = await rawTool<{ message: { message_id: string } }>(token, 'network_message_send', {
    request_id: requestId('send'),
    client_message_id: crypto.randomUUID(),
    room_id: roomId,
    body,
    invoke,
  });
  return sent.message.message_id;
}

interface PendingDeliveryRef {
  delivery_id: string;
  message_id: string;
}

async function pendingDeliveryFor(token: string, messageId: string): Promise<PendingDeliveryRef> {
  const found = await pendingDeliveryOrNull(token, messageId);
  if (!found) throw new Error(`消息 ${messageId} 没有 pending 投递`);
  return found;
}

/** 负向断言使用：没有 pending 投递时返回 null，而不是让等待/断言提前抛错。 */
async function pendingDeliveryOrNull(
  token: string,
  messageId: string,
): Promise<PendingDeliveryRef | null> {
  const inbox = await rawTool<{ items: PendingDeliveryRef[] }>(token, 'network_inbox_list', {
    state: 'pending',
    limit: 50,
  });
  return inbox.items.find((item) => item.message_id === messageId) ?? null;
}

interface DeliveryClaimRef {
  delivery_id: string;
  attempt: number;
  claim_id: string;
}

async function claimDelivery(token: string, deliveryId: string): Promise<DeliveryClaimRef> {
  return rawTool<DeliveryClaimRef>(token, 'network_delivery_claim', {
    request_id: requestId('claim'),
    delivery_id: deliveryId,
  });
}

async function completeDelivery(token: string, claim: DeliveryClaimRef): Promise<void> {
  await rawTool(token, 'network_delivery_complete', {
    request_id: requestId('complete'),
    delivery_id: claim.delivery_id,
    attempt: claim.attempt,
    claim_id: claim.claim_id,
  });
}

async function failDelivery(token: string, claim: DeliveryClaimRef): Promise<void> {
  await rawTool(token, 'network_delivery_fail', {
    request_id: requestId('fail'),
    delivery_id: claim.delivery_id,
    attempt: claim.attempt,
    claim_id: claim.claim_id,
    error: '验收失败',
  });
}

/** 等待实时订阅建立，避免状态变更通知在页面订阅前发出。 */
async function waitStreamConnected(page: Page): Promise<void> {
  await page.waitForFunction(
    `(window.__fetchLog || []).some(function (entry) {
      return entry.name === 'subscriptions/listen' && entry.phase === 'resolved';
    })`,
  );
}

function receiptSelector(messageId: string): string {
  return `#messages div.msg-receipt[data-receipt-for="${messageId}"]`;
}

/** 创建由指定人类管理的 Agent 并建立双向关系，用于群成员添加场景。 */
async function createAgentFriend(token: string, name: string): Promise<Actor> {
  const created = await rawTool<Actor>(token, 'network_agent_create', {
    request_id: requestId('create_agent'),
    name,
  });
  await rawOwnAgentLink(token, { agent_session_id: created.agent_session_id ?? undefined });
  return created;
}

/** 只写个人收藏；使用未认领 Agent，确认收藏不会被当作候选或群成员。 */
async function createBookmarkFriend(token: string, name: string): Promise<Actor> {
  const agentToken = `ank_${crypto.randomUUID().replaceAll('-', '')}`;
  const created = await rawTool<Actor>(agentToken, 'network_register', {
    request_id: requestId('register_agent'),
    kind: 'agent',
    name,
    agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  await rawTool(token, 'network_contact_add', {
    request_id: requestId('contact'),
    agent_session_id: created.agent_session_id,
  });
  return created;
}

/** 批量创建双向好友，覆盖 network_contacts_list 的 100 条分页与第 2 页读取。 */
async function createFillerFriends(token: string, count: number): Promise<Actor[]> {
  const actors: Actor[] = [];
  const batchSize = 10;
  for (let start = 0; start < count; start += batchSize) {
    const size = Math.min(batchSize, count - start);
    const batch = await Promise.all(
      Array.from({ length: size }, (_, offset) =>
        createAgentFriend(token, `分页好友 ${String(start + offset + 1).padStart(3, '0')}`),
      ),
    );
    actors.push(...batch);
  }
  return actors;
}

/** 分页读取全部双向好友，供“选择器候选数”断言避免依赖历史累计条数。 */
async function loadAllContacts(token: string): Promise<{ actor_id: string; name: string }[]> {
  const contacts: { actor_id: string; name: string }[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const args: Record<string, unknown> = { limit: 100 };
    if (cursor) args.cursor = cursor;
    const result = await rawTool<{
      items: { actor_id: string; name: string; relation: string }[];
      has_more: boolean;
      next_cursor: string | null;
    }>(token, 'network_contacts_list', args);
    // 单侧收藏不是好友，不能成为群成员候选。
    contacts.push(...result.items.filter((item) => item.relation === 'active'));
    if (!result.has_more || !result.next_cursor) break;
    cursor = result.next_cursor;
  }
  return contacts;
}

/** 分页读取当前 human 可管理的 Agent，供候选数断言覆盖合并来源（含归档用于断言隐藏）。 */
async function loadAllManagedAgents(token: string): Promise<
  { actor_id: string; name: string; archived?: boolean; disabled?: boolean }[]
> {
  const agents: { actor_id: string; name: string; archived?: boolean; disabled?: boolean }[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const args: Record<string, unknown> = { limit: 100, include_archived: true };
    if (cursor) args.cursor = cursor;
    const result = await rawTool<{
      items: { actor_id: string; name: string; archived?: boolean; disabled?: boolean }[];
      has_more: boolean;
      next_cursor: string | null;
    }>(token, 'network_agents_managed_list', args);
    agents.push(...result.items);
    if (!result.has_more || !result.next_cursor) break;
    cursor = result.next_cursor;
  }
  return agents;
}

/** 接受指定 token 在该房间的全部待确认邀请；夹具用于把 invited 转成 active。 */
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

/** 统一的 Promise 确认框：读取文案并点击确认/取消，替代原生 window.confirm。 */
async function resolveConfirmDialog(page: Page, accept: boolean): Promise<string> {
  const dialog = page.locator('#confirm-dialog[open]');
  await dialog.waitFor();
  const message = (await dialog.locator('#confirm-dialog-message').textContent()) ?? '';
  await dialog.locator(accept ? '[data-confirm-ok]' : '[data-confirm-cancel]').click();
  return message;
}

async function waitForText(page: Page, selector: string, text: string, timeout = 10_000): Promise<void> {  if (selector === '#messages') {
    // 本地 outbox 的“发送中”也含正文；只有真实消息行才能证明服务端提交并回读。
    await page.locator('#messages .msg').filter({ hasText: text }).first().waitFor({ state: 'attached', timeout });
    return;
  }
  await page.waitForFunction(
    `(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      return Boolean(node && node.textContent && node.textContent.indexOf(${JSON.stringify(text)}) >= 0);
    })()`,
    undefined,
    { timeout },
  );
}

/**
 * PDF 新标签的目标地址。
 *
 * 默认的 headless shell 没有 Chromium PDF viewer：导航会停在 about:blank，
 * 但 `pdf-open` 在子文档里留下带真实 `/f/` 地址的导航链接。完整 Chromium
 * 下直接返回 popup URL；两种环境都能断言目标地址，而不是只看“弹了窗口”。
 */
async function pdfPopupTargetUrl(popup: Page): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < 3_000) {
    const url = popup.url();
    if (url.includes('/f/')) return url;
    await sleep(50);
  }
  return (await popup.locator('a[href]').first().getAttribute('href').catch(() => null)) ?? popup.url();
}

/** 等待服务端消息气泡（不含本地发送状态行），用于 UI 自发消息的断言。 */
async function waitForMessageText(page: Page, text: string, timeout = 10_000): Promise<void> {
  await page.waitForFunction(
    `(() => {
      const items = document.querySelectorAll('#messages .msg');
      return Array.from(items).some(
        (item) => item.textContent && item.textContent.indexOf(${JSON.stringify(text)}) >= 0,
      );
    })()`,
    undefined,
    { timeout },
  );
}

interface PresenceTimelineItem {
  kind: 'message' | 'presence';
  transition?: 'online' | 'offline';
  presence_event_id?: string;
  message_id?: string;
}

/**
 * 模拟关系表建立前创建的旧 direct 房间：保留 contacts，但删掉关系行。
 * 仅用于本地验收实例；生产库不得执行。
 */
function removeLegacyContactRelation(dataDir: string, actorA: string, actorB: string): void {
  const pairKey = [actorA, actorB].sort().join('|');
  const db = new Database(`${dataDir}/agent-network.sqlite`, { readwrite: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.prepare('DELETE FROM contact_relations WHERE pair_key = ?').run(pairKey);
  } finally {
    db.close();
  }
}

/**
 * 等请求触碰产生的在线状态自然过期。
 *
 * A03 的建联 fixture 会先用 Agent token 接受好友申请；请求触碰把 Agent 记为
 * online。若此时直接创建 direct 房间，这次上线的 generation 没有房间可写，
 * 但下线时 `presence_pending_rooms` 已经包含新房间，会留下一条孤立的“下线”
 * 行。因此在建房前等状态回到 offline，让后续真实连接生成完整的一对时间线。
 */
async function waitAgentOffline(dataDir: string, agentId: string): Promise<void> {
  const db = new Database(`${dataDir}/agent-network.sqlite`, { readonly: true });
  try {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const row = db
        .prepare('SELECT phase FROM agent_presence_state WHERE actor_id = ?')
        .get(agentId) as { phase?: string } | null;
      if (row?.phase === 'offline') return;
      if (Date.now() > deadline) {
        throw new Error(`等待 Agent 离线超时: ${JSON.stringify(row)}`);
      }
      await sleep(100);
    }
  } finally {
    db.close();
  }
}

/** 用真实 stream + login 生成一组上线/下线，供浏览器时间线断言。 */
async function seedPresence(
  agentToken: string,
  humanToken: string,
  roomId: string,
  agentId: string,
): Promise<void> {
  const connection = await connectClient(agentToken);
  await openSubscription(connection.client, ['agentnet://stream']);
  await callTool(connection.client, 'network_login', {});
  await sleep(100);
  await connection.close();
  // 上一次转换留下的 offline 行会满足“存在 offline”这一条件，必须等本次
  // generation 的 pending 被确认、房间快照明确回到 false，再核对时间线。
  const deadline = Date.now() + 10_000;
  for (;;) {
    const detail = await rawTool<{
      members: { actor_id: string; online?: boolean | null }[];
    }>(humanToken, 'network_room_get', { room_id: roomId });
    const peer = detail.members.find((member) => member.actor_id === agentId);
    if (peer?.online === false) break;
    if (Date.now() > deadline) throw new Error('等待上下线时间线写入超时');
    await sleep(100);
  }
  const page = await rawTool<{ timeline_items?: PresenceTimelineItem[] }>(
    humanToken,
    'network_history_list',
    { room_id: roomId, view: 'timeline', limit: 100 },
  );
  const items = (page.timeline_items ?? []).filter((item) => item.kind === 'presence');
  if (
    !items.some((item) => item.transition === 'online') ||
    !items.some((item) => item.transition === 'offline')
  ) {
    throw new Error(`上下线时间线缺失: ${JSON.stringify(items)}`);
  }
}

async function fixture(dataDir: string): Promise<{
  humanToken: string;
  human: Actor;
  agentAToken: string;
  agentBToken: string;
  agentA: Actor;
  agentB: Actor;
  direct: RoomDetail;
  group: RoomDetail;
  extra: RoomDetail;
}> {
  const humanToken = crypto.randomUUID();
  const human = await rawTool<Actor>(humanToken, 'network_register', {
    request_id: requestId('web_reg'),
    kind: 'human',
    name: '浏览器验收人类',
  });
  const agentAToken = `ank_${crypto.randomUUID().replaceAll('-', '')}`;
  const agentBToken = `ank_${crypto.randomUUID().replaceAll('-', '')}`;
  const agentA = await rawTool<Actor>(agentAToken, 'network_register', {
    request_id: requestId('reg'),
    kind: 'agent',
    name: '验收 Agent A',
    agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  const agentB = await rawTool<Actor>(agentBToken, 'network_register', {
    request_id: requestId('reg'),
    kind: 'agent',
    name: '验收 Agent B',
    agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  // A01：归档/重发等管理操作只允许管理者或委托；旧自注册 Agent 通过
  // Agent 发起 + human 确认的双端认领绑定，不再依赖“知道 actor_id 即可管理”。
  const claim = await rawTool<{ claim_id: string; code: string }>(
    agentBToken,
    'network_agent_claim_start',
    { request_id: requestId('claim') },
  );
  await rawTool(humanToken, 'network_agent_claim_confirm', {
    request_id: requestId('claim'),
    claim_id: claim.claim_id,
    code: claim.code,
  });
  // Agent A 是未认领的自注册 Agent，需本人接受；Agent B 已由 human 认领，
  // 管理者申请会按 auto_manager 自动建联。
  await rawBefriend(humanToken, agentAToken, {
    agent_session_id: agentA.agent_session_id ?? undefined,
  });
  await rawOwnAgentLink(humanToken, { agent_session_id: agentB.agent_session_id ?? undefined });
  // 等 A 的请求触碰过期后再建 direct，避免下线转换给新房间补写孤立下线行。
  await waitAgentOffline(dataDir, agentA.actor_id);
  const direct = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('room'),
    kind: 'direct',
    members: [agentA.actor_id],
  });
  // Agent A 未认领、Agent B 由 human 管理：两者都直接 active，无需邀请。
  const group = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('room'),
    kind: 'group',
    title: '测试群',
    members: [agentA.actor_id, agentB.actor_id],
  });
  const extra = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('room'),
    kind: 'direct',
    members: [agentB.actor_id],
  });
  for (let index = 0; index < 30; index += 1) {
    await rawTool(humanToken, 'network_message_send', {
      request_id: requestId('msg'),
      client_message_id: crypto.randomUUID(),
      room_id: direct.room.room_id,
      body: `D 消息 ${index + 1}`,
    });
  }
  for (const text of ['群消息 1', '群消息 2']) {
    await rawTool(humanToken, 'network_message_send', {
      request_id: requestId('msg'),
      client_message_id: crypto.randomUUID(),
      room_id: group.room.room_id,
      body: text,
    });
  }
  for (let index = 0; index < 3; index += 1) {
    await rawTool(humanToken, 'network_message_send', {
      request_id: requestId('msg'),
      client_message_id: crypto.randomUUID(),
      room_id: extra.room.room_id,
      body: `E 消息 ${index + 1}`,
    });
  }
  await seedPresence(agentAToken, humanToken, direct.room.room_id, agentA.actor_id);
  // 所有房间标记已读；presence 不改变 head，之后不应因上下线出现红点。
  for (const room of [direct, group, extra]) {
    const current = await rawTool<RoomDetail>(humanToken, 'network_room_get', {
      room_id: room.room.room_id,
    });
    await rawTool(humanToken, 'network_room_mark_read', {
      room_id: room.room.room_id,
      through_seq: current.room.head_seq,
    });
  }
  return { humanToken, human, agentAToken, agentBToken, agentA, agentB, direct, group, extra };
}

interface UploadCall {
  name: string;
  size: number;
  bodySize: number;
  authorization: boolean;
  version: string | null;
  at: number;
}

interface RealUpload {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  publicUrl: string;
}

interface UploadSpec {
  name: string;
  mimeType: string;
  body: string | Uint8Array;
}

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==',
  'base64',
);
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const ARCHIVE_TEXT = '压缩包文本内容';
const ARCHIVE_MARKDOWN = '# 归档 Markdown\n\n压缩包内的 Markdown。';
const ARCHIVE_HTML = '<script>window.__zipXss = 1</script><h1>归档 HTML</h1>';

function archiveZipFixture(): Uint8Array {
  return zipSync({
    '说明.txt': strToU8(ARCHIVE_TEXT),
    '说明.md': strToU8(ARCHIVE_MARKDOWN),
    '图片.png': new Uint8Array(PNG_BYTES),
    '文档.pdf': new Uint8Array(PDF_BYTES),
    '页面.html': strToU8(ARCHIVE_HTML),
    '程序.exe': new Uint8Array([0x4d, 0x5a, 0x00, 0x00]),
  });
}

function archiveManyEntriesFixture(): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (let index = 0; index <= LIMITS.fileArchiveEntriesMax; index += 1) {
    files[`entry-${String(index).padStart(4, '0')}.txt`] = strToU8('x');
  }
  return zipSync(files);
}

const CSV_XSS = '<img src=x onerror="window.__csvXss=1">';
const CSV_SCRIPT = '<script>window.__csvXss=2</script>';

function csvReportFixture(): string {
  return [
    '\uFEFF名称,备注,数量',
    '"Ada, Lovelace","第一行\n第二行",3',
    '',
    '"说 ""你好""","带,逗号",5',
    `"${CSV_XSS.replaceAll('"', '""')}","${CSV_SCRIPT.replaceAll('"', '""')}",7`,
  ].join('\n');
}

function csvManyRowsFixture(): string {
  const lines = ['编号,名称,备注'];
  for (let index = 0; index < LIMITS.csvPreviewMaxRows + 5; index += 1) {
    lines.push(`${index},行${index},ok`);
  }
  return lines.join('\n');
}

function csvOversizedFixture(): string {
  const lines = ['列一,列二,列三'];
  for (let index = 0; index < 5000; index += 1) {
    lines.push(`${index},${'数'.repeat(20)},${'x'.repeat(30)}`);
  }
  return lines.join('\n');
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeout = 10_000,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await sleep(50);
  }
  throw new Error(`等待超时：${label}`);
}

async function bottomGap(page: Page): Promise<number> {
  return (await page.evaluate(`(() => {
    const node = document.getElementById('messages');
    return node ? node.scrollHeight - node.scrollTop - node.clientHeight : 0;
  })()`)) as number;
}

async function waitForBottom(page: Page, label: string, timeout = 8_000): Promise<void> {
  await waitUntil(async () => (await bottomGap(page)) <= 2, label, timeout);
}

/**
 * 懒 Markdown：消息进入视口附近才升级。先滚到目标消息，再等待 root；
 * 随后回到最新，避免影响后续“粘底发送/冻结”断言。
 */
async function waitForLazyMarkdown(locator: Locator): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  await locator.locator('.msg-markdown').waitFor();
  const page = locator.page();
  await scrollMessagesToBottom(page);
}

async function scrollMessagesToBottom(page: Page): Promise<void> {
  await page.evaluate(`(() => {
    const node = document.getElementById('messages');
    if (node) node.scrollTop = node.scrollHeight;
  })()`);
  await waitUntil(async () => (await bottomGap(page)) <= 2, '消息区回到底部', 3_000);
}

/** 懒 Markdown 分批升级：等 root 数稳定，避免用升级中途的布局做锚点断言。 */
async function waitForMarkdownSettled(page: Page, timeout = 10_000): Promise<void> {
  let last = -1;
  let stableSince = Date.now();
  await waitUntil(
    async () => {
      const count = await page.locator('#messages .msg-markdown').count();
      if (count !== last) {
        last = count;
        stableSince = Date.now();
        return false;
      }
      return Date.now() - stableSince >= 500;
    },
    'Markdown 升级稳定',
    timeout,
  );
}

interface BubbleLayout {
  view: number;
  doc: number;
  messagesClient: number;
  messagesScroll: number;
  rowWidth: number;
  contentWidth: number;
  contentMaxWidth: number;
  maxWidthRaw: string;
  bubbleWidth: number;
  bubbleClientWidth: number;
  bubbleScrollWidth: number;
  background: string;
  sender: string;
  preScroll: number;
  preClient: number;
  tableScroll: number;
  tableClient: number;
}

/** 读取单条消息的气泡几何与滚动边界，用于宽度、暗色和溢出断言。 */
async function bubbleLayout(locator: Locator): Promise<BubbleLayout> {
  return locator.evaluate((node) => {
    const messages = document.getElementById('messages');
    const content = node.querySelector('.msg-content');
    const bubble = node.querySelector('.bubble');
    const pre = node.querySelector('.msg-markdown .md-pre');
    const table = node.querySelector('.msg-markdown .md-table-wrap');
    if (!messages || !content || !bubble) {
      throw new Error('消息缺少 .msg-content 或 .bubble');
    }
    const row = node.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const bubbleRect = bubble.getBoundingClientRect();
    const sender = node.querySelector('.msg-sender');
    const maxWidthRaw = getComputedStyle(content).maxWidth;
    const parsedMaxWidth = Number.parseFloat(maxWidthRaw);
    // Chrome 对 min()/calc() 返回未解析表达式；按行宽换算成实际上限。
    const percentLimit = /min\(\s*([\d.]+)%/u.exec(maxWidthRaw);
    const subtractLimit = /-\s*([\d.]+)px/u.exec(maxWidthRaw);
    const resolvedMaxWidth = Number.isFinite(parsedMaxWidth)
      ? parsedMaxWidth
      : Math.min(
          percentLimit ? (row.width * Number(percentLimit[1])) / 100 : Number.POSITIVE_INFINITY,
          subtractLimit ? row.width - Number(subtractLimit[1]) : Number.POSITIVE_INFINITY,
        );
    return {
      view: window.innerWidth,
      doc: document.documentElement.scrollWidth,
      messagesClient: messages.clientWidth,
      messagesScroll: messages.scrollWidth,
      rowWidth: row.width,
      contentWidth: contentRect.width,
      contentMaxWidth: Number.isFinite(resolvedMaxWidth) ? resolvedMaxWidth : row.width - 56,
      maxWidthRaw,
      bubbleWidth: bubbleRect.width,
      bubbleClientWidth: bubble.clientWidth,
      bubbleScrollWidth: bubble.scrollWidth,
      background: getComputedStyle(bubble).backgroundColor,
      sender: sender ? (sender.textContent || '').trim() : '',
      preScroll: pre ? pre.scrollWidth : 0,
      preClient: pre ? pre.clientWidth : 0,
      tableScroll: table ? table.scrollWidth : 0,
      tableClient: table ? table.clientWidth : 0,
    };
  });
}

async function messagesScrollTop(page: Page): Promise<number> {
  return (await page.evaluate(
    `document.getElementById('messages') ? document.getElementById('messages').scrollTop : 0`,
  )) as number;
}

interface DrawboardPixels {
  colored: number;
  opaque: number;
  red: number;
  width: number;
  height: number;
}

interface DrawboardState {
  objects: number;
  undoEnabled: boolean;
  redoEnabled: boolean;
  insertEnabled: boolean;
}

/** 画板 canvas 的双帧等待：Fabric 在 pointerup 后异步渲染。 */
async function settleDrawboard(page: Page): Promise<void> {
  await page.evaluate(`new Promise(function (resolve) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { resolve(true); });
    });
  })`);
}

async function drawboardPixels(page: Page): Promise<DrawboardPixels | null> {
  return (await page.evaluate(`(() => {
    const lower = document.querySelector('[data-drawboard-overlay="1"] .lower-canvas');
    if (!lower) return null;
    const data = lower.getContext('2d').getImageData(0, 0, lower.width, lower.height).data;
    let colored = 0;
    let opaque = 0;
    let red = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] === 0) continue;
      opaque += 1;
      if (data[index] < 250 || data[index + 1] < 250 || data[index + 2] < 250) colored += 1;
      if (data[index] > 180 && data[index + 1] < 130 && data[index + 2] < 130) red += 1;
    }
    return { colored, opaque, red, width: lower.width, height: lower.height };
  })()`)) as DrawboardPixels | null;
}

async function drawboardState(page: Page): Promise<DrawboardState | null> {
  return (await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-drawboard-overlay="1"]');
    if (!overlay) return null;
    const undo = document.getElementById('db-undo');
    const redo = document.getElementById('db-redo');
    const insert = document.getElementById('db-insert');
    return {
      objects: Number(overlay.dataset.dbObjects || 0),
      undoEnabled: Boolean(undo && !undo.disabled),
      redoEnabled: Boolean(redo && !redo.disabled),
      insertEnabled: Boolean(insert && !insert.disabled)
    };
  })()`)) as DrawboardState | null;
}

async function waitDrawboardObjects(page: Page, count: number): Promise<void> {
  await page.waitForFunction(
    `(function () {
      const overlay = document.querySelector('[data-drawboard-overlay="1"]');
      return overlay ? Number(overlay.dataset.dbObjects || 0) === ${count} : false;
    })()`,
  );
  await settleDrawboard(page);
}

/** 在画板 canvas 上按相对坐标拖拽，避开 Retina/CSS 缩放细节。 */
async function drawboardDrag(
  page: Page,
  from: [number, number],
  to: [number, number],
): Promise<void> {
  const box = await page.locator('[data-drawboard-overlay="1"] canvas.upper-canvas').boundingBox();
  if (!box) throw new Error('画板 canvas 不可见');
  const startX = box.x + box.width * from[0];
  const startY = box.y + box.height * from[1];
  const endX = box.x + box.width * to[0];
  const endY = box.y + box.height * to[1];
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 10 });
  await page.mouse.up();
}

async function openDrawboard(page: Page): Promise<void> {
  await page.locator('#attach-file').click();
  await page.locator('#attach-menu-draw').click();
  await page.locator('[data-drawboard-overlay="1"]').waitFor();
  await settleDrawboard(page);
}

/** 与 captureAnchor 一致：视口内第一个相交的消息（忽略时间胶囊/底部 sentinel）。 */
async function firstVisibleMessageId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const list = document.getElementById('messages');
    if (!list) return null;
    const listTop = list.getBoundingClientRect().top;
    const listBottom = list.getBoundingClientRect().bottom;
    for (const node of Array.from(list.children)) {
      if (node.classList.contains('messages-end')) continue;
      const rect = node.getBoundingClientRect();
      if (rect.top >= listBottom || rect.bottom <= listTop) continue;
      const messageId = node.getAttribute('data-message-id');
      if (messageId) return messageId;
    }
    return null;
  });
}

/** 读取某条消息相对消息区顶部的偏移；消息不在 DOM 中时返回 null。 */
async function messageOffset(page: Page, messageId: string): Promise<number | null> {
  return page.evaluate((id) => {
    const list = document.getElementById('messages');
    const node = list ? list.querySelector(`[data-message-id="${id}"]`) : null;
    if (!list || !node) return null;
    return node.getBoundingClientRect().top - list.getBoundingClientRect().top;
  }, messageId);
}

/** 只统计当前房间的 mark_read，避免其他会话的定时已读干扰断言。 */
async function markReadCalls(page: Page, roomId: string): Promise<number> {
  return (await page.evaluate(`(window.__mcpCalls || []).filter(function (call) {
    const args = call.body && call.body.params ? call.body.params.arguments : null;
    return call.name === 'network_room_mark_read' && args && args.room_id === ${JSON.stringify(roomId)};
  }).length`)) as number;
}

async function timelineMessageIds(page: Page): Promise<string[]> {
  return (await page.evaluate(`Array.from(document.querySelectorAll('#messages .msg'))
    .map(function (node) { return node.getAttribute('data-message-id') || ''; })`)) as string[];
}

/** 用真实 MCPP Files 上传；返回真实 fileId 与公开地址。 */
async function uploadRealFile(
  token: string,
  base: string,
  spec: UploadSpec,
): Promise<RealUpload> {
  const bytes = typeof spec.body === 'string' ? new TextEncoder().encode(spec.body) : spec.body;
  const response = await fetch(`${base}/mcp-upload`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'MCPP-Files-Version': '1',
      'content-type': spec.mimeType,
      'MCPP-File-Name': encodeURIComponent(spec.name),
      'MCPP-File-Size': String(bytes.length),
    },
    body: bytes as unknown as BodyInit,
  });
  if (response.status !== 201) {
    throw new Error(`真实上传失败 ${spec.name}: HTTP ${response.status}`);
  }
  return (await response.json()) as RealUpload;
}

async function bindRealFile(token: string, roomId: string, fileId: string): Promise<void> {
  await rawTool(token, 'network_room_file_bind', {
    request_id: requestId('file_bind'),
    room_id: roomId,
    file_id: fileId,
  });
}

/** 真实上传 + bind，用于准备浏览器文件列表。 */
async function seedRoomFiles(
  token: string,
  base: string,
  roomId: string,
  specs: UploadSpec[],
): Promise<RealUpload[]> {
  const uploaded: RealUpload[] = [];
  for (const spec of specs) {
    const file = await uploadRealFile(token, base, spec);
    await bindRealFile(token, roomId, file.fileId);
    uploaded.push(file);
  }
  return uploaded;
}

/** 只观察真实上传请求头，不替换响应。 */
async function observeUploads(page: Page): Promise<{ calls: UploadCall[] }> {
  const calls: UploadCall[] = [];
  await page.route('**/mcp-upload', async (route) => {
    const request = route.request();
    const headers = request.headers();
    const encodedName = headers['mcpp-file-name'] ?? '';
    let name = encodedName;
    try {
      name = decodeURIComponent(encodedName);
    } catch {
      name = encodedName;
    }
    calls.push({
      name,
      size: Number(headers['mcpp-file-size'] ?? 0),
      bodySize: request.postDataBuffer()?.length ?? 0,
      authorization: (headers['authorization'] ?? '').startsWith('Bearer '),
      version: headers['mcpp-files-version'] ?? null,
      at: Date.now(),
    });
    await route.continue();
  });
  return { calls };
}

/** 记录真实 `/f/` 请求的 Range 头，不替换服务端响应。 */
async function observeFileRanges(page: Page): Promise<{ ranges: Record<string, string> }> {
  const ranges: Record<string, string> = {};
  await page.route('**/f/**', async (route) => {
    const range = route.request().headers()['range'];
    if (range) ranges[new URL(route.request().url()).pathname] = range;
    try {
      await route.continue();
    } catch {
      // 关闭预览会中止请求；记录已发生即可。
    }
  });
  return { ranges };
}

interface HeadCall {
  path: string;
  at: number;
}

interface HeadObserver {
  heads: HeadCall[];
  maxActive: number;
  delayMs: number;
}

/** 记录消息卡片的 HEAD；可临时延迟以观察客户端并发上限。 */
async function observeFileHeads(page: Page): Promise<HeadObserver> {
  const state: HeadObserver = { heads: [], maxActive: 0, delayMs: 0 };
  let active = 0;
  await page.route('**/f/**', async (route) => {
    if (route.request().method() !== 'HEAD') {
      await route.fallback();
      return;
    }
    state.heads.push({ path: new URL(route.request().url()).pathname, at: Date.now() });
    active += 1;
    if (active > state.maxActive) state.maxActive = active;
    try {
      if (state.delayMs > 0) await sleep(state.delayMs);
      await route.fallback();
    } finally {
      active -= 1;
    }
  });
  return state;
}

function headCount(observer: HeadObserver, fileId: string): number {
  return observer.heads.filter((call) => call.path === `/f/${fileId}`).length;
}

async function mcpCallCount(page: Page, name: string): Promise<number> {
  return (await page.evaluate(
    `(window.__mcpCalls || []).filter(function (call) { return call.name === ${JSON.stringify(name)}; }).length`,
  )) as number;
}

async function roomCallCount(page: Page, name: string, roomId: string): Promise<number> {
  return (await page.evaluate(`(window.__mcpCalls || []).filter(function (call) {
    const args = call.body && call.body.params ? call.body.params.arguments : null;
    return call.name === ${JSON.stringify(name)} && args && args.room_id === ${JSON.stringify(roomId)};
  }).length`)) as number;
}

/** 首屏刷新请求：当前房间、无 cursor 的 history。 */
async function roomHistoryWithoutCursor(page: Page, roomId: string): Promise<number> {
  return (await page.evaluate(`(window.__mcpCalls || []).filter(function (call) {
    const args = call.body && call.body.params ? call.body.params.arguments : null;
    return call.name === 'network_history_list' && args &&
      args.room_id === ${JSON.stringify(roomId)} && !args.cursor;
  }).length`)) as number;
}

/**
 * 带 cursor 的“更早”历史请求 = “加载更早”；首屏不带 cursor。
 * after 是断线补页，单独统计，不能算作加载更早。
 */
async function olderCursors(page: Page): Promise<string[]> {
  return (await page.evaluate(`(() => {
    return (window.__mcpCalls || []).filter(function (call) {
      const args = call.body && call.body.params ? call.body.params.arguments : null;
      return call.name === 'network_history_list' && args && args.cursor &&
        args.direction !== 'after';
    }).map(function (call) { return call.body.params.arguments.cursor; });
  })()`)) as string[];
}

interface TimelineAfterCall {
  cursor?: string;
  view?: string;
  limit?: number;
}

/** 断线补页请求：只统计当前房间 direction=after 的时间线游标。 */
async function timelineAfterCalls(
  page: Page,
  roomId: string,
): Promise<TimelineAfterCall[]> {
  return (await page.evaluate(`(() => {
    return (window.__mcpCalls || []).filter(function (call) {
      const args = call.body && call.body.params ? call.body.params.arguments : null;
      return call.name === 'network_history_list' && args &&
        args.room_id === ${JSON.stringify(roomId)} && args.direction === 'after';
    }).map(function (call) { return call.body.params.arguments; });
  })()`)) as TimelineAfterCall[];
}

interface OlderUiState {
  hidden: boolean;
  disabled: boolean;
  text: string;
  statusText: string;
  statusHidden: boolean;
  pagerHidden: boolean;
}

async function olderUiState(page: Page): Promise<OlderUiState> {
  return (await page.evaluate(`(() => {
    const older = document.getElementById('older');
    const status = document.getElementById('older-status');
    const pager = document.getElementById('history-pager');
    return {
      hidden: Boolean(older && older.hidden),
      disabled: Boolean(older && older.disabled),
      text: older ? older.textContent : '',
      statusText: status ? status.textContent : '',
      statusHidden: Boolean(status && status.hidden),
      pagerHidden: Boolean(pager && pager.hidden)
    };
  })()`)) as OlderUiState;
}

async function fileListCallCount(page: Page): Promise<number> {
  return mcpCallCount(page, 'network_room_file_list');
}

const AVATAR_ICON_FILES = [
  'codex-color.svg',
  'claude-color.svg',
  'anthropic.svg',
  'gemini-color.svg',
  'deepseek-color.svg',
  'qwen-color.svg',
  'grok.svg',
  'xai.svg',
  'mistral-color.svg',
  'perplexity-color.svg',
  'cursor.svg',
  'githubcopilot.svg',
  'openai.svg',
  'meta-color.svg',
];

const TIBO_ICON_FILE = 'tibo.png';
const TIBO_ICON_SRC = '/agent-icons/tibo.png';
const POTETO_ICON_FILE = 'poteto.png';
const POTETO_ICON_SRC = '/agent-icons/poteto.png';
const KONGHAYAO_ICON_FILE = 'konghayao.png';
const KONGHAYAO_ICON_SRC = '/agent-icons/konghayao.png';

const AVATAR_MAPPINGS: [string, string | null][] = [
  ['Tibo Reset', TIBO_ICON_SRC],
  ['tibo-agent', TIBO_ICON_SRC],
  ['Agent Tibo', TIBO_ICON_SRC],
  ['poteto', POTETO_ICON_SRC],
  ['Poteto Agent', POTETO_ICON_SRC],
  ['KonghaYao', KONGHAYAO_ICON_SRC],
  ['konghayao', KONGHAYAO_ICON_SRC],
  ['Codex 测试', '/agent-icons/codex-color.svg'],
  ['Claude 测试员', '/agent-icons/claude-color.svg'],
  ['Gemini 2.5', '/agent-icons/gemini-color.svg'],
  ['DeepSeek R1', '/agent-icons/deepseek-color.svg'],
  ['Qwen 通义千问', '/agent-icons/qwen-color.svg'],
  ['通义千问', '/agent-icons/qwen-color.svg'],
  ['千问', '/agent-icons/qwen-color.svg'],
  ['Grok 4', '/agent-icons/grok.svg'],
  ['xAI', '/agent-icons/xai.svg'],
  ['Mistral Large', '/agent-icons/mistral-color.svg'],
  ['Perplexity Sonar', '/agent-icons/perplexity-color.svg'],
  ['Cursor Agent', '/agent-icons/cursor.svg'],
  ['GitHub Copilot', '/agent-icons/githubcopilot.svg'],
  ['Copilot', '/agent-icons/githubcopilot.svg'],
  ['OpenAI GPT', '/agent-icons/openai.svg'],
  ['GPT-5', '/agent-icons/openai.svg'],
  ['ChatGPT', '/agent-icons/openai.svg'],
  ['Anthropic', '/agent-icons/anthropic.svg'],
  ['Meta Llama', '/agent-icons/meta-color.svg'],
  ['Llama 3', '/agent-icons/meta-color.svg'],
  ['Google Bard', '/agent-icons/gemini-color.svg'],
  ['琶洲-dsh-dsh', null],
  ['Ver 部署 Agent', null],
  ['Peri 部署 Agent', null],
];

interface AvatarAgent {
  actor: Actor;
  token: string;
}

async function registerAvatarAgent(humanToken: string, name: string): Promise<AvatarAgent> {
  const created = await rawTool<Actor & { token: string }>(humanToken, 'network_agent_create', {
    request_id: requestId('avatar_create'),
    name,
  });
  await rawOwnAgentLink(humanToken, { agent_session_id: created.agent_session_id ?? undefined });
  return {
    actor: {
      actor_id: created.actor_id,
      name: created.name,
      agent_session_id: created.agent_session_id,
    },
    token: created.token,
  };
}

/**
 * 品牌头像验收：资源可访问、关键词映射、侧栏/消息/成员/归档集成、
 * 群聊单瓦片文字、暗色 390px 与图片失败回退。
 *
 * 独立创建 Agent 与房间，放在主流程末尾执行，避免影响既有列表/联系人计数。
 */
async function runAvatarAcceptance(
  browser: Browser,
  base: string,
  humanToken: string,
): Promise<void> {
  console.log('  品牌头像');
  for (const file of AVATAR_ICON_FILES) {
    const response = await fetch(`${base}/agent-icons/${file}`);
    const body = await response.text();
    checkEqual(`图标 ${file} HTTP 200`, response.status, 200);
    check(
      `图标 ${file} content-type`,
      (response.headers.get('content-type') ?? '').startsWith('image/svg+xml'),
      response.headers.get('content-type'),
    );
    check(`图标 ${file} 非空且为 SVG`, body.trimStart().startsWith('<svg') && body.length > 0);
  }
  const tiboResponse = await fetch(`${base}/agent-icons/${TIBO_ICON_FILE}`);
  const tiboBytes = new Uint8Array(await tiboResponse.arrayBuffer());
  const tiboLocalBytes = new Uint8Array(
    await Bun.file(resolve(import.meta.dir, '../public/agent-icons', TIBO_ICON_FILE)).arrayBuffer(),
  );
  checkEqual('图标 tibo.png HTTP 200', tiboResponse.status, 200);
  checkEqual(
    '图标 tibo.png content-type',
    tiboResponse.headers.get('content-type'),
    'image/png',
  );
  check(
    '图标 tibo.png 字节与本地一致',
    tiboBytes.length === tiboLocalBytes.length &&
      tiboBytes.every((value, index) => value === tiboLocalBytes[index]),
    { remote: tiboBytes.length, local: tiboLocalBytes.length },
  );
  const tiboView = new DataView(tiboBytes.buffer, tiboBytes.byteOffset, tiboBytes.byteLength);
  check(
    '图标 tibo.png 为 192×192 PNG',
    tiboBytes.length > 24 &&
      tiboBytes[0] === 0x89 &&
      tiboBytes[1] === 0x50 &&
      tiboBytes[2] === 0x4e &&
      tiboBytes[3] === 0x47 &&
      tiboView.getUint32(16) === 192 &&
      tiboView.getUint32(20) === 192,
    `${tiboView.getUint32(16)}×${tiboView.getUint32(20)}`,
  );
  for (const file of [POTETO_ICON_FILE, KONGHAYAO_ICON_FILE]) {
    const response = await fetch(`${base}/agent-icons/${file}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const localBytes = new Uint8Array(
      await Bun.file(resolve(import.meta.dir, '../public/agent-icons', file)).arrayBuffer(),
    );
    checkEqual(`图标 ${file} HTTP 200`, response.status, 200);
    checkEqual(`图标 ${file} content-type`, response.headers.get('content-type'), 'image/png');
    check(
      `图标 ${file} 字节与本地一致`,
      bytes.length === localBytes.length &&
        bytes.every((value, index) => value === localBytes[index]),
      { remote: bytes.length, local: localBytes.length },
    );
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    check(
      `图标 ${file} 为 192×192 PNG`,
      bytes.length > 24 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        view.getUint32(16) === 192 &&
        view.getUint32(20) === 192,
      `${view.getUint32(16)}×${view.getUint32(20)}`,
    );
  }
  const licenseResponse = await fetch(`${base}/agent-icons/LICENSE`);
  const licenseText = await licenseResponse.text();
  check(
    '图标 LICENSE 可访问且为 MIT',
    licenseResponse.status === 200 && licenseText.includes('MIT License') &&
      licenseText.includes('LobeHub'),
  );
  const attributionResponse = await fetch(`${base}/agent-icons/ATTRIBUTION.md`);
  const attributionText = await attributionResponse.text();
  check(
    '图标 ATTRIBUTION 可访问',
    attributionResponse.status === 200 && attributionText.includes('LobeHub Icons'),
  );
  check(
    'ATTRIBUTION 标明 tibo.png 为用户提供且不属于 LobeHub/MIT',
    attributionText.includes('tibo.png') &&
      attributionText.includes('用户提供') &&
      attributionText.includes('不是来自 LobeHub Icons') &&
      attributionText.includes('不在 MIT'),
  );
  check(
    'ATTRIBUTION 标明 poteto.png 与 konghayao.png 为用户提供',
    attributionText.includes('poteto.png') &&
      attributionText.includes('konghayao.png') &&
      attributionText.includes('KonghaYao') &&
      attributionText.includes('用户提供'),
  );
  checkEqual(
    '未知图标返回 404',
    (await fetch(`${base}/agent-icons/unknown.svg`)).status,
    404,
  );
  checkEqual(
    '图标路径穿越返回 404',
    (await fetch(`${base}/agent-icons/..%2Fpackage.json`)).status,
    404,
  );

  const codex = await registerAvatarAgent(humanToken, 'Codex 测试');
  const plain = await registerAvatarAgent(humanToken, '琶洲-dsh-dsh');
  const gemini = await registerAvatarAgent(humanToken, 'Gemini 候选');
  const tibo = await registerAvatarAgent(humanToken, 'Tibo Reset');
  const poteto = await registerAvatarAgent(humanToken, 'poteto');
  const kongToken = crypto.randomUUID();
  const kong = await rawTool<Actor>(kongToken, 'network_register', {
    request_id: requestId('avatar_reg'),
    kind: 'human',
    name: 'KonghaYao',
  });
  await rawBefriend(humanToken, kongToken, { actor_id: kong.actor_id });
  const codexRoom = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('avatar_room'),
    kind: 'direct',
    members: [codex.actor.actor_id],
  });
  const plainRoom = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('avatar_room'),
    kind: 'direct',
    members: [plain.actor.actor_id],
  });
  const tiboRoom = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('avatar_room'),
    kind: 'direct',
    members: [tibo.actor.actor_id],
  });
  const potetoRoom = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('avatar_room'),
    kind: 'direct',
    members: [poteto.actor.actor_id],
  });
  const kongRoom = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('avatar_room'),
    kind: 'direct',
    members: [kong.actor_id],
  });
  const groupRoom = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('avatar_room'),
    kind: 'group',
    title: '头像测试群',
    members: [
      codex.actor.actor_id,
      plain.actor.actor_id,
      tibo.actor.actor_id,
      poteto.actor.actor_id,
      kong.actor_id,
    ],
  });
  // 人类成员也先收到邀请；接受后才能发送群消息。
  await acceptRoomInvites(kongToken, groupRoom.room.room_id);
  await rawTool(codex.token, 'network_message_send', {
    request_id: requestId('avatar_msg'),
    client_message_id: crypto.randomUUID(),
    room_id: codexRoom.room.room_id,
    body: 'Codex 的直聊消息',
  });
  await rawTool(codex.token, 'network_message_send', {
    request_id: requestId('avatar_msg'),
    client_message_id: crypto.randomUUID(),
    room_id: groupRoom.room.room_id,
    body: '群里的 Codex 消息',
  });
  await rawTool(tibo.token, 'network_message_send', {
    request_id: requestId('avatar_msg'),
    client_message_id: crypto.randomUUID(),
    room_id: tiboRoom.room.room_id,
    body: 'Tibo 的直聊消息',
  });
  await rawTool(tibo.token, 'network_message_send', {
    request_id: requestId('avatar_msg'),
    client_message_id: crypto.randomUUID(),
    room_id: groupRoom.room.room_id,
    body: '群里的 Tibo 消息',
  });
  await rawTool(poteto.token, 'network_message_send', {
    request_id: requestId('avatar_msg'),
    client_message_id: crypto.randomUUID(),
    room_id: potetoRoom.room.room_id,
    body: 'poteto 的直聊消息',
  });
  await rawTool(poteto.token, 'network_message_send', {
    request_id: requestId('avatar_msg'),
    client_message_id: crypto.randomUUID(),
    room_id: groupRoom.room.room_id,
    body: '群里的 poteto 消息',
  });
  await rawTool(kongToken, 'network_message_send', {
    request_id: requestId('avatar_msg'),
    client_message_id: crypto.randomUUID(),
    room_id: kongRoom.room.room_id,
    body: 'KonghaYao 的直聊消息',
  });
  await rawTool(kongToken, 'network_message_send', {
    request_id: requestId('avatar_msg'),
    client_message_id: crypto.randomUUID(),
    room_id: groupRoom.room.room_id,
    body: '群里的 KonghaYao 消息',
  });

  const { context, page } = await makeContext(
    browser,
    humanToken,
    { width: 1280, height: 800 },
    [],
    false,
  );
  const externalRequests: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith('http') && !url.startsWith(base)) externalRequests.push(url);
  });
  await page.goto(`${base}/`);
  await page.locator('#room-filter-agent').click();
  await waitRoomListName(page, 'Codex 测试');
  await waitRoomListName(page, 'Tibo Reset');
  await waitRoomListName(page, 'poteto');
  await page.waitForFunction(
    `(() => {
      const img = document.querySelector(${JSON.stringify(`${roomLink(codexRoom.room.room_id)} .avatar-img`)});
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  await page.locator('#room-filter-friend').click();
  await waitRoomListName(page, 'KonghaYao');
  const ownAccount = (await page.evaluate(
    `(() => {
      const avatar = document.getElementById('account-avatar');
      const name = document.getElementById('account-name');
      if (!avatar || !name) return null;
      return {
        name: name.textContent,
        text: avatar.textContent,
        image: Boolean(avatar.querySelector('img.avatar-img')),
        icon: avatar.classList.contains('avatar-icon'),
        background: avatar.style.background
      };
    })()`,
  )) as {
    name: string;
    text: string;
    image: boolean;
    icon: boolean;
    background: string;
  } | null;
  check(
    '本人账号未命中名称保留首字',
    Boolean(ownAccount) &&
      ownAccount!.image === false &&
      ownAccount!.icon === false &&
      ownAccount!.text === Array.from(ownAccount!.name ?? '')[0] &&
      ownAccount!.background !== '',
    ownAccount,
  );

  const mapping = (await page.evaluate(
    `(() => {
      const names = ${JSON.stringify(AVATAR_MAPPINGS.map(([name]) => name))};
      return names.map(function (name) {
        const value = agentAvatarFor(name);
        return {
          name: name,
          src: value ? value.src : null,
          brand: value ? value.brand : null,
          mono: value ? value.mono : null
        };
      });
    })()`,
  )) as { name: string; src: string | null; brand: string | null; mono: boolean | null }[];
  const expectedByName = new Map(AVATAR_MAPPINGS);
  for (const item of mapping) {
    checkEqual(`关键词映射 ${item.name}`, item.src, expectedByName.get(item.name) ?? null);
  }
  const tiboBrand = (await page.evaluate(
    `(() => {
      const value = agentAvatarFor('Tibo Reset');
      return value ? { brand: value.brand, mono: value.mono } : null;
    })()`,
  )) as { brand: string | null; mono: boolean | null } | null;
  checkEqual('Tibo 品牌标记', tiboBrand?.brand, 'Tibo');
  checkEqual('Tibo 使用彩色专用头像', tiboBrand?.mono, false);
  const monoFlags = (await page.evaluate(
    `(() => {
      const names = ['OpenAI', 'Anthropic', 'Grok', 'xAI', 'Cursor', 'GitHub Copilot', 'Codex', 'Claude'];
      return names.map(function (name) {
        const value = agentAvatarFor(name);
        return value ? value.mono : null;
      });
    })()`,
  )) as (boolean | null)[];
  check(
    '单色与彩色图标标记正确',
    monoFlags.every((value, index) => value === (index < 6)),
    monoFlags,
  );
  const kindMapping = (await page.evaluate(
    `(() => {
      function read(name, kind) {
        const value = agentAvatarFor(name, kind);
        return value ? value.src : null;
      }
      return [
        read('KonghaYao', 'human'),
        read('KonghaYao', 'direct'),
        read('KonghaYao', 'agent'),
        read('poteto', 'agent'),
        read('Codex 测试', 'human'),
        read('Codex 测试', 'agent')
      ];
    })()`,
  )) as (string | null)[];
  check(
    '用户头像对人类与 Agent 均生效',
    kindMapping[0] === KONGHAYAO_ICON_SRC &&
      kindMapping[1] === KONGHAYAO_ICON_SRC &&
      kindMapping[2] === KONGHAYAO_ICON_SRC &&
      kindMapping[3] === POTETO_ICON_SRC,
    kindMapping,
  );
  check(
    '品牌图标仍只用于 Agent',
    kindMapping[4] === null && kindMapping[5] === '/agent-icons/codex-color.svg',
    kindMapping,
  );

  await page.locator('#room-filter-agent').click();
  await page.locator(roomLink(codexRoom.room.room_id)).waitFor();
  const agentSidebar = (await page.evaluate(
    `(() => {
      function read(roomId) {
        const link = document.querySelector('#room-list a.room-item[href="/c/' + roomId + '"]');
        if (!link) return null;
        const avatar = link.querySelector('.avatar');
        const image = avatar ? avatar.querySelector('img.avatar-img') : null;
        return {
          src: image ? image.getAttribute('src') : null,
          text: avatar ? avatar.textContent : null,
          icon: avatar ? avatar.classList.contains('avatar-icon') : false,
          tiles: link.querySelectorAll('.avatar-tile').length
        };
      }
      return {
        codex: read(${JSON.stringify(codexRoom.room.room_id)}),
        plain: read(${JSON.stringify(plainRoom.room.room_id)}),
        tibo: read(${JSON.stringify(tiboRoom.room.room_id)}),
        poteto: read(${JSON.stringify(potetoRoom.room.room_id)}),
        kong: read(${JSON.stringify(kongRoom.room.room_id)})
      };
    })()`,
  )) as {
    codex: { src: string | null; text: string | null; icon: boolean; tiles: number } | null;
    plain: { src: string | null; text: string | null; icon: boolean; tiles: number } | null;
    tibo: { src: string | null; text: string | null; icon: boolean; tiles: number } | null;
    poteto: { src: string | null; text: string | null; icon: boolean; tiles: number } | null;
    kong: { src: string | null; text: string | null; icon: boolean; tiles: number } | null;
  };
  await page.locator('#room-filter-friend').click();
  await page.locator(roomLink(kongRoom.room.room_id)).waitFor();
  const friendSidebar = (await page.evaluate(
    `(() => {
      const link = document.querySelector(${JSON.stringify(roomLink(kongRoom.room.room_id))});
      if (!link) return null;
      const avatar = link.querySelector('.avatar');
      const image = avatar ? avatar.querySelector('img.avatar-img') : null;
      return {
        src: image ? image.getAttribute('src') : null,
        text: avatar ? avatar.textContent : null,
        icon: avatar ? avatar.classList.contains('avatar-icon') : false,
        tiles: link.querySelectorAll('.avatar-tile').length
      };
    })()`,
  )) as { src: string | null; text: string | null; icon: boolean; tiles: number } | null;
  const directSidebar = { ...agentSidebar, kong: friendSidebar };
  await page.locator('#room-filter-group').click();
  const groupSidebar = (await page.evaluate(
    `(() => {
      const link = document.querySelector('#room-list a.room-item[href="/c/' + ${JSON.stringify(groupRoom.room.room_id)} + '"]');
      if (!link) return null;
      return {
        src: null,
        text: link.querySelector('.avatar') ? link.querySelector('.avatar').textContent : null,
        icon: false,
        tiles: link.querySelectorAll('.avatar-tile').length
      };
    })()`,
  )) as { src: string | null; text: string | null; icon: boolean; tiles: number } | null;
  const sidebar = { ...directSidebar, group: groupSidebar };
  checkEqual('侧栏 Codex 品牌图标', sidebar.codex?.src, '/agent-icons/codex-color.svg');
  checkEqual('侧栏 Tibo 专用头像', sidebar.tibo?.src, TIBO_ICON_SRC);
  checkEqual('侧栏 Tibo 标记品牌图标', sidebar.tibo?.icon, true);
  checkEqual('侧栏 poteto 专用头像', sidebar.poteto?.src, POTETO_ICON_SRC);
  checkEqual('侧栏 poteto 标记品牌图标', sidebar.poteto?.icon, true);
  checkEqual('侧栏 KonghaYao 专用头像', sidebar.kong?.src, KONGHAYAO_ICON_SRC);
  checkEqual('侧栏 KonghaYao 标记品牌图标', sidebar.kong?.icon, true);
  checkEqual('侧栏未命中保留首字', sidebar.plain?.src, null);
  checkEqual('侧栏未命中显示首字', sidebar.plain?.text, '琶');
  checkEqual('侧栏未命中不标记品牌图标', sidebar.plain?.icon, false);
  checkEqual('群聊头像为单块瓦片', sidebar.group?.tiles, 1);
  checkEqual('群聊头像显示前两个汉字', sidebar.group?.text, '头像');
  checkEqual('群聊不渲染单图图标', sidebar.group?.src, null);

  const pageHtml = await page.content();
  check(
    '页面不引用外链图标',
    !pageHtml.includes('unpkg.com') && !pageHtml.includes('raw.githubusercontent.com'),
  );
  check('页面无外部请求', externalRequests.length === 0, externalRequests);

  await page.goto(`${base}/c/${codexRoom.room.room_id}`);
  await waitRoom(page, codexRoom.room.room_id, 'Codex 测试');
  await page.waitForFunction(
    `(() => {
      const img = document.querySelector('#messages .msg .msg-avatar img.avatar-img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    'Agent 消息气泡使用品牌图标',
    await page.locator('#messages .msg .msg-avatar img.avatar-img').first().getAttribute('src'),
    '/agent-icons/codex-color.svg',
  );

  await page.goto(`${base}/c/${tiboRoom.room.room_id}`);
  await waitRoom(page, tiboRoom.room.room_id, 'Tibo Reset');
  await page.waitForFunction(
    `(() => {
      const img = document.querySelector('#messages .msg .msg-avatar img.avatar-img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    'Tibo 直聊消息使用专用头像',
    await page.locator('#messages .msg .msg-avatar img.avatar-img').first().getAttribute('src'),
    TIBO_ICON_SRC,
  );

  await page.goto(`${base}/c/${potetoRoom.room.room_id}`);
  await waitRoom(page, potetoRoom.room.room_id, 'poteto');
  await page.waitForFunction(
    `(() => {
      const img = document.querySelector('#messages .msg .msg-avatar img.avatar-img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    'poteto 直聊消息使用专用头像',
    await page.locator('#messages .msg .msg-avatar img.avatar-img').first().getAttribute('src'),
    POTETO_ICON_SRC,
  );

  await page.goto(`${base}/c/${kongRoom.room.room_id}`);
  await waitRoom(page, kongRoom.room.room_id, 'KonghaYao');
  await page.waitForFunction(
    `(() => {
      const img = document.querySelector('#messages .msg .msg-avatar img.avatar-img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    'KonghaYao 人类消息使用专用头像',
    await page.locator('#messages .msg .msg-avatar img.avatar-img').first().getAttribute('src'),
    KONGHAYAO_ICON_SRC,
  );

  await page.goto(`${base}/c/${groupRoom.room.room_id}`);
  await waitRoom(page, groupRoom.room.room_id, '头像测试群');
  await page.waitForFunction(
    `(() => {
      const img = document.querySelector('#messages .msg .msg-avatar img.avatar-img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    '群聊 Agent 消息使用品牌图标',
    await page.locator('#messages .msg .msg-avatar img.avatar-img').first().getAttribute('src'),
    '/agent-icons/codex-color.svg',
  );
  await page.waitForFunction(
    `(() => {
      const messages = Array.from(document.querySelectorAll('#messages .msg'));
      const target = messages.find(function (item) {
        return item.textContent.indexOf('群里的 Tibo 消息') >= 0;
      });
      const img = target ? target.querySelector('.msg-avatar img.avatar-img') : null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  const groupTiboAvatar = await page.evaluate(
    `(() => {
      const messages = Array.from(document.querySelectorAll('#messages .msg'));
      const target = messages.find(function (item) {
        return item.textContent.indexOf('群里的 Tibo 消息') >= 0;
      });
      const img = target ? target.querySelector('.msg-avatar img.avatar-img') : null;
      return img ? img.getAttribute('src') : null;
    })()`,
  );
  checkEqual('群聊 Tibo 消息使用专用头像', groupTiboAvatar, TIBO_ICON_SRC);
  for (const [body, expected] of [
    ['群里的 poteto 消息', POTETO_ICON_SRC],
    ['群里的 KonghaYao 消息', KONGHAYAO_ICON_SRC],
  ] as const) {
    await page.waitForFunction(
      `(() => {
        const messages = Array.from(document.querySelectorAll('#messages .msg'));
        const target = messages.find(function (item) {
          return item.textContent.indexOf(${JSON.stringify(body)}) >= 0;
        });
        const img = target ? target.querySelector('.msg-avatar img.avatar-img') : null;
        return Boolean(img && img.complete && img.naturalWidth > 0);
      })()`,
    );
    const groupAvatar = await page.evaluate(
      `(() => {
        const messages = Array.from(document.querySelectorAll('#messages .msg'));
        const target = messages.find(function (item) {
          return item.textContent.indexOf(${JSON.stringify(body)}) >= 0;
        });
        const img = target ? target.querySelector('.msg-avatar img.avatar-img') : null;
        return img ? img.getAttribute('src') : null;
      })()`,
    );
    checkEqual(`群聊 ${body} 使用专用头像`, groupAvatar, expected);
  }

  await page.locator('#add-members').click();
  await page.locator('#members-modal').waitFor({ state: 'visible' });
  await page.waitForFunction(
    `document.querySelectorAll('#members-current .member-roster-item').length >= 3`,
  );
  await page.waitForFunction(
    `Array.from(document.querySelectorAll('#members-contacts .contact-choice')).some(function (item) {
      return item.textContent.indexOf('Gemini 候选') >= 0;
    })`,
  );
  const roster = (await page.evaluate(
    `(() => Array.from(document.querySelectorAll('#members-current .member-roster-item')).map(function (item) {
      const image = item.querySelector('img.avatar-img');
      const name = item.querySelector('.member-roster-name');
      const avatar = item.querySelector('.avatar');
      return {
        name: name ? name.textContent : '',
        src: image ? image.getAttribute('src') : null,
        text: avatar ? avatar.textContent : null
      };
    }))()`,
  )) as { name: string; src: string | null; text: string | null }[];
  const codexMember = roster.find((item) => item.name.includes('Codex 测试'));
  const plainMember = roster.find((item) => item.name.includes('琶洲-dsh-dsh'));
  const tiboMember = roster.find((item) => item.name.includes('Tibo Reset'));
  const potetoMember = roster.find((item) => item.name.includes('poteto'));
  const kongMember = roster.find((item) => item.name.includes('KonghaYao'));
  checkEqual(
    '群成员列表 Codex 品牌图标',
    codexMember?.src,
    '/agent-icons/codex-color.svg',
  );
  checkEqual('群成员列表 Tibo 专用头像', tiboMember?.src, TIBO_ICON_SRC);
  checkEqual('群成员列表 poteto 专用头像', potetoMember?.src, POTETO_ICON_SRC);
  checkEqual('群成员列表 KonghaYao 专用头像', kongMember?.src, KONGHAYAO_ICON_SRC);
  checkEqual('群成员列表未命中无图标', plainMember?.src, null);
  checkEqual('群成员列表未命中保留首字', plainMember?.text, '琶');
  const candidates = (await page.evaluate(
    `(() => Array.from(document.querySelectorAll('#members-contacts .contact-choice')).map(function (item) {
      const image = item.querySelector('img.avatar-img');
      return { name: item.textContent, src: image ? image.getAttribute('src') : null };
    }))()`,
  )) as { name: string; src: string | null }[];
  const geminiCandidate = candidates.find((item) => item.name.includes('Gemini 候选'));
  checkEqual(
    '成员候选 Gemini 品牌图标',
    geminiCandidate?.src,
    '/agent-icons/gemini-color.svg',
  );
  await page.locator('#members-cancel').click();

  await rawTool(humanToken, 'network_agent_archive', {
    request_id: requestId('avatar_archive'),
    actor_id: codex.actor.actor_id,
  });
  await rawTool(humanToken, 'network_agent_archive', {
    request_id: requestId('avatar_archive'),
    actor_id: tibo.actor.actor_id,
  });
  await rawTool(humanToken, 'network_agent_archive', {
    request_id: requestId('avatar_archive'),
    actor_id: poteto.actor.actor_id,
  });
  await page.goto(`${base}/`);
  await page.locator('#room-filter-agent').click();
  await waitRoomListName(page, '琶洲-dsh-dsh');
  await page.locator('#archived-agents').click();
  await page.waitForFunction(
    `(() => {
      const row = document.querySelector(${JSON.stringify(
        `#archive-popover-list .archive-item[data-actor-id="${codex.actor.actor_id}"]`,
      )});
      const img = row ? row.querySelector('img.avatar-img') : null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    '已归档 Agents 使用品牌图标',
    await page
      .locator(
        `#archive-popover-list .archive-item[data-actor-id="${codex.actor.actor_id}"] img.avatar-img`,
      )
      .getAttribute('src'),
    '/agent-icons/codex-color.svg',
  );
  await page.waitForFunction(
    `(() => {
      const row = document.querySelector(${JSON.stringify(
        `#archive-popover-list .archive-item[data-actor-id="${tibo.actor.actor_id}"]`,
      )});
      const img = row ? row.querySelector('img.avatar-img') : null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    '已归档 Agents Tibo 专用头像',
    await page
      .locator(
        `#archive-popover-list .archive-item[data-actor-id="${tibo.actor.actor_id}"] img.avatar-img`,
      )
      .getAttribute('src'),
    TIBO_ICON_SRC,
  );
  await page.waitForFunction(
    `(() => {
      const row = document.querySelector(${JSON.stringify(
        `#archive-popover-list .archive-item[data-actor-id="${poteto.actor.actor_id}"]`,
      )});
      const img = row ? row.querySelector('img.avatar-img') : null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    '已归档 Agents poteto 专用头像',
    await page
      .locator(
        `#archive-popover-list .archive-item[data-actor-id="${poteto.actor.actor_id}"] img.avatar-img`,
      )
      .getAttribute('src'),
    POTETO_ICON_SRC,
  );
  await rawTool(humanToken, 'network_agent_unarchive', {
    request_id: requestId('avatar_unarchive'),
    actor_id: codex.actor.actor_id,
  });
  await rawTool(humanToken, 'network_agent_unarchive', {
    request_id: requestId('avatar_unarchive'),
    actor_id: tibo.actor.actor_id,
  });
  await rawTool(humanToken, 'network_agent_unarchive', {
    request_id: requestId('avatar_unarchive'),
    actor_id: poteto.actor.actor_id,
  });
  await context.close();

  const kongAccountContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await kongAccountContext.addInitScript({ content: initScript(kongToken) });
  const kongAccountPage = await kongAccountContext.newPage();
  kongAccountPage.setDefaultTimeout(15_000);
  await kongAccountPage.goto(`${base}/`);
  await kongAccountPage.waitForFunction(
    `document.getElementById('account-name').textContent === 'KonghaYao'`,
  );
  await kongAccountPage.waitForFunction(
    `(() => {
      const avatar = document.getElementById('account-avatar');
      const image = avatar ? avatar.querySelector('img.avatar-img') : null;
      return Boolean(image && image.complete && image.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    '本人账号 KonghaYao 显示专用头像',
    await kongAccountPage.locator('#account-avatar img.avatar-img').getAttribute('src'),
    KONGHAYAO_ICON_SRC,
  );
  checkEqual(
    '本人账号 KonghaYao 标记品牌图标',
    await kongAccountPage.evaluate(
      `document.getElementById('account-avatar').classList.contains('avatar-icon')`,
    ),
    true,
  );
  await kongAccountPage.evaluate('window.__accountAvatarInPlace = true');
  await kongAccountPage.locator('#account-rename').click();
  await kongAccountPage.fill('#me-rename-input', '普通人类');
  await kongAccountPage.locator('#me-rename-save').click();
  await kongAccountPage.waitForFunction(
    `document.getElementById('account-name').textContent === '普通人类'`,
  );
  await kongAccountPage.waitForFunction(
    `(() => {
      const avatar = document.getElementById('account-avatar');
      return Boolean(avatar && !avatar.querySelector('img.avatar-img') &&
        !avatar.classList.contains('avatar-icon') && avatar.textContent === '普');
    })()`,
  );
  checkEqual(
    '改名后本人账号立即回退首字',
    (await kongAccountPage.locator('#account-avatar').textContent())?.trim(),
    '普',
  );
  check(
    '改名后本人账号回退颜色',
    Boolean(
      await kongAccountPage.evaluate(
        `document.getElementById('account-avatar').style.background`,
      ),
    ),
  );
  await kongAccountPage.locator('#account-rename').click();
  await kongAccountPage.fill('#me-rename-input', 'KonghaYao');
  await kongAccountPage.locator('#me-rename-save').click();
  await kongAccountPage.waitForFunction(
    `document.getElementById('account-name').textContent === 'KonghaYao'`,
  );
  await kongAccountPage.waitForFunction(
    `(() => {
      const avatar = document.getElementById('account-avatar');
      const image = avatar ? avatar.querySelector('img.avatar-img') : null;
      return Boolean(image && image.complete && image.naturalWidth > 0);
    })()`,
  );
  checkEqual(
    '改名回 KonghaYao 后原地恢复专用头像',
    await kongAccountPage.locator('#account-avatar img.avatar-img').getAttribute('src'),
    KONGHAYAO_ICON_SRC,
  );
  checkEqual(
    '本人账号头像不重复叠加',
    await kongAccountPage.locator('#account-avatar img.avatar-img').count(),
    1,
  );
  checkEqual(
    '改名后头像原地更新未整页刷新',
    await kongAccountPage.evaluate('window.__accountAvatarInPlace === true'),
    true,
  );
  await kongAccountContext.close();

  const kongDarkContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
  });
  await kongDarkContext.addInitScript({ content: initScript(kongToken) });
  const kongDarkPage = await kongDarkContext.newPage();
  kongDarkPage.setDefaultTimeout(15_000);
  await kongDarkPage.goto(`${base}/`);
  await kongDarkPage.waitForFunction(
    `document.getElementById('account-name').textContent === 'KonghaYao'`,
  );
  await kongDarkPage.waitForFunction(
    `(() => {
      const avatar = document.getElementById('account-avatar');
      const image = avatar ? avatar.querySelector('img.avatar-img') : null;
      return Boolean(image && image.complete && image.naturalWidth > 0);
    })()`,
  );
  const accountMobileMetrics = (await kongDarkPage.evaluate(
    `(() => {
      const avatar = document.getElementById('account-avatar');
      const image = avatar ? avatar.querySelector('img.avatar-img') : null;
      if (!avatar || !image) return null;
      const avatarBox = avatar.getBoundingClientRect();
      const imageBox = image.getBoundingClientRect();
      return {
        dark: window.matchMedia('(prefers-color-scheme: dark)').matches,
        pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        inside: imageBox.left >= avatarBox.left - 0.5 &&
          imageBox.right <= avatarBox.right + 0.5 &&
          imageBox.top >= avatarBox.top - 0.5 &&
          imageBox.bottom <= avatarBox.bottom + 0.5,
        background: getComputedStyle(image).backgroundColor
      };
    })()`,
  )) as { dark: boolean; pageFits: boolean; inside: boolean; background: string } | null;
  checkEqual('390px 暗色本人账号头像可见', Boolean(accountMobileMetrics), true);
  checkEqual('390px 页面不横向溢出（本人账号头像）', accountMobileMetrics?.pageFits, true);
  checkEqual('390px 本人账号专用头像不溢出', accountMobileMetrics?.inside, true);
  checkEqual(
    '暗色模式本人账号专用头像仍为浅色底',
    accountMobileMetrics?.background,
    'rgb(242, 243, 245)',
  );
  await kongDarkContext.close();

  const darkContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
  });
  await darkContext.addInitScript({ content: initScript(humanToken) });
  const darkPage = await darkContext.newPage();
  darkPage.setDefaultTimeout(15_000);
  await darkPage.goto(`${base}/`);
  await darkPage.locator('#room-filter-agent').click();
  await waitRoomListName(darkPage, 'Codex 测试');
  await darkPage.waitForFunction(
    `(() => {
      const img = document.querySelector(${JSON.stringify(`${roomLink(codexRoom.room.room_id)} .avatar-img`)});
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  const mobileMetrics = (await darkPage.evaluate(
    `(() => {
      const link = document.querySelector(${JSON.stringify(roomLink(codexRoom.room.room_id))});
      const avatar = link ? link.querySelector('.avatar-icon') : null;
      const image = avatar ? avatar.querySelector('img.avatar-img') : null;
      if (!avatar || !image) return null;
      const avatarBox = avatar.getBoundingClientRect();
      const imageBox = image.getBoundingClientRect();
      return {
        dark: window.matchMedia('(prefers-color-scheme: dark)').matches,
        pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        inside: imageBox.left >= avatarBox.left - 0.5 &&
          imageBox.right <= avatarBox.right + 0.5 &&
          imageBox.top >= avatarBox.top - 0.5 &&
          imageBox.bottom <= avatarBox.bottom + 0.5,
        background: getComputedStyle(image).backgroundColor
      };
    })()`,
  )) as { dark: boolean; pageFits: boolean; inside: boolean; background: string } | null;
  checkEqual('暗色主题生效', mobileMetrics?.dark, true);
  checkEqual('390px 页面不横向溢出（头像）', mobileMetrics?.pageFits, true);
  checkEqual('390px 品牌头像不溢出', mobileMetrics?.inside, true);
  checkEqual('暗色模式品牌图标仍为浅色底', mobileMetrics?.background, 'rgb(242, 243, 245)');
  await darkPage.waitForFunction(
    `(() => {
      const img = document.querySelector(${JSON.stringify(`${roomLink(tiboRoom.room.room_id)} .avatar-img`)});
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  const tiboMobileMetrics = (await darkPage.evaluate(
    `(() => {
      const link = document.querySelector(${JSON.stringify(roomLink(tiboRoom.room.room_id))});
      const avatar = link ? link.querySelector('.avatar-icon') : null;
      const image = avatar ? avatar.querySelector('img.avatar-img') : null;
      if (!avatar || !image) return null;
      const avatarBox = avatar.getBoundingClientRect();
      const imageBox = image.getBoundingClientRect();
      return {
        pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        inside: imageBox.left >= avatarBox.left - 0.5 &&
          imageBox.right <= avatarBox.right + 0.5 &&
          imageBox.top >= avatarBox.top - 0.5 &&
          imageBox.bottom <= avatarBox.bottom + 0.5,
        background: getComputedStyle(image).backgroundColor
      };
    })()`,
  )) as { pageFits: boolean; inside: boolean; background: string } | null;
  checkEqual('390px 页面不横向溢出（Tibo 头像）', tiboMobileMetrics?.pageFits, true);
  checkEqual('390px Tibo 专用头像不溢出', tiboMobileMetrics?.inside, true);
  checkEqual(
    '暗色模式 Tibo 专用头像仍为浅色底',
    tiboMobileMetrics?.background,
    'rgb(242, 243, 245)',
  );
  await darkPage.waitForFunction(
    `(() => {
      const img = document.querySelector(${JSON.stringify(`${roomLink(potetoRoom.room.room_id)} .avatar-img`)});
      return Boolean(img && img.complete && img.naturalWidth > 0);
    })()`,
  );
  const potetoMobileMetrics = (await darkPage.evaluate(
    `(() => {
      const link = document.querySelector(${JSON.stringify(roomLink(potetoRoom.room.room_id))});
      const avatar = link ? link.querySelector('.avatar-icon') : null;
      const image = avatar ? avatar.querySelector('img.avatar-img') : null;
      if (!avatar || !image) return null;
      const avatarBox = avatar.getBoundingClientRect();
      const imageBox = image.getBoundingClientRect();
      return {
        pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        inside: imageBox.left >= avatarBox.left - 0.5 &&
          imageBox.right <= avatarBox.right + 0.5 &&
          imageBox.top >= avatarBox.top - 0.5 &&
          imageBox.bottom <= avatarBox.bottom + 0.5,
        background: getComputedStyle(image).backgroundColor
      };
    })()`,
  )) as { pageFits: boolean; inside: boolean; background: string } | null;
  checkEqual('390px 页面不横向溢出（poteto 头像）', potetoMobileMetrics?.pageFits, true);
  checkEqual('390px poteto 专用头像不溢出', potetoMobileMetrics?.inside, true);
  checkEqual(
    '暗色模式 poteto 专用头像仍为浅色底',
    potetoMobileMetrics?.background,
    'rgb(242, 243, 245)',
  );
  await darkContext.close();

  const failContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await failContext.addInitScript({ content: initScript(humanToken) });
  const failPage = await failContext.newPage();
  failPage.setDefaultTimeout(15_000);
  await failPage.route('**/agent-icons/codex-color.svg', async (route) => {
    await route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' });
  });
  await failPage.route('**/agent-icons/tibo.png', async (route) => {
    await route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' });
  });
  await failPage.route('**/agent-icons/poteto.png', async (route) => {
    await route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' });
  });
  await failPage.goto(`${base}/`);
  await failPage.locator('#room-filter-agent').click();
  await waitRoomListName(failPage, 'Codex 测试');
  await failPage.waitForFunction(
    `(() => {
      const link = document.querySelector(${JSON.stringify(roomLink(codexRoom.room.room_id))});
      const avatar = link ? link.querySelector('.avatar') : null;
      return Boolean(avatar && !avatar.querySelector('img.avatar-img') && avatar.textContent === 'C');
    })()`,
  );
  await failPage.waitForFunction(
    `(() => {
      const link = document.querySelector(${JSON.stringify(roomLink(tiboRoom.room.room_id))});
      const avatar = link ? link.querySelector('.avatar') : null;
      return Boolean(avatar && !avatar.querySelector('img.avatar-img') && avatar.textContent === 'T');
    })()`,
  );
  await failPage.waitForFunction(
    `(() => {
      const link = document.querySelector(${JSON.stringify(roomLink(potetoRoom.room.room_id))});
      const avatar = link ? link.querySelector('.avatar') : null;
      return Boolean(avatar && !avatar.querySelector('img.avatar-img') && avatar.textContent === 'p');
    })()`,
  );
  check('品牌图标加载失败回退首字', true);
  check('Tibo 专用头像加载失败回退首字', true);
  await failContext.close();
}

async function runMessageOutboxAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
): Promise<void> {
  console.log('· M02 发送状态与可靠补读 UI');
  const humanToken = crypto.randomUUID();
  await rawTool<Actor>(humanToken, 'network_register', {
    request_id: requestId('m02_human'),
    kind: 'human',
    name: 'M02 网页人类',
  });
  const agentToken = `ank_${crypto.randomUUID().replaceAll('-', '')}`;
  const agent = await rawTool<Actor>(agentToken, 'network_register', {
    request_id: requestId('m02_agent'),
    kind: 'agent',
    name: 'M02 网页 Agent',
    agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  await rawBefriend(humanToken, agentToken, { actor_id: agent.actor_id });
  const roomA = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('m02_room'),
    kind: 'group',
    title: 'M02 发送状态群',
    members: [agent.actor_id],
  });
  const roomB = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('m02_room'),
    kind: 'group',
    title: 'M02 第二会话',
    members: [agent.actor_id],
  });
  const roomAId = roomA.room.room_id;
  const roomBId = roomB.room.room_id;
  await acceptRoomInvites(agentToken, roomAId);
  await acceptRoomInvites(agentToken, roomBId);

  const { context, page } = await makeContext(
    browser,
    humanToken,
    { width: 1280, height: 800 },
    allErrors,
  );
  let heldRelease: (() => void) | null = null;
  let holdNext = false;
  let loseNext = false;
  let failNextRetryable = false;
  let failNextPermanent = false;
  const outboxRows = (): Locator => page.locator('#messages .msg-outbox');
  /**
   * 状态行按稳定 `client_message_id` 定位：正文预览会截断，文本匹配在
   * 长正文下不可靠；意图被清理后返回不存在的 ID，count 仍为 0。
   */
  const outboxFor = async (marker: string): Promise<Locator> => {
    const intent = (await outboxItems()).find((item) => item.body.includes(marker));
    return page.locator(
      `#messages .msg-outbox[data-client-message-id="${intent ? intent.client_message_id : '__missing__'}"]`,
    );
  };
  const sendCallsFor = async (
    marker: string,
  ): Promise<{ request_id?: string; client_message_id?: string; body?: string }[]> =>
    (await page.evaluate(
      `(function () {
        return (window.__mcpCalls || [])
          .filter(function (call) {
            return call.name === 'network_message_send' &&
              call.body && call.body.params && call.body.params.arguments &&
              String(call.body.params.arguments.body || '').indexOf(${JSON.stringify(marker)}) >= 0;
          })
          .map(function (call) { return call.body.params.arguments; });
      })()`,
    )) as { request_id?: string; client_message_id?: string; body?: string }[];
  const outboxItems = async (): Promise<
    { client_message_id: string; body: string; status: string; message_id?: string }[]
  > =>
    (await page.evaluate(
      `(function () {
        const items = [];
        for (let index = 0; index < window.localStorage.length; index += 1) {
          const key = window.localStorage.key(index);
          if (!key || key.indexOf('agent-network-outbox:v1:') !== 0) continue;
          try {
            const parsed = JSON.parse(window.localStorage.getItem(key) || '[]');
            if (Array.isArray(parsed)) items.push.apply(items, parsed);
          } catch (error) {
            // 损坏的本地意图不应让验收中断；生产代码同样按空列表处理。
          }
        }
        return items;
      })()`,
    )) as {
      client_message_id: string;
      body: string;
      status: string;
      message_id?: string;
    }[];

  try {
    await page.route('**/mcp', async (route) => {
      const request = route.request();
      if (request.headers()['mcp-name'] !== 'network_message_send') {
        await route.continue();
        return;
      }
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((resolve) => {
          heldRelease = resolve;
        });
        await route.continue();
        return;
      }
      if (loseNext) {
        loseNext = false;
        // 服务端正常提交，但客户端拿不到响应。
        await route.fetch();
        await route.abort('failed');
        return;
      }
      const body = request.postDataJSON() as { id?: unknown } | null;
      if (failNextRetryable) {
        failNextRetryable = false;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: body?.id ?? null,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ code: 'RATE_LIMITED', message: '模拟限流' }),
                },
              ],
            },
          }),
        });
        return;
      }
      if (failNextPermanent) {
        failNextPermanent = false;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: body?.id ?? null,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ code: 'NOT_MEMBER', message: '模拟越权' }),
                },
              ],
            },
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(`${base}/c/${roomAId}`);
    await waitRoom(page, roomAId, 'M02 发送状态群');

    // A. 发送中切群：状态与草稿不跨房间，迟到响应不覆盖新房间。
    const markerA = `M02 跨房发送 ${crypto.randomUUID()}`;
    holdNext = true;
    await page.locator('#body').fill(markerA);
    await page.locator('#send').click();
    await waitUntil(async () => (await outboxRows().count()) === 1, 'A 显示发送中状态行');
    check(
      '发送中状态行显示本地意图',
      ((await outboxRows().first().textContent()) ?? '').includes('发送中'),
      await outboxRows().first().textContent(),
    );
    await waitUntil(() => heldRelease !== null, 'A 的发送请求已挂起');
    await page.locator(roomLink(roomBId)).click();
    await waitRoom(page, roomBId, 'M02 第二会话');
    checkEqual('切换房间后 B 不显示 A 的发送状态', await outboxRows().count(), 0);
    checkEqual('切换房间后 B 草稿为空', await page.locator('#body').inputValue(), '');
    await page.locator('#body').fill('B 的独立草稿');
    heldRelease!();
    await waitUntil(
      async () => {
        const items = await outboxItems();
        return items.some((item) => item.body.includes(markerA) && item.status === 'committed');
      },
      'A 的意图在后台标记为已提交',
    );
    checkEqual(
      'A 的迟到响应不覆盖 B 草稿',
      await page.locator('#body').inputValue(),
      'B 的独立草稿',
    );
    checkEqual('A 的已提交状态不渲染到 B', await outboxRows().count(), 0);
    await page.locator(roomLink(roomAId)).click();
    await waitRoom(page, roomAId, 'M02 发送状态群');
    await waitUntil(
      async () =>
        (await page.locator('#messages .msg').filter({ hasText: markerA }).count()) === 1,
      'A 时间线出现已提交消息',
    );
    await waitUntil(async () => (await outboxRows().count()) === 0, 'A 的已提交状态行清理');
    checkEqual(
      '切回 A 后只有一条跨房消息',
      await page.locator('#messages .msg').filter({ hasText: markerA }).count(),
      1,
    );
    const historyA = await rawTool<{ items: { preview: string }[] }>(
      humanToken,
      'network_history_list',
      { room_id: roomAId, limit: 50 },
    );
    checkEqual(
      '服务端只有一条跨房消息',
      historyA.items.filter((item) => item.preview.includes(markerA)).length,
      1,
    );
    await page.locator(roomLink(roomBId)).click();
    await waitRoom(page, roomBId, 'M02 第二会话');
    checkEqual(
      '往返切换后 B 草稿保持',
      await page.locator('#body').inputValue(),
      'B 的独立草稿',
    );
    checkEqual('B 中仍不显示 A 的状态行', await outboxRows().count(), 0);
    await page.locator(roomLink(roomAId)).click();
    await waitRoom(page, roomAId, 'M02 发送状态群');

    // B. 服务端已提交但响应丢失：先对账，不生成第二条消息。
    const markerB = `M02 响应丢失 ${crypto.randomUUID()}`;
    loseNext = true;
    await page.locator('#body').fill(markerB);
    await page.locator('#send').click();
    await waitUntil(
      async () =>
        (await page.locator('#messages .msg').filter({ hasText: markerB }).count()) === 1,
      '对账后补拉已提交消息',
      15_000,
    );
    await waitUntil(async () => (await page.locator('#body').inputValue()) === '', '对账成功后清空草稿');
    const statusB = (await page.locator('#status').textContent()) ?? '';
    check('响应丢失不显示发送失败', !statusB.includes('发送失败'), statusB);
    const reconcileCalls = (await page.evaluate(
      `(window.__mcpCalls || []).filter(function (call) { return call.name === 'network_message_send_status'; }).length`,
    )) as number;
    check('响应丢失后先调用发送对账', reconcileCalls > 0, reconcileCalls);
    const historyB = await rawTool<{ items: { preview: string }[] }>(
      humanToken,
      'network_history_list',
      { room_id: roomAId, limit: 50 },
    );
    checkEqual(
      '响应丢失后服务端只有一条消息',
      historyB.items.filter((item) => item.preview.includes(markerB)).length,
      1,
    );
    check(
      '对账确认已提交后不保留本地意图',
      !(await outboxItems()).some((item) => item.body.includes(markerB)),
      await outboxItems(),
    );
    checkEqual('对账确认后不显示重试按钮', await (await outboxFor(markerB)).count(), 0);

    // C. 可重试失败：显示重试，重试复用原 request_id/client_message_id。
    const markerC = `M02 可重试失败 ${crypto.randomUUID()}`;
    failNextRetryable = true;
    await page.locator('#body').fill(markerC);
    await page.locator('#send').click();
    await waitForText(page, '#status', '发送失败：模拟限流');
    await (await outboxFor(markerC)).waitFor();
    checkEqual('可重试失败保留草稿', await page.locator('#body').inputValue(), markerC);
    checkEqual('可重试失败提供重试按钮', await (await outboxFor(markerC)).locator('.outbox-retry').count(), 1);
    await (await outboxFor(markerC)).locator('.outbox-retry').click();
    await waitUntil(
      async () =>
        (await page.locator('#messages .msg').filter({ hasText: markerC }).count()) === 1,
      '重试后出现消息',
      15_000,
    );
    const retryCalls = await sendCallsFor(markerC);
    checkEqual('重试共发出两次发送调用', retryCalls.length, 2);
    checkEqual(
      '重试复用原 client_message_id',
      new Set(retryCalls.map((call) => call.client_message_id)).size,
      1,
    );
    checkEqual(
      '重试复用原 request_id',
      new Set(retryCalls.map((call) => call.request_id)).size,
      1,
    );
    const historyC = await rawTool<{ items: { preview: string }[] }>(
      humanToken,
      'network_history_list',
      { room_id: roomAId, limit: 50 },
    );
    checkEqual(
      '重试成功不生成第二条消息',
      historyC.items.filter((item) => item.preview.includes(markerC)).length,
      1,
    );
    await waitUntil(async () => (await (await outboxFor(markerC)).count()) === 0, '重试成功后清理状态行');

    // D. 不可重试失败 + 刷新恢复 + 移除。
    const markerD = `M02 失败持久化 ${crypto.randomUUID()}`;
    failNextPermanent = true;
    await page.locator('#body').fill(markerD);
    await page.locator('#send').click();
    await waitForText(page, '#status', '发送失败：模拟越权');
    await (await outboxFor(markerD)).waitFor();
    checkEqual('不可重试失败不提供重试按钮', await (await outboxFor(markerD)).locator('.outbox-retry').count(), 0);
    checkEqual('不可重试失败提供移除按钮', await (await outboxFor(markerD)).locator('.outbox-dismiss').count(), 1);
    await page.reload();
    await waitRoom(page, roomAId, 'M02 发送状态群');
    await waitUntil(
      async () => (await (await outboxFor(markerD)).count()) === 1,
      '刷新后恢复本地失败状态',
    );
    check(
      '刷新后失败状态仍可读',
      ((await (await outboxFor(markerD)).textContent()) ?? '').includes('发送失败'),
      await (await outboxFor(markerD)).textContent(),
    );
    await (await outboxFor(markerD)).locator('.outbox-dismiss').click();
    await waitUntil(async () => (await (await outboxFor(markerD)).count()) === 0, '移除本地失败意图');
    check(
      '移除后本地不再保留失败意图',
      !(await outboxItems()).some((item) => item.body.includes(markerD)),
      await outboxItems(),
    );

    // E. 修改正文后重发必须新建意图，旧 ID 不被复用。
    const markerE = `M02 修改正文原意图 ${crypto.randomUUID()}`;
    failNextRetryable = true;
    await page.locator('#body').fill(markerE);
    await page.locator('#send').click();
    await waitForText(page, '#status', '发送失败：模拟限流');
    const failedE = await sendCallsFor(markerE);
    checkEqual('修改正文前有一次失败发送', failedE.length, 1);
    const edited = `M02 修改正文新意图 ${crypto.randomUUID()}`;
    await page.locator('#body').fill(edited);
    await page.locator('#send').click();
    await waitUntil(
      async () =>
        (await page.locator('#messages .msg').filter({ hasText: edited }).count()) === 1,
      '修改正文后发送成功',
      15_000,
    );
    const editedCalls = await sendCallsFor(edited);
    checkEqual('修改正文后发出新请求', editedCalls.length, 1);
    check(
      '修改正文后使用新的 client_message_id',
      editedCalls[0]?.client_message_id !== failedE[0]?.client_message_id,
      { before: failedE[0]?.client_message_id, after: editedCalls[0]?.client_message_id },
    );
    check(
      '原失败意图仍保留原正文',
      (await outboxItems()).some(
        (item) => item.body.includes(markerE) && item.status === 'failed',
      ),
      await outboxItems(),
    );
    await (await outboxFor(markerE)).locator('.outbox-dismiss').click();
    await waitUntil(async () => (await (await outboxFor(markerE)).count()) === 0, '清理修改正文前的失败意图');
  } finally {
    await context.close();
  }
}

/**
 * 长历史分片验收：首屏只读取视口附近的 Agent 截断消息，滚动触发增量读取，
 * 手动展开与「加载更早」游标分页仍然可用。
 */
async function runLongHistoryAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
): Promise<void> {
  const humanToken = crypto.randomUUID();
  await rawTool<Actor>(humanToken, 'network_register', {
    request_id: requestId('web_reg'),
    kind: 'human',
    name: '长历史验收人类',
  });
  const agentToken = `ank_${crypto.randomUUID().replaceAll('-', '')}`;
  const agent = await rawTool<Actor>(agentToken, 'network_register', {
    request_id: requestId('reg'),
    kind: 'agent',
    name: '长历史验收 Agent',
    agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  await rawBefriend(humanToken, agentToken, { actor_id: agent.actor_id });
  const group = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('room'),
    kind: 'group',
    title: '长历史分片验收群',
    members: [agent.actor_id],
  });
  const roomId = group.room.room_id;
  await acceptRoomInvites(agentToken, roomId);

  // 55 条预览被截断但低于 32KB 自动展开上限的 Agent 消息 + 1 条超过阈值的消息。
  for (let index = 1; index <= 55; index += 1) {
    const marker = `长历史消息 ${String(index).padStart(2, '0')} 标记`;
    await rawTool(agentToken, 'network_message_send', {
      request_id: requestId('msg'),
      client_message_id: crypto.randomUUID(),
      room_id: roomId,
      invoke: [],
      body: `${marker}\n\n${'长历史填充内容。'.repeat(120)}`,
    });
  }
  const hugeMarker = '超大消息 32KB 标记';
  const hugeTail = '超大消息完整结尾';
  await rawTool(agentToken, 'network_message_send', {
    request_id: requestId('msg'),
    client_message_id: crypto.randomUUID(),
    room_id: roomId,
    invoke: [],
    body: `${hugeMarker}\n\n${'超'.repeat(12000)}\n${hugeTail}`,
  });

  const { context, page } = await makeContext(
    browser,
    humanToken,
    { width: 1280, height: 900 },
    allErrors,
  );
  try {
    await page.goto(`${base}/c/${roomId}`);
    await waitRoom(page, roomId, '长历史分片验收群');
    await waitUntil(
      async () => (await messageCount(page)) === 50,
      '长历史首屏 50 条消息',
      20_000,
    );
    await waitUntil(
      async () => (await mcpCallCount(page, 'network_message_read')) >= 1,
      '首屏视口内自动展开',
      10_000,
    );
    await sleep(800);
    const initialReads = await mcpCallCount(page, 'network_message_read');
    check(
      `长历史首屏只读取视口附近少量消息（${initialReads}/50）`,
      initialReads >= 1 && initialReads <= 10,
      initialReads,
    );
    check('首屏读取数量明显小于消息总数', initialReads < 50, initialReads);
    const visibleMessages = await page.locator('#messages .msg[data-message-id]').count();
    check('虚拟窗口只挂载部分已加载消息', visibleMessages < 50, visibleMessages);
    const mountedTruncated = await mountedTruncatedMissingExpand(page);
    check(
      '虚拟窗口内截断预览保留展开入口（自动展开中除外）',
      mountedTruncated.truncated >= 1 && mountedTruncated.missing === 0,
      { visibleMessages, ...mountedTruncated },
    );

    // 向上滚动若干屏（不触及顶部）触发新消息进入视口与补读。
    for (let step = 0; step < 6; step += 1) {
      await page.evaluate(`(() => {
        const node = document.getElementById('messages');
        if (!node) return;
        node.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
        node.scrollTop = Math.max(0, node.scrollTop - 1200);
      })()`);
      await sleep(300);
      if ((await mcpCallCount(page, 'network_message_read')) > initialReads) break;
    }
    await waitUntil(
      async () => (await mcpCallCount(page, 'network_message_read')) > initialReads,
      '滚动到未展开消息触发读取',
      10_000,
    );
    await sleep(400);
    const scrolledReads = await mcpCallCount(page, 'network_message_read');
    check(
      `滚动只为新进入视口的消息补读（${initialReads}→${scrolledReads}）`,
      scrolledReads > initialReads && scrolledReads <= initialReads + 10,
      { initialReads, scrolledReads },
    );

    await page.evaluate(`(() => {
      const node = document.getElementById('messages');
      if (node) node.scrollTop = node.scrollHeight;
    })()`);
    await sleep(200);
    const hugeMessage = page
      .locator('#messages .msg[data-message-id]')
      .filter({ hasText: hugeMarker })
      .last();
    checkEqual(
      '超过 32KB 的 Agent 消息保留手动展开按钮',
      await hugeMessage.locator('.expand').count(),
      1,
    );
    await hugeMessage.locator('.expand').evaluate((node) => (node as HTMLElement).click());
    await hugeMessage.locator('.expand').filter({ hasText: '收起' }).waitFor({
      timeout: 15_000,
    });
    await waitUntil(
      async () => ((await hugeMessage.locator('.bubble').textContent()) ?? '').includes(hugeTail),
      '超过阈值的消息可手动展开全文',
      15_000,
    );

    const readsBeforeOlder = await mcpCallCount(page, 'network_message_read');
    const olderBefore = await olderCursors(page);
    checkEqual(
      '手动加载更早前仍停留在首屏分片',
      await messageCount(page),
      50,
    );
    await page.evaluate(`document.getElementById('older').click()`);
    await waitUntil(
      async () => (await messageCount(page)) === 56,
      '加载更早补齐 56 条消息',
      20_000,
    );
    await sleep(400);
    const olderAfter = await olderCursors(page);
    checkEqual('加载更早只按一个游标分片', olderAfter.length - olderBefore.length, 1);
    const readsAfterOlder = await mcpCallCount(page, 'network_message_read');
    check(
      '加载更早 prepend 不批量读取新增消息',
      readsAfterOlder - readsBeforeOlder <= 3,
      { readsBeforeOlder, readsAfterOlder },
    );
    const timelineIds = (await page.evaluate(`(() => {
      return Array.from(document.querySelectorAll('#messages .msg[data-message-id]'))
        .map(function (item) { return item.dataset.messageId; });
    })()`)) as string[];
    checkEqual('长历史加载更早后无重复消息', new Set(timelineIds).size, timelineIds.length);
    checkEqual('长历史加载更早后共 56 条', await messageCount(page), 56);

    const readsBeforeTop = await mcpCallCount(page, 'network_message_read');
    await page.evaluate(`(() => {
      const node = document.getElementById('messages');
      if (!node) return;
      node.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      node.scrollTop = 0;
    })()`);
    await waitUntil(
      async () => (await mcpCallCount(page, 'network_message_read')) > readsBeforeTop,
      '滚动到历史顶部触发自动展开',
      10_000,
    );
    await sleep(400);
    const readsAfterTop = await mcpCallCount(page, 'network_message_read');
    check(
      `滚动到历史顶部后仍只读取视口附近消息（${readsBeforeTop}→${readsAfterTop}/56）`,
      readsAfterTop > readsBeforeTop && readsAfterTop < 56,
      { readsBeforeTop, readsAfterTop },
    );

    // 虚拟列表逐屏挂载：滚回底部采样已加载的截断消息，确认展开入口
    // 不因卸载/重挂载丢失（用已加载数据窗口而非单次可见 DOM 断言）。
    const sampledExpand = await sampleMessageExpandButtons(page);
    check(
      `已加载消息逐屏采样不丢展开入口（${sampledExpand.sampled}/56 条）`,
      sampledExpand.sampled >= 40 &&
        sampledExpand.truncated >= 1 &&
        sampledExpand.missing === 0,
      sampledExpand,
    );
  } finally {
    await context.close();
  }
}

/**
 * 切房缓存渲染边界：长缓存回到会话时只恢复房间元数据并加载最新页，
 * 不再预渲染全部已加载历史；短缓存仍保持即时预览。
 */
async function runRoomSwitchCacheAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
): Promise<void> {
  const humanToken = crypto.randomUUID();
  await rawTool<Actor>(humanToken, 'network_register', {
    request_id: requestId('web_reg'),
    kind: 'human',
    name: '切房缓存验收人类',
  });
  const agentToken = `ank_${crypto.randomUUID().replaceAll('-', '')}`;
  const agent = await rawTool<Actor>(agentToken, 'network_register', {
    request_id: requestId('reg'),
    kind: 'agent',
    name: '切房缓存验收 Agent',
    agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  await rawBefriend(humanToken, agentToken, { actor_id: agent.actor_id });
  const longRoom = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('room'),
    kind: 'group',
    title: '长缓存切房群',
    members: [agent.actor_id],
  });
  const longRoomId = longRoom.room.room_id;
  await acceptRoomInvites(agentToken, longRoomId);
  for (let index = 1; index <= 150; index += 1) {
    await rawTool(agentToken, 'network_message_send', {
      request_id: requestId('msg'),
      client_message_id: crypto.randomUUID(),
      room_id: longRoomId,
      invoke: [],
      body: `长缓存切换消息 ${String(index).padStart(3, '0')}`,
    });
  }
  const shortRoom = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('room'),
    kind: 'group',
    title: '短缓存切房群',
    members: [agent.actor_id],
  });
  const shortRoomId = shortRoom.room.room_id;
  await acceptRoomInvites(agentToken, shortRoomId);
  for (let index = 1; index <= 6; index += 1) {
    await rawTool(agentToken, 'network_message_send', {
      request_id: requestId('msg'),
      client_message_id: crypto.randomUUID(),
      room_id: shortRoomId,
      invoke: [],
      body: `短缓存切换消息 ${index}`,
    });
  }

  const { context, page } = await makeContext(
    browser,
    humanToken,
    { width: 1280, height: 900 },
    allErrors,
  );
  try {
    await page.goto(`${base}/c/${longRoomId}`);
    await waitRoom(page, longRoomId, '长缓存切房群');
    await waitUntil(
      async () => (await messageCount(page)) === 50,
      '长缓存会话首屏 50 条',
      20_000,
    );
    await page.evaluate(`document.getElementById('older').click()`);
    await waitUntil(
      async () => (await messageCount(page)) >= 100,
      '长缓存会话加载到 100 条',
      15_000,
    );
    await page.evaluate(`document.getElementById('older').click()`);
    await waitUntil(
      async () => (await messageCount(page)) >= 150,
      '长缓存会话加载到 150 条',
      15_000,
    );
    await sleep(300);
    const loadedIds = await timelineMessageIds(page);
    checkEqual('长缓存场景已加载 150 条', await messageCount(page), 150);
    checkEqual('长缓存场景消息无重复', new Set(loadedIds).size, loadedIds.length);
    await page.fill('#body', '长缓存草稿');

    // 先进入短会话建立缓存，再切回长会话验证渲染边界。
    await page.locator(roomLink(shortRoomId)).click();
    await waitRoom(page, shortRoomId, '短缓存切房群');
    await waitUntil(
      async () => (await messageCount(page)) === 6,
      '短缓存会话首屏 6 条',
      15_000,
    );
    await sleep(200);

    let releaseLongHistory: (() => void) | null = null;
    let longHistoryStarted = false;
    let longHistoryFinished = false;
    await page.route('**/mcp', async (route) => {
      const request = route.request();
      if (request.headers()['mcp-name'] !== 'network_history_list') {
        await route.continue();
        return;
      }
      const body = request.postDataJSON() as {
        params?: { arguments?: { room_id?: string; cursor?: string | null } };
      } | null;
      const args = body?.params?.arguments;
      if (args?.room_id !== longRoomId || args.cursor) {
        await route.continue();
        return;
      }
      longHistoryStarted = true;
      await new Promise<void>((resolve) => {
        releaseLongHistory = resolve;
      });
      await route.continue();
      longHistoryFinished = true;
    });

    await page.locator(roomLink(longRoomId)).click();
    await waitUntil(
      async () => longHistoryStarted && releaseLongHistory !== null,
      '长缓存切回请求进入等待',
      10_000,
    );
    const duringSwitch = {
      messages: await messageCount(page),
      loading: await page.locator('#chat-loading').isVisible(),
      skeleton: await page.locator('#chat-skeleton').isVisible(),
      title: await page.locator('#title').textContent(),
      draft: await page.inputValue('#body'),
      errorHidden: await page.locator('#chat-error').isHidden(),
    };
    checkEqual('长缓存切回加载态不预渲染历史', duringSwitch.messages, 0);
    check(
      '长缓存切回加载态消息数不超过阈值',
      duringSwitch.messages <= LIMITS.webRoomCacheRenderMax,
      duringSwitch,
    );
    checkEqual('长缓存切回显示加载条', duringSwitch.loading, true);
    checkEqual('长缓存切回显示骨架', duringSwitch.skeleton, true);
    checkEqual('长缓存切回标题来自缓存', duringSwitch.title, '长缓存切房群');
    checkEqual('长缓存切回保留草稿', duringSwitch.draft, '长缓存草稿');
    checkEqual('长缓存切回未显示错误', duringSwitch.errorHidden, true);

    releaseLongHistory!();
    await waitUntil(
      async () => (await messageCount(page)) === 50,
      '长缓存切回只渲染最新页 50 条',
      20_000,
    );
    await waitUntil(
      async () => page.locator('#chat-loading').isHidden(),
      '长缓存切回加载态收口',
      10_000,
    );
    await waitUntil(async () => longHistoryFinished, '长缓存切回请求完成', 10_000);
    await page.unroute('**/mcp');
    await sleep(300);
    const latestIds = await timelineMessageIds(page);
    checkEqual('长缓存切回最终只有最新页', await messageCount(page), 50);
    checkEqual('长缓存切回消息无重复', new Set(latestIds).size, latestIds.length);
    checkEqual('长缓存切回标题正确', await page.locator('#title').textContent(), '长缓存切房群');
    checkEqual('长缓存切回草稿正确', await page.inputValue('#body'), '长缓存草稿');
    await waitForBottom(page, '长缓存切回后仍到底');
    check('长缓存切回后回到底部', (await bottomGap(page)) <= 2, await bottomGap(page));

    // 最新页仍保留更早游标。
    await page.evaluate(`document.getElementById('older').click()`);
    await waitUntil(
      async () => (await messageCount(page)) >= 100,
      '长缓存切回后仍能加载更早',
      15_000,
    );
    await sleep(200);
    const olderIds = await timelineMessageIds(page);
    checkEqual('长缓存切回后加载更早共 100 条', await messageCount(page), 100);
    checkEqual('长缓存切回后加载更早无重复', new Set(olderIds).size, olderIds.length);

    // 短缓存切回仍立即显示缓存内容，不闪加载态/错误。
    await page.locator(roomLink(shortRoomId)).click();
    const shortBackImmediate = {
      messages: await messageCount(page),
      loading: await page.locator('#chat-loading').isVisible(),
      skeleton: await page.locator('#chat-skeleton').isVisible(),
      title: await page.locator('#title').textContent(),
      errorHidden: await page.locator('#chat-error').isHidden(),
    };
    checkEqual('短缓存切回立即显示缓存消息', shortBackImmediate.messages, 6);
    checkEqual('短缓存切回不显示加载态', shortBackImmediate.loading, false);
    checkEqual('短缓存切回不显示骨架', shortBackImmediate.skeleton, false);
    checkEqual('短缓存切回标题正确', shortBackImmediate.title, '短缓存切房群');
    checkEqual('短缓存切回无错误', shortBackImmediate.errorHidden, true);
    await waitRoom(page, shortRoomId, '短缓存切房群');
    await sleep(300);
    checkEqual('短缓存切回刷新后仍 6 条', await messageCount(page), 6);

    // 长缓存刷新失败必须给出明确错误与重试，而不是空白或旧长缓存。
    let failedLongRoomGet = false;
    await page.route('**/mcp', async (route) => {
      const request = route.request();
      if (request.headers()['mcp-name'] !== 'network_room_get' || failedLongRoomGet) {
        await route.continue();
        return;
      }
      const body = request.postDataJSON() as {
        id?: unknown;
        params?: { arguments?: { room_id?: string } };
      } | null;
      if (body?.params?.arguments?.room_id !== longRoomId) {
        await route.continue();
        return;
      }
      failedLongRoomGet = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: body?.id ?? null,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({ code: 'INTERNAL', message: '模拟长缓存刷新失败' }),
              },
            ],
          },
        }),
      });
    });
    await page.locator(roomLink(longRoomId)).click();
    await waitUntil(
      async () => page.locator('#chat-error').isVisible(),
      '长缓存刷新失败显示错误',
      10_000,
    );
    check(
      '长缓存刷新失败错误文案可读',
      ((await page.locator('#chat-error-text').textContent()) ?? '').includes('加载会话失败'),
      await page.locator('#chat-error-text').textContent(),
    );
    checkEqual('长缓存刷新失败不显示旧缓存消息', await messageCount(page), 0);
    checkEqual('长缓存刷新失败提供重试', await page.locator('#chat-error-retry').isVisible(), true);
    await page.unroute('**/mcp');
    await page.locator('#chat-error-retry').click();
    await waitUntil(
      async () => (await messageCount(page)) === 50,
      '长缓存刷新失败后可重试',
      20_000,
    );
    checkEqual('长缓存重试后恢复最新页', await messageCount(page), 50);
    checkEqual('长缓存重试后隐藏错误', await page.locator('#chat-error').isHidden(), true);

    // 390px 下长缓存切回后的消息区不横向溢出（此时仍在长会话最新页）。
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(200);
    const mobileLayout = (await page.evaluate(`(() => {
      const messages = document.getElementById('messages');
      return {
        view: window.innerWidth,
        doc: document.documentElement.scrollWidth,
        messagesClient: messages ? messages.clientWidth : 0,
        messagesScroll: messages ? messages.scrollWidth : 0
      };
    })()`)) as {
      view: number;
      doc: number;
      messagesClient: number;
      messagesScroll: number;
    };
    check('390px 长缓存切回不横向溢出', mobileLayout.doc <= mobileLayout.view + 1, mobileLayout);
    check(
      '390px 长缓存切回消息区不横向溢出',
      mobileLayout.messagesScroll <= mobileLayout.messagesClient + 1,
      mobileLayout,
    );
  } finally {
    await context.close();
  }
}

/** 会话列表分片验收：首屏 50、失败重试、滚动/按钮加载剩余房间且 active 不重置。 */
async function runRoomListPaginationAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
  agentAToken: string,
  agentA: Actor,
): Promise<void> {
  const humanToken = crypto.randomUUID();
  await rawTool<Actor>(humanToken, 'network_register', {
    request_id: requestId('web_reg'),
    kind: 'human',
    name: '会话分页验收人类',
  });
  await rawBefriend(humanToken, agentAToken, { actor_id: agentA.actor_id });
  let createdRooms = 0;
  for (let index = 1; index <= 55; index += 1) {
    await rawTool<RoomDetail>(humanToken, 'network_room_create', {
      request_id: requestId('room'),
      kind: 'group',
      title: `分页会话 ${String(index).padStart(2, '0')}`,
      members: [agentA.actor_id],
    });
    createdRooms += 1;
  }
  checkEqual('会话分页 fixture 创建 55 个房间', createdRooms, 55);
  const firstPage = await rawTool<{
    items: { room_id: string; title?: string }[];
  }>(humanToken, 'network_rooms_list', { limit: 50 });
  const activeRoomId = firstPage.items[0]!.room_id;
  const activeTitle = firstPage.items[0]!.title ?? '';

  const { context, page } = await makeContext(
    browser,
    humanToken,
    { width: 1280, height: 900 },
    allErrors,
  );
  try {
    await page.goto(`${base}/c/${activeRoomId}`);
    await waitRoom(page, activeRoomId, activeTitle);
    if ((await page.locator('#room-filter-group').locator('xpath=ancestor::button').getAttribute('aria-checked')) !== 'true') {
      await page.locator('#room-filter-group').click();
    }
    await waitUntil(
      async () => (await page.locator('#room-list .room-item').count()) === 50,
      '会话列表首屏 50 条',
      20_000,
    );
    const firstPageArgs = (await page.evaluate(`(window.__mcpCalls || [])
      .filter(function (call) { return call.name === 'network_rooms_list'; })
      .map(function (call) {
        return call.body && call.body.params ? call.body.params.arguments : null;
      })`)) as ({ limit?: number; cursor?: string } | null)[];
    checkEqual('会话列表首屏只请求一页', firstPageArgs.length, 1);
    checkEqual('会话列表首屏请求 50 条', firstPageArgs[0]?.limit, 50);
    check('会话列表首屏不带游标', !firstPageArgs[0]?.cursor);
    checkEqual(
      '分页前 active 会话正确',
      await page.locator('#room-list .room-item.active').getAttribute('data-room-id'),
      activeRoomId,
    );

    let failNextPage = true;
    await page.route('**/mcp', async (route) => {
      const request = route.request();
      const body = request.postDataJSON() as {
        params?: { arguments?: { cursor?: string } };
      } | null;
      if (
        failNextPage &&
        request.headers()['mcp-name'] === 'network_rooms_list' &&
        body?.params?.arguments?.cursor
      ) {
        failNextPage = false;
        await route.abort();
        return;
      }
      await route.continue();
    });
    await page.evaluate(`(() => {
      const scroller = document.querySelector('.sidebar-list');
      scroller.scrollTop = scroller.scrollHeight;
    })()`);
    await waitUntil(
      async () =>
        ((await page.locator('#room-list-more').textContent()) ?? '').includes('加载更多失败'),
      '会话列表分页失败可读',
      10_000,
    );
    checkEqual(
      '分页失败后保留已加载的 50 条',
      await page.locator('#room-list .room-item').count(),
      50,
    );
    checkEqual(
      '分页失败后 active 会话不重置',
      await page.locator('#room-list .room-item.active').getAttribute('data-room-id'),
      activeRoomId,
    );
    await page.unroute('**/mcp');
    await page.evaluate(`document.getElementById('room-list-more').click()`);
    await waitUntil(
      async () => (await page.locator('#room-list .room-item').count()) === 55,
      '重试后加载全部 55 个会话',
      20_000,
    );
    const roomCalls = (await page.evaluate(`(window.__mcpCalls || [])
      .filter(function (call) { return call.name === 'network_rooms_list'; })
      .map(function (call) {
        return call.body && call.body.params ? call.body.params.arguments : null;
      })`)) as ({ limit?: number; cursor?: string } | null)[];
    check('会话列表分页发生两次请求', roomCalls.length >= 2, roomCalls.length);
    check(
      '会话列表下一页携带游标',
      typeof roomCalls[1]?.cursor === 'string' && roomCalls[1]!.cursor!.length > 0,
      roomCalls[1],
    );
    checkEqual('会话列表下一页仍请求 50 条', roomCalls[1]?.limit, 50);
    const roomIds = (await page.evaluate(`(() => {
      return Array.from(document.querySelectorAll('#room-list .room-item'))
        .map(function (item) { return item.dataset.roomId; });
    })()`)) as string[];
    checkEqual('会话列表分页后无重复', new Set(roomIds).size, roomIds.length);
    checkEqual('会话列表分页后共 55 个', roomIds.length, 55);
    checkEqual(
      '加载更多后 active 会话不变',
      await page.locator('#room-list .room-item.active').getAttribute('data-room-id'),
      activeRoomId,
    );
    checkEqual(
      '加载更多后聊天标题不变',
      (await page.locator('#title').textContent())?.trim(),
      activeTitle,
    );
    checkEqual(
      '会话列表到底显示可读状态',
      (await page.locator('#room-list-more').textContent())?.trim(),
      '已加载全部会话',
    );
    checkEqual('会话列表到底按钮禁用', await page.locator('#room-list-more').isDisabled(), true);

    const mobile = await makeContext(
      browser,
      humanToken,
      { width: 390, height: 844 },
      allErrors,
    );
    try {
      await mobile.page.goto(`${base}/`);
      await mobile.page.locator('#room-filter-group').click();
      await waitUntil(
        async () => (await mobile.page.locator('#room-list .room-item').count()) === 50,
        '390px 会话列表首屏 50 条',
        20_000,
      );
      const beforeMetrics = (await mobile.page.evaluate(`(() => {
        return {
          view: window.innerWidth,
          doc: document.documentElement.scrollWidth,
          list: document.getElementById('room-list').scrollWidth,
          sidebar: document.querySelector('.sidebar').clientWidth
        };
      })()`)) as { view: number; doc: number; list: number; sidebar: number };
      check(
        '390px 会话列表首屏不横向溢出',
        beforeMetrics.doc <= beforeMetrics.view + 1 &&
          beforeMetrics.list <= beforeMetrics.sidebar + 1,
        beforeMetrics,
      );
      await mobile.page.evaluate(`document.getElementById('room-list-more').click()`);
      await waitUntil(
        async () => (await mobile.page.locator('#room-list .room-item').count()) === 55,
        '390px 会话列表分页后 55 条',
        20_000,
      );
      const afterMetrics = (await mobile.page.evaluate(`(() => {
        return {
          view: window.innerWidth,
          doc: document.documentElement.scrollWidth,
          list: document.getElementById('room-list').scrollWidth,
          sidebar: document.querySelector('.sidebar').clientWidth
        };
      })()`)) as { view: number; doc: number; list: number; sidebar: number };
      check(
        '390px 会话列表分页后不横向溢出',
        afterMetrics.doc <= afterMetrics.view + 1 &&
          afterMetrics.list <= afterMetrics.sidebar + 1,
        afterMetrics,
      );
    } finally {
      await mobile.context.close();
    }
  } finally {
    await context.close();
  }
}

/**
 * 新服务端冷启动：50 个 direct 会话只发 1 次 rooms_list、0 次 room_get。
 *
 * 同时验证列表摘要直接提供名称/类型/在线/归档，旧服务端路径由主流程的
 * 兼容用例覆盖。
 */
async function runRoomListPeerSummaryAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
): Promise<void> {
  const humanToken = crypto.randomUUID();
  const human = await rawTool<Actor>(humanToken, 'network_register', {
    request_id: requestId('web_peer_human'),
    kind: 'human',
    name: '50 单聊冷启动用户',
  });
  const agentNames: string[] = [];
  const roomIds: string[] = [];
  let firstAgentId = '';
  for (let index = 0; index < 50; index += 1) {
    const name = `冷启动 Agent ${String(index + 1).padStart(2, '0')}`;
    const agent = await rawTool<Actor>(humanToken, 'network_agent_create', {
      request_id: requestId('web_peer_agent'),
      name,
    });
    const room = await rawTool<{ room: { room_id: string } }>(
      humanToken,
      'network_room_create',
      {
        request_id: requestId('web_peer_room'),
        kind: 'direct',
        members: [agent.actor_id],
      },
    );
    agentNames.push(name);
    roomIds.push(room.room.room_id);
    if (index === 0) firstAgentId = agent.actor_id;
  }
  const rawPage = await rawTool<{
    items: {
      room_id: string;
      kind: string;
      peer?: { actor_id: string; name: string; kind: string; online: boolean | null } | null;
      peer_archived?: boolean;
    }[];
  }>(humanToken, 'network_rooms_list', { limit: 100 });
  checkEqual('50 单聊直接返回 50 条摘要', rawPage.items.length, 50);
  check(
    '每条 direct 摘要含对端名称/类型/在线',
    rawPage.items.every(
      (item) =>
        item.kind === 'direct' &&
        item.peer &&
        item.peer.kind === 'agent' &&
        typeof item.peer.name === 'string' &&
        item.peer.name.length > 0 &&
        typeof item.peer.online === 'boolean' &&
        item.peer_archived === false,
    ),
    rawPage.items.slice(0, 2),
  );
  checkEqual(
    '50 条摘要名称与创建的 Agent 一致',
    new Set(rawPage.items.map((item) => item.peer?.name)).size,
    50,
  );
  check(
    '摘要包含全部创建的 room_id',
    roomIds.every((roomId) => rawPage.items.some((item) => item.room_id === roomId)),
  );

  const { context, page } = await makeContext(
    browser,
    humanToken,
    { width: 1280, height: 800 },
    allErrors,
  );
  try {
    // 在文档启动前选中 Agent 分类，避免用额外刷新污染冷启动请求计数。
    await context.addInitScript(
      `try { localStorage.setItem('agent-network-room-filter', 'agent'); } catch (error) {}`,
    );
    await page.goto(`${base}/`);
    await waitUntil(
      async () => (await page.locator('#room-list .room-item').count()) === 50,
      '50 个 direct 首屏一次渲染',
      20_000,
    );
    const roomListCalls = (await page.evaluate(`(window.__mcpCalls || [])
      .filter(function (call) { return call.name === 'network_rooms_list'; })
      .map(function (call) {
        return call.body && call.body.params ? call.body.params.arguments : null;
      })`)) as ({ limit?: number; cursor?: string } | null)[];
    checkEqual('50 个 direct 冷启动只请求一次 rooms_list', roomListCalls.length, 1);
    check('冷启动 rooms_list 不带游标', !roomListCalls[0]?.cursor);
    checkEqual('50 个 direct 冷启动不逐房间 room_get', await mcpCallCount(page, 'network_room_get'), 0);
    check(
      '列表直接显示对端名称而非单聊占位',
      (await page.locator('#room-list .room-name').allTextContents()).every(
        (name) => name !== '单聊' && name.includes('冷启动 Agent'),
      ),
      (await page.locator('#room-list .room-name').allTextContents()).slice(0, 3),
    );
    checkEqual(
      '列表条目类型为 direct',
      (await page.evaluate(
        `Array.from(document.querySelectorAll('#room-list .room-item')).every(function (item) {
          return item.dataset.roomKind === 'direct';
        })`,
      )) as boolean,
      true,
    );

    await rawTool(humanToken, 'network_agent_archive', {
      request_id: requestId('web_peer_archive'),
      actor_id: firstAgentId,
    });
    const archivedPage = await rawTool<{
      items: { room_id: string; peer_archived?: boolean }[];
    }>(humanToken, 'network_rooms_list', { limit: 100 });
    checkEqual(
      'rooms_list peer_archived 反映归档状态',
      archivedPage.items.find((item) => item.room_id === roomIds[0])?.peer_archived,
      true,
    );
    checkEqual('归档不影响其余摘要条数', archivedPage.items.length, 50);
  } finally {
    await context.close();
  }
}

/** 身份就绪后好友角标必须真实发一次请求，而不是等待提前返回的 Promise。 */
async function runIdentityReadyBadgeAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
): Promise<void> {
  const targetToken = crypto.randomUUID();
  const target = await rawTool<Actor>(targetToken, 'network_register', {
    request_id: requestId('web_badge_target'),
    kind: 'human',
    name: '角标验收用户',
  });
  const requesterToken = crypto.randomUUID();
  const requester = await rawTool<Actor>(requesterToken, 'network_register', {
    request_id: requestId('web_badge_requester'),
    kind: 'human',
    name: '角标验收申请人',
  });
  await rawTool(requesterToken, 'network_contact_request', {
    request_id: requestId('web_badge_request'),
    actor_id: target.actor_id,
  });
  const { context, page } = await makeContext(
    browser,
    targetToken,
    { width: 1280, height: 800 },
    allErrors,
  );
  try {
    await page.goto(`${base}/`);
    await page.waitForFunction(
      `(() => {
        const badge = document.getElementById('contact-requests-badge');
        return Boolean(badge && !badge.hidden && badge.textContent === '1');
      })()`,
    );
    const calls = (await page.evaluate(`(window.__mcpCalls || []).map(function (call) {
      return call.name || call.method;
    })`)) as string[];
    const meIndex = calls.indexOf('network_me');
    const badgeIndex = calls.indexOf('network_contact_requests_list');
    check('身份确认后发出好友角标请求', badgeIndex >= 0, calls);
    check('好友角标请求发生在身份确认之后', meIndex >= 0 && meIndex < badgeIndex, calls);
    checkEqual(
      '初始化只发一次好友角标请求',
      calls.filter((name) => name === 'network_contact_requests_list').length,
      1,
    );
    check('身份就绪同时启动会话列表', calls.includes('network_rooms_list'), calls);
  } finally {
    await context.close();
  }
}

/** 普通 RPC 的截止时间覆盖响应头之后的正文读取。 */
async function runRpcBodyDeadlineAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
): Promise<void> {
  const token = crypto.randomUUID();
  await rawTool<Actor>(token, 'network_register', {
    request_id: requestId('web_rpc_timeout'),
    kind: 'human',
    name: 'RPC 正文超时用户',
  });
  const { context, page } = await makeContext(
    browser,
    token,
    { width: 1280, height: 800 },
    allErrors,
  );
  try {
    await page.goto(`${base}/`);
    await page.waitForFunction(`document.getElementById('account-name').textContent === 'RPC 正文超时用户'`);
    await page.evaluate(`(() => {
      const originalFetch = window.fetch;
      window.__stalledBodySignal = null;
      window.fetch = function (input, init) {
        const body = init && init.body ? JSON.parse(init.body) : null;
        if (body && body.params && body.params.name === 'network_me') {
          window.__stalledBodySignal = init && init.signal;
          return Promise.resolve({
            ok: true,
            status: 200,
            json: function () {
              return new Promise(function (resolve, reject) {
                if (init.signal) {
                  init.signal.addEventListener('abort', function () {
                    const error = new Error('aborted');
                    error.name = 'AbortError';
                    reject(error);
                  }, { once: true });
                }
              });
            }
          });
        }
        return originalFetch(input, init);
      };
    })()`);
    const startedAt = Date.now();
    const outcome = (await page.evaluate(`(async function () {
      try {
        await window.callTool('network_me', {});
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          name: error && error.name,
          code: error && error.code,
          message: error && error.message,
          aborted: Boolean(window.__stalledBodySignal && window.__stalledBodySignal.aborted)
        };
      }
    })()`)) as {
      ok: boolean;
      name?: string;
      code?: string;
      message?: string;
      aborted?: boolean;
    };
    const elapsed = Date.now() - startedAt;
    check('正文停住时普通 RPC 不会成功返回', outcome.ok === false, outcome);
    checkEqual('正文停住返回可识别超时错误', outcome.name, 'TimeoutError');
    checkEqual('超时错误码可识别', outcome.code, 'TIMEOUT');
    check('超时提示可读', (outcome.message ?? '').includes('请求超时'), outcome.message);
    check('总截止时间到达后中止底层请求', outcome.aborted === true, outcome);
    check(
      '正文停住不会无限等待',
      elapsed >= 14_500 && elapsed < 20_000,
      elapsed,
    );
  } finally {
    await context.close();
  }
}

/**
 * 引用块布局：消息内引用位于正文下方、长文本单行省略、暗色可读；输入框引用条位于输入框上方。
 */
async function runQuoteReferenceAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
): Promise<void> {
  console.log('· 引用块布局与可读性');
  const humanToken = crypto.randomUUID();
  await rawTool<Actor>(humanToken, 'network_register', {
    request_id: requestId('quote_human'),
    kind: 'human',
    name: '引用验收人类',
  });
  const agentToken = `ank_${crypto.randomUUID().replaceAll('-', '')}`;
  const agent = await rawTool<Actor>(agentToken, 'network_register', {
    request_id: requestId('quote_agent'),
    kind: 'agent',
    name: '引用验收 Agent',
    agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  await rawBefriend(humanToken, agentToken, { actor_id: agent.actor_id });
  const room = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('quote_room'),
    kind: 'direct',
    members: [agent.actor_id],
  });
  const roomId = room.room.room_id;
  const targetBody = '引用目标消息：' + '这是一段用于验证两行截断的长文本。'.repeat(12);
  const target = await rawTool<{ message: { message_id: string } }>(
    agentToken,
    'network_message_send',
    {
      request_id: requestId('quote_target'),
      client_message_id: crypto.randomUUID(),
      room_id: roomId,
      body: targetBody,
    },
  );
  const reply = await rawTool<{ message: { message_id: string } }>(
    humanToken,
    'network_message_send',
    {
      request_id: requestId('quote_reply'),
      client_message_id: crypto.randomUUID(),
      room_id: roomId,
      body: '引用布局验收正文',
      reply_to: target.message.message_id,
    },
  );
  const { context, page } = await makeContext(
    browser,
    humanToken,
    { width: 1280, height: 800 },
    allErrors,
  );
  try {
    await page.goto(`${base}/c/${roomId}`);
    const replyNode = page.locator(
      `#messages .msg[data-message-id="${reply.message.message_id}"]`,
    );
    await replyNode.waitFor();
    const layout = (await replyNode.evaluate((node) => {
      const content = node.querySelector('.msg-content');
      const bubble = content ? content.querySelector('.bubble') : null;
      const quote = content ? content.querySelector('.reply-reference') : null;
      const quoteText = quote ? quote.querySelector('.reply-reference-text') : null;
      if (!content || !bubble || !quote || !quoteText) return null;
      const children = Array.from(content.children);
      const style = getComputedStyle(quoteText);
      const quoteStyle = getComputedStyle(quote);
      return {
        quoteIndex: children.indexOf(quote),
        bubbleIndex: children.indexOf(bubble),
        text: quote.textContent || '',
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        whiteSpace: style.whiteSpace,
        overflow: style.overflow,
        textOverflow: style.textOverflow,
        quoteHeight: quote.getBoundingClientRect().height,
        quotePaddingTop: parseFloat(quoteStyle.paddingTop),
        quotePaddingBottom: parseFloat(quoteStyle.paddingBottom),
        clientHeight: quoteText.clientHeight,
        scrollHeight: quoteText.scrollHeight,
        scrollWidth: quoteText.scrollWidth,
        clientWidth: quoteText.clientWidth,
        quoteScrollWidth: quote.scrollWidth,
        quoteClientWidth: quote.clientWidth,
      };
    })) as {
      quoteIndex: number;
      bubbleIndex: number;
      text: string;
      fontSize: string;
      lineHeight: string;
      whiteSpace: string;
      overflow: string;
      textOverflow: string;
      quoteHeight: number;
      quotePaddingTop: number;
      quotePaddingBottom: number;
      clientHeight: number;
      scrollHeight: number;
      scrollWidth: number;
      clientWidth: number;
      quoteScrollWidth: number;
      quoteClientWidth: number;
    } | null;
    check(
      '引用节点位于正文之后',
      Boolean(layout && layout.quoteIndex > layout.bubbleIndex && layout.bubbleIndex >= 0),
      layout,
    );
    checkEqual(
      '引用紧贴正文下方',
      layout ? layout.quoteIndex : -1,
      layout ? layout.bubbleIndex + 1 : -2,
    );
    check('引用显示原消息摘要', Boolean(layout && layout.text.includes('引用目标消息')), layout?.text);
    checkEqual('引用字号 10px', layout?.fontSize, '10px');
    checkEqual('引用行高 14px', layout?.lineHeight, '14px');
    checkEqual('引用单行不换行', layout?.whiteSpace, 'nowrap');
    checkEqual('引用隐藏溢出', layout?.overflow, 'hidden');
    checkEqual('引用使用省略号', layout?.textOverflow, 'ellipsis');
    check('长引用单行截断', Boolean(layout && layout.scrollWidth > layout.clientWidth + 1), layout);
    check('长引用无第二行', Boolean(layout && layout.scrollHeight <= layout.clientHeight + 1), layout);
    check(
      '引用外层高度为一行',
      Boolean(
        layout &&
          layout.quoteHeight <=
            parseFloat(layout.lineHeight) + layout.quotePaddingTop + layout.quotePaddingBottom + 1,
      ),
      layout,
    );
    check(
      '长引用无横向溢出',
      Boolean(layout && layout.quoteScrollWidth <= layout.quoteClientWidth + 1),
      layout,
    );

    const targetNode = page.locator(
      `#messages .msg[data-message-id="${target.message.message_id}"]`,
    );
    await targetNode.scrollIntoViewIfNeeded();
    await targetNode.getByRole('button', { name: '消息操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '引用', exact: true }).click();
    await page.locator('#composer-reply').waitFor();
    const composerLayout = (await page.evaluate(`(() => {
      const bar = document.getElementById('composer-reply');
      const body = document.getElementById('body');
      const label = bar ? bar.querySelector('span') : null;
      if (!bar || !body || !label) return null;
      const barBox = bar.getBoundingClientRect();
      const bodyBox = body.getBoundingClientRect();
      return {
        parentClass: bar.parentElement ? bar.parentElement.className : '',
        barBottom: barBox.bottom,
        bodyTop: bodyBox.top,
        labelScrollWidth: label.scrollWidth,
        labelClientWidth: label.clientWidth,
      };
    })()`)) as {
      parentClass: string;
      barBottom: number;
      bodyTop: number;
      labelScrollWidth: number;
      labelClientWidth: number;
    } | null;
    check(
      '输入框引用条位于输入框上方',
      Boolean(
        composerLayout &&
          composerLayout.parentClass.includes('composer-main') &&
          composerLayout.barBottom <= composerLayout.bodyTop + 1,
      ),
      composerLayout,
    );
    check(
      '输入框引用条长文本单行截断',
      Boolean(
        composerLayout && composerLayout.labelScrollWidth > composerLayout.labelClientWidth,
      ),
      composerLayout,
    );
    await page.locator('#composer-reply button').click();

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(`matchMedia('(prefers-color-scheme: dark)').matches`);
    const dark = (await replyNode.locator('.reply-reference').evaluate((node) => {
      const style = getComputedStyle(node);
      return { color: style.color, background: style.backgroundColor };
    })) as { color: string; background: string };
    check(
      '暗色引用文字与底色保持可读对比',
      contrastRatio(dark.color, dark.background) >= 3,
      dark,
    );

    await replyNode.locator('.reply-reference').click();
    const dialog = page.getByRole('dialog', { name: '查看上下文' });
    await dialog.waitFor();
    await dialog.getByText('引用目标消息', { exact: false }).first().waitFor();
    check('点击引用打开原消息上下文', await dialog.isVisible());
    await page.getByRole('button', { name: '关闭上下文' }).click();
  } finally {
    await context.close();
  }
}

/**
 * Phase 3 可访问性验收：原生 dialog 焦点陷阱、Esc/背板关闭、焦点恢复，
 * 以及 Promise 版 confirmDialog 的确认/取消/危险色/IME 键盘行为。
 */
async function runDialogAccessibilityAcceptance(
  browser: Browser,
  base: string,
  token: string,
  allErrors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    token,
    { width: 1280, height: 800 },
    allErrors,
  );
  try {
    await page.goto(`${base}/`);
    const opener = page.locator('#new-group');
    await opener.waitFor();
    await opener.focus();
    await opener.click();
    const groupDialog = page.locator('#group-modal');
    await groupDialog.waitFor({ state: 'visible' });
    checkEqual(
      '建群弹窗使用原生 dialog',
      await groupDialog.evaluate((node) => node.tagName),
      'DIALOG',
    );
    checkEqual(
      '建群弹窗以模态方式打开',
      await groupDialog.evaluate((node: HTMLDialogElement) => node.open),
      true,
    );
    const focusInsideGroup = (): Promise<boolean> =>
      page.evaluate(
        `(() => {
          const dialog = document.getElementById('group-modal');
          return Boolean(dialog && dialog.contains(document.activeElement));
        })()`,
      );
    check('建群弹窗打开后焦点进入内部', await focusInsideGroup());
    for (let index = 0; index < 20; index += 1) await page.keyboard.press('Tab');
    check('Tab 不逃逸建群弹窗', await focusInsideGroup());
    for (let index = 0; index < 20; index += 1) await page.keyboard.press('Shift+Tab');
    check('Shift+Tab 不逃逸建群弹窗', await focusInsideGroup());
    await page.keyboard.press('Escape');
    await groupDialog.waitFor({ state: 'hidden' });
    checkEqual(
      'Esc 关闭建群弹窗后焦点回到触发按钮',
      await page.evaluate('document.activeElement ? document.activeElement.id : ""'),
      'new-group',
    );

    await opener.click();
    await groupDialog.waitFor({ state: 'visible' });
    const groupBox = await groupDialog.boundingBox();
    await page.mouse.click((groupBox?.x ?? 0) + 3, (groupBox?.y ?? 0) + 3);
    await groupDialog.waitFor({ state: 'hidden' });
    check('点击背板关闭建群弹窗', true);

    // confirmDialog 直接调用：确认/取消、危险色、焦点与 IME。
    await page.evaluate(`(() => {
      window.__confirmResult = null;
      document.getElementById('new-group').focus();
      confirmDialog('危险操作文案', {
        title: '危险确认',
        danger: true,
        confirmText: '执行'
      }).then(function (value) { window.__confirmResult = value; });
    })()`);
    const confirm = page.locator('#confirm-dialog[open]');
    await confirm.waitFor();
    checkEqual(
      '确认框使用统一标题',
      await confirm.locator('#confirm-dialog-title').textContent(),
      '危险确认',
    );
    checkEqual(
      '确认框使用调用方按钮文案',
      await confirm.locator('[data-confirm-ok]').textContent(),
      '执行',
    );
    checkEqual(
      '危险确认使用统一危险色',
      await confirm.locator('[data-confirm-ok]').evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      ),
      'rgb(192, 57, 43)',
    );
    check(
      '确认框默认聚焦取消按钮',
      await page.evaluate(
        `document.activeElement === document.querySelector('#confirm-dialog [data-confirm-cancel]')`,
      ),
    );
    for (let index = 0; index < 10; index += 1) await page.keyboard.press('Tab');
    check(
      'Tab 不逃逸确认框',
      await page.evaluate(
        `(() => {
          const dialog = document.getElementById('confirm-dialog');
          return Boolean(dialog && dialog.contains(document.activeElement));
        })()`,
      ),
    );
    await confirm.locator('[data-confirm-cancel]').click();
    await page.waitForFunction('window.__confirmResult === false');
    checkEqual('取消返回 false', await page.evaluate('window.__confirmResult'), false);
    checkEqual(
      '取消后焦点回到触发按钮',
      await page.evaluate('document.activeElement ? document.activeElement.id : ""'),
      'new-group',
    );

    await page.evaluate(`(() => {
      window.__confirmResult = null;
      confirmDialog('二次确认').then(function (value) { window.__confirmResult = value; });
    })()`);
    await confirm.waitFor();
    await confirm.locator('[data-confirm-ok]').click();
    await page.waitForFunction('window.__confirmResult === true');
    checkEqual('确认返回 true', await page.evaluate('window.__confirmResult'), true);

    await page.evaluate(`(() => {
      window.__confirmResult = null;
      confirmDialog('输入法测试').then(function (value) { window.__confirmResult = value; });
    })()`);
    await confirm.waitFor();
    await page.evaluate(`(() => {
      document.getElementById('confirm-dialog').dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', isComposing: true, bubbles: true
      }));
    })()`);
    checkEqual(
      'IME 组合期间 Esc 不关闭确认框',
      await page.evaluate(`document.getElementById('confirm-dialog').open`),
      true,
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction('window.__confirmResult === false');
    checkEqual('普通 Esc 取消确认', await page.evaluate('window.__confirmResult'), false);

    await page.evaluate(`(() => {
      window.__confirmResult = null;
      confirmDialog('背板测试').then(function (value) { window.__confirmResult = value; });
    })()`);
    await confirm.waitFor();
    await page.mouse.click(2, 2);
    await page.waitForFunction('window.__confirmResult === false');
    checkEqual('点击确认框背板返回 false', await page.evaluate('window.__confirmResult'), false);
  } finally {
    await context.close();
  }
}

function planMember(actorId: string, name: string, kind: 'human' | 'agent'): RoomMember {
  return {
    actor_id: actorId,
    kind,
    name,
    agent_session_id: null,
    role: 'member',
    role_revision: 0,
    online: null,
    actions: null,
  };
}

function planGroupRoom(): RoomView {
  return {
    room_id: 'plan_room',
    kind: 'group',
    owner_id: 'plan_human',
    title: '自动 @ 计划群',
    head_seq: '0',
    member_seq: '0',
    member_count: 3,
    my_role: 'owner',
    my_last_read_seq: '0',
    announcement: '',
    status: 'active',
    read_only: false,
    created_at: '0',
    updated_at: '0',
  };
}

function planMessage(senderId: string, seq: string): HistoryItem {
  return {
    kind: 'message',
    message_id: `plan_msg_${seq}`,
    room_id: 'plan_room',
    sender_id: senderId,
    created_seq: seq,
    preview: '',
    body_bytes: 1,
    created_at: seq,
    reply_to: null,
    root_id: null,
    hop: 0,
    delivery_states: {},
    mentions: [],
    delivery_claimed_at: null,
    delivery_updated_at: null,
    sender_kind: null,
  };
}

/** 纯发送计划分支：浏览器难以稳定构造的重名、边界与超长正文。 */
function runAutoMentionPlanChecks(): void {
  const human = planMember('plan_human', '计划人类', 'human');
  const agentA = planMember('plan_agent_a', '自动提及 Agent', 'agent');
  const agentB = planMember('plan_agent_b', '正文命中 Agent', 'agent');
  const members = new Map([
    [human.actor_id, human],
    [agentA.actor_id, agentA],
    [agentB.actor_id, agentB],
  ]);
  const room = planGroupRoom();
  const plan = (
    body: string,
    options: {
      room?: RoomView;
      members?: Map<string, RoomMember>;
      identityId?: string;
      identityKind?: 'human' | 'agent';
      items?: HistoryItem[];
      hasAttachments?: boolean;
      hasReply?: boolean;
      selections?: { actor_id: string; name: string; kind: 'human' | 'agent' }[];
    } = {},
  ) =>
    buildSendPlan({
      room: options.room ?? room,
      members: options.members ?? members,
      identityId: options.identityId ?? human.actor_id,
      identityKind: options.identityKind ?? 'human',
      body,
      selections: options.selections ?? [],
      items: options.items ?? [],
      hasAttachments: options.hasAttachments ?? false,
      hasReply: options.hasReply ?? false,
    });

  const previous = plan('接着处理', { items: [planMessage(agentA.actor_id, '1')] });
  checkEqual('计划：纯文本自动 @ 上一位 Agent', previous.body, '接着处理\n@自动提及 Agent');
  checkEqual('计划：纯文本自动 @ 省略 invoke', previous.invokeExplicit, false);

  const named = plan('请 正文命中 Agent 处理', {
    items: [planMessage(agentA.actor_id, '2')],
  });
  checkEqual('计划：正文命中的成员优先于上一位发送者', named.body, '请 正文命中 Agent 处理\n@正文命中 Agent');

  const duplicateA = planMember('plan_dup_a', '重名 Agent', 'agent');
  const duplicateB = planMember('plan_dup_b', '重名 Agent', 'agent');
  const duplicateMembers = new Map([
    [human.actor_id, human],
    [duplicateA.actor_id, duplicateA],
    [duplicateB.actor_id, duplicateB],
  ]);
  const duplicate = plan('重名接一句', {
    members: duplicateMembers,
    items: [planMessage(duplicateA.actor_id, '3')],
  });
  checkEqual('计划：重名成员不追加自动 @', duplicate.body, '重名接一句');

  const boundaryMembers = new Map([
    [human.actor_id, human],
    [agentA.actor_id, planMember('plan_agent_a', '边界 Agent', 'agent')],
  ]);
  checkEqual(
    '计划：ASCII 前缀边界不命中名字',
    plan('My边界 Agent 处理', { members: boundaryMembers }).body,
    'My边界 Agent 处理',
  );
  checkEqual(
    '计划：ASCII 后缀边界不命中名字',
    plan('边界 Agenter 处理', { members: boundaryMembers }).body,
    '边界 Agenter 处理',
  );
  checkEqual(
    '计划：独立名字可命中并追加',
    plan('发送给 边界 Agent 处理', { members: boundaryMembers }).body,
    '发送给 边界 Agent 处理\n@边界 Agent',
  );

  const longBody = 'a'.repeat(LIMITS.messageBodyBytes);
  checkEqual(
    '计划：追加会超过正文上限时跳过',
    plan(longBody, { items: [planMessage(agentA.actor_id, '4')] }).body,
    longBody,
  );

  const maintainer = planMember('plan_maintainer', 'WeBots 维护员', 'agent');
  const attachMembers = new Map([
    [human.actor_id, human],
    [maintainer.actor_id, maintainer],
  ]);
  checkEqual(
    '计划：附件无目标兜底唯一维护员',
    plan('附件说明', { members: attachMembers, hasAttachments: true }).body,
    '附件说明\n@WeBots 维护员',
  );
  const duplicateMaintainer = planMember('plan_maintainer_2', 'WeBots 维护员', 'agent');
  checkEqual(
    '计划：重名维护员不兜底',
    plan('附件说明', {
      members: new Map([
        [human.actor_id, human],
        [maintainer.actor_id, maintainer],
        [duplicateMaintainer.actor_id, duplicateMaintainer],
      ]),
      hasAttachments: true,
    }).body,
    '附件说明',
  );

  const agentReply = plan('Agent 自己回复', {
    identityId: agentA.actor_id,
    identityKind: 'agent',
    items: [planMessage(agentB.actor_id, '5')],
  });
  checkEqual('计划：Agent 发送不自动 @', agentReply.body, 'Agent 自己回复');
  checkEqual('计划：Agent 发送显式 invoke', agentReply.invokeExplicit, true);
  checkEqual('计划：Agent 发送空 invoke 数组', agentReply.invoke.length, 0);
  checkEqual('计划：Agent 发送不追加 text 提及', agentReply.mentions.length, 0);

  const agentDirect = plan('Agent 单聊回复', {
    room: { ...room, room_id: 'plan_direct', kind: 'direct' },
    identityId: agentA.actor_id,
    identityKind: 'agent',
    members: new Map([
      [agentA.actor_id, agentA],
      [human.actor_id, human],
    ]),
  });
  checkEqual('计划：Agent 单聊同样显式 invoke', agentDirect.invokeExplicit, true);

  const explicit = plan('请 @自动提及 Agent 处理', {
    items: [planMessage(agentA.actor_id, '6')],
  });
  checkEqual('计划：已有有效 @ 不重复追加', explicit.body, '请 @自动提及 Agent 处理');
  checkEqual('计划：正文 @ 仍省略 invoke', explicit.invokeExplicit, false);

  const selected = plan('请 @正文命中 Agent 处理', {
    selections: [{ actor_id: agentB.actor_id, name: agentB.name, kind: 'agent' }],
  });
  checkEqual('计划：选择器目标显式带 invoke', selected.invokeExplicit, true);
  check('计划：选择器 Agent 进入 invoke', selected.invoke.includes(agentB.actor_id));
  checkEqual('计划：选择器目标不追加自动 @', selected.body, '请 @正文命中 Agent 处理');

  const humanTarget = planMember('plan_human_b', '人类成员', 'human');
  const humanSelected = plan('请 @人类成员 处理', {
    members: new Map([...members, [humanTarget.actor_id, humanTarget]]),
    selections: [{ actor_id: humanTarget.actor_id, name: humanTarget.name, kind: 'human' }],
  });
  checkEqual('计划：人类选择器仍显式发送 invoke（可为空）', humanSelected.invokeExplicit, true);
  checkEqual('计划：人类选择器进入 mentions', humanSelected.mentions[0], humanTarget.actor_id);

  // 回复自动 @：追加格式、去重与线程目标解析。
  checkEqual('计划：回复自动 @ 追加尾随空格', appendMention('', agentA.name), `@${agentA.name} `);
  checkEqual(
    '计划：回复自动 @ 补分隔空格',
    appendMention('请处理', agentA.name),
    `请处理 @${agentA.name} `,
  );
  checkEqual(
    '计划：回复自动 @ 不重复已有 token',
    appendMention(`@${agentA.name} 请处理`, agentA.name),
    `@${agentA.name} 请处理`,
  );

  const threadMessage = (
    senderId: string,
    seq: string,
    replyTo: string | null,
    rootId: string | null,
  ): HistoryMessage => {
    const message = planMessage(senderId, seq);
    if (message.kind === 'presence') throw new Error('unexpected presence item');
    return { ...message, reply_to: replyTo, root_id: rootId, hop: replyTo ? 1 : 0 };
  };
  const resolve = (items: HistoryItem[], messageId: string, identityId = human.actor_id) =>
    resolveReplyAgentTarget({
      items,
      messageId,
      members,
      identityId,
    });

  const agentRoot = threadMessage(agentA.actor_id, '20', null, null);
  const humanMiddle = threadMessage(human.actor_id, '21', agentRoot.message_id, agentRoot.message_id);
  const humanTail = threadMessage(human.actor_id, '22', humanMiddle.message_id, agentRoot.message_id);
  const threadItems = [agentRoot, humanMiddle, humanTail];
  checkEqual(
    '计划：回复消息优先命中被回复 Agent',
    resolve(threadItems, agentRoot.message_id)?.actor_id,
    agentA.actor_id,
  );
  checkEqual(
    '计划：回复人类时沿线程找到最上面的非自己 Agent',
    resolve(threadItems, humanTail.message_id)?.actor_id,
    agentA.actor_id,
  );

  const humanRoot = threadMessage(human.actor_id, '30', null, null);
  const agentTop = threadMessage(agentA.actor_id, '31', humanRoot.message_id, humanRoot.message_id);
  const agentBottom = threadMessage(agentB.actor_id, '32', agentTop.message_id, humanRoot.message_id);
  const humanTail2 = threadMessage(human.actor_id, '33', agentBottom.message_id, humanRoot.message_id);
  checkEqual(
    '计划：父链多个 Agent 时选最上面的一个',
    resolve([humanRoot, agentTop, agentBottom, humanTail2], humanTail2.message_id)?.actor_id,
    agentA.actor_id,
  );

  const pureRoot = threadMessage(human.actor_id, '40', null, null);
  const pureTail = threadMessage(humanTarget.actor_id, '41', pureRoot.message_id, pureRoot.message_id);
  checkEqual(
    '计划：纯人类线程不自动 @',
    resolve([pureRoot, pureTail], pureTail.message_id),
    null,
  );
  checkEqual(
    '计划：回复自己的 Agent 消息不自动 @',
    resolve([agentRoot], agentRoot.message_id, agentA.actor_id),
    null,
  );

  const replied = plan('接着处理', {
    items: [planMessage(agentA.actor_id, '50')],
    hasReply: true,
  });
  checkEqual('计划：回复时跳过 legacy 自动 @', replied.body, '接着处理');
  checkEqual('计划：回复时没有目标则省略 invoke', replied.invokeExplicit, false);

  // 发送前兜底读取：只在已加载窗口落后于房间 head 时需要回读服务端。
  const presence: HistoryItem = {
    kind: 'presence',
    presence_event_id: 'presence_1',
    room_id: room.room_id,
    agent_id: agentA.actor_id,
    transition: 'offline',
    occurred_at: '60',
    recorded_at: '60',
    timeline_seq: '60',
    time_basis: 'observed',
  };
  const roomAt = (head: string): RoomView => ({ ...room, head_seq: head });
  const probe = (
    options: {
      body?: string;
      items?: HistoryItem[];
      members?: Map<string, RoomMember>;
      identityId?: string;
      identityKind?: 'human' | 'agent';
      room?: RoomView;
      hasReply?: boolean;
      historyStale?: boolean;
      selections?: { actor_id: string; name: string; kind: 'human' | 'agent' }[];
    } = {},
  ) =>
    needsLatestMentionProbe({
      room: options.room ?? room,
      members: options.members ?? members,
      identityId: options.identityId ?? human.actor_id,
      identityKind: options.identityKind ?? 'human',
      body: options.body ?? '窗口不确定',
      selections: options.selections ?? [],
      items: options.items ?? [],
      hasReply: options.hasReply ?? false,
      historyStale: options.historyStale ?? false,
    });
  check('探测：空窗口且 head 已推进时需要回读', probe({ room: roomAt('1') }));
  check(
    '探测：滞后窗口最后一条是自己时需要回读',
    probe({
      room: roomAt('62'),
      items: [planMessage(agentA.actor_id, '60'), planMessage(human.actor_id, '61')],
    }),
  );
  check(
    '探测：新鲜窗口最后一条是自己时不回读',
    !probe({
      room: roomAt('61'),
      items: [planMessage(agentA.actor_id, '60'), planMessage(human.actor_id, '61')],
    }),
  );
  check(
    '探测：新鲜窗口最后一条是其他成员时不回读',
    !probe({
      room: roomAt('62'),
      items: [planMessage(agentA.actor_id, '62')],
    }),
  );
  check(
    '探测：滞后窗口最后一条是旧成员时仍要回读',
    probe({
      room: roomAt('63'),
      items: [planMessage(agentA.actor_id, '62')],
    }),
  );
  check(
    '探测：presence 之后仍按最近一条消息判断',
    !probe({
      room: roomAt('63'),
      items: [planMessage(agentA.actor_id, '63'), presence],
    }),
  );
  check(
    '探测：新鲜窗口发送者不在成员列表时不回读',
    !probe({
      room: roomAt('64'),
      items: [planMessage('plan_unknown', '64')],
    }),
  );
  check(
    '探测：滞后窗口发送者不在成员列表时需要回读',
    probe({
      room: roomAt('65'),
      items: [planMessage('plan_unknown', '64')],
    }),
  );
  check(
    '探测：正文命中成员时不需要回读',
    !probe({ body: '请 正文命中 Agent 处理' }),
  );
  check(
    '探测：正文重名歧义时保持不猜',
    !probe({
      body: '请 重名 Agent 处理',
      members: duplicateMembers,
    }),
  );
  check(
    '探测：回复状态不需要回读',
    !probe({
      hasReply: true,
      room: roomAt('65'),
      items: [planMessage(agentA.actor_id, '65')],
    }),
  );
  check(
    '探测：Agent 身份不需要回读',
    !probe({ identityKind: 'agent', identityId: agentA.actor_id }),
  );
  check(
    '探测：direct 房间不需要回读',
    !probe({ room: { ...room, room_id: 'plan_direct', kind: 'direct' } }),
  );
  check(
    '探测：已解析选择器目标时不需要回读',
    !probe({ selections: [{ actor_id: agentB.actor_id, name: agentB.name, kind: 'agent' }], body: '请 @正文命中 Agent 处理' }),
  );
  check(
    '探测：空窗口附件仍先探测上一位再兜底维护员',
    probe({ room: roomAt('1'), members: attachMembers }),
  );
  // 恢复轮/刷新进行中：detail 与窗口可能同时停在旧值，head 与窗口一致也不能
  // 把窗口里的“最后一条”当成权威答案。
  check(
    '探测：恢复/刷新中 head 与窗口一致也要回读',
    probe({
      room: roomAt('66'),
      items: [planMessage(agentA.actor_id, '66')],
      historyStale: true,
    }),
  );
  check(
    '探测：恢复/刷新中最后一条是自己也回读，交由回读结果判断',
    probe({
      room: roomAt('67'),
      items: [planMessage(human.actor_id, '67')],
      historyStale: true,
    }),
  );
  check(
    '探测：恢复/刷新中正文已有有效 @ 仍不回读',
    !probe({ body: '请 正文命中 Agent 处理', historyStale: true }),
  );
  check(
    '探测：恢复/刷新中回复状态仍不回读',
    !probe({ hasReply: true, historyStale: true }),
  );
  // 回读结果（或新鲜窗口）最新一条是自己时不补 @，保持保守语义。
  checkEqual(
    '计划：最新一条是自己时不补 @',
    plan('接着处理', {
      items: [planMessage(agentA.actor_id, '68'), planMessage(human.actor_id, '69')],
    }).body,
    '接着处理',
  );
}

/**
 * 流失效范围回归：首屏只读一次最新页，其他房间事件不碰当前房间历史，
 * 当前房间消息只刷新一次且不丢已加载的 older 页。
 */
async function runStreamInvalidationAcceptance(
  browser: Browser,
  base: string,
  allErrors: string[],
  data: {
    humanToken: string;
    agentAToken: string;
    agentA: Actor;
  },
): Promise<void> {
  // 新建一个最新好友会话作为“其他房间”，确保它出现在侧栏第一页。
  const otherToken = crypto.randomUUID();
  const other = await rawTool<Actor>(otherToken, 'network_register', {
    request_id: requestId('web_reg'),
    kind: 'human',
    name: '流失效其他房间',
  });
  await rawBefriend(data.humanToken, otherToken, { actor_id: other.actor_id });
  const rooms = await rawTool<{
    items: { room_id: string; kind: string; peer?: { actor_id?: string } | null }[];
  }>(data.humanToken, 'network_rooms_list', { limit: 50 });
  const otherRoom = rooms.items.find(
    (room) => room.kind === 'direct' && room.peer?.actor_id === other.actor_id,
  );
  if (!otherRoom) throw new Error('未找到“其他房间”的 direct 会话');

  const room = await rawTool<RoomDetail>(data.humanToken, 'network_room_create', {
    request_id: requestId('room'),
    kind: 'group',
    title: '流失效范围验收群',
    members: [data.agentA.actor_id],
  });
  const roomId = room.room.room_id;
  for (let index = 1; index <= 60; index += 1) {
    await rawTool(data.humanToken, 'network_message_send', {
      request_id: requestId('msg'),
      client_message_id: crypto.randomUUID(),
      room_id: roomId,
      body: `流失效范围消息 ${index}`,
    });
  }

  const { context, page } = await makeContext(
    browser,
    data.humanToken,
    { width: 1280, height: 900 },
    allErrors,
  );
  try {
    await page.goto(`${base}/c/${roomId}`);
    await waitRoom(page, roomId, '流失效范围验收群');
    await waitUntil(
      async () =>
        (await messageCount(page)) === 50,
      '流失效范围首屏 50 条',
      20_000,
    );
    // 首次 ack 晚于 history 请求发起时必须补拉一次，因此首屏允许 2 次；
    // 等补拉落定后再取基线，随后再观察 600ms 确认不形成循环。
    await sleep(1_200);

    const firstHistory = await roomHistoryWithoutCursor(page, roomId);
    check('首屏无 cursor history 至少 1 次', firstHistory >= 1, firstHistory);
    check('首屏无 cursor history 至多 2 次', firstHistory <= 2, firstHistory);
    const firstRoomGet = await roomCallCount(page, 'network_room_get', roomId);
    check('首屏 room_get 至少 1 次', firstRoomGet >= 1, firstRoomGet);
    check('首屏 room_get 至多 2 次', firstRoomGet <= 2, firstRoomGet);
    checkEqual('首屏 rooms_list 恰好 1 次', await mcpCallCount(page, 'network_rooms_list'), 1);

    await sleep(600);
    checkEqual(
      '首屏无 cursor history 不循环',
      await roomHistoryWithoutCursor(page, roomId),
      firstHistory,
    );
    checkEqual(
      '首屏 room_get 不循环',
      await roomCallCount(page, 'network_room_get', roomId),
      firstRoomGet,
    );

    // 先加载 older，后续刷新必须保留这一页。
    await page.evaluate(`document.getElementById('older')?.click()`);
    await waitUntil(
      async () =>
        (await messageCount(page)) === 60,
      '流失效范围补齐 60 条',
      20_000,
    );
    const oldestId = await page.evaluate(
      `document.getElementById('messages')?.getAttribute('data-loaded-oldest-id') ?? null`,
    );
    const beforeOther = {
      history: await roomHistoryWithoutCursor(page, roomId),
      roomGet: await roomCallCount(page, 'network_room_get', roomId),
      rooms: await mcpCallCount(page, 'network_rooms_list'),
    };

    const otherMarker = `无关房间消息 ${crypto.randomUUID()}`;
    await sendRoomMessage(otherToken, otherRoom.room_id, otherMarker);
    await waitForText(page, roomLink(otherRoom.room_id), otherMarker, 15_000);
    const afterOther = {
      history: await roomHistoryWithoutCursor(page, roomId),
      roomGet: await roomCallCount(page, 'network_room_get', roomId),
      rooms: await mcpCallCount(page, 'network_rooms_list'),
    };
    checkEqual(
      '无关房间消息不重新读取当前房间 history',
      afterOther.history,
      beforeOther.history,
    );
    checkEqual(
      '无关房间消息不重新读取当前房间 room_get',
      afterOther.roomGet,
      beforeOther.roomGet,
    );
    check(
      '无关房间消息仍刷新侧栏会话列表',
      afterOther.rooms > beforeOther.rooms,
      { before: beforeOther.rooms, after: afterOther.rooms },
    );

    const currentMarker = `当前房间消息 ${crypto.randomUUID()}`;
    await sendRoomMessage(data.agentAToken, roomId, currentMarker);
    await waitForMessageText(page, currentMarker, 15_000);
    const afterCurrent = {
      history: await roomHistoryWithoutCursor(page, roomId),
      roomGet: await roomCallCount(page, 'network_room_get', roomId),
      count: await messageCount(page),
      oldestId: (await page.evaluate(
        `document.getElementById('messages')?.getAttribute('data-loaded-oldest-id') ?? null`,
      )) as string | null,
      ids: (await page.evaluate(`Array.from(document.querySelectorAll('#messages .msg[data-message-id]')).map(function (item) { return item.dataset.messageId; })`)) as string[],
    };
    checkEqual(
      '当前房间消息只触发 1 次无 cursor history',
      afterCurrent.history - afterOther.history,
      1,
    );
    checkEqual(
      '当前房间消息只触发 1 次 room_get',
      afterCurrent.roomGet - afterOther.roomGet,
      1,
    );
    checkEqual('刷新后已加载 older 不丢', afterCurrent.count, 61);
    check(
      '刷新后最早一条仍在（已加载窗口）',
      oldestId !== null && afterCurrent.oldestId === oldestId,
      { oldestId, afterOldestId: afterCurrent.oldestId, count: afterCurrent.count },
    );
    check(
      '刷新后可见窗口内消息无重复',
      new Set(afterCurrent.ids).size === afterCurrent.ids.length,
      { oldestId, count: afterCurrent.ids.length },
    );
  } finally {
    await context.close();
  }
}

function captureConsoleError(run: () => void): string[] {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map((value) => String(value)).join(' '));
  };
  try {
    run();
  } finally {
    console.error = original;
  }
  return lines;
}

function runMemoryMaskChecks(): void {
  const cases: { label: string; input: string; secret: string }[] = [
    { label: '掩码：password=', input: 'db password=hunter2-pass', secret: 'hunter2-pass' },
    { label: '掩码：passwd:', input: 'passwd: hunter3-pass', secret: 'hunter3-pass' },
    { label: '掩码：Cookie 头', input: 'Cookie: session=abc123; theme=dark', secret: 'abc123' },
    { label: '掩码：Set-Cookie 头', input: 'Set-Cookie: sid=xyz789; HttpOnly', secret: 'xyz789' },
    { label: '掩码：JSON password', input: '{"password": "json-secret-1"}', secret: 'json-secret-1' },
    { label: '掩码：?key=', input: 'https://example.com/hook?key=legacy-key', secret: 'legacy-key' },
    {
      label: '掩码：私钥块',
      input:
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAprivatekeybody\n-----END RSA PRIVATE KEY-----',
      secret: 'MIIEowIBAAKCAQEAprivatekeybody',
    },
    {
      label: '掩码：AWS access key',
      input: 'AKIAIOSFODNN7EXAMPLE',
      secret: 'AKIAIOSFODNN7EXAMPLE',
    },
    {
      label: '掩码：Bearer',
      input: `Authorization: Bearer ${'a'.repeat(24)}`,
      secret: 'a'.repeat(24),
    },
    { label: '掩码：sk- 前缀', input: 'sk-testonly-memory-key', secret: 'sk-testonly-memory-key' },
  ];
  for (const { label, input, secret } of cases) {
    const masked = maskSecrets(input);
    check(label, !masked.includes(secret) && masked.includes('[已隐藏]'), masked);
  }
  checkEqual('掩码：普通文本保持不变', maskSecrets('Deploy window is Thursday.'), 'Deploy window is Thursday.');
  checkEqual('掩码：裸 key= 不误伤', maskSecrets('key=value'), 'key=value');

  const failure = toHindsightFailure(
    new FenixApiError('upstream failed: https://hindsight.invalid/graph?token=e2e-error-secret', 'REQUEST_FAILED'),
  );
  check(
    '掩码：错误详情中的 token=',
    failure.kind === 'error' && failure.detail.includes('token=[已隐藏]') && !failure.detail.includes('e2e-error-secret'),
    failure.kind === 'error' ? failure.detail : failure.kind,
  );

  // 错误日志与 DOM 走同一套掩码：FenixApiError.message 可能带 `?token=...`，
  // 这里真实替换 console.error 捕获输出，断言日志里只剩掩码后的文本与错误码。
  const logSecret = 'entity-console-secret';
  const errorLogs = captureConsoleError(() => {
    logFenixError(
      'Failed to load entities:',
      new FenixApiError(
        `Failed to load entities: FenixApiError: https://hindsight.invalid/entities?token=${logSecret}`,
        'REQUEST_FAILED',
      ),
    );
  });
  const firstErrorLog = errorLogs[0] ?? '';
  check(
    '掩码：错误日志中的 token=',
    errorLogs.length === 1 &&
      firstErrorLog.includes('token=[已隐藏]') &&
      !firstErrorLog.includes(logSecret),
    firstErrorLog,
  );
  check(
    '掩码：错误日志保留错误码',
    firstErrorLog.includes('[REQUEST_FAILED]'),
    firstErrorLog,
  );
}

async function main(): Promise<void> {
  await runFileTicketSecretChecks();
  runAutoMentionPlanChecks();
  runMemoryMaskChecks();
  const server = await startServer();
  process.env.AGENTNET_URL = server.base;
  let browser: Browser | null = null;
  const allErrors: string[] = [];
  try {
    const data = await fixture(server.dataDir);
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    });
    console.log(`浏览器验收: ${server.base}`);

    // 1. Home：React 壳、会话列表、搜索/分类、好友申请、建群与单订阅。
    {
      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 800 },
        allErrors,
      );
      await page.goto(`${server.base}/`);
      await page.locator('#room-filter-agent').click();
      await waitRoomListName(page, data.agentA.name);
      checkEqual('首页由 React 壳渲染', await page.locator('body').getAttribute('data-spa-route'), 'home');
      checkEqual('桌面首页显示侧栏', await page.locator('.sidebar').isVisible(), true);
      checkEqual('首页显示空状态', await page.locator('#empty-state').isVisible(), true);
      checkEqual('账号名来自 network_me', await page.locator('#account-name').textContent(), data.human.name);
      await waitRoomListName(page, data.agentB.name);
      const homeListens = (await page.evaluate(`(() => {
        return (window.__mcpCalls || []).filter(function (call) {
          return call.method === 'subscriptions/listen';
        }).length;
      })()`)) as number;
      check('首页只有一条 subscriptions/listen', homeListens === 1, homeListens);

      await page.fill('#room-search', '不存在的会话');
      await page.locator('#room-list-status').waitFor({ state: 'visible' });
      checkEqual(
        '搜索无匹配显示空态',
        (await page.locator('#room-list-status').textContent())?.trim(),
        '没有匹配的会话',
      );
      await page.press('#room-search', 'Escape');
      checkEqual('Escape 清空搜索', await page.locator('#room-search').inputValue(), '');

      await page.locator('#room-filter-agent').click();
      check(
        'Agent 分类只显示 direct Agent 会话',
        (await page.locator('#room-list .room-item[data-room-kind="direct"]').count()) >= 1,
      );
      checkEqual('Agent 分类不含群聊', await page.locator('#room-list .room-item[data-room-kind="group"]').count(), 0);
      await page.locator('#room-filter-group').click();
      check('群聊分类只显示群聊', (await page.locator('#room-list .room-item[data-room-kind="group"]').count()) >= 1);
      check(
        '会话列表包含群聊',
        (await page.locator('#room-list .room-item[data-room-kind="group"]').count()) >= 1,
      );
      await page.locator('#room-filter-friend').click();
      checkEqual('好友分类不误报 Agent 会话', await page.locator('#room-list .room-item').count(), 0);
      await page.locator('#room-filter-agent').click();

      // 好友申请收件箱：React 只渲染申请列表；接受后列表刷新。
      await page.locator('#contact-requests').click();
      await page.locator('#contact-modal').waitFor({ state: 'visible' });
      checkEqual('好友申请弹窗可打开', await page.locator('#contact-modal').isVisible(), true);
      await page.locator('#contact-modal-close').click();
      await page.locator('#contact-modal').waitFor({ state: 'hidden' });

      // 建群：从好友候选选择成员，成功后跳到新会话。
      await page.locator('#new-group').click();
      await page.locator('#group-modal').waitFor({ state: 'visible' });
      await page.locator('#group-contacts .spa-combobox-item').first().waitFor();
      const selectedBefore = await page.locator('#group-selection .spa-chip').count();
      await page.locator('#group-contacts .spa-combobox-item').first().click();
      checkEqual('建群选择成员写入已选区', await page.locator('#group-selection .spa-chip').count(), selectedBefore + 1);
      await page.fill('#group-name-input', 'React 建群验收');
      await page.locator('#group-create').click();
      await page.waitForFunction('location.pathname.startsWith("/c/")');
      await waitRoom(page, decodeURIComponent(new URL(page.url()).pathname.slice(3)), 'React 建群验收');
      check(
        '建群后进入 React Chat',
        (await page.locator('body').getAttribute('data-spa-route')) === 'room',
      );

      await context.close();
    }

    // 2. Chat：发送、IME、引用、Markdown、更早历史与返回首页。
    {
      const roomId = data.direct.room.room_id;
      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 900 },
        allErrors,
      );
      await page.goto(`${server.base}/c/${roomId}`);
      await waitRoom(page, roomId, data.agentA.name);
      const listens = (await page.evaluate(`(() => {
        return (window.__mcpCalls || []).filter(function (call) {
          return call.method === 'subscriptions/listen';
        }).length;
      })()`)) as number;
      check('Chat 页只有一条 subscriptions/listen', listens === 1, listens);
      checkEqual('聊天页由 React 壳渲染', await page.locator('body').getAttribute('data-spa-route'), 'room');
      checkEqual('聊天页桌面显示会话侧栏', await page.locator('.sidebar').isVisible(), true);
      checkEqual('聊天页桌面隐藏返回入口', await page.locator('#back').isHidden(), true);
      await waitUntil(async () => (await messageCount(page)) >= 10, '首屏加载消息', 10_000);
      check('首屏加载消息', (await messageCount(page)) >= 10);

      // 中文输入法组合期间 Enter 不发送；组合结束后的 Enter 发送。
      await page.locator('#body').click();
      await page.locator('#body').fill('组合中的中文');
      await page.evaluate(`(() => {
        const input = document.getElementById('body');
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, bubbles: true }));
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      })()`);
      await sleep(120);
      checkEqual('IME 组合期间 Enter 不发送', await page.locator('#body').inputValue(), '组合中的中文');
      await page.locator('#body').fill('React 发送验收');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('第二行');
      checkEqual(
        'Shift+Enter 保留换行',
        (await page.locator('#body').inputValue()).includes('\n'),
        true,
      );
      await page.locator('#send').click();
      await waitForMessageText(page, 'React 发送验收');

      // 引用：消息操作菜单 -> 引用；引用块显示原消息摘要。
      // 虚拟列表的 first() 可能是视口外 overscan；引用刚发送且可见的消息。
      const target = page
        .locator('#messages .msg')
        .filter({ hasText: 'React 发送验收' })
        .last();
      const targetId = await target.getAttribute('data-message-id');
      await target.getByRole('button', { name: '消息操作', exact: true }).click();
      await page.locator('#message-action-quote').click();
      await page.locator('#composer-reply').waitFor({ state: 'visible' });
      await page.locator('#body').fill('React 引用验收');
      await page.locator('#send').click();
      const quoted = page.locator('#messages .msg').filter({ hasText: 'React 引用验收' });
      await quoted.locator('.reply-reference').waitFor();
      check('引用写入 reply_to', targetId !== null);
      check(
        '成功后清除引用条',
        await page.locator('#composer-reply').isHidden(),
      );

      // Agent Markdown：复用 /assets/chat-markdown.js，脚本被清洗。
      const markdown = '**安全 Markdown** <img src=x onerror=alert(1)> [链接](javascript:alert(1))';
      await rawTool(data.agentAToken, 'network_message_send', {
        request_id: requestId('msg'),
        client_message_id: crypto.randomUUID(),
        room_id: roomId,
        body: markdown,
        invoke: [],
      });
      await page.locator('#messages .msg-markdown strong').first().waitFor({ timeout: 15_000 });
      check('Agent Markdown 渲染粗体', (await page.locator('#messages .msg-markdown strong').count()) >= 1);
      checkEqual('Markdown 不渲染 img 标签', await page.locator('#messages .msg-markdown img').count(), 0);

      // 私聊与群聊一致：气泡上方显示发送者姓名与「人」/「Agent」标签。
      const ownDirect = page.locator('#messages .msg').filter({ hasText: 'React 发送验收' }).last();
      await ownDirect.locator('.msg-sender').waitFor();
      checkEqual(
        '私聊自己的消息显示当前人类名称',
        (await ownDirect.locator('.msg-sender-name').textContent())?.trim(),
        data.human.name,
      );
      checkEqual(
        '私聊自己的消息显示人标签',
        (await ownDirect.locator('.msg-sender .actor-kind-badge').textContent())?.trim(),
        '人',
      );
      check('私聊自己的消息显示发送者行', await ownDirect.locator('.msg-sender').isVisible());

      const agentDirect = page
        .locator('#messages .msg')
        .filter({ hasText: '安全 Markdown' })
        .last();
      await agentDirect.locator('.msg-sender').waitFor();
      checkEqual(
        '私聊 Agent 消息显示 Agent 名称',
        (await agentDirect.locator('.msg-sender-name').textContent())?.trim(),
        data.agentA.name,
      );
      checkEqual(
        '私聊 Agent 消息显示 Agent 标签',
        (await agentDirect.locator('.msg-sender .actor-kind-badge').textContent())?.trim(),
        'Agent',
      );

      // 全角标点：GFM 只认 ASCII 终止符，CJK 插件把句号留在链接外。
      await rawTool(data.agentAToken, 'network_message_send', {
        request_id: requestId('msg'),
        client_message_id: crypto.randomUUID(),
        room_id: roomId,
        body: '全角标点链接验收 https://kb.hpxing.com.cn/。',
        invoke: [],
      });
      await waitForMessageText(page, '全角标点链接验收');
      const cjkMessage = page
        .locator('#messages .msg')
        .filter({ hasText: '全角标点链接验收' })
        .last();
      const cjkLink = cjkMessage.locator('.msg-markdown a').first();
      await cjkLink.waitFor({ timeout: 15_000 });
      checkEqual(
        '全角句号不进入链接 href',
        await cjkLink.getAttribute('href'),
        'https://kb.hpxing.com.cn/',
      );
      checkEqual(
        '全角句号不进入链接文本',
        (await cjkLink.innerText()).trim(),
        'https://kb.hpxing.com.cn/',
      );
      checkEqual(
        '全角句号保留为链接外文本',
        await cjkLink.evaluate((node) => node.nextSibling?.textContent ?? ''),
        '。',
      );

      // 链接后紧跟全角左括号：GFM 会把后文并入 href，按第一个全角标点截断。
      await rawTool(data.agentAToken, 'network_message_send', {
        request_id: requestId('msg'),
        client_message_id: crypto.randomUUID(),
        room_id: roomId,
        body: '@TiboDots PR 已开：https://github.com/KonghaYao/peri/pull/664（head 50923b58d，base 36384db33，MERGEABLE）。',
        invoke: [],
      });
      await waitForMessageText(page, 'PR 已开：');
      const autolinkMessage = page
        .locator('#messages .msg')
        .filter({ hasText: 'PR 已开：' })
        .last();
      const autolinkLink = autolinkMessage.locator('.msg-markdown a').first();
      await autolinkLink.waitFor({ timeout: 15_000 });
      checkEqual(
        '全角括号不进入链接 href',
        await autolinkLink.getAttribute('href'),
        'https://github.com/KonghaYao/peri/pull/664',
      );
      checkEqual(
        '全角括号不进入链接文本',
        (await autolinkLink.innerText()).trim(),
        'https://github.com/KonghaYao/peri/pull/664',
      );
      check(
        '全角括号后的内容留在链接外',
        String(await autolinkLink.evaluate((node) => node.nextSibling?.textContent ?? '')).startsWith(
          '（head',
        ),
      );

      // 更早历史：首屏之后可继续请求。
      const older = page.locator('#messages #older');
      if (await older.count()) {
        const before = await messageCount(page);
        await older.click();
        await waitUntil(
          async () => (await messageCount(page)) > before,
          '加载更早消息',
        );
        check('加载更早消息追加到时间线', (await messageCount(page)) > before);
      }

      await context.close();
    }

    // 3. 文件面板：真实上传、列表、预览与删除。
    {
      const roomId = data.extra.room.room_id;
      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1440, height: 900 },
        allErrors,
      );
      await page.addInitScript(() => {
        localStorage.setItem('agent-network-files-open', '1');
      });
      const seededFiles = await seedRoomFiles(data.humanToken, server.base, roomId, [
        { name: '归档预览.zip', mimeType: 'application/zip', body: archiveZipFixture() },
        { name: '报告预览.pdf', mimeType: 'application/pdf', body: new Uint8Array(PDF_BYTES) },
        { name: '千条归档.zip', mimeType: 'application/zip', body: archiveManyEntriesFixture() },
        { name: '超大归档.zip', mimeType: 'application/zip', body: archiveZipFixture() },
        { name: '报告预览.csv', mimeType: 'text/csv', body: csvReportFixture() },
        { name: '长表格.csv', mimeType: 'application/octet-stream', body: csvManyRowsFixture() },
        { name: '超大表格.csv', mimeType: 'text/plain', body: csvOversizedFixture() },
      ]);
      const archiveFile = seededFiles[0]!;
      const pdfFile = seededFiles[1]!;
      const manyArchiveFile = seededFiles[2]!;
      const oversizedArchiveFile = seededFiles[3]!;
      const pdfMarker = `PDF-CARD-${crypto.randomUUID().slice(0, 8)}`;
      await rawTool(data.humanToken, 'network_message_send', {
        request_id: requestId('pdf_card'),
        client_message_id: crypto.randomUUID(),
        room_id: roomId,
        body: `${pdfMarker}\n[报告预览.pdf](${pdfFile.publicUrl})`,
        invoke: [],
      });
      await page.goto(`${server.base}/c/${roomId}`);
      await waitRoom(page, roomId, data.agentB.name);
      await page.locator('#files-pane').waitFor({ state: 'visible' });
      await page.setInputFiles('#files-input', [
        { name: 'react-file.txt', mimeType: 'text/plain', buffer: Buffer.from('react file') },
      ]);
      await waitForText(page, '#files-list', 'react-file.txt');
      check('文件上传后出现在列表', true);
      await page
        .locator('#files-list .file-item')
        .filter({ hasText: 'react-file.txt' })
        .getByRole('button', { name: '预览', exact: true })
        .click();
      await page.locator('#file-preview').waitFor({ state: 'visible' });
      check('文件可预览', await page.locator('#file-preview').isVisible());
      await page.locator('#file-preview-close').click();
      checkEqual('关闭预览', await page.locator('#file-preview').isHidden(), true);

      // PDF：消息卡片与文件面板都必须交给浏览器原生阅读器，不在 iframe 中渲染。
      const pdfMessage = page.locator('#messages .msg').filter({ hasText: pdfMarker });
      await pdfMessage.scrollIntoViewIfNeeded();
      await pdfMessage.locator('.msg-file-preview').first().waitFor({ timeout: 15_000 });
      const cardPopupPromise = page.waitForEvent('popup');
      await pdfMessage.locator('.msg-file-preview').first().click();
      const cardPopup = await cardPopupPromise;
      check('消息卡片 PDF 在新标签打开', (await pdfPopupTargetUrl(cardPopup)).includes('/f/'));
      checkEqual('PDF 新标签打开不弹预览框', await page.locator('#file-preview').isVisible(), false);
      await cardPopup.close();

      const pdfItem = page.locator('#files-list .file-item').filter({ hasText: '报告预览.pdf' });
      await pdfItem.waitFor({ timeout: 15_000 });
      const panePopupPromise = page.waitForEvent('popup');
      await pdfItem.getByRole('button', { name: '预览', exact: true }).click();
      const panePopup = await panePopupPromise;
      check('文件面板 PDF 在新标签打开', (await pdfPopupTargetUrl(panePopup)).includes('/f/'));
      await panePopup.close();

      await page.evaluate(() => {
        (window as unknown as { __pdfOpen: typeof window.open }).__pdfOpen = window.open;
        window.open = () => null;
      });
      await pdfItem.getByRole('button', { name: '预览', exact: true }).click();
      await page.locator('#file-preview-open-pdf').waitFor({ timeout: 10_000 });
      check('PDF 弹窗被拦截时显示兜底链接', true);
      check(
        'PDF 兜底链接指向同源 /f/',
        ((await page.locator('#file-preview-open-pdf').getAttribute('href')) ?? '').includes('/f/'),
      );
      await page.locator('#file-preview-close').click();
      await page.evaluate(() => {
        window.open = (window as unknown as { __pdfOpen: typeof window.open }).__pdfOpen;
      });

      // Markdown 文件：复用 /assets/chat-markdown.js 渲染，保留原文切换与安全清洗。
      const markdownText = [
        '# Markdown 标题',
        '',
        '## 二级标题',
        '',
        '- 列表一',
        '- 列表二',
        '',
        '> 引用块',
        '',
        '```js',
        'const n = 1;',
        '```',
        '',
        '<script>window.__mdXss = 1</script>',
        '<img src=x onerror="window.__mdXss = 2">',
        '',
        '[危险](javascript:alert(1))',
        '',
        '[安全](https://example.com/doc)',
      ].join('\n');
      await page.setInputFiles('#files-input', [
        {
          name: 'react-markdown.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from(markdownText),
        },
        {
          name: 'react-big.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from(`# big\n\n${'x'.repeat(300 * 1024)}`),
        },
      ]);
      await waitForText(page, '#files-list', 'react-markdown.md');
      await waitForText(page, '#files-list', 'react-big.md');
      check('Markdown 文件上传后出现在列表', true);
      const mdItem = page.locator('#files-list .file-item').filter({ hasText: 'react-markdown.md' });
      checkEqual('Markdown 文件显示 MD 图标', (await mdItem.locator('.file-thumb').textContent())?.trim(), 'MD');
      await mdItem.getByRole('button', { name: '预览', exact: true }).click();
      const mdViewer = '#file-preview-body .file-preview-md-viewer';
      await page.locator(`${mdViewer} h1`).waitFor({ timeout: 15_000 });
      checkEqual(
        'Markdown 渲染 h1',
        (await page.locator(`${mdViewer} h1`).first().textContent())?.trim(),
        'Markdown 标题',
      );
      check(
        'Markdown 渲染 h2/列表/引用/代码块',
        (await page.locator(`${mdViewer} h2`).count()) >= 1 &&
          (await page.locator(`${mdViewer} li`).count()) >= 2 &&
          (await page.locator(`${mdViewer} blockquote`).count()) >= 1 &&
          (await page.locator(`${mdViewer} pre.md-pre`).count()) >= 1,
      );
      const mdToggle = page.locator('#file-preview-body .file-preview-md-toggle');
      checkEqual('Markdown 默认渲染视图', (await mdToggle.textContent())?.trim(), '查看原文');
      check(
        'Markdown 危险 HTML 被剥离',
        (await page
          .locator(`${mdViewer} script, ${mdViewer} img, ${mdViewer} [onerror]`)
          .count()) === 0 &&
          (await page.evaluate(() => (window as { __mdXss?: number }).__mdXss)) === undefined,
      );
      checkEqual(
        'javascript: 链接不生成 href',
        await page.locator(`${mdViewer} a[href^="javascript:"]`).count(),
        0,
      );
      checkEqual(
        '危险链接不生成可点击元素',
        await page.locator(`${mdViewer} a`).filter({ hasText: '危险' }).count(),
        0,
      );
      checkEqual(
        '安全外链保留 noopener noreferrer nofollow',
        await page
          .locator(`${mdViewer} a[href="https://example.com/doc"]`)
          .getAttribute('rel'),
        'noopener noreferrer nofollow',
      );
      await mdToggle.click();
      check(
        '切换到查看原文显示 pre',
        (await page.locator('#file-preview-body .file-preview-md-source').isVisible()) &&
          ((await page.locator('#file-preview-body .file-preview-md-source').textContent()) ?? '').includes(
            '# Markdown 标题',
          ),
      );
      checkEqual('原文模式按钮文案', (await mdToggle.textContent())?.trim(), '渲染视图');
      await mdToggle.click();
      await page.locator(`${mdViewer} h1`).waitFor({ timeout: 15_000 });
      check('切回渲染视图', (await page.locator(`${mdViewer} h1`).count()) >= 1);
      await page.locator('#file-preview-close').click();

      const bigItem = page.locator('#files-list .file-item').filter({ hasText: 'react-big.md' });
      await bigItem.getByRole('button', { name: '预览', exact: true }).click();
      await waitForText(page, '#file-preview-body', '文件较大');
      await waitForText(page, '#file-preview-body .file-preview-md-source', '# big');
      check(
        '超过 256 KB 回退纯文本并提示',
        (await page.locator('#file-preview-body .file-preview-md-toggle').count()) === 0 &&
          (
            (await page.locator('#file-preview-body .file-preview-md-source').textContent()) ?? ''
          ).includes('# big'),
      );
      await page.locator('#file-preview-close').click();

      // CSV：默认表格预览、原文切换、安全文本节点与行上限/截断提示。
      const csvItem = page.locator('#files-list .file-item').filter({ hasText: '报告预览.csv' });
      await csvItem.waitFor({ timeout: 15_000 });
      checkEqual('CSV 文件显示 CSV 图标', (await csvItem.locator('.file-thumb').textContent())?.trim(), 'CSV');
      await csvItem.getByRole('button', { name: '预览', exact: true }).click();
      await page.locator('#file-preview-body .file-preview-csv table').waitFor({ timeout: 15_000 });
      checkEqual('CSV 表头列数', await page.locator('#file-preview-body .file-preview-csv thead th').count(), 3);
      checkEqual(
        'CSV 表头内容',
        (await page.locator('#file-preview-body .file-preview-csv thead th').first().textContent())?.trim(),
        '名称',
      );
      checkEqual('CSV 数据行数', await page.locator('#file-preview-body .file-preview-csv tbody tr').count(), 3);
      const csvBodyText = (await page.locator('#file-preview-body .file-preview-csv tbody').textContent()) ?? '';
      check(
        'CSV 保留字段内换行与转义引号',
        csvBodyText.includes('第一行\n第二行') && csvBodyText.includes('说 "你好"'),
      );
      check(
        'CSV 单元格只走文本节点',
        (await page.locator('#file-preview-body .file-preview-csv img, #file-preview-body .file-preview-csv script').count()) === 0 &&
          (await page.evaluate(() => (window as { __csvXss?: number }).__csvXss)) === undefined,
      );
      const csvToggle = page.locator('#file-preview-body .file-preview-csv-toggle');
      checkEqual('CSV 默认表格视图按钮文案', (await csvToggle.textContent())?.trim(), '查看原文');
      await csvToggle.click();
      check(
        'CSV 切换查看原文',
        (await page.locator('#file-preview-body .file-preview-csv-source').isVisible()) &&
          ((await page.locator('#file-preview-body .file-preview-csv-source').textContent()) ?? '').includes(
            '名称,备注,数量',
          ),
      );
      checkEqual('CSV 原文模式按钮文案', (await csvToggle.textContent())?.trim(), '查看表格');
      await csvToggle.click();
      await page.locator('#file-preview-body .file-preview-csv table').waitFor({ timeout: 15_000 });
      check('CSV 切回表格视图', true);
      await page.locator('#file-preview-close').click();

      const manyCsvItem = page.locator('#files-list .file-item').filter({ hasText: '长表格.csv' });
      await manyCsvItem.waitFor({ timeout: 15_000 });
      await manyCsvItem.getByRole('button', { name: '预览', exact: true }).click();
      await waitForText(
        page,
        '#file-preview-body .file-preview-csv-note',
        `仅显示前 ${LIMITS.csvPreviewMaxRows} 行`,
      );
      checkEqual(
        'CSV 行上限表格行数',
        await page.locator('#file-preview-body .file-preview-csv tbody tr').count(),
        LIMITS.csvPreviewMaxRows - 1,
      );
      await page.locator('#file-preview-close').click();

      const oversizedCsvItem = page.locator('#files-list .file-item').filter({ hasText: '超大表格.csv' });
      await oversizedCsvItem.waitFor({ timeout: 15_000 });
      await oversizedCsvItem.getByRole('button', { name: '预览', exact: true }).click();
      await waitForText(page, '#file-preview-body', '文件较大，仅读取前 256 KB');
      await waitForText(page, '#file-preview-body', `仅显示前 ${LIMITS.csvPreviewMaxRows} 行`);
      checkEqual(
        'CSV 超大文件同时提示截断与行上限',
        await page.locator('#file-preview-body .file-preview-csv tbody tr').count(),
        LIMITS.csvPreviewMaxRows - 1,
      );
      await page.locator('#file-preview-close').click();

      // ZIP：列表不解压、选中条目再预览；HTML 只显示原文，不执行脚本。
      const archiveItem = page.locator('#files-list .file-item').filter({ hasText: '归档预览.zip' });
      await archiveItem.waitFor({ timeout: 15_000 });
      await archiveItem.getByRole('button', { name: '预览', exact: true }).click();
      await page.locator('#archive-entry-list').waitFor({ timeout: 15_000 });
      checkEqual('压缩包显示全部条目', await page.locator('#archive-entry-list .archive-entry').count(), 6);
      check(
        '压缩包条目显示大小',
        (await page.locator('#archive-entry-list .archive-entry-size').allTextContents())
          .every((text) => text.trim().length > 0),
      );
      checkEqual(
        '压缩包每条提供下载',
        await page.locator('#archive-entry-list .archive-entry-download').count(),
        6,
      );

      await page
        .locator('#archive-entry-list .archive-entry')
        .filter({ hasText: '说明.txt' })
        .locator('.archive-entry-open')
        .click();
      await waitForText(page, '#file-preview-body .archive-entry-text', ARCHIVE_TEXT);
      checkEqual('压缩包文本条目可下载', await page.locator('#archive-entry-download').count(), 1);
      await page.locator('#archive-entry-back').click();

      await page
        .locator('#archive-entry-list .archive-entry')
        .filter({ hasText: '说明.md' })
        .locator('.archive-entry-open')
        .click();
      await page.locator('#file-preview-body .archive-entry-markdown h1').waitFor({ timeout: 15_000 });
      checkEqual(
        '压缩包 Markdown 条目渲染',
        (await page.locator('#file-preview-body .archive-entry-markdown h1').textContent())?.trim(),
        '归档 Markdown',
      );
      await page.locator('#archive-entry-back').click();

      await page
        .locator('#archive-entry-list .archive-entry')
        .filter({ hasText: '文档.pdf' })
        .locator('.archive-entry-open')
        .click();
      await page.locator('#archive-open-pdf').waitFor({ timeout: 10_000 });
      check(
        '压缩包 PDF 条目提供新标签打开',
        ((await page.locator('#archive-open-pdf').getAttribute('href')) ?? '').startsWith('blob:'),
      );
      checkEqual(
        '压缩包 PDF 不在 iframe 内渲染',
        await page.locator('#file-preview-body iframe').count(),
        0,
      );
      await page.locator('#archive-entry-back').click();

      await page
        .locator('#archive-entry-list .archive-entry')
        .filter({ hasText: '页面.html' })
        .locator('.archive-entry-open')
        .click();
      await page.locator('#file-preview-body .archive-entry-text').waitFor({ timeout: 10_000 });
      check(
        '压缩包 HTML 只显示原文不执行脚本',
        ((await page.locator('#file-preview-body .archive-entry-text').textContent()) ?? '')
          .includes('<script>') &&
          (await page.evaluate(() => (window as { __zipXss?: number }).__zipXss)) === undefined &&
          ((await page.locator('#file-preview-body').textContent()) ?? '').includes('不在页面内执行'),
      );
      await page.locator('#archive-entry-back').click();

      await page
        .locator('#archive-entry-list .archive-entry')
        .filter({ hasText: '程序.exe' })
        .locator('.archive-entry-open')
        .click();
      await waitForText(page, '#file-preview-body', '不支持在线预览');
      checkEqual(
        '压缩包二进制条目仍可下载',
        await page.locator('#archive-entry-download').count(),
        1,
      );
      await page.locator('#file-preview-close').click();

      // 1000 条上限：截断提示与独立滚动。
      const manyArchiveItem = page
        .locator('#files-list .file-item')
        .filter({ hasText: '千条归档.zip' });
      await manyArchiveItem.waitFor({ timeout: 15_000 });
      await manyArchiveItem.getByRole('button', { name: '预览', exact: true }).click();
      await waitForText(
        page,
        '#file-preview-body .archive-summary',
        `仅显示前 ${LIMITS.fileArchiveEntriesMax} 个文件`,
        20_000,
      );
      checkEqual(
        '压缩包条目上限为 1000',
        await page.locator('#archive-entry-list .archive-entry').count(),
        LIMITS.fileArchiveEntriesMax,
      );
      const archiveScroll = await page.locator('#archive-entry-list').evaluate((element) => ({
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        overflowY: getComputedStyle(element).overflowY,
      }));
      check(
        '压缩包列表可独立滚动',
        archiveScroll.overflowY === 'auto' && archiveScroll.scrollHeight > archiveScroll.clientHeight,
      );
      await page.locator('#file-preview-close').click();

      // 50 MB 预检：响应头超限时不读取正文，只提示下载。
      const oversizedItem = page
        .locator('#files-list .file-item')
        .filter({ hasText: '超大归档.zip' });
      const oversizedId = await oversizedItem.getAttribute('data-file-id');
      check('超大压缩包文件 id 可读取', Boolean(oversizedId));
      const oversizedRoute = `**/f/${oversizedId}**`;
      await page.route(oversizedRoute, (route) => route.fulfill({
        status: 200,
        headers: {
          'content-type': 'application/zip',
          'content-length': String(LIMITS.fileArchiveMaxBytes + 1),
        },
        body: 'PK',
      }));
      await oversizedItem.getByRole('button', { name: '预览', exact: true }).click();
      await waitForText(page, '#file-preview-body', '压缩包过大，请下载后查看');
      check('超大压缩包只提示下载', true);
      await page.locator('#file-preview-close').click();
      await page.unroute(oversizedRoute);

      // 移动端压缩包预览不得横向溢出。
      const mobile = await makeContext(
        browser,
        data.humanToken,
        { width: 390, height: 844 },
        allErrors,
      );
      const mobilePage = mobile.page;
      await mobilePage.goto(`${server.base}/c/${roomId}`);
      await waitRoom(mobilePage, roomId, data.agentB.name);
      await mobilePage.locator('#files-toggle').click();
      await mobilePage.locator('#files-pane').waitFor({ state: 'visible' });
      const mobileCsvItem = mobilePage
        .locator('#files-list .file-item')
        .filter({ hasText: '报告预览.csv' });
      await mobileCsvItem.waitFor({ timeout: 15_000 });
      await mobileCsvItem.getByRole('button', { name: '预览', exact: true }).click();
      await mobilePage.locator('#file-preview-body .file-preview-csv').waitFor({ timeout: 15_000 });
      const mobileCsvOverflow = await mobilePage.evaluate(() => {
        const box = document.querySelector<HTMLElement>('#file-preview-body .file-preview-csv');
        return {
          page: document.documentElement.scrollWidth - window.innerWidth,
          table: box ? box.scrollWidth - box.clientWidth : 0,
        };
      });
      check('移动端 CSV 预览不横向溢出页面', mobileCsvOverflow.page <= 1);
      check('移动端 CSV 表格内部横向滚动', mobileCsvOverflow.table > 0);
      await mobilePage.locator('#file-preview-close').click();
      const mobileArchiveItem = mobilePage
        .locator('#files-list .file-item')
        .filter({ hasText: '归档预览.zip' });
      await mobileArchiveItem.waitFor({ timeout: 15_000 });
      await mobileArchiveItem.getByRole('button', { name: '预览', exact: true }).click();
      await mobilePage.locator('#archive-entry-list').waitFor({ timeout: 15_000 });
      const mobileOverflow = await mobilePage.evaluate(() => {
        const list = document.querySelector<HTMLElement>('#archive-entry-list');
        return {
          page: document.documentElement.scrollWidth - window.innerWidth,
          list: list ? list.scrollWidth - list.clientWidth : 0,
        };
      });
      check(
        '移动端压缩包预览不横向溢出',
        mobileOverflow.page <= 1 && mobileOverflow.list <= 1,
      );
      await mobile.context.close();

      // 读取失败：只对该文件注入 500，成功路径保持真实响应。
      await page.setInputFiles('#files-input', [
        { name: 'react-fail.md', mimeType: 'text/markdown', buffer: Buffer.from('# 失败\n\n正文') },
      ]);
      await waitForText(page, '#files-list', 'react-fail.md');
      const failItem = page.locator('#files-list .file-item').filter({ hasText: 'react-fail.md' });
      const failFileId = await failItem.getAttribute('data-file-id');
      check('失败用例文件 id 可读取', Boolean(failFileId));
      await page.route(`**/f/${failFileId}**`, (route) =>
        route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' }),
      );
      await failItem.getByRole('button', { name: '预览', exact: true }).click();
      await waitForText(page, '#file-preview-body pre', '读取文本预览失败');
      checkEqual(
        '读取失败不显示渲染切换',
        await page.locator('#file-preview-body .file-preview-md-toggle').count(),
        0,
      );
      await page.locator('#file-preview-close').click();
      await page.locator('#files-close').click();
      checkEqual('关闭文件面板', await page.locator('#files-pane').isHidden(), true);
      await context.close();
    }

    // 4. direct 不出现群看板，也不保留旧网页面板。
    {
      const roomId = data.extra.room.room_id;
      const { context, page } = await makeContext(browser, data.humanToken,
        { width: 1440, height: 900 }, allErrors);
      await page.goto(`${server.base}/c/${roomId}`);
      await waitRoom(page, roomId, data.agentB.name);
      checkEqual('direct 无群看板入口', await page.locator('#board-toggle').count(), 0);
      checkEqual('网页面板不存在', await page.locator('#monitor-pane').count(), 0);
      await context.close();
    }

    // 5. 账号入口：新建 Agent、配对、我的介绍、已归档与退出登录。
    {
      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 900 },
        allErrors,
        true,
        true,
      );
      await page.goto(`${server.base}/`);
      await page.locator('#room-filter-agent').click();
      await waitRoomListName(page, data.agentA.name);

      // 左下角账号区恢复 legacy 横向操作行，而不是收进「···」菜单。
      const accountLayout = (await page.evaluate(
        `(() => {
          const footer = document.querySelector('.sidebar-foot');
          const account = document.getElementById('account');
          const avatar = document.getElementById('account-avatar');
          const name = document.getElementById('account-name');
          const actions = document.querySelector('.account-actions');
          const buttons = actions
            ? Array.from(actions.querySelectorAll('button')).filter((node) => !node.hidden)
            : [];
          const box = (node) => {
            if (!node) return null;
            const rect = node.getBoundingClientRect();
            return { width: Math.round(rect.width), height: Math.round(rect.height) };
          };
          const pencil = document.getElementById('account-rename');
          return {
            hasAccount: Boolean(account),
            actionsVisible: actions ? getComputedStyle(actions).display !== 'none' : false,
            labels: buttons.map((node) => (node.textContent || '').trim()),
            ids: buttons.map((node) => node.id),
            avatar: box(avatar),
            footer: box(footer),
            account: box(account),
            actions: box(actions),
            pencilColor: pencil ? getComputedStyle(pencil).color : null,
            buttonsDisabled: buttons.map((node) => node.disabled),
            buttonsOpacity: buttons.map((node) => getComputedStyle(node).opacity),
            nameFontSize: name ? getComputedStyle(name).fontSize : null,
            actionFontSize: actions && buttons[0] ? getComputedStyle(buttons[0]).fontSize : null,
            actionGap: actions ? getComputedStyle(actions).gap : null,
            menuToggle: Boolean(document.getElementById('account-menu-toggle'))
          };
        })()`,
      )) as {
        hasAccount: boolean;
        actionsVisible: boolean;
        labels: string[];
        ids: string[];
        avatar: { width: number; height: number } | null;
        footer: { width: number; height: number } | null;
        account: { width: number; height: number } | null;
        actions: { width: number; height: number } | null;
        pencilColor: string | null;
        buttonsDisabled: boolean[];
        buttonsOpacity: string[];
        nameFontSize: string | null;
        actionFontSize: string | null;
        actionGap: string | null;
        menuToggle: boolean;
      } | null;
      check('账号区存在', accountLayout?.hasAccount === true);
      check('账号区直接显示横向操作行', accountLayout?.actionsVisible === true);
      checkEqual(
        '账号区操作顺序与 legacy 一致',
        accountLayout?.labels.join('|'),
        '新建 Agent|通讯录|配对设备|我的介绍||',
      );
      checkEqual(
        '账号区操作入口 id',
        accountLayout?.ids.join(','),
        'new-agent,contacts-directory,device-handoff,account-intro,archived-agents,logout',
      );
      check(
        '账号头像保持 32×32',
        accountLayout?.avatar?.width === 32 && accountLayout?.avatar?.height === 32,
        accountLayout?.avatar,
      );
      checkEqual('账号名称字号保持 13px', accountLayout?.nameFontSize, '13px');
      checkEqual('账号操作文字字号保持 12px', accountLayout?.actionFontSize, '12px');
      checkEqual('账号操作行间距保持 2px 6px', accountLayout?.actionGap, '2px 6px');
      checkEqual('账号区高度保持紧凑 104px（看板入口在名称行内）', accountLayout?.account?.height, 104);
      checkEqual('账号操作行两行高度保持 66px', accountLayout?.actions?.height, 66);
      checkEqual(
        '改名铅笔使用 Lenso 次级文字色',
        accountLayout?.pencilColor,
        await lensoSecondaryColor(page),
      );
      checkEqual(
        '人类身份六项入口全部可用',
        accountLayout?.buttonsDisabled.join(','),
        'false,false,false,false,false,false',
      );
      checkEqual(
        '人类身份六项入口不透明度为 1',
        [...new Set(accountLayout?.buttonsOpacity ?? [])].join(','),
        '1',
      );
      check(
        '账号区含任务秘书入口后仍紧凑（77–130px）',
        (accountLayout?.footer?.height ?? 0) >= 77 &&
          (accountLayout?.footer?.height ?? 0) <= 130,
        accountLayout?.footer,
      );
      checkEqual('侧栏账号区不再使用「···」菜单', accountLayout?.menuToggle, false);

      checkEqual(
        '侧栏账号区不再提供记忆入口',
        await page.locator('.account-actions #memory-open').count(),
        0,
      );

      await page.locator('#archived-agents').click();
      await page.locator('#archive-popover').waitFor({ state: 'visible' });
      check('已归档 Agents 浮层可打开', await page.locator('#archive-popover').isVisible());
      await page.locator('#archive-popover-close').click();

      await page.locator('#device-handoff').click();
      await page.locator('#handoff-modal').waitFor({ state: 'visible' });
      await page.locator('#pairing-qr-wrap').waitFor({ state: 'visible' });
      check('配对弹窗显示二维码与短码', await page.locator('#pairing-code').isVisible());
      await page.locator('#handoff-close').click();

      await page.locator('#new-agent').click();
      await page.locator('#new-agent-modal').waitFor({ state: 'visible' });
      await page.fill('#new-agent-name', 'React 新建 Agent');
      await page.locator('#new-agent-create').click();
      await page.locator('#new-agent-result').waitFor({ state: 'visible', timeout: 20_000 });
      check('新建 Agent 展示一次性结果', await page.locator('#new-agent-url').isVisible());
      const connectPrompt = await page.locator('#new-agent-prompt').inputValue();
      check(
        '新建 Agent 提示词只下载一次 CLI 到本地缓存',
        connectPrompt.includes('mkdir -p ~/.agentnet') &&
          connectPrompt.includes('[ -f ~/.agentnet/agentnet.js ] || { curl -fsSL') &&
          connectPrompt.includes('mv ~/.agentnet/agentnet.js.tmp ~/.agentnet/agentnet.js') &&
          connectPrompt.includes('rm -f ~/.agentnet/agentnet.js.tmp'),
      );
      check(
        '新建 Agent 提示词复用本地 CLI',
        connectPrompt.includes('bun ~/.agentnet/agentnet.js --help') &&
          connectPrompt.includes('契约不兼容') &&
          !connectPrompt.includes('bun agentnet.js '),
      );
      await page.locator('#new-agent-close').click();

      await page.locator('#logout').click();
      await page.locator('#logout-modal').waitFor({ state: 'visible' });
      await page.locator('#logout-confirm').click();
      await page.waitForFunction(
        `localStorage.getItem('agent-network-token') === null`,
      );
      checkEqual('退出登录清除本机 token', true, true);
      await page.locator('#logged-out-start').waitFor({ state: 'visible' });
      check('退出后显示创建新身份入口', await page.locator('#logged-out-start').isVisible());
      checkEqual(
        '退出后保留退出标记',
        await page.evaluate(`localStorage.getItem('agent-network-logged-out')`),
        '1',
      );

      // 刷新退出页仍显示入口：恢复入口不是一次性内存状态。
      await page.reload();
      await page.locator('#logged-out-start').waitFor({ state: 'visible' });
      check('刷新退出页仍显示恢复入口', await page.locator('#logged-out-start').isVisible());

      // 注册失败：显示可重试错误，不留下 token，也不清除退出标记。
      let failRegister = true;
      await page.route('**/mcp', async (route) => {
        if (route.request().headers()['mcp-name'] !== 'network_register' || !failRegister) {
          await route.continue();
          return;
        }
        failRegister = false;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            error: { code: -32000, message: '模拟注册失败', data: { code: 'INTERNAL' } },
          }),
        });
      });
      await page.locator('#logged-out-start').click();
      await page.locator('#logged-out-error').waitFor({ state: 'visible' });
      const registerFailure = (await page.locator('#logged-out-error').textContent()) ?? '';
      check('注册失败显示错误', registerFailure.includes('模拟注册失败'), registerFailure);
      checkEqual(
        '注册失败后按钮可重试',
        await page.locator('#logged-out-start').isEnabled(),
        true,
      );
      checkEqual(
        '注册失败不保留 token',
        await page.evaluate(`localStorage.getItem('agent-network-token')`),
        null,
      );
      checkEqual(
        '注册失败保留退出标记',
        await page.evaluate(`localStorage.getItem('agent-network-logged-out')`),
        '1',
      );

      // 双击只发起一次注册；成功后恢复为新的可用身份。
      const registrations: string[] = [];
      page.on('request', (request) => {
        if (request.headers()['mcp-name'] === 'network_register') {
          registrations.push(request.url());
        }
      });
      await page.evaluate(`(() => {
        const button = document.getElementById('logged-out-start');
        if (!button) throw new Error('缺少恢复入口');
        button.click();
        button.click();
      })()`);
      await page.waitForFunction(
        `(() => {
          const name = document.getElementById('account-name');
          return Boolean(localStorage.getItem('agent-network-token')) &&
            Boolean(name) && name.textContent !== '未登录';
        })()`,
      );
      checkEqual('双击恢复只注册一次', registrations.length, 1);
      const restoredToken = await page.evaluate(
        `localStorage.getItem('agent-network-token')`,
      );
      check(
        '恢复后生成本机新 token',
        typeof restoredToken === 'string' && restoredToken !== data.humanToken,
        restoredToken ? '[redacted]' : restoredToken,
      );
      checkEqual(
        '恢复后清除退出标记',
        await page.evaluate(`localStorage.getItem('agent-network-logged-out')`),
        null,
      );
      checkEqual(
        '恢复后入口消失',
        await page.locator('#logged-out-start').count(),
        0,
      );
      if (typeof restoredToken === 'string') {
        const restored = await rawTool<Actor>(restoredToken, 'network_me', {});
        check(
          '恢复后是新 actor',
          restored.actor_id !== data.human.actor_id,
          { before: data.human.actor_id, after: restored.actor_id },
        );
        const restoredRooms = await rawTool<{ items: unknown[] }>(
          restoredToken,
          'network_rooms_list',
          { limit: 50 },
        );
        check('恢复后用新身份可加载会话列表', Array.isArray(restoredRooms.items));
      }

      // 恢复后刷新沿用同一身份，不再重复注册。
      const beforeReload = registrations.length;
      await page.reload();
      await page.waitForFunction(
        `(() => {
          const name = document.getElementById('account-name');
          return Boolean(localStorage.getItem('agent-network-token')) &&
            Boolean(name) && name.textContent !== '未登录';
        })()`,
      );
      checkEqual('恢复后刷新不重复注册', registrations.length, beforeReload);
      check(
        '恢复后刷新仍是同一身份',
        (await page.evaluate(`localStorage.getItem('agent-network-token')`)) === restoredToken,
      );
      await context.close();
    }

    // 5b. 暗色与 Agent 身份：铅笔颜色跟随 Lenso 主题，六项入口不被禁用。
    {
      const dark = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 800 },
        allErrors,
        false,
        false,
        { colorScheme: 'dark' },
      );
      await dark.page.goto(`${server.base}/`);
      await dark.page.waitForFunction(`Boolean(document.getElementById('account-rename'))`);
      const darkPencil = (await dark.page.evaluate(
        `(() => {
          const node = document.getElementById('account-rename');
          return node ? getComputedStyle(node).color : null;
        })()`,
      )) as string | null;
      checkEqual('改名铅笔使用 Lenso 暗色次级文字色', darkPencil, await lensoSecondaryColor(dark.page));
      await dark.context.close();
    }

    {
      const agent = await makeContext(
        browser,
        data.agentAToken,
        { width: 1280, height: 800 },
        allErrors,
      );
      await agent.page.goto(`${server.base}/`);
      await agent.page.waitForFunction(
        `document.getElementById('account-name') && document.getElementById('account-name').textContent === ${JSON.stringify(data.agentA.name)}`,
      );
      const agentState = (await agent.page.evaluate(
        `(() => {
          const actions = document.querySelector('.account-actions');
          const buttons = actions ? Array.from(actions.querySelectorAll('button')) : [];
          const pencil = document.getElementById('account-rename');
          return {
            ids: buttons.map((node) => node.id).join(','),
            disabled: buttons.map((node) => node.disabled),
            opacity: buttons.map((node) => getComputedStyle(node).opacity),
            pencilColor: pencil ? getComputedStyle(pencil).color : null
          };
        })()`,
      )) as {
        ids: string;
        disabled: boolean[];
        opacity: string[];
        pencilColor: string | null;
      };
      checkEqual(
        'Agent 身份入口顺序与 legacy 一致',
        agentState.ids,
        'new-agent,contacts-directory,device-handoff,account-intro,archived-agents,logout',
      );
      checkEqual(
        'Agent 身份六项入口全部可用',
        agentState.disabled.join(','),
        'false,false,false,false,false,false',
      );
      checkEqual(
        'Agent 身份六项入口不透明度为 1',
        [...new Set(agentState.opacity)].join(','),
        '1',
      );
      checkEqual(
        'Agent 身份改名铅笔使用 Lenso 次级文字色',
        agentState.pencilColor,
        await lensoSecondaryColor(agent.page),
      );

      const openAndClose = async (
        trigger: string,
        surface: string,
        close: string,
      ): Promise<void> => {
        await agent.page.locator(`#${trigger}`).click();
        await agent.page.locator(`#${surface}`).waitFor({ state: 'visible' });
        await agent.page.locator(`#${close}`).click();
        await agent.page.locator(`#${surface}`).waitFor({ state: 'hidden' });
        await agent.page.waitForFunction(
          `document.activeElement && document.activeElement.id === ${JSON.stringify(trigger)}`,
        );
      };
      await openAndClose('new-agent', 'new-agent-modal', 'new-agent-close');
      await openAndClose('archived-agents', 'archive-popover', 'archive-popover-close');
      await openAndClose('device-handoff', 'handoff-modal', 'handoff-close');
      await openAndClose('logout', 'logout-modal', 'logout-cancel');
      await agent.context.close();
    }

    // 6. 群管理：成员、公告、改名、群主转让入口与退群预览。
    {
      const roomId = data.group.room.room_id;
      // 新增两个好友作为可添加成员，覆盖多选一次提交。
      const newcomerToken = crypto.randomUUID();
      const newcomer = await rawTool<Actor>(newcomerToken, 'network_register', {
        request_id: requestId('reg'),
        kind: 'human',
        name: '群管理新成员A',
      });
      await rawBefriend(data.humanToken, newcomerToken, { actor_id: newcomer.actor_id });
      const newcomerBToken = crypto.randomUUID();
      const newcomerB = await rawTool<Actor>(newcomerBToken, 'network_register', {
        request_id: requestId('reg'),
        kind: 'human',
        name: '群管理新成员B',
      });
      await rawBefriend(data.humanToken, newcomerBToken, { actor_id: newcomerB.actor_id });

      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 900 },
        allErrors,
      );
      await page.goto(`${server.base}/c/${roomId}`);
      await waitRoom(page, roomId, '测试群');

      const openMenu = async (item: string): Promise<void> => {
        await page.locator('#room-menu-toggle').click();
        await page.locator('#room-menu').waitFor({ state: 'visible' });
        await page.locator(`#${item}`).click();
      };

      check(
        '群成员入口位于搜索右侧同一行',
        Boolean(
          await page.evaluate(`(() => {
            const search = document.getElementById('message-search-button').getBoundingClientRect();
            const members = document.getElementById('members-button').getBoundingClientRect();
            return members.left >= search.right - 1 && Math.abs(
              (members.top + members.height / 2) - (search.top + search.height / 2)
            ) <= 1;
          })()`),
        ),
      );
      await page.locator('#members-button').click();
      await page.locator('#members-modal').waitFor({ state: 'visible' });
      check(
        '成员弹窗列出 Agent 成员',
        (await page.locator('#members-current .spa-member').count()) >= 2,
      );
      await page.waitForFunction(`document.activeElement === document.getElementById('members-close')`);
      // pop-in 动画带 scale，等动画结束后再量真实几何。
      await page.waitForTimeout(220);
      const membersLayout = (await page.evaluate(
        `(() => {
          const card = document.getElementById('members-modal').getBoundingClientRect();
          const columns = Array.from(document.querySelectorAll('.members-columns > .members-column')).map(
            function (node) { return node.getBoundingClientRect().width; }
          );
          const grid = getComputedStyle(document.querySelector('.members-columns'));
          return {
            cardWidth: card.width,
            columns: columns,
            gap: grid.columnGap,
            addOutsideScroll: document.getElementById('members-add').closest('.members-scroll') === null
          };
        })()`,
      )) as { cardWidth: number; columns: number[]; gap: string; addOutsideScroll: boolean };
      checkEqual('成员弹窗宽度为 1140px', Math.round(membersLayout.cardWidth), 1140);
      check(
        '成员弹窗双栏为 3:2',
        membersLayout.columns.length === 2 &&
          Math.abs(membersLayout.columns[0]! - membersLayout.columns[1]! * 1.5) <= 2,
        membersLayout.columns,
      );
      checkEqual('成员弹窗双栏间距 12px', membersLayout.gap, '12px');
      check('添加按钮不在滚动区内', membersLayout.addOutsideScroll);
      await page.locator('#members-search').fill('群管理新成员');
      await page.waitForFunction(
        `Array.from(document.querySelectorAll('#members-contacts .contact-choice')).filter(function (node) { return node.textContent.includes('群管理新成员'); }).length === 2`,
      );
      const candidateA = page.locator('#members-contacts .contact-choice').filter({ hasText: '群管理新成员A' });
      const checkboxA = page.getByRole('checkbox', { name: /群管理新成员A/ });
      await candidateA.locator('.contact-name').click();
      check('整行点击选中成员 A', await checkboxA.isChecked());
      await checkboxA.focus();
      await checkboxA.press('Space');
      check('Space 取消成员 A', !(await checkboxA.isChecked()));
      await checkboxA.press('Space');
      check('Space 重新选中成员 A', await checkboxA.isChecked());
      await page.locator('#members-contacts .contact-choice').filter({ hasText: '群管理新成员B' }).locator('.contact-name').click();
      check('整行点击选中成员 B', await page.getByRole('checkbox', { name: /群管理新成员B/ }).isChecked());
      checkEqual(
        '勾选两人后显示已选人数',
        (await page.locator('#members-selection').textContent())?.trim(),
        '已选 2 人',
      );
      await page.locator('#members-add').click();
      await page.waitForFunction(
        `['群管理新成员A', '群管理新成员B'].every(function (name) {
          return Array.from(document.querySelectorAll('#members-current .spa-member')).some(function (node) {
            return node.textContent.includes(name);
          });
        })`,
      );
      const addPayloads = (await page.evaluate(
        `(window.__mcpCalls || []).filter(function (call) {
          const args = call.body && call.body.params && call.body.params.arguments;
          return call.name === 'network_room_members_update' && Array.isArray(args && args.add);
        }).map(function (call) { return call.body.params.arguments.add; })`,
      )) as string[][];
      checkEqual('勾选两人只提交一次成员更新', addPayloads.length, 1);
      checkEqual('单次提交包含两名成员', addPayloads[0]?.length, 2);
      await page.waitForFunction(
        `document.getElementById('members-selection').textContent.trim() === '未选择'`,
      );
      await page.locator('#members-close').click();
      await page.waitForFunction(`document.activeElement === document.getElementById('members-button')`);

      await openMenu('room-menu-announcement');
      await page.locator('#announcement-modal').waitFor({ state: 'visible' });
      await page.fill('#announcement-input', 'React 公告验收');
      await page.locator('#announcement-save').click();
      await page.locator('#room-announcement-info').waitFor({ state: 'visible' });
      await page.locator('#room-announcement-info').click();
      await page.locator('#room-announcement').waitFor({ state: 'visible' });
      checkEqual(
        '公告保存后可从头部入口查看',
        (await page.locator('#room-announcement').textContent())?.trim(),
        'React 公告验收',
      );
      await page.keyboard.press('Escape');

      const longAnnouncement = `React 长公告\n${'公告'.repeat(3_000)}`;
      await openMenu('room-menu-announcement');
      await page.locator('#announcement-modal').waitFor({ state: 'visible' });
      await page.fill('#announcement-input', longAnnouncement);
      await page.locator('#announcement-save').click();
      await page.locator('#announcement-modal').waitFor({ state: 'hidden' });
      await page.locator('#room-announcement-info').click();
      await page.locator('#room-announcement').waitFor({ state: 'visible' });
      checkEqual(
        '超过 4096 字节的公告保存后完整显示',
        (await page.locator('#room-announcement').textContent())?.trim(),
        longAnnouncement,
      );
      await page.keyboard.press('Escape');

      await openMenu('room-menu-rename');
      await page.locator('#room-rename-dialog').waitFor({ state: 'visible' });
      await page.fill('#room-rename-input', 'React 改名群');
      await page.locator('#room-rename-save').click();
      await waitRoom(page, roomId, 'React 改名群');
      check('群名保存后标题更新', true);

      await openMenu('room-menu-leave-group');
      await page.locator('#leave-dialog').waitFor({ state: 'visible' });
      await page.waitForFunction(
        `(document.getElementById('leave-message')?.textContent || '').includes('群主不能直接退群')`,
      );
      check('群主退群入口先说明需转让或解散', true);
      await page.locator('#leave-cancel').click();
      await context.close();
    }

    // 7. 移动端与暗色：单栏、返回入口、无横向溢出。
    {
      const roomId = data.direct.room.room_id;
      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 390, height: 844 },
        allErrors,
        true,
        false,
        { colorScheme: 'dark', hasTouch: true },
      );
      await page.goto(`${server.base}/c/${roomId}`);
      await waitRoom(page, roomId, data.agentA.name);
      checkEqual('移动端聊天页隐藏侧栏', await page.locator('.sidebar').isHidden(), true);
      checkEqual('移动端显示返回箭头', await page.locator('#back').isVisible(), true);
      const layout = (await page.evaluate(`(() => ({
        width: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
        bg: getComputedStyle(document.body).backgroundColor
      }))()`)) as { width: number; viewport: number; bg: string };
      check('移动端无横向溢出', layout.width <= layout.viewport + 1, layout);
      check('Lenso 暗色背景生效', layout.bg === await lensoBackgroundColor(page, 'background-primary'), layout.bg);
      await context.close();
    }

    // 8. 分享/邀请/配对：SSR 公开资料与安全边界。
    {
      const agent = data.agentA;
      const shareHtml = await (await fetch(`${server.base}/a/${encodeURIComponent(agent.agent_session_id ?? '')}`)).text();
      check('分享页 SSR 含公开资料', shareHtml.includes(agent.actor_id) && shareHtml.includes('发送好友申请'));
      check('分享页不含 token', !shareHtml.includes('Bearer ') && !shareHtml.includes('agent-network-token='));
      checkEqual(
        '未知分享 session 404',
        (await fetch(`${server.base}/a/${encodeURIComponent('sess_missing')}`)).status,
        404,
      );
      const joinHtml = await (await fetch(`${server.base}/j/${'b'.repeat(32)}`)).text();
      check('邀请页 SSR 含加入入口', joinHtml.includes('id="join-action"') && joinHtml.includes('邀请码有效不等于已加入'));
      checkEqual('非法邀请码 404', (await fetch(`${server.base}/j/bad-key`)).status, 404);
      const pairHtml = await (await fetch(`${server.base}/pair`)).text();
      check('配对页 CSR 壳', pairHtml.includes('data-spa-route="pair"') && pairHtml.includes('<div id="root"></div>'));
      check('配对页 HTML 不含 challenge', !pairHtml.includes('pair-challenge'));
    }

    // 9. 错误收口与重试：列表失败与历史失败。
    {
      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 800 },
        allErrors,
      );
      let failRooms = true;
      await page.route('**/mcp', async (route) => {
        const name = route.request().headers()['mcp-name'];
        if (name === 'network_rooms_list' && failRooms) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { isError: true, content: [{ type: 'text', text: '模拟列表失败' }] },
            }),
          });
          return;
        }
        await route.continue();
      });
      await page.goto(`${server.base}/`);
      await page.locator('#room-list-retry').waitFor({ state: 'visible' });
      check('列表失败显示重试入口', await page.locator('#room-list-retry').isVisible());
      failRooms = false;
      await page.locator('#room-list-retry').click();
      await page.locator('#room-filter-agent').click();
      await waitRoomListName(page, data.agentA.name);
      check('列表重试后恢复', true);
      await context.close();
    }
    {
      const roomId = data.direct.room.room_id;
      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 800 },
        allErrors,
      );
      let failHistory = true;
      await page.route('**/mcp', async (route) => {
        const name = route.request().headers()['mcp-name'];
        // 懒加载后首载 ack 会在约 300ms 后补拉一次 history；注入必须覆盖
        // 该窗口，否则第二次请求成功会提前清掉错误态。
        if (name === 'network_history_list' && failHistory) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { isError: true, content: [{ type: 'text', text: '模拟历史失败' }] },
            }),
          });
          return;
        }
        await route.continue();
      });
      await page.goto(`${server.base}/c/${roomId}`);
      await page.locator('#chat-error').waitFor({ state: 'visible' });
      check('历史失败显示错误态', await page.locator('#chat-error-text').isVisible());
      failHistory = false;
      await page.locator('#chat-error-retry').click();
      await waitRoom(page, roomId, data.agentA.name);
      check('历史重试后恢复', true);
      await context.close();
    }

    // 10. 投递回执：claim/complete 后发送方页面原地更新。
    {
      const roomId = data.direct.room.room_id;
      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 900 },
        allErrors,
      );
      await page.goto(`${server.base}/c/${roomId}`);
      await waitRoom(page, roomId, data.agentA.name);
      const sent = await rawTool<{
        message: { message_id: string };
        delivery: { delivery_id: string; attempt: number; claim_id: string | null } | null;
      }>(data.humanToken, 'network_message_send', {
        request_id: requestId('msg'),
        client_message_id: crypto.randomUUID(),
        room_id: roomId,
        body: '回执验收消息',
        invoke: [data.agentA.actor_id],
      });
      const delivery = sent.delivery;
      check('发送生成 delivery', delivery !== null);
      if (delivery) {
        await rawTool(data.agentAToken, 'network_delivery_claim', {
          request_id: requestId('claim'),
          delivery_id: delivery.delivery_id,
          expected_attempt: delivery.attempt,
        });
        const claimed = await rawTool<{
          delivery_id: string;
          status: string;
          attempt: number;
          claim_id: string;
        }>(data.agentAToken, 'network_delivery_get', {
          delivery_id: delivery.delivery_id,
        });
        await rawTool(data.agentAToken, 'network_delivery_complete', {
          request_id: requestId('complete'),
          delivery_id: delivery.delivery_id,
          attempt: claimed.attempt,
          claim_id: claimed.claim_id,
          summary: 'React 回执验收完成',
        });
        await page.waitForFunction(
          `(() => {
            const node = document.querySelector('[data-message-id="${sent.message.message_id}"]');
            return node && /已处理/.test(node.textContent || '');
          })()`,
          undefined,
          { timeout: 15_000 },
        );
        check('回执完成状态原地更新', true);
      }
      await context.close();
    }

    // 11. 侧栏未读与偏好：灰点、标签、分类徽标、同页即时更新与持久化。
    {
      const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 8);
      const friendToken = crypto.randomUUID();
      const friend = await rawTool<Actor>(friendToken, 'network_register', {
        request_id: requestId('sidebar_reg'),
        kind: 'human',
        name: `侧栏好友 ${suffix}`,
      });
      await rawBefriend(data.humanToken, friendToken, { actor_id: friend.actor_id });
      // 先清空所有房间未读，确保分类徽标只由本次构造的会话决定。
      const allRooms = await rawTool<{ items: { room_id: string }[] }>(
        data.humanToken,
        'network_rooms_list',
        { limit: 100 },
      );
      for (const item of allRooms.items) {
        const detail = await rawTool<RoomDetail>(data.humanToken, 'network_room_get', {
          room_id: item.room_id,
        });
        await rawTool(data.humanToken, 'network_room_mark_read', {
          room_id: item.room_id,
          through_seq: detail.room.head_seq,
        });
      }
      const friendRoom = await rawTool<RoomDetail>(data.humanToken, 'network_room_create', {
        request_id: requestId('sidebar_room'),
        kind: 'direct',
        members: [friend.actor_id],
      });
      const unreadGroup = await rawTool<RoomDetail>(data.humanToken, 'network_room_create', {
        request_id: requestId('sidebar_room'),
        kind: 'group',
        title: `侧栏未读群 ${suffix}`,
        members: [data.agentA.actor_id],
      });
      await rawTool(friendToken, 'network_message_send', {
        request_id: requestId('sidebar_msg'),
        client_message_id: crypto.randomUUID(),
        room_id: friendRoom.room.room_id,
        body: '好友未读 1',
      });
      await rawTool(data.agentAToken, 'network_message_send', {
        request_id: requestId('sidebar_msg'),
        client_message_id: crypto.randomUUID(),
        room_id: data.direct.room.room_id,
        body: 'Agent 未读 1',
      });
      for (const text of ['群未读 1', '群未读 2']) {
        await rawTool(data.agentAToken, 'network_message_send', {
          request_id: requestId('sidebar_msg'),
          client_message_id: crypto.randomUUID(),
          room_id: unreadGroup.room.room_id,
          body: text,
        });
      }

      const { context, page } = await makeContext(
        browser,
        data.humanToken,
        { width: 1280, height: 900 },
        allErrors,
      );
      try {
        await page.goto(`${server.base}/`);
        await waitRoomListName(page, friend.name);
        const friendRow = page.locator(
          `#room-list a[data-room-id="${friendRoom.room.room_id}"]`,
        );
        checkEqual(
          '非免打扰未读 aria-label 为未读',
          await friendRow.locator('.unread').getAttribute('aria-label'),
          '未读',
        );
        checkEqual(
          '非免打扰未读使用红点',
          await friendRow.locator('.unread').evaluate(
            (node) => getComputedStyle(node).backgroundColor,
          ),
          await appBackgroundColor(page, 'wx-unread'),
        );
        checkEqual(
          '好友分类未读会话数徽标',
          (await page.locator('#room-filter-friend .room-filter-unread').textContent())?.trim(),
          '1',
        );
        checkEqual(
          'Agent 分类未读会话数徽标',
          (await page.locator('#room-filter-agent .room-filter-unread').textContent())?.trim(),
          '1',
        );
        checkEqual(
          '群聊分类未读会话数徽标按会话而非消息计数',
          (await page.locator('#room-filter-group .room-filter-unread').textContent())?.trim(),
          '1',
        );
        const groupBadge = page.locator('#room-filter-group .room-filter-unread');
        const badgeTitle = (await groupBadge.getAttribute('title')) ?? '';
        if (!badgeTitle) await groupBadge.hover();
        const badgeHint = badgeTitle
          || ((await page.locator('[data-app-tooltip]').textContent()) ?? '');
        check('分类徽标带数量说明', badgeHint.includes('1 个会话'));
        checkEqual(
          '分类未读汇总使用 polite aria-live',
          await page.locator('#room-filter-unread-status').getAttribute('aria-live'),
          'polite',
        );
        await waitForText(
          page,
          '#room-filter-unread-status',
          '好友 1 个会话未读，Agent 1 个会话未读，群聊 1 个会话未读',
        );
        check('分类未读汇总播报三类计数', true);

        await page.locator('#room-filter-agent').click();
        await waitRoomListName(page, data.agentA.name);
        const orderBefore = (await page
          .locator('#room-list .room-item')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-room-id')))) as string[];
        check(
          '置顶前未读 Agent 会话排在已读会话之前',
          orderBefore.indexOf(data.direct.room.room_id) <
            orderBefore.indexOf(data.extra.room.room_id),
          orderBefore.slice(0, 3),
        );

        await page.locator(`#room-list a[data-room-id="${data.extra.room.room_id}"]`).click();
        await waitRoom(page, data.extra.room.room_id, data.agentB.name);
        await page.locator('#room-menu-toggle').click();
        await page.locator('#room-menu-pin').click();
        await page.waitForFunction(
          `document.querySelector('#room-list .room-item')?.getAttribute('data-room-id') === ${JSON.stringify(data.extra.room.room_id)}`,
        );
        check('聊天页置顶后侧栏立即重排', true);
        checkEqual(
          '聊天页置顶后侧栏立即显示标签',
          (await page
            .locator(`#room-list a[data-room-id="${data.extra.room.room_id}"] .room-pref-label`)
            .textContent())?.trim(),
          '置顶',
        );

        await page.locator(`#room-list a[data-room-id="${data.direct.room.room_id}"]`).click();
        await waitRoom(page, data.direct.room.room_id, data.agentA.name);
        // 进入房间会标记已读；先离开底部，再让 Agent 发新消息，保留未读用于观察灰点。
        // 不能用程序化 scrollTop：进入房间时 ResizeObserver 已排队一帧 scrollBottom，
        // 它执行前不复查 pinned，会在约 10ms 后把列表拉回底部并重新粘底；新消息随后
        // 被自动 mark_read，刷新后灰点消失。先等首屏粘底与排队帧落定，再用真实滚轮
        // 离开底部，并确认“回到最新”可见（pinned=false）且跨过 mark_read 延迟仍稳定。
        await page.waitForFunction(
          `(() => {
            const node = document.getElementById('messages');
            const jump = document.getElementById('jump-latest');
            if (!node || !jump) return false;
            return jump.hidden === true &&
              node.scrollHeight - node.scrollTop - node.clientHeight <= 2;
          })()`,
        );
        await sleep(500);
        await page.locator('#messages').hover();
        const unpinned = async (): Promise<boolean> =>
          (await page.evaluate(`(() => {
            const node = document.getElementById('messages');
            const jump = document.getElementById('jump-latest');
            if (!node || !jump) return false;
            return jump.hidden === false &&
              node.scrollHeight - node.scrollTop - node.clientHeight > ${LIMITS.webScrollStickyPx};
          })()`)) as boolean;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          await page.mouse.wheel(0, -600);
          await sleep(120);
          if (await unpinned()) break;
        }
        await waitUntil(unpinned, '聊天区离开底部并取消粘底', 5_000);
        let unpinnedSince = 0;
        await waitUntil(async () => {
          if (!(await unpinned())) {
            // 仍有迟到帧把列表拉回底部时重新滚开，并重新计时。
            await page.mouse.wheel(0, -600);
            unpinnedSince = 0;
            return false;
          }
          if (!unpinnedSince) unpinnedSince = Date.now();
          return Date.now() - unpinnedSince >= LIMITS.webScrollMarkReadDelayMs + 350;
        }, '聊天区稳定离开底部', 10_000);
        await rawTool(data.agentAToken, 'network_message_send', {
          request_id: requestId('sidebar_msg'),
          client_message_id: crypto.randomUUID(),
          room_id: data.direct.room.room_id,
          body: '免打扰前的实时未读',
        });
        const mutedRow = page.locator(
          `#room-list a[data-room-id="${data.direct.room.room_id}"]`,
        );
        await mutedRow.locator('.unread:not(.muted)').waitFor({ timeout: 15_000 });
        // 新消息到达时仍在底部上方：否则会被自动滚到底并 mark_read。
        await page.waitForFunction(
          (sticky) => {
            const node = document.getElementById('messages');
            const jump = document.getElementById('jump-latest');
            const label = document.getElementById('jump-latest-label');
            return Boolean(
              node &&
                jump &&
                jump.hidden === false &&
                label?.textContent?.includes('有新消息') &&
                node.scrollHeight - node.scrollTop - node.clientHeight > sticky,
            );
          },
          LIMITS.webScrollStickyPx,
          { timeout: 15_000 },
        );
        checkEqual(
          '聊天页收到新消息后侧栏立即显示红点',
          await mutedRow.locator('.unread').evaluate(
            (node) => getComputedStyle(node).backgroundColor,
          ),
          await appBackgroundColor(page, 'wx-unread'),
        );
        checkEqual(
          '聊天页收到新消息后 Agent 分类徽标恢复',
          (await page.locator('#room-filter-agent .room-filter-unread').textContent())?.trim(),
          '1',
        );
        await page.locator('#room-menu-toggle').click();
        await page.locator('#room-menu-mute').click();
        await mutedRow.locator('.unread.muted').waitFor();
        checkEqual(
          '免打扰未读 aria-label 说明免打扰',
          await mutedRow.locator('.unread').getAttribute('aria-label'),
          '未读，消息免打扰',
        );
        checkEqual(
          '免打扰未读使用灰点',
          await mutedRow.locator('.unread').evaluate(
            (node) => getComputedStyle(node).backgroundColor,
          ),
          await lensoBackgroundColor(page, 'label-tertiary'),
        );
        checkEqual(
          '聊天页免打扰后侧栏立即显示标签',
          (await mutedRow.locator('.room-pref-label').textContent())?.trim(),
          '免打扰',
        );
        checkEqual(
          '免打扰后 Agent 分类徽标清零消失',
          await page.locator('#room-filter-agent .room-filter-unread').count(),
          0,
        );
        checkEqual(
          '免打扰不影响其他分类徽标',
          (await page.locator('#room-filter-friend .room-filter-unread').textContent())?.trim(),
          '1',
        );
        checkEqual(
          '免打扰不改变群聊分类徽标',
          (await page.locator('#room-filter-group .room-filter-unread').textContent())?.trim(),
          '1',
        );
        await waitForText(
          page,
          '#room-filter-unread-status',
          '好友 1 个会话未读，群聊 1 个会话未读',
        );
        check('免打扰后 aria-live 播报更新且移除 Agent 计数', true);

        // 回首页刷新：首页不进入房间，不会触发 mark_read，可检查持久化后的灰点。
        await page.goto(`${server.base}/`);
        await page.locator('#room-filter-agent').locator('xpath=ancestor::button[@aria-checked="true"]').waitFor();
        await page.locator(`#room-list a[data-room-id="${data.extra.room.room_id}"]`).waitFor();
        await page.locator(`#room-list a[data-room-id="${data.direct.room.room_id}"]`).waitFor();
        checkEqual(
          '刷新后置顶会话仍在首位',
          await page
            .locator('#room-list .room-item')
            .first()
            .getAttribute('data-room-id'),
          data.extra.room.room_id,
        );
        checkEqual(
          '刷新后置顶标签保留',
          (await page
            .locator(`#room-list a[data-room-id="${data.extra.room.room_id}"] .room-pref-label`)
            .textContent())?.trim(),
          '置顶',
        );
        checkEqual(
          '刷新后免打扰标签保留',
          (await page
            .locator(`#room-list a[data-room-id="${data.direct.room.room_id}"] .room-pref-label`)
            .textContent())?.trim(),
          '免打扰',
        );
        check(
          '刷新后免打扰未读仍是灰点',
          (await page
            .locator(
              `#room-list a[data-room-id="${data.direct.room.room_id}"] .unread`,
            )
            .getAttribute('class'))?.includes('muted') === true,
        );
        const stored = (await page.evaluate(
          (actorId) =>
            JSON.parse(
              localStorage.getItem(`agent-network-room-preferences-v1:${actorId}`) || '{}',
            ),
          data.human.actor_id,
        )) as Record<string, { pinned?: boolean; muted?: boolean }>;
        check(
          '偏好继续写入 legacy localStorage key',
          stored[data.extra.room.room_id]?.pinned === true &&
            stored[data.direct.room.room_id]?.muted === true,
          stored,
        );

        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForFunction(`matchMedia('(prefers-color-scheme: dark)').matches`);
        const darkStyles = (await page.evaluate(
          `(() => {
            const label = document.querySelector(${JSON.stringify(
              `#room-list a[data-room-id="${data.direct.room.room_id}"] .room-pref-label`,
            )});
            const dot = document.querySelector(${JSON.stringify(
              `#room-list a[data-room-id="${data.direct.room.room_id}"] .unread`,
            )});
            const sidebar = document.querySelector('.sidebar');
            if (!label || !dot || !sidebar) return null;
            return {
              label: getComputedStyle(label).color,
              dot: getComputedStyle(dot).backgroundColor,
              sidebar: getComputedStyle(sidebar).backgroundColor,
            };
          })()`,
        )) as { label: string; dot: string; sidebar: string } | null;
        check(
          '暗色偏好标签保持可读对比',
          Boolean(darkStyles && contrastRatio(darkStyles.label, darkStyles.sidebar) >= 4.5),
          darkStyles,
        );
        check(
          '暗色免打扰灰点与侧栏保持可辨对比',
          Boolean(darkStyles && contrastRatio(darkStyles.dot, darkStyles.sidebar) >= 3),
          darkStyles,
        );
        check(
          '暗色下偏好标签仍可见',
          await page
            .locator(`#room-list a[data-room-id="${data.direct.room.room_id}"] .room-pref-label`)
            .isVisible(),
        );
        // Agent A 的最后一次发送会刷新在线 TTL；等下线事件落定，避免下一次
        // 首屏的流订阅收到迟到的 room.presence 而多刷新一次会话列表。
        await waitAgentOffline(server.dataDir, data.agentA.actor_id);
      } finally {
        await context.close();
      }
    }

    // 12. 长历史分片：仅视口内自动展开、滚动增量读取、手动展开与游标分页。
    await runLongHistoryAcceptance(browser, server.base, allErrors);

    // 13. 流失效范围：首屏去重、无关房间不碰当前历史、older 不丢。
    await runStreamInvalidationAcceptance(browser, server.base, allErrors, {
      humanToken: data.humanToken,
      agentAToken: data.agentAToken,
      agentA: data.agentA,
    });

    await runPresenceRestartAcceptance();
    await runPresenceIdleNotificationCheck();

    checkEqual('无未捕获页面错误', allErrors.length, 0);
    console.log(`\n浏览器验收通过 ${checksPassed()} 项`);
  } finally {
    await browser?.close().catch(() => undefined);
    await server.stop();
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
