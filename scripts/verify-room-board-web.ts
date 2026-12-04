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
  const agent = await rawTool<{ actor_id: string; token: string }>(token, 'network_agent_create', { ...request(), name: '群成员' });
  // 长名 Agent 用于验证折叠行“相关人员”在窄看板下换行且完整显示。
  const longAgent = await rawTool<{ actor_id: string; token: string }>(token, 'network_agent_create', {
    ...request(), name: '19曙光服务器上的Metalnfer总管',
  });
  const group = await rawTool<{ room: { room_id: string } }>(token, 'network_room_create', {
    ...request(), kind: 'group', members: [agent.actor_id, longAgent.actor_id],
  });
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
    // 第 3 条由 Agent 发送，用于验证相关人员行与非成员隐藏；最后一条由长名 Agent 发送，保持十条上下文不变。
    const sender = i === 2 ? agent.token : i === 9 ? longAgent.token : token;
    const sent = await rawTool<{ message: { message_id: string } }>(sender, 'network_message_send', {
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
  const body = { ...request(), room_id: roomId, attempt_ref: 'board_attempt', items: [{
    title: '确认群交付', column_key: 'tracking',
    summary: '等待确认后交付全部产物，包括发布记录、验收证据、截图与群内公告，确认后统一交付',
    next_step: '复核交付清单', waiting_on: '群成员', due_text: '本周五',
    todos: [{ text: '检查', state: 'done' }, { text: '交付', state: 'doing' }], evidence: [ids[0]!, ids[2]!],
  }, {
    title: '整理发布记录', column_key: 'tracking', summary: '发布记录已归档', next_step: '', waiting_on: null,
    todos: [{ text: '汇总', state: 'done' }, { text: '归档', state: 'done' }], evidence: [ids[3]!],
  }, {
    title: '无说明事项', column_key: 'tracking', summary: '', next_step: '', waiting_on: null,
    todos: [{ text: '观察', state: 'doing' }], evidence: [ids[4]!],
  }, {
    title: '多进行中事项', column_key: 'tracking', summary: '', next_step: '', waiting_on: null,
    todos: [
      { text: 'C线：672步正式训练进行中（卡0）', state: 'doing' },
      { text: '补ThreatDefense对练与回归验证', state: 'doing' },
    ], evidence: [ids[5]!],
  }, {
    title: '人员换行事项', column_key: 'tracking', summary: '', next_step: '', waiting_on: null,
    todos: [], evidence: [ids[9]!, ids[0]!],
  }, {
    title: '外部来源', column_key: 'done', summary: '已完成事项说明', next_step: '', waiting_on: null,
    todos: [{ text: '归档', state: 'done' }], evidence: [ids[2]!],
  }] };
  const contextResult = await rawTool<RoomBoardResult & { messages: unknown[] }>(serviceToken, 'network_room_board_context', { room_id: roomId, attempt_ref: 'board_attempt' });
  checkEqual('秘书 HTTP context 可扫描最近十条群消息', contextResult.messages.length, 10);
  const receipt = await rawTool<{ items: { item_id: string; version: number }[] }>(serviceToken, 'network_room_board_commit', body);
  check('秘书 HTTP commit 成功', Boolean(receipt.items[0]?.item_id));
  checkEqual('秘书 HTTP 幂等重放', JSON.stringify(await rawTool(serviceToken, 'network_room_board_commit', body)), JSON.stringify(receipt));
  checkEqual('群看板写入不推进 head', (db.query('SELECT head_seq FROM rooms WHERE room_id=?').get(roomId) as { head_seq: number }).head_seq, head);
  const readResult = await rawTool<RoomBoardResult>(token, 'network_room_board_get', { room_id: roomId });
  const readDeduped = readResult.items.find((boardItem) => boardItem.title === '确认群交付')!;
  checkEqual('MCP people 按发送者去重', readDeduped.people.length, 2);
  const readAgent = readDeduped.people.find((person) => person.kind === 'agent')!;
  checkEqual('MCP people 返回发送者名称', readAgent.name, '群成员');
  checkEqual('MCP people 返回发送者 kind', readAgent.kind, 'agent');
  checkEqual('MCP people 附带最新来源消息', readAgent.latest_source.message_id, ids[2]);
  checkEqual('MCP people 最新来源为消息预览', readAgent.latest_source.preview, '群任务 2');
  await page.getByText('确认群交付', { exact: true }).waitFor();
  check('outbox 提示刷新群看板，无需轮询或手动刷新', true);
  const listItems = page.locator('#board-pane ul.board-list > li.board-item');
  checkEqual('群看板按分组渲染列表项', await listItems.count(), 6);
  checkEqual('群看板无卡片容器', await page.locator('#board-pane article, #board-pane .focus-card, #board-pane .board-card').count(), 0);
  const item = listItems.filter({ hasText: '确认群交付' });
  const itemMetrics = await item.evaluate((node) => {
    const itemStyle = getComputedStyle(node);
    const rowNode = node.querySelector<HTMLElement>('.board-row')!;
    const rowStyle = getComputedStyle(rowNode);
    const headStyle = getComputedStyle(node.querySelector('.board-row-head')!);
    const titleStyle = getComputedStyle(node.querySelector('.board-row-title')!);
    const status = node.querySelector<HTMLElement>('.board-row-status')!;
    const people = node.querySelector<HTMLElement>('.board-row-people')!;
    const doing = node.querySelector<HTMLElement>('.board-row-doing')!;
    return {
      borderBottomWidth: itemStyle.borderBottomWidth,
      borderBottomStyle: itemStyle.borderBottomStyle,
      background: itemStyle.backgroundColor,
      borderRadius: itemStyle.borderRadius,
      boxShadow: itemStyle.boxShadow,
      rowHeight: rowNode.getBoundingClientRect().height,
      rowDirection: rowStyle.flexDirection,
      headWrap: headStyle.flexWrap,
      rowText: rowNode.textContent ?? '',
      titleSize: titleStyle.fontSize,
      titleWeight: titleStyle.fontWeight,
      titleWhiteSpace: titleStyle.whiteSpace,
      statusText: status.textContent?.trim() ?? '',
      statusRole: status.getAttribute('role'),
      statusLabel: status.getAttribute('aria-label'),
      peopleText: people.textContent?.trim() ?? '',
      peopleSize: getComputedStyle(people).fontSize,
      doingText: doing.textContent?.trim() ?? '',
      doingSize: getComputedStyle(doing).fontSize,
      barHeight: node.querySelector('.board-progress')!.getBoundingClientRect().height,
    };
  });
  checkEqual('列表项使用 divider 1px border-bottom', itemMetrics.borderBottomWidth, '1px');
  checkEqual('divider 为实线', itemMetrics.borderBottomStyle, 'solid');
  checkEqual('列表项无卡片背景', itemMetrics.background, 'rgba(0, 0, 0, 0)');
  checkEqual('列表项无卡片圆角', itemMetrics.borderRadius, '0px');
  checkEqual('列表项无卡片阴影', itemMetrics.boxShadow, 'none');
  checkEqual('折叠行各区纵向排列', itemMetrics.rowDirection, 'column');
  checkEqual('第 1 行状态/标题/进度不换行', itemMetrics.headWrap, 'nowrap');
  check('折叠行热区至少 44px', itemMetrics.rowHeight >= 44);
  checkEqual('标题 14px', itemMetrics.titleSize, '14px');
  checkEqual('标题加粗 600', itemMetrics.titleWeight, '600');
  checkEqual('标题单行省略', itemMetrics.titleWhiteSpace, 'nowrap');
  checkEqual('状态 icon 按列映射', itemMetrics.statusText, '◐');
  checkEqual('状态 icon 带 aria-label', `${itemMetrics.statusRole}/${itemMetrics.statusLabel}`, 'img/进行中');
  check('折叠行不出现状态文字', !itemMetrics.rowText.includes('进行中'));
  checkEqual('相关人员 12px', itemMetrics.peopleSize, '12px');
  check('相关人员行取发送者并去重', itemMetrics.peopleText.includes('相关人员：')
    && itemMetrics.peopleText.includes('群看板测试') && itemMetrics.peopleText.includes('群成员')
    && itemMetrics.peopleText.split('群看板测试').length === 2);
  check('doing 行带图标并显示完整文本', itemMetrics.doingText.includes('🔄') && itemMetrics.doingText.includes('交付'));
  checkEqual('doing 12px', itemMetrics.doingSize, '12px');
  const multiDoing = listItems.filter({ hasText: '多进行中事项' });
  const multiDoingMetrics = await multiDoing.locator('.board-row-doing').evaluate((node) => {
    const doingItems = [...node.querySelectorAll<HTMLElement>('.board-row-doing-item')];
    const style = getComputedStyle(node);
    return {
      text: node.textContent?.trim() ?? '',
      iconCount: node.querySelectorAll('.board-row-doing-icon').length,
      listDirection: getComputedStyle(node.querySelector<HTMLElement>('.board-row-doing-list')!).flexDirection,
      tops: doingItems.map((doingItem) => doingItem.getBoundingClientRect().top),
      texts: doingItems.map((doingItem) => doingItem.textContent?.trim() ?? ''),
      sizes: doingItems.map((doingItem) => getComputedStyle(doingItem).fontSize),
      whiteSpace: style.whiteSpace,
      overflow: style.overflow,
      overflowWrap: doingItems.length ? getComputedStyle(doingItems[0]!).overflowWrap : '',
    };
  });
  checkEqual('doing 每个 todo 独立节点', multiDoingMetrics.texts.length, 2);
  check('doing 保留一个刷新图标', multiDoingMetrics.iconCount === 1 && multiDoingMetrics.text.includes('🔄'));
  checkEqual('doing 列表纵向排列', multiDoingMetrics.listDirection, 'column');
  check('doing 每个 todo 各占一行', multiDoingMetrics.tops[0]! < multiDoingMetrics.tops[1]!);
  check('doing 不再用顿号合并为一行', !multiDoingMetrics.text.includes('、'));
  checkEqual('doing 两项文本完整显示', multiDoingMetrics.texts.join('|'),
    'C线：672步正式训练进行中（卡0）|补ThreatDefense对练与回归验证');
  checkEqual('doing 每项独立 12px', multiDoingMetrics.sizes.join('|'), '12px|12px');
  check('doing 行不裁切多行文本', multiDoingMetrics.whiteSpace !== 'nowrap' && multiDoingMetrics.overflow !== 'hidden');
  checkEqual('doing 长文本可折行', multiDoingMetrics.overflowWrap, 'anywhere');
  checkEqual('进度条 4px', Math.round(itemMetrics.barHeight), 4);
  checkEqual('折叠行内无 summary 节点', await page.locator('#board-pane .board-row .board-item-summary, #board-pane .board-row-summary').count(), 0);
  check('折叠行文本不含 summary', !itemMetrics.rowText.includes('等待确认后交付全部产物'));
  checkEqual('summary 只位于展开区', await item.locator('.board-item-body .board-item-summary').count(), 1);
  const paneText = await page.locator('#board-pane').innerText();
  check('折叠状态不展示 summary', ['等待确认后交付全部产物', '发布记录已归档', '已完成事项说明']
    .every((text) => !paneText.includes(text)));
  const noDoing = listItems.filter({ hasText: '整理发布记录' });
  checkEqual('没有 doing 时隐藏第 3 行', await noDoing.locator('.board-row-doing').count(), 0);
  const doneItem = listItems.filter({ hasText: '外部来源' });
  checkEqual('done 分区使用完成 icon', await doneItem.locator('.board-row-status').textContent(), '✓');
  checkEqual('done 状态 icon aria-label', await doneItem.locator('.board-row-status').getAttribute('aria-label'), '已完成');
  checkEqual('已完成事项默认进度 100%', await doneItem.getAttribute('data-progress-complete'), '1');
  checkEqual('成员发送者的相关人员行可见', await doneItem.locator('.board-row-people').isVisible(), true);
  const toggle = item.locator('.board-row-toggle');
  checkEqual('折叠行默认收起', await toggle.getAttribute('aria-expanded'), 'false');
  const bodyId = await toggle.getAttribute('aria-controls');
  check('折叠行 aria-controls 指向展开区', Boolean(bodyId)
    && await page.evaluate((id) => Boolean(document.getElementById(id)), bodyId!));
  const person = item.getByRole('button', { name: '引用 群成员 的最新来源消息' });
  checkEqual('相关人员姓名渲染为按钮', await item.locator('.board-person').count(), 2);
  const personMetrics = await person.evaluate((node) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--wx-link)';
    document.body.append(probe);
    const link = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(node);
    return { tag: node.tagName, type: node.getAttribute('type'), color: style.color, link,
      size: style.fontSize, cursor: style.cursor };
  });
  checkEqual('人员姓名是原生按钮', `${personMetrics.tag}/${personMetrics.type}`, 'BUTTON/button');
  checkEqual('人员姓名使用链接蓝', personMetrics.color, personMetrics.link);
  checkEqual('人员姓名沿用 12px', personMetrics.size, '12px');
  checkEqual('人员姓名可点击', personMetrics.cursor, 'pointer');
  await person.focus();
  checkEqual('人员按钮可聚焦', await person.evaluate((node) => document.activeElement === node), true);
  await page.keyboard.press('Enter');
  checkEqual('键盘引用人员不切换展开', await toggle.getAttribute('aria-expanded'), 'false');
  checkEqual('引用人员后输入框 @ 该人', await page.locator('#body').inputValue(), '@群成员 ');
  checkEqual('引用人员后显示来源 label', (await page.locator('#composer-reply > span').textContent())?.trim(),
    '引用 群成员：群任务 2');
  checkEqual('桌面引用人员不关闭看板', await page.locator('#board-pane').isVisible(), true);
  // 发送链路：引用状态随发送进入 reply_to，验证引用的就是该人最新来源。
  const messageCountBeforeQuote = (db.query('SELECT COUNT(*) n FROM messages WHERE room_id=?').get(roomId) as { n: number }).n;
  await page.locator('#body').fill('@群成员 补充');
  await page.locator('#send').click();
  await page.waitForFunction(() => (document.getElementById('body') as HTMLTextAreaElement | null)?.value === '');
  let quotedSend: { body: string; reply_to: string | null } | null = null;
  for (let attempt = 0; attempt < 40 && !quotedSend; attempt++) {
    quotedSend = db.query('SELECT body, reply_to FROM messages WHERE room_id=? ORDER BY created_seq DESC LIMIT 1')
      .get(roomId) as { body: string; reply_to: string | null } | null;
    if (!quotedSend) await Bun.sleep(50);
  }
  checkEqual('引用发送后 reply_to 指向最新来源', quotedSend?.reply_to, ids[2]);
  checkEqual('引用发送仍带 @ 正文', quotedSend?.body, '@群成员 补充');
  checkEqual('引用发送只新增一条消息', (db.query('SELECT COUNT(*) n FROM messages WHERE room_id=?').get(roomId) as { n: number }).n,
    messageCountBeforeQuote + 1);
  const headAfterQuoteSend = (db.query('SELECT head_seq FROM rooms WHERE room_id=?').get(roomId) as { head_seq: number }).head_seq;
  const itemBody = item.locator('.board-item-body');
  checkEqual('默认不显示展开区', await itemBody.isVisible(), false);
  await item.locator('.board-row-doing').click();
  checkEqual('点击整行（标题外区域）展开', await toggle.getAttribute('aria-expanded'), 'true');
  checkEqual('展开区可见', await itemBody.isVisible(), true);
  const summaryNode = itemBody.locator('.board-item-summary');
  checkEqual('展开区显示 summary', await summaryNode.count(), 1);
  checkEqual('展开区 summary 可见', await summaryNode.isVisible(), true);
  checkEqual('展开区 summary 完整文本', await summaryNode.textContent(),
    '等待确认后交付全部产物，包括发布记录、验收证据、截图与群内公告，确认后统一交付');
  const emptyItem = listItems.filter({ hasText: '无说明事项' });
  await emptyItem.locator('.board-row-toggle').click();
  checkEqual('空 summary 事项可展开', await emptyItem.locator('.board-item-body').isVisible(), true);
  checkEqual('空 summary 不渲染节点', await emptyItem.locator('.board-item-summary').count(), 0);
  const doneTodo = itemBody.locator('.board-todo[data-state="done"]');
  const doingTodo = itemBody.locator('.board-todo[data-state="doing"]');
  checkEqual('done todo 仍保留在展开区', await doneTodo.count(), 1);
  checkEqual('done todo 默认隐藏', await doneTodo.isVisible(), false);
  checkEqual('doing todo 展开后显示', await doingTodo.isVisible(), true);
  const doneToggle = itemBody.getByRole('button', { name: '已完成 1', exact: true });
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
  const metaMetrics = await page.evaluate(() => {
    const probe = (token: string) => {
      const node = document.createElement('span');
      node.style.color = `var(${token})`;
      document.body.append(node);
      const color = getComputedStyle(node).color;
      node.remove();
      return color;
    };
    const findItem = (title: string) => [...document.querySelectorAll<HTMLElement>('#board-pane .board-item')]
      .find((node) => node.textContent?.includes(title))!;
    const progressOf = (title: string) => {
      const node = findItem(title);
      const bar = node.querySelector<HTMLElement>('.board-progress')!;
      const fill = node.querySelector<HTMLElement>('.board-progress-fill')!;
      return {
        color: getComputedStyle(fill).backgroundColor,
        ratio: fill.getBoundingClientRect().width / bar.getBoundingClientRect().width,
        value: node.querySelector<HTMLElement>('[role="progressbar"]')!.getAttribute('aria-valuenow'),
      };
    };
    const itemNode = findItem('确认群交付');
    const next = itemNode.querySelector<HTMLElement>('.board-item-next')!;
    const meta = [...itemNode.querySelectorAll<HTMLElement>('.board-item-meta')].map((node) => node.textContent);
    const summary = itemNode.querySelector<HTMLElement>('.board-item-summary')!;
    const summaryStyle = getComputedStyle(summary);
    const firstTodos = itemNode.querySelector<HTMLElement>('.board-todos')!;
    return {
      active: probe('--wx-green'),
      complete: probe('--lenso-status-success-fill'),
      muted: probe('--wx-muted'),
      link: probe('--wx-link'),
      nextColor: getComputedStyle(next).color,
      nextSize: getComputedStyle(next).fontSize,
      nextText: next.textContent,
      summarySize: summaryStyle.fontSize,
      summaryLineHeight: summaryStyle.lineHeight,
      summaryColor: summaryStyle.color,
      summaryBeforeTodos: Boolean(summary.compareDocumentPosition(firstTodos) & Node.DOCUMENT_POSITION_FOLLOWING),
      summaryBeforeNext: Boolean(summary.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING),
      peopleColor: getComputedStyle(itemNode.querySelector<HTMLElement>('.board-row-people')!).color,
      doingColor: getComputedStyle(itemNode.querySelector<HTMLElement>('.board-row-doing')!).color,
      text: probe('--wx-text'),
      meta,
      half: progressOf('确认群交付'),
      full: progressOf('整理发布记录'),
    };
  });
  checkEqual('100% 进度条 computed 背景为语义绿', metaMetrics.full.color, metaMetrics.complete);
  checkEqual('未完成进度条保持现有颜色', metaMetrics.half.color, metaMetrics.active);
  check('完成与未完成进度颜色不同', metaMetrics.full.color !== metaMetrics.half.color);
  checkEqual('50% 进度值', metaMetrics.half.value, '50');
  checkEqual('100% 进度值', metaMetrics.full.value, '100');
  check('50% 填充半宽', Math.abs(metaMetrics.half.ratio - 0.5) < 0.05);
  check('100% 填充满宽', metaMetrics.full.ratio > 0.99);
  checkEqual('下一步灰色小字 12px', metaMetrics.nextSize, '12px');
  checkEqual('展开区 summary 12px', metaMetrics.summarySize, '12px');
  checkEqual('展开区 summary 行高 1.4', metaMetrics.summaryLineHeight, '16.8px');
  checkEqual('展开区 summary 使用 muted 灰色', metaMetrics.summaryColor, metaMetrics.muted);
  check('summary 位于 todo/下一步之前', metaMetrics.summaryBeforeTodos && metaMetrics.summaryBeforeNext);
  checkEqual('下一步使用 muted 灰色', metaMetrics.nextColor, metaMetrics.muted);
  checkEqual('下一步显示内容', metaMetrics.nextText, '下一步：复核交付清单');
  checkEqual('等待与截止灰色小字', metaMetrics.meta.join('|'), '等待：群成员|本周五');
  checkEqual('相关人员使用 muted 灰色', metaMetrics.peopleColor, metaMetrics.muted);
  checkEqual('doing 行使用正文色', metaMetrics.doingColor, metaMetrics.text);
  checkEqual('50% 未标记完成态', await item.getAttribute('data-progress-complete'), null);
  checkEqual('100% 标记完成态', await listItems.filter({ hasText: '整理发布记录' }).getAttribute('data-progress-complete'), '1');
  check('成员发送者显示姓名', (await doneItem.locator('.board-row-people').textContent())?.includes('群成员') === true);
  db.prepare("UPDATE room_members SET status='left' WHERE room_id=? AND actor_id=?").run(roomId, agent.actor_id);
  const afterLeave = await rawTool<RoomBoardResult>(token, 'network_room_board_get', { room_id: roomId });
  checkEqual('来源发送者离开后 MCP people 为空', afterLeave.items.find((boardItem) => boardItem.title === '外部来源')?.people.length, 0);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await doneItem.locator('.board-row-people').waitFor({ state: 'hidden' });
  await doneItem.waitFor({ state: 'visible' });
  checkEqual('来源发送者离开后事项仍显示', await doneItem.isVisible(), true);
  check('非当前群成员不显示在相关人员行', true);
  checkEqual('无归档按钮', await page.locator('#board-pane').getByRole('button', { name: '归档', exact: true }).count(), 0);
  const humanTools = await page.locator('#board-pane input, #board-pane select').count();
  checkEqual('无 todo/列编辑控件', humanTools, 0);
  const unauthorized = await fetch(`${server.base}/mcp`, { method: 'POST', headers: {
    'content-type': 'application/json', accept: 'application/json', 'mcp-protocol-version': '2026-07-28',
    'mcp-method': 'tools/call', authorization: `Bearer ${token}`,
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 'readonly', method: 'tools/call', params: { name: 'network_room_board_commit', arguments: body } }) });
  const denied = await unauthorized.json() as { error?: unknown; result?: { isError?: boolean } };
  check('人类 HTTP 写入拒绝（不暴露秘书工具）', Boolean(denied.error || denied.result?.isError));
  checkEqual('群看板更新不推进 head', (db.query('SELECT head_seq FROM rooms WHERE room_id=?').get(roomId) as { head_seq: number }).head_seq, headAfterQuoteSend);
  // 左缘手柄：向左变宽、向右变窄，可突破 440 默认上限；键盘每次 10px。
  const resizer = page.locator('#board-resizer');
  const boardWidth = () => page.locator('#board-pane').evaluate((node) => node.getBoundingClientRect().width);
  const waitBoardWidth = (expected: number) => page.waitForFunction(
    (target) => Math.abs(document.querySelector<HTMLElement>('#board-pane')!.getBoundingClientRect().width - target) < 1,
    expected,
  );
  const dragResizer = async (deltaX: number) => {
    const box = await resizer.boundingBox();
    if (!box) throw new Error('board-resizer 不可见');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + deltaX, y, { steps: 8 });
    await page.mouse.up();
  };
  checkEqual('看板左缘 resizer 可见', await resizer.isVisible(), true);
  checkEqual('board-resizer 是 separator', await resizer.getAttribute('role'), 'separator');
  checkEqual('board-resizer 纵向', await resizer.getAttribute('aria-orientation'), 'vertical');
  checkEqual('board-resizer aria-label', await resizer.getAttribute('aria-label'), '调整群看板宽度');
  checkEqual('board-resizer aria-controls', await resizer.getAttribute('aria-controls'), 'board-pane');
  checkEqual('board-resizer aria-valuemin', await resizer.getAttribute('aria-valuemin'), '280');
  check('board-resizer 上限突破 440', Number(await resizer.getAttribute('aria-valuemax')) > 440);
  const startWidth = await boardWidth();
  await dragResizer(-100);
  await waitBoardWidth(startWidth + 100);
  const widened = await boardWidth();
  check('向左拖动看板变宽', widened >= startWidth + 90);
  check('拖拽突破 440 默认上限', widened > 500);
  checkEqual('拖宽后 aria-valuenow 同步', await resizer.getAttribute('aria-valuenow'), String(Math.round(widened)));
  check('拖宽后聊天区仍可用', await page.locator('.chat-pane')
    .evaluate((node) => node.getBoundingClientRect().width >= 320));
  await dragResizer(100);
  await waitBoardWidth(startWidth);
  const narrowed = await boardWidth();
  check('向右拖动看板变窄', narrowed < widened);
  await resizer.focus();
  await page.keyboard.press('ArrowLeft');
  await waitBoardWidth(narrowed + 10);
  const keyWide = await boardWidth();
  check('键盘 ArrowLeft 加宽约 10px', Math.abs(keyWide - narrowed - 10) <= 1);
  checkEqual('键盘加宽后 aria-valuenow 同步', await resizer.getAttribute('aria-valuenow'), String(Math.round(keyWide)));
  await page.keyboard.press('ArrowRight');
  await waitBoardWidth(narrowed);
  const keyNarrow = await boardWidth();
  check('键盘 ArrowRight 收窄约 10px', Math.abs(keyWide - keyNarrow - 10) <= 1);
  checkEqual('键盘收窄后 aria-valuenow 同步', await resizer.getAttribute('aria-valuenow'), String(Math.round(keyNarrow)));
  // 压到最小宽度，验证长名“相关人员”换行而不是省略。
  await dragResizer(200);
  await waitBoardWidth(280);
  const wrapItem = listItems.filter({ hasText: '人员换行事项' });
  const wrapNode = wrapItem.locator('.board-row-people');
  checkEqual('人员换行事项渲染相关人员行', await wrapNode.isVisible(), true);
  check('人员行包含完整长名', (await wrapNode.textContent())?.includes('19曙光服务器上的Metalnfer总管') === true);
  const wrapMetrics = await wrapNode.evaluate((node) => {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const buttons = [...node.querySelectorAll<HTMLElement>('.board-person')];
    return {
      whiteSpace: style.whiteSpace,
      overflow: style.overflow,
      textOverflow: style.textOverflow,
      overflowWrap: style.overflowWrap,
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      height: rect.height,
      lineHeight: Number.parseFloat(style.lineHeight),
      text: node.textContent?.trim() ?? '',
      buttonsWrap: buttons.every((button) => getComputedStyle(button).whiteSpace !== 'nowrap'),
      buttonsInside: buttons.every((button) => button.getBoundingClientRect().right <= rect.right + 0.5),
    };
  });
  check('人员行不再单行省略', wrapMetrics.whiteSpace !== 'nowrap' && wrapMetrics.overflow !== 'hidden'
    && wrapMetrics.textOverflow !== 'ellipsis');
  checkEqual('人员长名可折行', wrapMetrics.overflowWrap, 'anywhere');
  check('人员行无横向溢出', wrapMetrics.scrollWidth <= wrapMetrics.clientWidth + 1);
  check('人员行高于单行', wrapMetrics.height > wrapMetrics.lineHeight + 0.1);
  check('人员姓名按钮可换行且不溢出', wrapMetrics.buttonsWrap && wrapMetrics.buttonsInside);
  checkEqual('压缩后看板无横向溢出', await page.locator('#board-pane')
    .evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
  for (const width of [900, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('#board-toggle').click();
    await page.locator('#board-pane').waitFor({ state: 'visible' });
    if (width === 900) {
      checkEqual('900px 看板 resizer 可见', await page.locator('#board-resizer').isVisible(), true);
    } else {
      checkEqual('390px 看板 resizer 不可见', await page.locator('#board-resizer:visible').count(), 0);
    }
    if (width === 390) {
      const mobileItem = page.locator('#board-pane .board-item').filter({ hasText: '确认群交付' });
      await mobileItem.locator('.board-row-toggle').click();
      await mobileItem.locator('.board-done-toggle').click();
    }
    checkEqual(`${width}px 无横向溢出`, await page.locator('#board-pane').evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
    checkEqual(`${width}px 内容区无横向溢出`, await page.locator('#board-pane .board-content')
      .evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
    const rowHeight = await page.locator('#board-pane .board-row').first().evaluate((node) => node.getBoundingClientRect().height);
    check(`${width}px 折叠行热区至少 44px`, rowHeight >= 44);
    if (width === 390) {
      checkEqual('移动端只显示群看板单栏', await page.locator('.chat-pane').isVisible(), false);
      const mobileItem = page.locator('#board-pane .board-item').filter({ hasText: '确认群交付' });
      await mobileItem.locator('.board-person').first().click();
      await page.locator('#board-pane').waitFor({ state: 'hidden' });
      checkEqual('移动端引用人员后看板关闭', await page.locator('#board-pane').isVisible(), false);
      checkEqual('移动端引用人员后聊天区恢复', await page.locator('.chat-pane').isVisible(), true);
      await page.waitForFunction(() => document.activeElement?.id === 'body');
      check('移动端引用人员后聚焦输入框', true);
      // Agent 已离开，此时只剩本人；Composer 不自 @ 自己，引用 label 仍可见。
      checkEqual('移动端引用人员后输入框不重复 @ 自己', await page.locator('#body').inputValue(), '');
      checkEqual('移动端引用人员后显示来源 label', (await page.locator('#composer-reply > span').textContent())?.trim(),
        '引用 群看板测试：群任务 0');
      // 保留原有关闭按钮覆盖：重新打开再关闭。
      await page.locator('#board-toggle').click();
      await page.locator('#board-pane').waitFor({ state: 'visible' });
      await page.locator('#board-close').click();
    } else {
      await page.keyboard.press('Escape');
    }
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
  checkEqual('读取失败不展示旧列表', await page.getByText('确认群交付', { exact: true }).count(), 0);
  await page.unroute('**/mcp');
  // 后台刷新可能已替换错误态，只有重试入口仍在时点击；恢复结果由下方断言验证。
  const retry = page.getByRole('button', { name: '重试', exact: true });
  if (await retry.isVisible()) await retry.click({ force: true }).catch(() => {});
  await page.getByText('确认群交付', { exact: true }).waitFor();
  check('错误可重试恢复', true);
  db.close();
  await context.close();
  checkEqual('浏览器无未捕获异常', errors.length, 0);
  console.log(`群看板网页验收通过：${checksPassed()} 项`);
} finally {
  await browser.close();
  await server.stop();
}
