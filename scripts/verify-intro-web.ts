/**
 * 自我介绍网页验收：侧栏、direct 标题/菜单、群成员与移动端。
 *
 * 只使用真实临时服务 + Playwright，不替换业务响应；唯一的故障注入是
 * `network_intro_update` 的服务端权限错误，用于验证错误提示与只读回退。
 *
 * 运行前需要 `bun run build:web`；`bun run test:intro-web` 已包含构建。
 */
import { chromium, type Page } from 'playwright';

import { check, checkEqual, checksPassed } from './lib/harness';
import { makeContext, rawTool, startServer } from './lib/web-test-fixture';

interface RoomDetail {
  room: { room_id: string; kind: string; title: string };
  members: { actor_id: string; name: string; kind: string }[];
}

interface Actor {
  actor_id: string;
  name: string;
}

interface CreatedAgent extends Actor {
  token: string;
}

interface IntroView {
  actor_id: string;
  department: string;
  agent_function: string;
  owner: { name: string } | null;
  can_edit: boolean;
  owned_agents: { actor_id: string; name: string }[];
}

function requestId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
}

async function befriend(aToken: string, bToken: string, b: Actor): Promise<void> {
  const requested = await rawTool<{
    status: string;
    request: { contact_request_id: string } | null;
  }>(aToken, 'network_contact_request', {
    request_id: requestId('intro_contact'),
    actor_id: b.actor_id,
  });
  if (requested.status === 'accepted') return;
  if (!requested.request) throw new Error(`好友申请未进入 pending: ${requested.status}`);
  await rawTool(bToken, 'network_contact_request_respond', {
    request_id: requestId('intro_accept'),
    contact_request_id: requested.request.contact_request_id,
    action: 'accept',
  });
}

async function openRoom(page: Page, base: string, room: RoomDetail, title: string): Promise<void> {
  await page.goto(`${base}/c/${encodeURIComponent(room.room.room_id)}`);
  await page.waitForURL(`**/c/${room.room.room_id}`);
  await page.waitForFunction(
    `document.getElementById('title')?.textContent === ${JSON.stringify(title)} &&
     document.getElementById('chat-body')?.getAttribute('aria-busy') === 'false'`,
  );
}

async function openIntroByTitle(page: Page): Promise<void> {
  await page.locator('#title .chat-title-link').click();
  await page.locator('#actor-intro-dialog').waitFor({ state: 'visible' });
}

async function introText(page: Page, selector: string): Promise<string> {
  return ((await page.locator(selector).textContent()) ?? '').trim();
}

async function closeIntroWithEscape(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.locator('#actor-intro-dialog').waitFor({ state: 'hidden' });
}

async function openMemberIntro(page: Page, name: string): Promise<void> {
  await page.locator('#members-button').click();
  await page.locator('#members-modal').waitFor({ state: 'visible' });
  const row = page.locator('#members-current .member-roster-item', { hasText: name });
  await row.waitFor();
  await row.locator('.member-intro-action').click();
  await page.locator('#members-modal').waitFor({ state: 'hidden' });
  await page.locator('#actor-intro-dialog').waitFor({ state: 'visible' });
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface ActionRowLayout {
  sidebar: Box;
  account: Box;
  actions: Box;
  entry: Box & { text: string };
  nameRow: Box;
  buttonCount: number;
  overlaps: number;
  documentWidth: number;
  viewport: number;
}

/** 读取账号操作行的几何信息：入口文案、是否溢出、按钮是否互相遮挡。 */
async function measureActionRow(page: Page): Promise<ActionRowLayout | null> {
  return await page.evaluate(`(() => {
    const sidebar = document.getElementById('sidebar');
    const account = document.getElementById('account');
    const actions = document.querySelector('.account-actions');
    const entry = document.getElementById('account-intro');
    const nameRow = document.querySelector('.account-name-row');
    if (!sidebar || !account || !actions || !entry || !nameRow) return null;
    const box = (node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
        width: rect.width, height: rect.height };
    };
    const buttons = Array.from(actions.querySelectorAll('button'))
      .filter((node) => !node.hidden && box(node).width > 0)
      .map((node) => ({ id: node.id, ...box(node) }));
    let overlaps = 0;
    for (let i = 0; i < buttons.length; i += 1) {
      for (let j = i + 1; j < buttons.length; j += 1) {
        const a = buttons[i];
        const b = buttons[j];
        const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (width > 0.5 && height > 0.5) overlaps += 1;
      }
    }
    return {
      sidebar: box(sidebar),
      account: box(account),
      actions: box(actions),
      entry: { ...box(entry), text: (entry.textContent || '').trim() },
      nameRow: box(nameRow),
      buttonCount: buttons.length,
      overlaps,
      documentWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    };
  })()`) as ActionRowLayout | null;
}

async function desktopFlow(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  base: string,
  viewerToken: string,
  viewer: Actor,
  peer: Actor,
  agent: Actor,
  directPeer: RoomDetail,
  directAgent: RoomDetail,
  group: RoomDetail,
  errors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    viewerToken,
    { width: 1280, height: 800 },
    errors,
  );
  try {
    await page.goto(`${base}/`);
    const entry = page.locator('#account-intro');
    await entry.waitFor({ state: 'visible' });
    checkEqual('侧栏介绍入口显示可见文案', (await entry.textContent() ?? '').trim(), '我的介绍');
    checkEqual(
      '侧栏介绍入口可访问名称来自可见文案',
      await page.locator('.account-actions').getByRole('button', { name: '我的介绍', exact: true }).count(),
      1,
    );
    checkEqual('侧栏介绍入口不依赖 aria-label', await entry.getAttribute('aria-label'), null);
    checkEqual('侧栏介绍入口声明对话框语义', await entry.getAttribute('aria-haspopup'), 'dialog');
    checkEqual('侧栏介绍入口关联资料弹窗', await entry.getAttribute('aria-controls'), 'actor-intro-dialog');
    checkEqual('侧栏介绍入口唯一', await page.locator('#account-intro').count(), 1);
    check(
      '侧栏介绍入口位于操作行而非名称行',
      await page.evaluate(`(() => {
        const button = document.getElementById('account-intro');
        return Boolean(button && button.closest('.account-actions') && !button.closest('.account-name-row'));
      })()`),
    );
    await entry.click();
    await page.locator('#actor-intro-dialog').waitFor({ state: 'visible' });

    checkEqual('侧栏资料卡显示本人', await introText(page, '#actor-intro-name'), viewer.name);
    checkEqual('侧栏资料卡显示部门', await introText(page, '#actor-intro-field'), '研发');
    check(
      '本人资料卡显示编辑入口',
      (await page.locator('#actor-intro-edit').count()) === 1,
    );
    checkEqual(
      '本人资料卡展示 owned Agent',
      (await page.locator('.actor-intro-owned-name').allTextContents()).join(','),
      '测试 Agent',
    );

    await page.locator('#actor-intro-edit').click();
    await page.locator('#actor-intro-input').fill('平台工程');
    await page.locator('#actor-intro-form button[type="submit"]').click();
    await page.waitForFunction(
      `document.getElementById('actor-intro-field')?.textContent?.trim() === '平台工程'`,
    );
    const serverView = await rawTool<IntroView>(viewerToken, 'network_intro_get', {});
    checkEqual('保存后服务端部门已更新', serverView.department, '平台工程');
    checkEqual('保存后退出编辑态', await page.locator('#actor-intro-form').count(), 0);

    await closeIntroWithEscape(page);
    checkEqual(
      'Escape 关闭后焦点回到侧栏入口',
      await page.evaluate(`document.activeElement?.id ?? ''`),
      'account-intro',
    );
    checkEqual(
      '关闭后焦点仍在文字入口上',
      await page.evaluate(`document.activeElement?.textContent?.trim() ?? ''`),
      '我的介绍',
    );

    await page.locator('#account-intro').click();
    await page.locator('#actor-intro-dialog').waitFor({ state: 'visible' });
    checkEqual('重新打开仍是保存后的部门', await introText(page, '#actor-intro-field'), '平台工程');
    await closeIntroWithEscape(page);

    await openRoom(page, base, directPeer, peer.name);
    await openIntroByTitle(page);
    checkEqual('direct 标题打开对方资料', await introText(page, '#actor-intro-name'), peer.name);
    checkEqual('direct 人类对端显示部门', await introText(page, '#actor-intro-field'), '销售');
    checkEqual('direct 人类对端只读', await page.locator('#actor-intro-edit').count(), 0);
    await closeIntroWithEscape(page);

    await openRoom(page, base, directAgent, agent.name);
    await openIntroByTitle(page);
    checkEqual('direct Agent 资料显示功能', await introText(page, '#actor-intro-field'), '测试助手');
    checkEqual('direct Agent 资料显示所属人', await introText(page, '#actor-intro-owner'), viewer.name);
    check(
      '自己的 Agent 显示编辑入口',
      (await page.locator('#actor-intro-edit').count()) === 1,
    );
    await page.locator('#actor-intro-edit').click();
    await page.locator('#actor-intro-input').fill('线上助手');
    await page.locator('#actor-intro-form button[type="submit"]').click();
    await page.waitForFunction(
      `document.getElementById('actor-intro-field')?.textContent?.trim() === '线上助手'`,
    );
    await closeIntroWithEscape(page);

    await openRoom(page, base, group, group.room.title);
    await openMemberIntro(page, peer.name);
    checkEqual('群成员资料显示对方', await introText(page, '#actor-intro-name'), peer.name);
    checkEqual('群成员人类只读', await page.locator('#actor-intro-edit').count(), 0);
    await closeIntroWithEscape(page);
    checkEqual(
      '群成员资料关闭后焦点回到群成员入口',
      await page.evaluate(`document.activeElement?.id ?? ''`),
      'members-button',
    );

    await page.locator('#members-button').click();
    await page.locator('#members-modal').waitFor({ state: 'visible' });
    const agentRow = page.locator('#members-current .member-roster-item', { hasText: agent.name });
    await agentRow.locator('.member-intro-action').click();
    await page.locator('#actor-intro-dialog').waitFor({ state: 'visible' });
    check(
      '群成员中的自有 Agent 可编辑',
      (await page.locator('#actor-intro-edit').count()) === 1,
    );
    await closeIntroWithEscape(page);

    // 服务端拒绝时展示错误并回到只读，不在前端假装保存成功。
    await page.locator('#members-button').click();
    await page.locator('#members-modal').waitFor({ state: 'visible' });
    await agentRow.locator('.member-intro-action').click();
    await page.locator('#actor-intro-dialog').waitFor({ state: 'visible' });
    await page.locator('#actor-intro-edit').click();
    await page.locator('#actor-intro-input').fill('不应保存');
    await page.route('**/mcp', async (route) => {
      if (route.request().headers()['mcp-name'] !== 'network_intro_update') {
        await route.fallback();
        return;
      }
      const body = route.request().postDataJSON() as { id?: unknown };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  code: 'PERMISSION_DENIED',
                  message: '当前身份不能编辑该 actor 的自我介绍',
                  retryable: false,
                }),
              },
            ],
          },
        }),
      });
    });
    await page.locator('#actor-intro-form button[type="submit"]').click();
    await page.locator('#actor-intro-error').waitFor({ state: 'visible' });
    check(
      '更新被拒绝时显示错误',
      (await introText(page, '#actor-intro-error')).includes('不能编辑'),
    );
    checkEqual('更新被拒绝时退出编辑态', await page.locator('#actor-intro-form').count(), 0);
    check(
      '更新被拒绝时不为错误值回显成功',
      (await introText(page, '#actor-intro-field')) !== '不应保存',
    );
    await page.unroute('**/mcp');
    await closeIntroWithEscape(page);
  } finally {
    await context.close();
  }
}

async function narrowFlow(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  base: string,
  viewerToken: string,
  errors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    viewerToken,
    { width: 1440, height: 900 },
    errors,
  );
  try {
    // 与侧栏拖拽落盘同一份偏好；280px 是设计基线的最窄桌面宽度。
    await context.addInitScript({
      content:
        "try { localStorage.setItem('agent-network-ui-v1', JSON.stringify({ state: { homeLayout: null, sidebarWidth: 280 }, version: 1 })); } catch (error) {}",
    });
    await page.goto(`${base}/`);
    await page.locator('#account-intro').waitFor({ state: 'visible' });
    const layout = await measureActionRow(page);
    check('280px 侧栏读取到账号操作行', layout !== null);
    if (!layout) return;
    check(
      '280px 侧栏宽 280',
      layout.sidebar.width >= 279 && layout.sidebar.width <= 281,
      layout.sidebar.width,
    );
    checkEqual('280px 侧栏入口显示可见文案', layout.entry.text, '我的介绍');
    check(
      '280px 侧栏无横向溢出',
      layout.documentWidth <= layout.viewport + 1,
      { documentWidth: layout.documentWidth, viewport: layout.viewport },
    );
    check(
      '280px 动作行完整落在侧栏内',
      layout.actions.left >= layout.sidebar.left - 0.5 &&
        layout.actions.right <= layout.sidebar.right + 0.5,
      { actions: layout.actions, sidebar: layout.sidebar },
    );
    check(
      '280px 介绍入口完整落在侧栏内',
      layout.entry.left >= layout.sidebar.left - 0.5 &&
        layout.entry.right <= layout.sidebar.right + 0.5,
      { entry: layout.entry, sidebar: layout.sidebar },
    );
    check(
      '280px 动作行不遮挡名称行',
      layout.actions.top >= layout.nameRow.bottom - 0.5,
      { actionsTop: layout.actions.top, nameRowBottom: layout.nameRow.bottom },
    );
    check(
      '280px 动作行按钮互不重叠',
      layout.buttonCount >= 6 && layout.overlaps === 0,
      { buttonCount: layout.buttonCount, overlaps: layout.overlaps },
    );
    check(
      '280px 账号区未被侧栏裁切',
      layout.account.bottom <= layout.sidebar.bottom + 0.5,
      { accountBottom: layout.account.bottom, sidebarBottom: layout.sidebar.bottom },
    );

    await page.locator('#account-intro').click();
    await page.locator('#actor-intro-dialog').waitFor({ state: 'visible' });
    await closeIntroWithEscape(page);
    checkEqual(
      '280px 关闭后焦点回到文字入口',
      await page.evaluate(`document.activeElement?.id ?? ''`),
      'account-intro',
    );
  } finally {
    await context.close();
  }
}

async function mobileFlow(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  base: string,
  viewerToken: string,
  viewer: Actor,
  errors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    viewerToken,
    { width: 390, height: 844 },
    errors,
    true,
    false,
    { colorScheme: 'dark', hasTouch: true },
  );
  try {
    await page.goto(`${base}/`);
    // 移动端账号卡片默认折叠，先展开「更多」再读取资料入口。
    await page.locator('#account-more').waitFor({ state: 'visible' });
    await page.locator('#account-more').click();
    await page.locator('#account-more-panel').waitFor({ state: 'visible' });
    const entry = page.locator('#account-intro');
    await entry.waitFor({ state: 'visible' });
    checkEqual('移动端介绍入口显示可见文案', (await entry.textContent() ?? '').trim(), '我的介绍');
    const row = await measureActionRow(page);
    check('移动端读取到账号操作行', row !== null);
    if (row) {
      check(
        '移动端介绍入口完整落在视口内',
        row.entry.left >= -0.5 && row.entry.right <= row.viewport + 0.5,
        { entry: row.entry, viewport: row.viewport },
      );
      check(
        '移动端动作行无溢出且不遮挡',
        row.documentWidth <= row.viewport + 1 &&
          row.overlaps === 0 &&
          row.actions.bottom <= row.account.bottom + 0.5,
        {
          documentWidth: row.documentWidth,
          viewport: row.viewport,
          overlaps: row.overlaps,
          actionsBottom: row.actions.bottom,
          accountBottom: row.account.bottom,
        },
      );
    }
    await entry.click();
    await page.locator('#actor-intro-dialog').waitFor({ state: 'visible' });
    checkEqual('移动端资料卡显示本人', await introText(page, '#actor-intro-name'), viewer.name);

    const metrics = await page.evaluate(`(() => {
      const dialog = document.getElementById('actor-intro-dialog');
      if (!dialog) return null;
      const rect = dialog.getBoundingClientRect();
      return {
        width: rect.width,
        left: rect.left,
        right: rect.right,
        scrollWidth: dialog.scrollWidth,
        clientWidth: dialog.clientWidth,
        documentWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
        background: getComputedStyle(dialog).backgroundColor,
      };
    })()`) as {
      width: number;
      left: number;
      right: number;
      scrollWidth: number;
      clientWidth: number;
      documentWidth: number;
      viewport: number;
      background: string;
    } | null;
    check('移动端资料卡存在', metrics !== null);
    if (!metrics) return;
    check('移动端资料卡全屏单栏', Math.abs(metrics.width - metrics.viewport) <= 1);
    check('移动端资料卡无水平溢出', metrics.scrollWidth <= metrics.clientWidth + 1);
    check('移动端页面无水平溢出', metrics.documentWidth <= metrics.viewport + 1);
    check(
      '暗色资料卡不是白色背景',
      metrics.background !== 'rgb(255, 255, 255)' && metrics.background !== 'rgba(0, 0, 0, 0)',
      metrics.background,
    );
    await page.keyboard.press('Escape');
    await page.locator('#actor-intro-dialog').waitFor({ state: 'hidden' });
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  const server = await startServer();
  process.env.AGENTNET_URL = server.base;
  const browser = await chromium.launch();
  const errors: string[] = [];
  try {
    const viewerToken = crypto.randomUUID();
    const peerToken = crypto.randomUUID();
    const viewer = await rawTool<Actor>(viewerToken, 'network_register', {
      request_id: requestId('intro_web_reg'),
      kind: 'human',
      name: 'Alice 资料',
    });
    const peer = await rawTool<Actor>(peerToken, 'network_register', {
      request_id: requestId('intro_web_reg'),
      kind: 'human',
      name: 'Bob 资料',
    });
    await befriend(viewerToken, peerToken, peer);
    const createdAgent = await rawTool<CreatedAgent>(viewerToken, 'network_agent_create', {
      request_id: requestId('intro_web_agent'),
      name: '测试 Agent',
      agent_session_id: `sess_${crypto.randomUUID().replaceAll('-', '')}`,
    });
    const agent = { actor_id: createdAgent.actor_id, name: createdAgent.name };

    const directPeer = await rawTool<RoomDetail>(viewerToken, 'network_room_create', {
      request_id: requestId('intro_web_room'),
      kind: 'direct',
      members: [peer.actor_id],
    });
    const directAgent = await rawTool<RoomDetail>(viewerToken, 'network_room_create', {
      request_id: requestId('intro_web_room'),
      kind: 'direct',
      members: [agent.actor_id],
    });
    const group = await rawTool<RoomDetail>(viewerToken, 'network_room_create', {
      request_id: requestId('intro_web_room'),
      kind: 'group',
      title: '资料测试群',
      members: [peer.actor_id, agent.actor_id],
    });

    await rawTool(viewerToken, 'network_intro_update', {
      request_id: requestId('intro_web_seed'),
      department: '研发',
    });
    await rawTool(viewerToken, 'network_intro_update', {
      request_id: requestId('intro_web_seed'),
      actor_id: agent.actor_id,
      agent_function: '测试助手',
    });
    await rawTool(peerToken, 'network_intro_update', {
      request_id: requestId('intro_web_seed'),
      department: '销售',
    });

    await desktopFlow(
      browser,
      server.base,
      viewerToken,
      viewer,
      peer,
      agent,
      directPeer,
      directAgent,
      group,
      errors,
    );
    await narrowFlow(browser, server.base, viewerToken, errors);
    await mobileFlow(browser, server.base, viewerToken, viewer, errors);
    checkEqual('浏览器无未预期错误', errors.join('\n'), '');
    console.log(`自我介绍网页验收通过: ${checksPassed()} 项`);
  } finally {
    await browser.close();
    await server.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
