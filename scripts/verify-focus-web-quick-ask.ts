/**
 * Task Focus Web 快速询问验收。
 *
 * 复用 focus-web-fixture 的真实服务与 seed，覆盖 helper 单测、桌面人类/Agent
 * 来源、无可读来源收口与移动端布局。只做本机验收，不访问生产。
 *
 * 运行：bun scripts/verify-focus-web-quick-ask.ts（会先构建 web）。
 */

import { chromium, type Browser, type Page } from 'playwright';

import { check, checkEqual, checksPassed } from './lib/harness';
import { initScript } from './lib/web-test-fixture';
import { openEntryBoard, startFocusWebFixture } from './lib/focus-web-fixture';
import {
  composeFocusAskBody,
  focusAskBodyTooLong,
  focusAskSendArgs,
  focusAskSources,
  focusAskTarget,
  type FocusAskContextItem,
} from '../src/web/features/focus/focus-quick-ask';
import type { FocusEvidence } from '../src/web/features/focus/focus-types';

function runUnitChecks(): void {
  const askEvidence: FocusEvidence[] = [
    {
      evidence_id: 'ev_old',
      source_kind: 'message',
      purpose: 'source',
      readable: true,
      occurred_at: '1000',
      room_id: 'room_old',
      message_id: 'msg_old',
      excerpt: '旧问题',
      revision: 1,
    },
    {
      evidence_id: 'ev_hidden',
      source_kind: 'message',
      purpose: 'source',
      readable: false,
      occurred_at: '3000',
      room_id: 'room_hidden',
      message_id: 'msg_hidden',
      excerpt: '不应出现',
      revision: 1,
    },
    {
      evidence_id: 'ev_new',
      source_kind: 'message',
      purpose: 'source',
      readable: true,
      occurred_at: '2000',
      room_id: 'room_new',
      message_id: 'msg_new',
      excerpt: '新问题',
      revision: 1,
    },
  ];
  const askSources = focusAskSources(askEvidence, (roomId) =>
    roomId === 'room_new' ? '新会话' : '旧会话',
  );
  checkEqual('快速询问单测：默认最新可读来源', askSources[0]?.evidenceId, 'ev_new');
  checkEqual('快速询问单测：跳过不可读来源', askSources.length, 2);
  check(
    '快速询问单测：不可读来源不进入候选',
    askSources.every((source) => source.roomId !== 'room_hidden'),
  );
  checkEqual('快速询问单测：来源会话名回退', askSources[0]?.roomLabel, '新会话');
  const askContext: FocusAskContextItem[] = [
    {
      message_id: 'msg_new',
      sender_id: 'actor_human',
      sender_name: '周敏',
      sender_kind: 'human',
    },
    {
      message_id: 'msg_agent',
      sender_id: 'actor_agent',
      sender_name: '放行助手',
      sender_kind: 'agent',
    },
  ];
  const humanTarget = focusAskTarget(askContext, 'msg_new');
  const agentTarget = focusAskTarget(askContext, 'msg_agent');
  checkEqual('快速询问单测：解析人类发送人', humanTarget?.senderId, 'actor_human');
  checkEqual('快速询问单测：缺失消息返回 null', focusAskTarget(askContext, 'missing'), null);
  check(
    '快速询问单测：人类来源使用 mentions',
    JSON.stringify(humanTarget ? focusAskSendArgs(humanTarget) : null) ===
      '{"mentions":["actor_human"]}',
  );
  check(
    '快速询问单测：Agent 来源使用 invoke',
    JSON.stringify(agentTarget ? focusAskSendArgs(agentTarget) : null) ===
      '{"invoke":["actor_agent"]}',
  );
  checkEqual(
    '快速询问单测：正文自动补 @ 前缀',
    composeFocusAskBody('  看下这个  ', '周敏'),
    '@周敏 看下这个',
  );
  checkEqual(
    '快速询问单测：已有 @ 不重复',
    composeFocusAskBody('@周敏，看下这个', '周敏'),
    '@周敏，看下这个',
  );
  checkEqual('快速询问单测：空输入不生成正文', composeFocusAskBody('   ', '周敏'), '');
  check(
    '快速询问单测：UTF-8 字节上限',
    focusAskBodyTooLong('你'.repeat(90_000)) &&
      !focusAskBodyTooLong('@周敏 看下这个'),
  );
}

/** 默认最新可读来源，可切换；人类发送人走 mentions。 */
async function checkHumanSource(
  page: Page,
  otherRoom: string,
  senderId: string,
): Promise<void> {
  const quickAsk = page.locator('.focus-quick-ask');
  await quickAsk.waitFor({ state: 'visible' });
  checkEqual(
    '快速询问：只列出两条可读来源',
    await quickAsk.locator('select option').count(),
    2,
  );
  checkEqual(
    '快速询问：默认最新来源',
    await quickAsk.locator('select').inputValue(),
    'fev_gate_delivery',
  );
  await quickAsk.locator('.focus-quick-ask-sender').filter({ hasText: '周敏' }).waitFor();
  check(
    '快速询问：显示来源会话',
    (await quickAsk.locator('.focus-quick-ask-source').innerText()).includes('灰度验收群'),
  );
  check(
    '快速询问：显示来源摘录',
    (await quickAsk.locator('.focus-quick-ask-source').innerText()).includes('发布群约定'),
  );
  await quickAsk.locator('select').selectOption('fev_gate_old');
  await quickAsk.locator('.focus-quick-ask-sender').filter({ hasText: '林舟' }).waitFor();
  check(
    '快速询问：切换来源会话',
    (await quickAsk.locator('.focus-quick-ask-source').innerText()).includes('版本发布群'),
  );
  await quickAsk.locator('select').selectOption('fev_gate_delivery');
  await quickAsk.locator('.focus-quick-ask-sender').filter({ hasText: '周敏' }).waitFor();

  // 发送中：按钮与输入禁用，响应到达后再恢复并清空。
  let holdAskSend = true;
  let releaseAskSend = () => {};
  const askSendHeld = new Promise<void>((resolve) => {
    releaseAskSend = resolve;
  });
  await page.route('**/mcp', async (route) => {
    if (
      !holdAskSend ||
      route.request().headers()['mcp-name'] !== 'network_message_send'
    ) {
      await route.continue();
      return;
    }
    holdAskSend = false;
    const response = await route.fetch();
    await askSendHeld;
    await route.fulfill({ response });
  });
  await quickAsk.locator('textarea').fill('这版可以放行吗？');
  await quickAsk.locator('.focus-quick-ask-submit').click();
  await page.waitForFunction(
    `document.querySelector('.focus-quick-ask-submit')?.disabled === true`,
    undefined,
    { timeout: 5_000 },
  );
  checkEqual(
    '快速询问：发送中禁用按钮',
    await quickAsk.locator('.focus-quick-ask-submit').isDisabled(),
    true,
  );
  check(
    '快速询问：发送中按钮文案',
    (await quickAsk.locator('.focus-quick-ask-submit').innerText()).includes('发送中'),
  );
  checkEqual(
    '快速询问：发送中禁用输入',
    await quickAsk.locator('textarea').isDisabled(),
    true,
  );
  releaseAskSend();
  await quickAsk
    .locator('.focus-quick-ask-status')
    .filter({ hasText: '已发送到 灰度验收群' })
    .waitFor();
  await page.unroute('**/mcp');
  checkEqual('快速询问：发送后清空输入', await quickAsk.locator('textarea').inputValue(), '');
  const askArgs = (await page.evaluate(
    `(window.__mcpCalls || []).filter(function (call) { return call.name === 'network_message_send'; }).at(-1).body.params.arguments`,
  )) as {
    room_id?: string;
    body?: string;
    mentions?: string[];
    invoke?: string[];
    request_id?: string;
    client_message_id?: string;
  };
  checkEqual('快速询问：发送到来源会话', askArgs.room_id, otherRoom);
  checkEqual('快速询问：人类发送人使用 mentions', askArgs.mentions?.[0], senderId);
  check('快速询问：人类发送不传 invoke', !('invoke' in askArgs));
  check(
    '快速询问：正文以 @ 发送人开头',
    Boolean(askArgs.body?.startsWith('@周敏 ')),
    askArgs.body,
  );
  check(
    '快速询问：正文包含输入',
    Boolean(askArgs.body?.includes('这版可以放行吗？')),
    askArgs.body,
  );
  check(
    '快速询问：request_id 使用 web helper',
    Boolean(askArgs.request_id?.startsWith('web_focus_ask_')),
    askArgs.request_id,
  );
  check(
    '快速询问：client_message_id 使用 web helper',
    Boolean(askArgs.client_message_id?.startsWith('web_focus_ask_client_')),
    askArgs.client_message_id,
  );

  // 发送失败必须显示可读错误，并保留输入供重试。
  let failAskSend = true;
  await page.route('**/mcp', async (route) => {
    const request = route.request();
    if (!failAskSend || request.headers()['mcp-name'] !== 'network_message_send') {
      await route.continue();
      return;
    }
    failAskSend = false;
    const body = request.postDataJSON() as { id?: unknown } | null;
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
              text: JSON.stringify({
                code: 'RATE_LIMITED',
                message: '发送太快，请稍后再试',
              }),
            },
          ],
        },
      }),
    });
  });
  await quickAsk.locator('textarea').fill('再试一次');
  await quickAsk.locator('.focus-quick-ask-submit').click();
  await quickAsk
    .locator('.focus-quick-ask-status')
    .filter({ hasText: '发送太快，请稍后再试' })
    .waitFor();
  check(
    '快速询问：失败显示可读错误',
    (await quickAsk.locator('.focus-quick-ask-status').innerText()).includes(
      '发送太快，请稍后再试',
    ),
  );
  checkEqual(
    '快速询问：失败保留输入',
    await quickAsk.locator('textarea').inputValue(),
    '再试一次',
  );
  await page.unroute('**/mcp');
}

/** 最新来源是 Agent 时走 invoke，而不是 mentions。 */
async function checkAgentSource(
  page: Page,
  agentRoom: string,
  agentId: string,
): Promise<void> {
  await page.keyboard.press('Escape');
  await page.locator('.focus-detail').waitFor({ state: 'detached' });
  await page.locator('#focus-quick-trigger').click();
  await page.locator('#focus-quick-input').waitFor({ state: 'visible' });
  await page.locator('#focus-quick-input').fill('整理本轮灰度复盘');
  await page.locator('.focus-quick-row').first().waitFor({ timeout: 10_000 });
  await page.keyboard.press('Enter');
  await page.locator('#focus-quick-input').waitFor({ state: 'detached' });
  await page.locator('.focus-detail-title').filter({ hasText: '整理本轮灰度复盘' }).waitFor();

  const agentAsk = page.locator('.focus-quick-ask');
  await agentAsk.waitFor({ state: 'visible' });
  checkEqual(
    '快速询问：Agent 来源有两个候选',
    await agentAsk.locator('select option').count(),
    2,
  );
  await agentAsk.locator('.focus-quick-ask-sender').filter({ hasText: '放行助手' }).waitFor();
  check(
    '快速询问：Agent 来源会话',
    (await agentAsk.locator('.focus-quick-ask-source').innerText()).includes('发布协作群'),
  );
  await agentAsk.locator('textarea').fill('回归结果稳定吗？');
  await agentAsk.locator('.focus-quick-ask-submit').click();
  await agentAsk
    .locator('.focus-quick-ask-status')
    .filter({ hasText: '已发送到 发布协作群' })
    .waitFor();
  const agentAskArgs = (await page.evaluate(
    `(window.__mcpCalls || []).filter(function (call) { return call.name === 'network_message_send'; }).at(-1).body.params.arguments`,
  )) as {
    room_id?: string;
    body?: string;
    mentions?: string[];
    invoke?: string[];
  };
  checkEqual('快速询问：Agent 发送到来源会话', agentAskArgs.room_id, agentRoom);
  checkEqual('快速询问：Agent 使用 invoke', agentAskArgs.invoke?.[0], agentId);
  check('快速询问：Agent 不传 mentions', !('mentions' in agentAskArgs));
  check(
    '快速询问：Agent 正文以 @ 开头',
    Boolean(agentAskArgs.body?.startsWith('@放行助手 ')),
    agentAskArgs.body,
  );
}

/** 没有可读来源时收口，不渲染不可读定位。 */
async function checkUnreadableSources(
  browser: Browser,
  base: string,
  token: string,
): Promise<void> {
  const unreadable = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await unreadable.addInitScript({ content: initScript(token) });
  const unreadablePage = await unreadable.newPage();
  await unreadablePage.route('**/mcp', async (route) => {
    if (route.request().headers()['mcp-name'] !== 'network_focus_get') {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const payload = (await response.json()) as {
      result?: {
        structuredContent?: { evidence?: Record<string, unknown>[] };
        content?: { type?: string; text?: string }[];
      };
    };
    const scrub = <T extends { evidence?: Record<string, unknown>[] }>(detail: T): T => ({
      ...detail,
      evidence: (detail.evidence ?? []).map((entry) => ({
        ...entry,
        readable: false,
        room_id: undefined,
        message_id: undefined,
        excerpt: undefined,
      })),
    });
    const result = payload.result;
    if (result?.structuredContent) {
      result.structuredContent = scrub(result.structuredContent);
    }
    if (Array.isArray(result?.content)) {
      for (const item of result.content) {
        if (item?.type !== 'text' || typeof item.text !== 'string') continue;
        try {
          item.text = JSON.stringify(
            scrub(JSON.parse(item.text) as { evidence?: Record<string, unknown>[] }),
          );
        } catch {
          // 非 JSON 文本保持原样。
        }
      }
    }
    const headers = { ...response.headers() };
    delete headers['content-length'];
    delete headers['content-encoding'];
    await route.fulfill({
      status: response.status(),
      headers,
      body: JSON.stringify(payload),
    });
  });
  await unreadablePage.goto(`${base}/`);
  await openEntryBoard(unreadablePage);
  await unreadablePage.locator('[data-focus-item="fit_retro"] .focus-card-body').click();
  await unreadablePage.locator('.focus-detail').waitFor({ state: 'visible' });
  const emptyAsk = unreadablePage.locator('.focus-quick-ask');
  await emptyAsk.waitFor({ state: 'visible' });
  check(
    '快速询问：无可读来源时说明',
    (await emptyAsk.innerText()).includes('暂无可读来源'),
  );
  checkEqual(
    '快速询问：无可读来源不渲染输入',
    await emptyAsk.locator('textarea').count(),
    0,
  );
  checkEqual(
    '快速询问：无可读来源不渲染发送',
    await emptyAsk.locator('.focus-quick-ask-submit').count(),
    0,
  );
  check(
    '快速询问：不可读证据不泄漏房间名',
    !(await emptyAsk.innerText()).includes('周敏的私事'),
  );
  await unreadable.close();
}

/** 手机端详情里的快速询问不横向溢出，发送按钮保留 44px。 */
async function checkMobileLayout(
  browser: Browser,
  base: string,
  token: string,
  gateRoom: string,
): Promise<void> {
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  await mobile.addInitScript({ content: initScript(token) });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto(`${base}/c/${gateRoom}`);
  await mobilePage.locator('#account-menu-toggle').waitFor({ state: 'visible' });
  await mobilePage.locator('#account-menu-toggle').click();
  const focusItem = mobilePage.getByRole('menuitem', { name: /我的看板/ });
  await focusItem.waitFor({ timeout: 10_000 });
  await focusItem.click();
  await mobilePage.locator('#focus-board').waitFor({ state: 'visible' });
  check(
    '手机端：范围 tabs 在标题下方可见',
    await mobilePage.locator('.focus-board > .focus-tabs').isVisible(),
  );
  await mobilePage.locator('.focus-mobile-tabs [data-lane="tracking"]').click();
  await mobilePage.locator('[data-focus-item="fit_wait"] .focus-card-body').click();
  await mobilePage.locator('.focus-detail').waitFor({ state: 'visible' });

  const mobileAsk = mobilePage.locator('.focus-quick-ask');
  await mobileAsk.waitFor({ state: 'visible' });
  await mobileAsk.locator('.focus-quick-ask-sender').filter({ hasText: '周敏' }).waitFor();
  const mobileAskLayout = await mobileAsk.evaluate((node) => {
    const scroll = node.closest('.focus-detail-scroll');
    const input = node.querySelector('textarea');
    return {
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      detailScrollWidth: scroll instanceof HTMLElement ? scroll.scrollWidth : 0,
      detailClientWidth: scroll instanceof HTMLElement ? scroll.clientWidth : 0,
      inputWidth: input ? input.getBoundingClientRect().width : 0,
      contentWidth: node.getBoundingClientRect().width,
    };
  });
  check(
    '手机端快速询问不横向溢出',
    mobileAskLayout.scrollWidth <= mobileAskLayout.clientWidth + 1,
    mobileAskLayout,
  );
  check(
    '手机端详情滚动区不被快速询问撑宽',
    mobileAskLayout.detailScrollWidth <= mobileAskLayout.detailClientWidth + 1,
    mobileAskLayout,
  );
  check(
    '手机端快速询问输入适配宽度',
    mobileAskLayout.inputWidth <= mobileAskLayout.contentWidth + 1,
    mobileAskLayout,
  );
  const mobileAskButton = await mobileAsk.locator('.focus-quick-ask-submit').boundingBox();
  check(
    '手机端快速询问发送按钮 44px',
    Boolean(mobileAskButton && mobileAskButton.height >= 44),
    mobileAskButton,
  );
  await mobile.close();
}

async function main() {
  runUnitChecks();

  const fixture = await startFocusWebFixture();
  const { server, tokenA, humanB, agentE, gateRoom, otherRoom, agentRoom } = fixture;
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();

    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await desktop.addInitScript({ content: initScript(tokenA) });
    const page = await desktop.newPage();
    await page.goto(`${server.base}/`);
    await openEntryBoard(page);
    checkEqual('卡片精简：无「原消息」按钮', await page.locator('.focus-card-source').count(), 0);
    checkEqual(
      '卡片精简：桌面范围 tabs 不在正文旧位置',
      await page.locator('.focus-board > .focus-tabs').count(),
      0,
    );
    const laneWidthsBefore = await page.locator('.focus-lane').evaluateAll((nodes) =>
      nodes.map((node) => Math.round(node.getBoundingClientRect().width * 10) / 10),
    );
    await page.locator('[data-focus-item="fit_gate"] .focus-card-body').click();
    await page.locator('.focus-detail').waitFor({ state: 'visible' });
    const detailWidth = await page
      .locator('.focus-detail')
      .evaluate((node) => node.getBoundingClientRect().width);
    check(
      '详情浮层：列宽保持 320–460',
      detailWidth >= 320 && detailWidth <= 460,
      detailWidth,
    );
    const laneWidthsAfter = await page.locator('.focus-lane').evaluateAll((nodes) =>
      nodes.map((node) => Math.round(node.getBoundingClientRect().width * 10) / 10),
    );
    check(
      '详情浮层：三列宽度不被挤压',
      laneWidthsAfter.length === 3 &&
        laneWidthsAfter.every(
          (width, index) => Math.abs(width - (laneWidthsBefore[index] ?? 0)) <= 1,
        ),
      { before: laneWidthsBefore, after: laneWidthsAfter },
    );
    checkEqual(
      '详情浮层：桌面绝对定位',
      await page.locator('.focus-detail').evaluate((node) => getComputedStyle(node).position),
      'absolute',
    );
    await checkHumanSource(page, otherRoom, humanB.actor_id);
    await checkAgentSource(page, agentRoom, agentE.actor_id);
    await desktop.close();

    await checkUnreadableSources(browser, server.base, tokenA);
    await checkMobileLayout(browser, server.base, tokenA, gateRoom);

    console.log(`\n${checksPassed()} 项检查通过`);
  } finally {
    await browser?.close();
    await fixture.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
