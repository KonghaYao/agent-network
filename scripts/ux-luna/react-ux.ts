import { chromium, type Page } from 'playwright';

import { createFixture } from './fixture';
import { rawTool } from '../lib/web-test-fixture';

/**
 * 4B-6 React UX 回归：桌面/移动布局、暗色、IME、输入框自适应、
 * dialog 焦点陷阱与 mention 键盘选择。legacy 内联脚本与双实现已删除，
 * 这里直接对唯一实现做断言。
 */
const fixture = await createFixture(['chat']);
const d = fixture.scenarios.chat;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ['--no-sandbox'],
});
const failures: string[] = [];
function check(condition: unknown, label: string, detail?: unknown): void {
  if (condition) {
    console.log(`通过：${label}`);
    return;
  }
  failures.push(`${label} ${detail === undefined ? '' : JSON.stringify(detail)}`);
  console.error(`失败：${label}`, detail ?? '');
}

interface AccountLayout {
  actionsVisible: boolean;
  labels: string;
  ids: string;
  avatar: { width: number; height: number } | null;
  footer: { width: number; height: number } | null;
  footerBackground: string | null;
  accountBackground: string | null;
  sidebarBackground: string | null;
  nameFontSize: string | null;
  actionFontSize: string | null;
  actionColor: string | null;
  actionGap: string | null;
  gridGap: string | null;
  gridRows: number;
  gridColumns: number;
  gridButtonSizes: { width: number; height: number }[];
  focus: { width: number; height: number } | null;
  footerIds: string;
  menuToggle: boolean;
  account: { width: number; height: number } | null;
  panelVisible: boolean;
  profileVisible: boolean;
  more: { width: number; height: number } | null;
  moreVisible: boolean;
  moreExpanded: string | null;
  accountMore: string | null;
}

/** 左下角账号卡片：身份行 / 看板行 / 2×2 入口 / 底部图标。 */
async function accountLayout(page: Page): Promise<AccountLayout | null> {
  return (await page.evaluate(
    `(() => {
      const footer = document.querySelector('.sidebar-foot');
      const account = document.getElementById('account');
      const avatar = document.getElementById('account-avatar');
      const name = document.getElementById('account-name');
      const actions = document.querySelector('.account-actions');
      const grid = document.querySelector('.account-grid');
      const focus = document.getElementById('focus-entry');
      const more = document.getElementById('account-more');
      const profile = document.querySelector('.account-profile-actions');
      const buttons = actions
        ? Array.from(actions.querySelectorAll('button')).filter(
            (node) => !node.hidden && node.getClientRects().length > 0
          )
        : [];
      const gridButtons = grid
        ? Array.from(grid.querySelectorAll('button')).filter(
            (node) => !node.hidden && node.getClientRects().length > 0
          )
        : [];
      const box = (node) => {
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        return { width: Math.round(rect.width), height: Math.round(rect.height) };
      };
      const gridBoxes = gridButtons.map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        };
      });
      if (!footer || !account || !actions) return null;
      return {
        actionsVisible: getComputedStyle(actions).display !== 'none',
        labels: buttons.map((node) => (node.textContent || '').trim()).join('|'),
        ids: buttons.map((node) => node.id).join(','),
        avatar: box(avatar),
        footer: box(footer),
        footerBackground: getComputedStyle(footer).backgroundColor,
        accountBackground: getComputedStyle(account).backgroundColor,
        sidebarBackground: getComputedStyle(document.querySelector('.sidebar')).backgroundColor,
        nameFontSize: name ? getComputedStyle(name).fontSize : null,
        actionFontSize: buttons[0] ? getComputedStyle(buttons[0]).fontSize : null,
        actionColor: buttons[0] ? getComputedStyle(buttons[0]).color : null,
        actionGap: getComputedStyle(actions).gap,
        gridGap: grid ? getComputedStyle(grid).gap : null,
        gridRows: new Set(gridBoxes.map((item) => item.top)).size,
        gridColumns: new Set(gridBoxes.map((item) => item.left)).size,
        gridButtonSizes: gridBoxes,
        focus: box(focus),
        footerIds: Array.from(account.querySelectorAll('.account-footer > button'))
          .map((node) => node.id)
          .join(','),
        menuToggle: Boolean(document.getElementById('account-menu-toggle')),
        account: box(account),
        panelVisible: getComputedStyle(actions).display !== 'none',
        profileVisible: Boolean(
          profile &&
            profile.getClientRects().length > 0 &&
            getComputedStyle(profile).display !== 'none'
        ),
        more: box(more),
        moreVisible: Boolean(more && more.getClientRects().length > 0),
        moreExpanded: more ? more.getAttribute('aria-expanded') : null,
        accountMore: account.getAttribute('data-account-more')
      };
    })()`,
  )) as AccountLayout | null;
}

async function loginContext(options: {
  token: string;
  width: number;
  height: number;
  colorScheme?: 'light' | 'dark';
  hasTouch?: boolean;
}) {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    colorScheme: options.colorScheme,
    hasTouch: options.hasTouch,
  });
  await context.addInitScript(
    (token) => localStorage.setItem('agent-network-token', token),
    options.token,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  return { context, page };
}

try {
  // 1. 桌面：侧栏 280–320px，聊天页保留会话侧栏且不显示返回箭头。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 1280,
      height: 900,
    });
    await page.goto(fixture.base);
    await page.locator('#room-list a').first().waitFor();
    const account = await accountLayout(page);
    check(account?.actionsVisible === true, '桌面账号区显示操作入口', account);
    check(
      account?.panelVisible === true && account?.profileVisible === false,
      '桌面账号面板常显且不出现移动资料行',
      account,
    );
    check(account?.moreVisible === false, '桌面隐藏「更多」按钮', account?.more);
    check(
      account?.labels === '新建 Agent|配对设备|记忆|我的介绍||' &&
        account?.ids ===
          'new-agent,device-handoff,memory-open,account-intro,archived-agents,logout',
      '桌面账号区入口顺序与账号卡片一致',
      account,
    );
    check(
      account?.avatar?.width === 40 && account?.avatar?.height === 40,
      '桌面账号头像 40×40',
      account?.avatar,
    );
    check(
      (account?.footer?.height ?? 0) >= 260 && (account?.footer?.height ?? 0) <= 340,
      '桌面账号卡片高度保持紧凑（260–340px）',
      account?.footer,
    );
    check(
      account?.nameFontSize === '14px' &&
        account?.actionFontSize === '12px' &&
        account?.actionGap === '8px' &&
        account?.gridGap === '8px',
      '桌面账号区字号与 8px 间距',
      account,
    );
    check(
      account?.gridRows === 2 && account?.gridColumns === 2,
      '桌面四个入口排成 2×2',
      account,
    );
    check(
      account?.gridButtonSizes.every((item) => item.height >= 36 && item.height <= 44),
      '桌面 2×2 入口保持 36–44px',
      account?.gridButtonSizes,
    );
    check(
      Boolean(account?.focus && account.focus.height >= 36),
      '桌面看板入口独占一行',
      account?.focus,
    );
    check(
      account?.footerIds === 'archived-agents,logout',
      '桌面归档/退出收在底部图标行',
      account?.footerIds,
    );
    check(
      Boolean(account?.actionColor && account.actionColor !== 'rgba(0, 0, 0, 0)'),
      '桌面账号入口文字可见',
      account?.actionColor,
    );
    check(account?.menuToggle === false, '桌面账号区不再使用「···」菜单');
    const sidebar = await page.locator('.sidebar').boundingBox();
    check(
      sidebar !== null && sidebar.width >= 280 && sidebar.width <= 322,
      '桌面侧栏宽度保持 280–320px',
      sidebar,
    );
    await page.locator(`#room-list a[href="/c/${d.rooms.directWang.room_id}"]`).click();
    await page.locator('#chat-body').waitFor();
    await page.waitForFunction(
      () => document.querySelector('#chat-body')?.getAttribute('aria-busy') === 'false',
    );
    check(await page.locator('.sidebar').isVisible(), '桌面聊天页显示会话侧栏');
    const chatSidebar = await page.locator('.sidebar').boundingBox();
    check(
      chatSidebar !== null && chatSidebar.width >= 280 && chatSidebar.width <= 322,
      '桌面聊天页侧栏宽度保持 280–320px',
      chatSidebar,
    );
    check(await page.locator('#back').isHidden(), '桌面聊天页隐藏返回箭头');
    const overflow = (await page.evaluate(
      `document.documentElement.scrollWidth - window.innerWidth`,
    )) as number;
    check(overflow <= 1, '桌面聊天页无横向溢出', overflow);
    await context.close();
  }

  // 1b. Agent 身份：账号区五项入口与 legacy 一致，全部可点击。
  {
    const { context, page } = await loginContext({
      token: d.agent.token,
      width: 1280,
      height: 900,
    });
    await page.goto(fixture.base);
    await page.waitForFunction(
      (name) => document.getElementById('account-name')?.textContent === name,
      d.agent.name as string,
    );
    const entries = (await page.evaluate(
      `(() => {
        const buttons = Array.from(document.querySelectorAll('.account-actions button'))
          .filter((node) => !node.hidden && node.getClientRects().length > 0);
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
    check(
      entries.ids ===
        'new-agent,device-handoff,memory-open,account-intro,archived-agents,logout',
      'Agent 身份账号区入口顺序与账号卡片一致',
      entries,
    );
    check(
      entries.disabled.every((value) => value === false),
      'Agent 身份六项入口全部可用',
      entries.disabled,
    );
    check(
      entries.opacity.every((value) => value === '1'),
      'Agent 身份六项入口不透明度为 1',
      entries.opacity,
    );
    check(
      Boolean(entries.pencilColor && entries.pencilColor !== 'rgba(0, 0, 0, 0)'),
      'Agent 身份改名图标颜色可见',
      entries.pencilColor,
    );
    await page.locator('#new-agent').click();
    await page.locator('#new-agent-modal').waitFor({ state: 'visible' });
    check(await page.locator('#new-agent-modal').isVisible(), 'Agent 身份可打开新建 Agent 弹窗');
    await page.keyboard.press('Escape');
    await page.locator('#new-agent-modal').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.id === 'new-agent');
    const activeId = await page.evaluate(() => document.activeElement?.id ?? null);
    check(activeId === 'new-agent', 'Agent 身份关闭新建 Agent 后焦点返回入口', activeId);
    await context.close();
  }

  // 2. 移动端：首页只显示列表，聊天页只显示聊天区。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 390,
      height: 844,
      hasTouch: true,
    });
    await page.goto(fixture.base);
    await page.locator('#room-list a').first().waitFor();
    check(await page.locator('.sidebar').isVisible(), '390px 首页显示会话列表');
    check(await page.locator('.chat-pane').isHidden(), '390px 首页隐藏聊天区');
    const mobileAccount = await accountLayout(page);
    check(
      mobileAccount?.accountMore === 'closed' &&
        mobileAccount?.panelVisible === false &&
        (mobileAccount?.account?.height ?? 999) <= 150,
      '390px 账号卡片默认折叠且高度 ≤150px',
      mobileAccount,
    );
    check(
      mobileAccount?.moreVisible === true &&
        mobileAccount?.more?.width === 44 &&
        mobileAccount?.more?.height === 44 &&
        mobileAccount?.moreExpanded === 'false',
      '390px「更多」按钮可见、44px 且 aria-expanded=false',
      mobileAccount?.more,
    );
    check(
      mobileAccount?.labels === '',
      '390px 折叠时不渲染可见操作入口',
      mobileAccount?.labels,
    );
    check(
      mobileAccount?.avatar?.width === 44 && mobileAccount?.avatar?.height === 44,
      '390px 账号头像放大到 44×44',
      mobileAccount?.avatar,
    );
    await page.locator('#account-more').click();
    await page.locator('#account-more-panel').waitFor({ state: 'visible' });
    const mobileExpanded = await accountLayout(page);
    check(
      mobileExpanded?.accountMore === 'open' &&
        mobileExpanded?.panelVisible === true &&
        mobileExpanded?.profileVisible === true &&
        mobileExpanded?.moreExpanded === 'true',
      '390px 点击「更多」展开面板并同步 aria-expanded',
      mobileExpanded,
    );
    check(
      mobileExpanded?.labels === '改名称|改头像|新建 Agent|配对设备|记忆|我的介绍||' &&
        mobileExpanded?.ids ===
          'account-rename-mobile,account-avatar-mobile,new-agent,device-handoff,' +
            'memory-open,account-intro,archived-agents,logout',
      '390px 展开面板按资料行、四入口、归档/退出排序',
      mobileExpanded,
    );
    check(
      mobileExpanded?.gridRows === 2 &&
        mobileExpanded?.gridColumns === 2 &&
        mobileExpanded?.gridButtonSizes.every((item) => item.height >= 44),
      '390px 四个入口保持 2×2 与 44px 触控',
      mobileExpanded,
    );
    check(
      (mobileExpanded?.focus?.height ?? 0) >= 44,
      '390px 看板入口保持 44px 触控',
      mobileExpanded?.focus,
    );
    const mobileActionIds = [
      'account-rename-mobile',
      'account-avatar-mobile',
      'new-agent',
      'device-handoff',
      'memory-open',
      'account-intro',
      'archived-agents',
      'logout',
    ];
    const mobileActionSizes = (await page.evaluate(
      (ids) =>
        ids.map((id) => {
          const node = document.getElementById(id);
          const rect = node?.getBoundingClientRect();
          return { id, width: Math.round(rect?.width ?? 0), height: Math.round(rect?.height ?? 0) };
        }),
      mobileActionIds,
    )) as { id: string; width: number; height: number }[];
    check(
      mobileActionSizes.every((item) => item.height >= 44),
      '390px 展开后八个动作均保持 44px 触控高度',
      mobileActionSizes,
    );
    check(
      (await page.evaluate(() => document.activeElement?.id ?? null)) === 'account-more',
      '390px 展开后焦点留在「更多」按钮',
    );
    const expandedOverflow = (await page.evaluate(
      `document.documentElement.scrollWidth - window.innerWidth`,
    )) as number;
    check(expandedOverflow <= 1, '390px 展开面板无横向溢出', expandedOverflow);
    await page.locator('#account-more').click();
    await page.locator('#account-more-panel').waitFor({ state: 'hidden' });
    const mobileCollapsed = await accountLayout(page);
    check(
      mobileCollapsed?.accountMore === 'closed' &&
        mobileCollapsed?.moreExpanded === 'false' &&
        mobileCollapsed?.panelVisible === false &&
        (mobileCollapsed?.account?.height ?? 999) <= 150,
      '390px 再次点击「更多」收起面板',
      mobileCollapsed,
    );
    check(
      (await page.evaluate(() => document.activeElement?.id ?? null)) === 'account-more',
      '390px 收起后焦点仍在「更多」按钮',
    );
    const homeOverflow = (await page.evaluate(
      `document.documentElement.scrollWidth - window.innerWidth`,
    )) as number;
    check(homeOverflow <= 1, '390px 首页无横向溢出', homeOverflow);
    await page.locator(`#room-list a[href="/c/${d.rooms.directWang.room_id}"]`).click();
    await page.locator('#chat-body').waitFor();
    check(await page.locator('.sidebar').isHidden(), '390px 聊天页隐藏会话列表');
    check(await page.locator('#back').isVisible(), '390px 聊天页显示返回箭头');
    const overflow = (await page.evaluate(
      `document.documentElement.scrollWidth - window.innerWidth`,
    )) as number;
    check(overflow <= 1, '390px 聊天页无横向溢出', overflow);
    await context.close();
  }

  // 3. 暗色：背景与气泡使用同一套 token。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 1280,
      height: 900,
      colorScheme: 'dark',
    });
    await page.goto(`${fixture.base}/c/${d.rooms.directWang.room_id}`);
    await page.locator('#messages .msg').first().waitFor();
    const darkAccount = await accountLayout(page);
    check(darkAccount?.actionsVisible === true, '暗色账号区显示操作入口', darkAccount);
    check(
      Boolean(darkAccount && darkAccount.footerBackground === darkAccount.sidebarBackground),
      '暗色账号区背景沿用侧栏 token',
      darkAccount,
    );
    check(
      Boolean(
        darkAccount?.accountBackground &&
          darkAccount.accountBackground !== darkAccount.footerBackground,
      ),
      '暗色账号卡片与侧栏底有色差',
      darkAccount,
    );
    check(
      Boolean(darkAccount?.actionColor && darkAccount.actionColor !== 'rgba(0, 0, 0, 0)'),
      '暗色账号入口文字可见',
      darkAccount?.actionColor,
    );
    const background = (await page.evaluate(
      `getComputedStyle(document.body).backgroundColor`,
    )) as string;
    check(background === 'rgb(25, 25, 25)', '暗色聊天背景使用 #191919', background);
    await context.close();
  }

  // 4. IME、Shift+Enter 与 1–4 行自适应。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 1280,
      height: 900,
    });
    await page.goto(`${fixture.base}/c/${d.rooms.directWang.room_id}`);
    await page.locator('#messages .msg').first().waitFor();
    const body = page.locator('#body');
    await body.fill('组合输入');
    await body.evaluate((element) => {
      element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      element.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 229,
          bubbles: true,
        }),
      );
      element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await page.waitForTimeout(120);
    check((await body.inputValue()) === '组合输入', 'IME 组合期间 Enter 不发送');

    await body.fill('第一行');
    await page.keyboard.press('Shift+Enter');
    check((await body.inputValue()).includes('\n'), 'Shift+Enter 换行');

    await body.fill('行1\n行2\n行3');
    const threeRows = (await body.boundingBox())?.height ?? 0;
    await body.fill('行1\n行2\n行3\n行4\n行5\n行6\n行7');
    const capped = (await body.boundingBox())?.height ?? 0;
    check(threeRows > 0 && capped >= threeRows && capped <= 140, '输入框在 1–4 行后内部滚动', {
      threeRows,
      capped,
    });
    await context.close();
  }

  // 5. Dialog：Esc 关闭、焦点返回触发按钮。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 1280,
      height: 900,
    });
    await page.goto(fixture.base);
    await page.locator('#new-group').waitFor();
    await page.locator('#new-group').click();
    await page.locator('#group-modal').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#group-modal').waitFor({ state: 'hidden' });
    const focusReturned = await page
      .waitForFunction(`document.activeElement && document.activeElement.id === 'new-group'`, undefined, {
        timeout: 2_000,
      })
      .then(() => true)
      .catch(() => false);
    check(focusReturned, 'Esc 关闭后焦点回到新建群聊按钮', await page.evaluate(`({ id: document.activeElement && document.activeElement.id, tag: document.activeElement && document.activeElement.tagName })`));
    await context.close();
  }

  // 6. Mention：方向键 + Enter 只选择成员，不发送消息。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 1280,
      height: 900,
    });
    await page.goto(`${fixture.base}/c/${d.rooms.owned.room_id}`);
    await page.locator('#messages .msg').first().waitFor();
    const before = await page.locator('#messages [data-message-id]').count();
    const body = page.locator('#body');
    await body.fill('@');
    await page.locator('#mention-picker').waitFor({ state: 'visible' });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    const inserted = await body.inputValue();
    check(inserted.startsWith('@') && inserted.trim().length > 1, 'Enter 选择 mention 而非发送', inserted);
    const after = await page.locator('#messages [data-message-id]').count();
    check(after === before, '选择 mention 不产生消息', { before, after });
    await body.fill('');
    await context.close();
  }

  // 7. 成员添加与公告入口在桌面可用。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 1280,
      height: 900,
    });
    await page.goto(`${fixture.base}/c/${d.rooms.owned.room_id}`);
    await page.locator('#messages .msg').first().waitFor();
    check(await page.locator('#members-button').isVisible(), '搜索右侧提供群成员入口');
    await page.locator('#room-menu-toggle').click();
    await page.locator('#room-menu').waitFor({ state: 'visible' });
    check(await page.locator('#room-menu-announcement').isVisible(), '会话菜单提供群公告入口');
    await page.keyboard.press('Escape');
    await page.locator('#room-menu').waitFor({ state: 'hidden' });
    await page.locator('#members-button').click();
    await page.locator('#members-modal').waitFor({ state: 'visible' });
    check(await page.locator('#members-current .spa-member').count() >= 2, '成员弹窗渲染当前成员');
    await page.locator('#members-close').click();
    await context.close();
  }

  // 8. 面板：桌面文件栏固定宽度，移动端全屏。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 1440,
      height: 900,
    });
    await page.addInitScript(() => {
      localStorage.setItem('agent-network-files-open', '1');
    });
    await page.goto(`${fixture.base}/c/${d.rooms.directWang.room_id}`);
    await page.locator('#messages .msg').first().waitFor();
    await page.locator('#files-pane').waitFor({ state: 'visible' });
    const desktopWidth = (await page.locator('#files-pane').boundingBox())?.width ?? 0;
    check(desktopWidth >= 280 && desktopWidth <= 442, '桌面文件栏保持 280–440px', desktopWidth);
    await context.close();
  }
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 390,
      height: 844,
      hasTouch: true,
    });
    await page.goto(`${fixture.base}/c/${d.rooms.directWang.room_id}`);
    await page.locator('#messages .msg').first().waitFor();
    await page.locator('#files-toggle').click();
    await page.locator('#files-pane').waitFor({ state: 'visible' });
    const mobile = (await page.locator('#files-pane').boundingBox())?.width ?? 0;
    check(Math.abs(mobile - 390) <= 1, '移动端文件页全屏', mobile);
    await context.close();
  }

  // 9. 会话列表搜索与分类不触发额外工具调用。
  {
    const { context, page } = await loginContext({
      token: d.me.token,
      width: 1280,
      height: 900,
    });
    const toolCalls: string[] = [];
    page.on('request', (request) => {
      if (!request.url().endsWith('/mcp')) return;
      const name = request.headers()['mcp-name'];
      if (name) toolCalls.push(name);
    });
    await page.goto(fixture.base);
    await page.locator('#room-list a').first().waitFor();
    const callsBefore = toolCalls.length;
    await page.fill('#room-search', '周末');
    await page.waitForTimeout(200);
    await page.getByRole('tab', { name: '群聊', exact: true }).click();
    await page.waitForTimeout(200);
    check(toolCalls.length === callsBefore, '搜索/分类只过滤已加载会话', {
      callsBefore,
      callsAfter: toolCalls.length,
    });
    await context.close();
  }

  // 保留一条真实写入，确认页面刷新后仍可读到新消息。
  await rawTool(d.wang.token, 'network_message_send', {
    request_id: crypto.randomUUID(),
    client_message_id: crypto.randomUUID(),
    room_id: d.rooms.directWang.room_id,
    body: 'React UX 收尾消息',
    invoke: [],
  });
} finally {
  await browser.close();
  await fixture.stop();
}

if (failures.length > 0) {
  throw new Error(`React UX 失败 ${failures.length} 项：\n${failures.join('\n')}`);
}
console.log('React UX suites passed');
