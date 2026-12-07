/**
 * 三段式布局阶段 1 网页验收。
 *
 * 覆盖：中间会话 Tab（打开/切换/刷新/关闭顺序/未读/单订阅）、右栏
 * 群看板/资料库/成员三 Tab、direct 回退、保持挂载、旧键迁移、1199/1200
 * 断点与移动端单栏。只使用隔离实例与真实 Chromium。
 *
 * 运行前需要 `bun run build:web`；`bun run test:workspace-web` 已包含构建。
 */
import { chromium, type Browser, type Page } from 'playwright';

import { check, checkEqual, checksPassed } from './lib/harness';
import { makeContext, rawTool, startServer } from './lib/web-test-fixture';

interface Actor {
  actor_id: string;
  name: string;
}

interface RoomRef {
  room_id: string;
}

interface RoomDetail {
  room: RoomRef;
  members: { actor_id: string; name: string; role: string }[];
}

function requestId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
}

async function waitRoom(page: Page, roomId: string, title: string): Promise<void> {
  await page.waitForFunction(
    ({ id, expected }) =>
      window.location.pathname === `/c/${id}` &&
      document.getElementById('title')?.textContent === expected &&
      document.getElementById('chat-body')?.getAttribute('aria-busy') === 'false',
    { id: roomId, expected: title },
  );
}

async function openRoom(page: Page, base: string, roomId: string, title: string): Promise<void> {
  await page.goto(`${base}/c/${encodeURIComponent(roomId)}`);
  await waitRoom(page, roomId, title);
}

function tab(page: Page, roomId: string) {
  return page.locator(`#room-tabs [data-room-tab-id="${roomId}"]`);
}

async function tabCount(page: Page): Promise<number> {
  return page.locator('#room-tabs .room-tab').count();
}

async function desktopTabs(
  browser: Browser,
  base: string,
  token: string,
  groupA: RoomRef,
  groupB: RoomRef,
  agentToken: string,
  agent: Actor,
  errors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    token,
    { width: 1280, height: 800 },
    errors,
  );
  await page.addInitScript(() => {
    localStorage.setItem('agent-network-room-filter', 'group');
  });
  try {
    await openRoom(page, base, groupA.room_id, '三窗格 A');
    checkEqual('首个会话自动打开一个 Tab', await tabCount(page), 1);
    checkEqual(
      '当前 Tab aria-current=page',
      await tab(page, groupA.room_id).locator('a').getAttribute('aria-current'),
      'page',
    );

    await page.locator(`#room-list [data-room-id="${groupB.room_id}"]`).click();
    await waitRoom(page, groupB.room_id, '三窗格 B');
    checkEqual('打开第二个会话后两个 Tab', await tabCount(page), 2);
    const tabOrder = await page.locator('#room-tabs .room-tab').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-room-tab-id')),
    );
    check(
      '新会话 Tab 保持打开顺序',
      JSON.stringify(tabOrder) === JSON.stringify([groupA.room_id, groupB.room_id]),
      tabOrder,
    );
    checkEqual(
      '激活 Tab 与 URL 一致',
      await page.locator('#room-tabs .room-tab-link[aria-current="page"]').getAttribute('href'),
      `/c/${groupB.room_id}`,
    );

    await page.reload();
    await waitRoom(page, groupB.room_id, '三窗格 B');
    checkEqual('刷新后 Tab 集合保留', await tabCount(page), 2);
    checkEqual(
      '刷新后激活 Tab 保留',
      await tab(page, groupB.room_id).locator('a').getAttribute('aria-current'),
      'page',
    );

    const listens = (await page.evaluate(`(() => (window.__mcpCalls || []).filter(
      function (call) { return call.method === 'subscriptions/listen'; }).length)()`)) as number;
    checkEqual('打开多个 Tab 仍只有一条 subscriptions/listen', listens, 1);

    // 切到 A，让 B 在后台；Agent 给 B 发消息后 B 的 Tab 出现未读点。
    await tab(page, groupA.room_id).locator('a').click();
    await waitRoom(page, groupA.room_id, '三窗格 A');
    await rawTool(agentToken, 'network_message_send', {
      request_id: requestId('tab_unread'),
      client_message_id: crypto.randomUUID(),
      room_id: groupB.room_id,
      body: `后台未读 ${crypto.randomUUID().slice(0, 6)}`,
      invoke: [],
    });
    await page.locator(`#room-tabs [data-room-tab-id="${groupB.room_id}"] .room-tab-unread`).waitFor({
      state: 'visible',
      timeout: 15_000,
    });
    check('后台会话 Tab 显示未读点', true);

    await tab(page, groupB.room_id).locator('a').click();
    await waitRoom(page, groupB.room_id, '三窗格 B');
    await page
      .locator(`#room-tabs [data-room-tab-id="${groupB.room_id}"] .room-tab-unread`)
      .waitFor({ state: 'hidden', timeout: 15_000 });
    check('读取后 Tab 未读点消失', true);

    const closeLabel = await tab(page, groupB.room_id).locator('button').getAttribute('aria-label');
    check('关闭按钮有可读标签', Boolean(closeLabel?.includes('关闭会话')), closeLabel);

    // 右栏默认资料库，三 Tab 互斥；保持 FilesPane 节点挂载。
    await page.locator('#workspace-tab-files[aria-selected="true"]').waitFor({ state: 'visible' });
    await page.locator('#files-pane').waitFor({ state: 'visible' });
    check('右栏默认资料库', true);
    await page.evaluate(() => {
      (window as unknown as { __filesPane: Element | null }).__filesPane =
        document.querySelector('#files-pane');
    });

    await page.locator('#workspace-tab-board').click();
    await page.locator('#board-pane').waitFor({ state: 'visible' });
    checkEqual('切到群看板', await page.locator('#board-pane').isVisible(), true);
    checkEqual('资料库面板隐藏但保持挂载', await page.locator('#files-pane').isVisible(), false);
    await page.locator('#workspace-tab-files').click();
    await page.locator('#files-pane').waitFor({ state: 'visible' });
    check(
      '切回资料库复用同一 DOM 节点',
      (await page.evaluate(
        () =>
          (window as unknown as { __filesPane: Element | null }).__filesPane ===
          document.querySelector('#files-pane'),
      )) as boolean,
    );

    await page.locator('#files-input').setInputFiles({
      name: 'tabs-preview.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 三窗格\n\n资料库预览。'),
    });
    await page.getByText('tabs-preview.md', { exact: true }).first().waitFor({ timeout: 15_000 });
    const fileRow = page.locator('#files-list .file-item').filter({ hasText: 'tabs-preview.md' });
    await fileRow.getByRole('button', { name: '预览', exact: true }).click();
    await page.locator('#file-preview-pane').waitFor({ state: 'visible' });
    await page.locator('#file-preview-fullscreen').click();
    await page.locator('#files-pane.files-pane-fullscreen').waitFor({ state: 'attached' });
    checkEqual(
      '全屏预览隐藏工作区 Tab',
      await page.locator('#files-pane .workspace-tabs').evaluate(
        (node) => getComputedStyle(node).display,
      ),
      'none',
    );
    await page.locator('#file-preview-fullscreen').click();
    await page.locator('#file-preview-back').click();
    await page.locator('#file-preview-pane').waitFor({ state: 'hidden' });

    await page.locator('#workspace-tab-members').click();
    await page.locator('#members-pane').waitFor({ state: 'visible' });
    checkEqual(
      '成员面板显示群成员',
      await page.locator('#members-roster .members-row').count(),
      2,
    );
    check(
      '成员面板显示 Agent 标识',
      (await page.locator('#members-roster').textContent())?.includes(agent.name) === true,
    );
    await page.locator('#members-manage').click();
    await page.locator('#members-modal').waitFor({ state: 'visible' });
    check('管理成员仍打开原 MembersDialog', true);
    await page.locator('#members-close').click();
    await page.locator('#members-modal').waitFor({ state: 'hidden' });

    // direct 只有资料库；回到 group 恢复上次成员 Tab。
    await page.locator('#room-filter-agent').click();
    await page.locator(`#room-list [data-room-id]`).first().waitFor({ state: 'visible' });
    const directId = await page
      .locator('#room-list [data-room-id]')
      .first()
      .getAttribute('data-room-id');
    await page.locator(`#room-list [data-room-id="${directId}"]`).click();
    await waitRoom(page, directId!, agent.name);
    checkEqual('direct 只有资料库 Tab', await page.locator('#files-pane .workspace-tab').count(), 1);
    checkEqual('direct 不出现群看板 Tab', await page.locator('#workspace-tab-board').count(), 0);
    checkEqual('direct 不出现成员 Tab', await page.locator('#workspace-tab-members').count(), 0);
    await page.locator('#room-filter-group').click();
    await page.locator(`#room-list [data-room-id="${groupA.room_id}"]`).click();
    await waitRoom(page, groupA.room_id, '三窗格 A');
    checkEqual(
      '回到 group 恢复上次成员 Tab',
      await page.locator('#workspace-tab-members').getAttribute('aria-selected'),
      'true',
    );
    checkEqual('成员面板恢复可见', await page.locator('#members-pane').isVisible(), true);

    // 中键关闭后台 Tab：不导航、不切换当前会话。
    await tab(page, groupB.room_id).locator('a').click({ button: 'middle' });
    await page.waitForTimeout(200);
    checkEqual('中键关闭后台 Tab', await tabCount(page), 2);
    checkEqual(
      '中键关闭后台 Tab 不导航',
      new URL(page.url()).pathname,
      `/c/${groupA.room_id}`,
    );

    // 键盘箭头与组合焦点。
    await page.locator('#workspace-tab-members').focus();
    await page.keyboard.press('ArrowRight');
    checkEqual(
      'Tablist 右箭头切回群看板',
      await page.locator('#workspace-tab-board').getAttribute('aria-selected'),
      'true',
    );
    checkEqual('切 Tab 后焦点跟随', await page.evaluate(() => document.activeElement?.id), 'workspace-tab-board');

    // resizer 仍可拖：向左加宽约 40px。
    await page.locator('#workspace-tab-files').click();
    await page.locator('#files-pane').waitFor({ state: 'visible' });
    const before = await page
      .locator('#files-pane')
      .evaluate((node) => node.getBoundingClientRect().width);
    const handle = await page.locator('#files-resizer').boundingBox();
    if (!handle) throw new Error('files-resizer 不可见');
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 - 40, handle.y + handle.height / 2, {
      steps: 6,
    });
    await page.mouse.up();
    await page.waitForFunction(
      (width) =>
        (document.querySelector<HTMLElement>('#files-pane')?.getBoundingClientRect().width ?? 0) >
        width + 20,
      before,
    );
    check('资料库 resizer 仍可拖宽', true);

    // 1199 无中间 Tab；1200 恢复；无横向溢出。
    await page.setViewportSize({ width: 1199, height: 800 });
    await page.waitForFunction(() => !document.querySelector('#room-tabs'));
    checkEqual('1199 不显示中间会话 Tab', await page.locator('#room-tabs').count(), 0);
    await page.setViewportSize({ width: 1200, height: 600 });
    await page.waitForFunction(() => Boolean(document.querySelector('#room-tabs')));
    checkEqual('1200 显示中间会话 Tab', await page.locator('#room-tabs').count(), 1);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    check('1200×600 无横向溢出', overflow <= 1, overflow);

    // 关闭当前 Tab -> 右邻；焦点跟随新 Tab；逐个关闭到首页。
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitRoom(page, groupA.room_id, '三窗格 A');
    await tab(page, groupA.room_id).locator('button').click();
    await page.waitForURL(`**/c/${directId}`);
    checkEqual('关闭当前 Tab 跳到右邻 Tab', await tabCount(page), 1);
    await page.waitForFunction(
      (id) =>
        document.activeElement?.closest('[data-room-tab-id]')?.getAttribute('data-room-tab-id') ===
        id,
      directId,
    );
    check('关闭当前 Tab 后焦点落到相邻 Tab', true);
    await tab(page, directId!).locator('button').click();
    await page.waitForURL((url) => url.pathname === '/');
    checkEqual('关闭最后一个 Tab 回到首页', new URL(page.url()).pathname, '/');
    checkEqual('首页不渲染 Tab 条', await page.locator('#room-tabs').count(), 0);
    checkEqual('首页不渲染右栏', await page.locator('#files-pane').count(), 0);
  } finally {
    await context.close();
  }
}

async function legacyPreference(
  browser: Browser,
  base: string,
  token: string,
  roomId: string,
  storage: Record<string, string>,
  errors: string[],
): Promise<{ files: boolean; board: boolean }> {
  const { context, page } = await makeContext(
    browser,
    token,
    { width: 1280, height: 800 },
    errors,
  );
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, storage);
  try {
    await openRoom(page, base, roomId, '三窗格 A');
    await page.waitForTimeout(300);
    return {
      files: await page.locator('#files-pane').isVisible(),
      board: await page.locator('#board-pane').isVisible(),
    };
  } finally {
    await context.close();
  }
}

async function mobileFlow(
  browser: Browser,
  base: string,
  token: string,
  roomId: string,
  errors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    token,
    { width: 390, height: 844 },
    errors,
  );
  try {
    await openRoom(page, base, roomId, '三窗格 A');
    checkEqual('390 不渲染中间会话 Tab', await page.locator('#room-tabs').count(), 0);
    checkEqual('390 默认不弹右栏', await page.locator('#files-pane').isVisible(), false);
    await page.locator('#files-toggle').click();
    await page.locator('#files-pane').waitFor({ state: 'visible' });
    checkEqual(
      '390 文件全屏页仍可用',
      await page.locator('#files-pane').evaluate((node) => getComputedStyle(node).position),
      'fixed',
    );
    const tabsDisplay = await page
      .locator('#files-pane .workspace-tabs')
      .evaluate((node) => getComputedStyle(node).display);
    checkEqual('390 隐藏右栏 Tab 条', tabsDisplay, 'none');
    await page.locator('#files-close').click();
    await page.locator('#files-pane').waitFor({ state: 'hidden' });
    checkEqual('关闭文件全屏页', await page.locator('#files-pane').isVisible(), false);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    check('390 无横向溢出', overflow <= 1, overflow);
    checkEqual('390 聊天区仍单栏', await page.locator('.sidebar').isVisible(), false);
  } finally {
    await context.close();
  }
}

const server = await startServer();
process.env.AGENTNET_URL = server.base;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
});
const errors: string[] = [];
const humanToken = crypto.randomUUID();
try {
  await rawTool<Actor>(humanToken, 'network_register', {
    request_id: requestId('workspace_reg'),
    kind: 'human',
    name: '三窗格用户',
  });
  const agent = await rawTool<Actor & { token: string }>(humanToken, 'network_agent_create', {
    request_id: requestId('workspace_agent'),
    name: '三窗格助手',
  });
  const groupA = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('workspace_group'),
    kind: 'group',
    title: '三窗格 A',
    members: [agent.actor_id],
  });
  const groupB = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('workspace_group'),
    kind: 'group',
    title: '三窗格 B',
    members: [agent.actor_id],
  });
  const direct = await rawTool<RoomDetail>(humanToken, 'network_room_create', {
    request_id: requestId('workspace_direct'),
    kind: 'direct',
    members: [agent.actor_id],
  });
  checkEqual('测试群 A 成员数', groupA.members.length, 2);
  checkEqual('测试群 B 成员数', groupB.members.length, 2);
  check('测试单聊已创建', Boolean(direct.room.room_id));

  await desktopTabs(
    browser,
    server.base,
    humanToken,
    groupA.room,
    groupB.room,
    agent.token,
    agent,
    errors,
  );

  const closed = await legacyPreference(
    browser,
    server.base,
    humanToken,
    groupA.room.room_id,
    { 'agent-network-files-open': '0' },
    errors,
  );
  checkEqual('旧键 files-open=0 桌面右栏关闭', closed.files || closed.board, false);

  const filesOpen = await legacyPreference(
    browser,
    server.base,
    humanToken,
    groupA.room.room_id,
    { 'agent-network-files-open': '1' },
    errors,
  );
  checkEqual('旧键 files-open=1 恢复资料库', filesOpen.files, true);
  checkEqual('files-open=1 不显示看板', filesOpen.board, false);

  const boardOpen = await legacyPreference(
    browser,
    server.base,
    humanToken,
    groupA.room.room_id,
    { 'agent-network-board-open': '1' },
    errors,
  );
  checkEqual('旧键 board-open=1 恢复群看板', boardOpen.board, true);
  checkEqual('board-open=1 不显示资料库', boardOpen.files, false);

  await mobileFlow(browser, server.base, humanToken, groupA.room.room_id, errors);
} finally {
  await browser.close();
  await server.stop();
}
checkEqual('浏览器无脚本错误', errors.length, 0);
console.log(`\n三段式阶段 1 网页验收通过：${checksPassed()} 项`);
