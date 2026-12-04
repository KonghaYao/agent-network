/** 隔离实例、合成服务身份与真实 Chromium；不连接模型或远端服务。 */
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createD1 } from '../src/bun/d1';
import { ensureFocusServiceActor } from '../src/focus/service';
import type { RoomBoardResult } from '../src/contracts/room-board';
import { check, checkEqual, checksPassed } from './lib/harness';
import { startServer, rawTool, makeContext } from './lib/web-test-fixture';

const server = await startServer();
process.env.AGENTNET_URL = server.base;
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined });
const errors: string[] = [];
const token = crypto.randomUUID();
const serviceToken = crypto.randomUUID();
const request = () => ({ request_id: crypto.randomUUID() });
try {
  await rawTool(token, 'network_register', { ...request(), kind: 'human', name: '群看板测试' });
  const agent = await rawTool<{ actor_id: string }>(token, 'network_agent_create', { ...request(), name: '群成员' });
  const group = await rawTool<{ room: { room_id: string } }>(token, 'network_room_create', { ...request(), kind: 'group', members: [agent.actor_id] });
  const roomId = group.room.room_id;
  const db = new Database(join(server.dataDir, 'agent-network.sqlite'));
  const d1 = createD1(db);
  await ensureFocusServiceActor(d1, serviceToken);
  const { context, page } = await makeContext(browser, token, { width: 1440, height: 900 }, errors);
  await page.goto(`${server.base}/c/${roomId}`);
  let releaseRead!: () => void;
  const readGate = new Promise<void>((done) => { releaseRead = done; });
  await page.route('**/mcp', async (route) => {
    if (route.request().headers()['mcp-name'] !== 'network_room_board_get') return route.fallback();
    await readGate;
    await route.fallback();
  });
  await page.locator('#board-toggle').click();
  await page.getByRole('status').filter({ hasText: '正在读取群看板' }).waitFor();
  check('群看板加载状态', true);
  releaseRead();
  await page.getByText('群消息累计达到 10 条后开启群看板。', { exact: true }).waitFor();
  await page.unroute('**/mcp');
  check('群头部入口和未开启空态', true);
  checkEqual('旧网页入口不存在', await page.locator('#monitor-toggle').count(), 0);
  checkEqual('群卡无成员写控件', await page.locator('#board-pane input, #board-pane textarea, #board-pane select').count(), 0);
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    const sent = await rawTool<{ message: { message_id: string } }>(token, 'network_message_send', {
      ...request(), room_id: roomId, client_message_id: crypto.randomUUID(), body: `群任务 ${i}`, invoke: [],
    });
    ids.push(sent.message.message_id);
  }
  await page.getByText('暂无事项，等待秘书整理。', { exact: true }).waitFor();
  check('第十条消息后打开中的页面自动显示已开启空态', true);
  const at = Date.now();
  const head = (db.query('SELECT head_seq FROM rooms WHERE room_id=?').get(roomId) as { head_seq: number }).head_seq;
  db.prepare(`UPDATE room_board_jobs SET attempt_ref='board_attempt', generation=generation+1,
    status='running',lease_until=? WHERE room_id=?`).run(at + 60000, roomId);
  checkEqual('没有个人 Focus 绑定', (db.query('SELECT COUNT(*) n FROM focus_bindings').get() as { n: number }).n, 0);
  checkEqual('没有个人 Focus job', (db.query('SELECT COUNT(*) n FROM focus_jobs').get() as { n: number }).n, 0);
  const body = { ...request(), room_id: roomId, attempt_ref: 'board_attempt', items: [{ title: '确认群交付',
    column_key: 'tracking', summary: '等待确认后交付全部产物', next_step: '复核交付清单', waiting_on: '群成员',
    todos: [{ text: '检查', state: 'done' }, { text: '交付', state: 'doing' }], evidence: ids.slice(0, 2) }] };
  const contextResult = await rawTool<RoomBoardResult & { messages: unknown[] }>(serviceToken, 'network_room_board_context', { room_id: roomId, attempt_ref: 'board_attempt' });
  checkEqual('秘书 HTTP context 可扫描最近十条群消息', contextResult.messages.length, 10);
  const receipt = await rawTool<{ items: { item_id: string; version: number }[] }>(serviceToken, 'network_room_board_commit', body);
  check('秘书 HTTP commit 成功', Boolean(receipt.items[0]?.item_id));
  checkEqual('秘书 HTTP 幂等重放', JSON.stringify(await rawTool(serviceToken, 'network_room_board_commit', body)), JSON.stringify(receipt));
  await page.getByRole('heading', { name: '确认群交付', exact: true }).waitFor();
  check('outbox 提示刷新群卡，无需轮询或手动刷新', true);
  const card = page.locator('#board-pane .board-card');
  const cardMetrics = await card.evaluate((node) => {
    const style = (selector: string) => getComputedStyle(node.querySelector(selector)!);
    const progress = node.querySelector('progress')!;
    return {
      padding: ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']
        .map((key) => (getComputedStyle(node) as unknown as Record<string, string>)[key]).join('/'),
      gap: getComputedStyle(node).gap,
      titleSize: style('h4').fontSize,
      titleWeight: style('h4').fontWeight,
      descSize: style('.board-card-desc').fontSize,
      todoSize: style('.focus-todo').fontSize,
      nextSize: style('.board-card-next').fontSize,
      waitSize: style('.board-card-wait').fontSize,
      progressHeight: progress.getBoundingClientRect().height,
    };
  });
  checkEqual('群卡紧凑内边距 10/12', cardMetrics.padding, '10px/12px/10px/12px');
  checkEqual('群卡紧凑间距 6px', cardMetrics.gap, '6px');
  checkEqual('群卡标题 14px', cardMetrics.titleSize, '14px');
  checkEqual('群卡标题加粗 600', cardMetrics.titleWeight, '600');
  checkEqual('群卡描述小字 12px', cardMetrics.descSize, '12px');
  checkEqual('群卡 todo 12px', cardMetrics.todoSize, '12px');
  checkEqual('群卡下一步 12px', cardMetrics.nextSize, '12px');
  checkEqual('群卡等待 12px', cardMetrics.waitSize, '12px');
  checkEqual('群卡进度条 4px', Math.round(cardMetrics.progressHeight), 4);
  const doneTodo = card.locator('.focus-todo[data-state="done"]');
  const doingTodo = card.locator('.focus-todo[data-state="doing"]');
  checkEqual('done todo 仍保留在卡片内', await doneTodo.count(), 1);
  checkEqual('done todo 默认隐藏', await doneTodo.isVisible(), false);
  checkEqual('doing todo 仍显示', await doingTodo.isVisible(), true);
  const doneToggle = card.getByRole('button', { name: '已完成 1', exact: true });
  checkEqual('已完成按钮默认收起', await doneToggle.getAttribute('aria-expanded'), 'false');
  const doneRegion = await doneToggle.getAttribute('aria-controls');
  check('已完成按钮 aria-controls 指向折叠区', Boolean(doneRegion)
    && await page.evaluate((id) => Boolean(document.getElementById(id)), doneRegion!));
  await doneToggle.click();
  checkEqual('点击已完成展开 done', await doneTodo.isVisible(), true);
  checkEqual('展开后 aria-expanded=true', await doneToggle.getAttribute('aria-expanded'), 'true');
  await doneToggle.click();
  checkEqual('再次点击收起 done', await doneTodo.isVisible(), false);
  await doneToggle.click();
  check('展开状态用于后续移动端溢出检查', await doneTodo.isVisible());
  checkEqual('只读卡进度', await page.locator('#board-pane progress').getAttribute('value'), '50');
  checkEqual('无归档按钮', await page.locator('#board-pane').getByRole('button', { name: '归档' }).count(), 0);
  const humanTools = await page.locator('#board-pane input, #board-pane select').count();
  checkEqual('无 todo/列编辑控件', humanTools, 0);
  const unauthorized = await fetch(`${server.base}/mcp`, { method: 'POST', headers: {
    'content-type': 'application/json', accept: 'application/json', 'mcp-protocol-version': '2026-07-28',
    'mcp-method': 'tools/call', authorization: `Bearer ${token}`,
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 'readonly', method: 'tools/call', params: { name: 'network_room_board_commit', arguments: body } }) });
  const denied = await unauthorized.json() as { error?: unknown; result?: { isError?: boolean } };
  check('人类 HTTP 写入拒绝（不暴露秘书工具）', Boolean(denied.error || denied.result?.isError));
  checkEqual('群卡更新不推进 head', (db.query('SELECT head_seq FROM rooms WHERE room_id=?').get(roomId) as { head_seq: number }).head_seq, head);
  for (const width of [900, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('#board-toggle').click();
    await page.locator('#board-pane').waitFor({ state: 'visible' });
    checkEqual(`${width}px 无横向溢出`, await page.locator('#board-pane').evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
    if (width === 390) checkEqual('移动端只显示群看板单栏', await page.locator('.chat-pane').isVisible(), false);
    else await page.keyboard.press('Escape');
    if (width === 390) await page.locator('#board-close').click();
    await page.locator('#board-toggle').waitFor({ state: 'visible' });
  }
  await page.route('**/mcp', async (route) => {
    if (route.request().headers()['mcp-name'] !== 'network_room_board_get') return route.fallback();
    const payload = route.request().postDataJSON() as { id: unknown };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: payload.id,
      result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'NOT_MEMBER', message: '来源权限变化' }) }] } }) });
  });
  await page.locator('#board-toggle').click();
  await page.getByRole('alert').filter({ hasText: '来源权限变化' }).waitFor();
  checkEqual('读取失败不展示旧卡', await page.getByRole('heading', { name: '确认群交付', exact: true }).count(), 0);
  await page.unroute('**/mcp');
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await page.getByRole('heading', { name: '确认群交付', exact: true }).waitFor();
  check('错误可重试恢复', true);
  db.close();
  await context.close();
  checkEqual('浏览器无未捕获异常', errors.length, 0);
  console.log(`群看板网页验收通过：${checksPassed()} 项`);
} finally {
  await browser.close();
  await server.stop();
}
