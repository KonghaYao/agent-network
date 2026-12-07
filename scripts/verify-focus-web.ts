/**
 * Task Focus Web 端验收（TF-06）。
 *
 * 真实迁移 + 临时 DATA_DIR + 真实 Bun 服务，共享 fixture 注册 Human/Agent、
 * 创建房间与消息，再用 SQL 种入 owner 自己的卡与证据。Playwright 在
 * 1440×900 与 390×844 下覆盖入口、浮窗、三列、详情、归档、快速跳转、
 * 原消息直达与返回断点。只做本机验收，不访问生产。
 *
 * 运行：bun scripts/verify-focus-web.ts（会先构建 web）。
 */

import { chromium, type Browser, type Page } from 'playwright';

import { check, checkEqual, checksPassed } from './lib/harness';
import { initScript, rawTool } from './lib/web-test-fixture';
import {
  entryIsHitTarget,
  entryRowLayout,
  openEntryBoard,
  requestId,
  startFocusWebFixture,
  waitText,
} from './lib/focus-web-fixture';

async function closeBoardWithEscape(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  await page.keyboard.press('Escape');
}

async function main() {
  const fixture = await startFocusWebFixture();
  const { server, db, tokenA, tokenC, humanC, gateRoom, otherRoom } = fixture;
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const allErrors: string[] = [];

    // ---------- 桌面：入口、浮窗、三列、详情、归档、SSE ----------
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await desktop.addInitScript({ content: initScript(tokenA) });
    const page = await desktop.newPage();
    page.on('pageerror', (error) => allErrors.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') allErrors.push(`console: ${message.text()}`);
    });
    await page.goto(`${server.base}/`);
    await page.locator('#focus-entry[data-enabled="1"]').waitFor({ state: 'visible' });
    check('入口：未进入聊天也可开启/打开我的看板', (await page.locator('#focus-entry').innerText()).includes('我的看板'));
    check(
      '入口：可见且可点击',
      (await page.locator('#focus-entry').isVisible()) && (await page.locator('#focus-entry').isEnabled()),
    );
    checkEqual('入口：needs_me 计数徽标', (await page.locator('.focus-entry-count').innerText()).trim(), '3');
    const entryLayout = await entryRowLayout(page);
    check('入口：与账号名同处名称行', Boolean(entryLayout?.sameRow), entryLayout);
    check('入口：位于账号名右侧', Boolean(entryLayout?.entryRightOfName), entryLayout);
    check('入口：与账号名同一行', Boolean(entryLayout?.sameLine), entryLayout);
    check(
      '入口：名称行无横向溢出',
      Boolean(
        entryLayout &&
          entryLayout.rowScrollWidth <= entryLayout.rowClientWidth + 1 &&
          entryLayout.entryRight <= entryLayout.rowRight + 0.5,
      ),
      entryLayout,
    );
    await openEntryBoard(page);
    check('浮窗：标题', (await page.locator('#focus-board-title').innerText()).includes('我的看板'));
    check(
      '浮窗：副标题显示需要我的数量',
      (await page.locator('.focus-board-sub').innerText()).includes('林舟的任务秘书 · 3 件需要我'),
    );
    const headerTabs = page.locator('.focus-board-actions .focus-tabs');
    check('浮窗：桌面范围 tabs 在右上动作区', await headerTabs.isVisible());
    checkEqual(
      '浮窗：正文旧位置不再渲染桌面 tabs',
      await page.locator('.focus-board > .focus-tabs').count(),
      0,
    );
    const headerLayout = await page.evaluate(() => {
      const tabs = document.querySelector('.focus-board-actions .focus-tabs');
      const quick = document.getElementById('focus-quick-trigger');
      const close = document.querySelector('#focus-board .spa-dialog-close');
      if (
        !(tabs instanceof HTMLElement) ||
        !(quick instanceof HTMLElement) ||
        !(close instanceof HTMLElement)
      ) {
        return null;
      }
      const tabsBox = tabs.getBoundingClientRect();
      const quickBox = quick.getBoundingClientRect();
      const closeBox = close.getBoundingClientRect();
      const overlapsY = (a: DOMRect, b: DOMRect) => a.top < b.bottom && a.bottom > b.top;
      return {
        tabsRight: tabsBox.right,
        quickLeft: quickBox.left,
        quickRight: quickBox.right,
        closeLeft: closeBox.left,
        tabsQuickSameRow: overlapsY(tabsBox, quickBox),
        quickCloseSameRow: overlapsY(quickBox, closeBox),
      };
    });
    check(
      '浮窗：tabs 在快速跳转左侧，与关闭同一行',
      Boolean(
        headerLayout &&
          headerLayout.tabsRight <= headerLayout.quickLeft + 0.5 &&
          headerLayout.quickRight <= headerLayout.closeLeft + 0.5 &&
          headerLayout.tabsQuickSameRow &&
          headerLayout.quickCloseSameRow,
      ),
      headerLayout,
    );
    checkEqual('浮窗：当前 tab 计数', (await page.locator('.focus-tabs button').nth(0).innerText()).replace(/\s+/gu, ' '), '当前事项 13');
    checkEqual('浮窗：已归档 tab 计数', (await page.locator('.focus-tabs button').nth(1).innerText()).replace(/\s+/gu, ' '), '已归档 1');
    for (const lane of ['needs_me', 'tracking', 'done']) {
      check(`三列可见：${lane}`, await page.locator(`.focus-lane[data-lane="${lane}"]`).isVisible());
    }
    checkEqual(
      '需要我列计数',
      (await page.locator('.focus-lane[data-lane="needs_me"] .focus-lane-count').innerText()).trim(),
      '3',
    );
    checkEqual(
      '跟进中列计数',
      (await page.locator('.focus-lane[data-lane="tracking"] .focus-lane-count').innerText()).trim(),
      '9',
    );
    check('restricted 卡只显示来源已失效', (await page.locator('.focus-card--restricted').innerText()).includes('来源已失效'));
    check(
      'restricted 卡不显示被遮蔽内容',
      !(await page.locator('.focus-card--restricted').innerText()).includes('失去来源的旧事项'),
    );
    check(
      '另一 owner 的事项不出现',
      (await page.locator('#focus-board').getByText('周敏的私事：整理值班表').count()) === 0,
    );
    checkEqual('卡片：不再渲染「原消息」按钮', await page.locator('.focus-card-source').count(), 0);
    checkEqual(
      '卡片：可完成卡显示完成入口',
      await page.locator('[data-focus-item="fit_gate"] .focus-card-action--complete').count(),
      1,
    );
    checkEqual(
      '卡片：已结束卡不显示完成入口',
      await page.locator('[data-focus-item="fit_done"] .focus-card-action--complete').count(),
      0,
    );
    checkEqual(
      '卡片：restricted 卡不显示完成入口',
      await page.locator('[data-focus-item="fit_restricted"] .focus-card-action--complete').count(),
      0,
    );
    const gateMeta = page.locator('[data-focus-item="fit_gate"] .focus-card-meta');
    const gateMetaText = (await gateMeta.innerText()).replace(/\s+/gu, ' ');
    check(
      '卡片：meta 合并等待、截止、来源与时间',
      gateMetaText.includes('等 我来决定') &&
        gateMetaText.includes('今天 16:00') &&
        gateMetaText.includes('2 条来源'),
      gateMetaText,
    );
    checkEqual('卡片：meta 保留时间', await gateMeta.locator('time').count(), 1);
    checkEqual(
      '卡片：显示进度百分比',
      (await page.locator('[data-focus-item="fit_gate"] .focus-card-meta-progress').innerText()).trim(),
      '3/5 · 60%',
    );
    checkEqual(
      '卡片：无 todo 显示 0/0 与 0%',
      (await page.locator('[data-focus-item="fit_done"] .focus-card-meta-progress').innerText()).trim(),
      '0/0 · 0%',
    );
    checkEqual('卡片：只显示前 3 项', await page.locator('[data-focus-item="fit_gate"] .focus-todo').count(), 3);
    checkEqual('卡片：显示剩余项数', await page.locator('[data-focus-item="fit_gate"] .focus-todo-more').innerText(), '+2');
    const cardTodoOrder = await page.locator('[data-focus-item="fit_gate"] .focus-todo').evaluateAll((nodes) =>
      nodes.map((node) => {
        const state = node.querySelector('.focus-todo-state');
        return {
          state: node.getAttribute('data-state'),
          emoji: state?.textContent?.trim(),
          label: state?.getAttribute('aria-label'),
          text: node.textContent?.trim() ?? '',
        };
      }),
    );
    checkEqual(
      '卡片：外部 3 项按 doing → todo → done 排序',
      JSON.stringify(cardTodoOrder.map((todo) => todo.state)),
      JSON.stringify(['doing', 'todo', 'done']),
    );
    checkEqual(
      '卡片：emoji 前缀与 aria-label',
      JSON.stringify(cardTodoOrder.map((todo) => ({ emoji: todo.emoji, label: todo.label }))),
      JSON.stringify([
        { emoji: '🔄', label: '进行中' },
        { emoji: '⬜', label: '待办' },
        { emoji: '✅', label: '已完成' },
      ]),
    );
    check(
      '卡片：原本第 4 位的 doing 项文字可见',
      cardTodoOrder[0]?.text.includes('放行步骤 4') === true,
      cardTodoOrder,
    );
    const metaLayout = await gateMeta.evaluate((node) => {
      const style = getComputedStyle(node);
      const lineHeight = Number.parseFloat(style.lineHeight);
      return {
        height: node.getBoundingClientRect().height,
        lineHeight,
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
      };
    });
    check(
      '卡片：meta 单行且不横向溢出',
      metaLayout.height <= metaLayout.lineHeight * 1.5 + 1 &&
        metaLayout.scrollWidth <= metaLayout.clientWidth + 1,
      metaLayout,
    );
    const cardClamp = await page.evaluate(() => {
      const card = document.querySelector('[data-focus-item="fit_gate"]');
      if (!(card instanceof HTMLElement)) return null;
      const measure = (selector: string) => {
        const node = card.querySelector(selector);
        if (!(node instanceof HTMLElement)) return null;
        const style = getComputedStyle(node);
        const lineHeight = Number.parseFloat(style.lineHeight);
        const original = node.textContent ?? '';
        node.textContent = '这是一段很长的内容，用来验证卡片只显示一行并在末尾省略。'.repeat(4);
        const height = node.getBoundingClientRect().height;
        const clamp = style.getPropertyValue('-webkit-line-clamp').trim();
        const overflow = node.scrollHeight > node.clientHeight + 1;
        node.textContent = original;
        return { clamp, height, lineHeight, overflow };
      };
      return {
        title: measure('.focus-card-title'),
        next: measure('.focus-card-next span'),
        arrow: Boolean(card.querySelector('.focus-card-next svg')),
      };
    });
    check(
      '卡片：标题与下一步各限一行',
      Boolean(
        cardClamp?.title?.clamp === '1' &&
          cardClamp.title.height <= cardClamp.title.lineHeight * 1.5 + 1 &&
          cardClamp.next?.clamp === '1' &&
          cardClamp.next.height <= cardClamp.next.lineHeight * 1.5 + 1,
      ),
      cardClamp,
    );
    check('卡片：下一步保留箭头', Boolean(cardClamp?.arrow));
    if (process.env.FOCUS_SHOTS === '1') {
      await page.screenshot({ path: '/tmp/focus-desktop.png' });
    }
    // 点击遮罩一次收起整窗，再重新打开继续。
    await page.mouse.click(5, 5);
    await page.locator('#focus-board').waitFor({ state: 'detached', timeout: 10_000 });
    check('点击遮罩收起整窗', (await page.locator('#focus-board').count()) === 0);
    await openEntryBoard(page);

    // 详情：桌面右侧浮层，覆盖看板但不挤压三列。
    const laneWidths = () =>
      page.locator('.focus-lane').evaluateAll((nodes) =>
        nodes.map((node) => Math.round(node.getBoundingClientRect().width * 10) / 10),
      );
    const laneWidthsBeforeDetail = await laneWidths();
    await page.locator('[data-focus-item="fit_gate"] .focus-card-body').click();
    await page.locator('.focus-detail').waitFor({ state: 'visible' });
    const laneWidthsAfterDetail = await laneWidths();
    checkEqual('详情：三列数量不变', laneWidthsAfterDetail.length, 3);
    check(
      '详情：打开前后三列宽度不变',
      laneWidthsAfterDetail.every(
        (width, index) => Math.abs(width - (laneWidthsBeforeDetail[index] ?? 0)) <= 1,
      ),
      { before: laneWidthsBeforeDetail, after: laneWidthsAfterDetail },
    );
    const detailLayout = await page.evaluate(() => {
      const detail = document.querySelector('.focus-detail');
      const main = document.querySelector('.focus-board-main');
      const work = document.querySelector('.focus-board-work');
      if (!(detail instanceof HTMLElement) || !(main instanceof HTMLElement) || !(work instanceof HTMLElement)) {
        return null;
      }
      const detailBox = detail.getBoundingClientRect();
      const mainBox = main.getBoundingClientRect();
      const workBox = work.getBoundingClientRect();
      return {
        position: getComputedStyle(detail).position,
        detailLeft: detailBox.left,
        detailRight: detailBox.right,
        detailTop: detailBox.top,
        detailBottom: detailBox.bottom,
        mainLeft: mainBox.left,
        mainRight: mainBox.right,
        workTop: workBox.top,
        workBottom: workBox.bottom,
        workRight: workBox.right,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });
    check('详情：桌面为绝对定位浮层', detailLayout?.position === 'absolute', detailLayout);
    check(
      '详情：覆盖主区右侧且不挤窄三列',
      Boolean(
        detailLayout &&
          Math.abs(detailLayout.mainRight - detailLayout.workRight) <= 1 &&
          detailLayout.detailRight <= detailLayout.workRight + 1 &&
          detailLayout.detailRight >= detailLayout.workRight - 1 &&
          detailLayout.detailLeft > detailLayout.mainLeft &&
          detailLayout.detailLeft < detailLayout.mainRight - 1 &&
          detailLayout.detailTop <= detailLayout.workTop + 1 &&
          detailLayout.detailBottom >= detailLayout.workBottom - 1 &&
          detailLayout.scrollWidth <= detailLayout.clientWidth + 1,
      ),
      detailLayout,
    );
    check('详情：三列仍与浮层同时可见', await page.locator('.focus-lane[data-lane="needs_me"]').isVisible());
    check('详情：标题', (await page.locator('.focus-detail-title').innerText()).includes('确认 RC2 灰度放行'));
    checkEqual(
      '详情：显示进度百分比',
      (await page.locator('.focus-detail-progress').innerText()).trim(),
      '3/5 · 60%',
    );
    checkEqual('详情：完整 5 项', await page.locator('.focus-detail .focus-todo').count(), 5);
    const detailTodoOrder = await page.locator('.focus-detail .focus-todo').evaluateAll((nodes) =>
      nodes.map((node) => {
        const state = node.querySelector('.focus-todo-state');
        return {
          state: node.getAttribute('data-state'),
          emoji: state?.textContent?.trim(),
          label: state?.getAttribute('aria-label'),
          text: node.textContent?.trim() ?? '',
        };
      }),
    );
    checkEqual(
      '详情：按原顺序显示完整清单状态',
      JSON.stringify(detailTodoOrder.map((todo) => todo.state)),
      JSON.stringify(['done', 'done', 'done', 'doing', 'todo']),
    );
    checkEqual(
      '详情：emoji 前缀与 aria-label',
      JSON.stringify(detailTodoOrder.map((todo) => ({ emoji: todo.emoji, label: todo.label }))),
      JSON.stringify([
        { emoji: '✅', label: '已完成' },
        { emoji: '✅', label: '已完成' },
        { emoji: '✅', label: '已完成' },
        { emoji: '🔄', label: '进行中' },
        { emoji: '⬜', label: '待办' },
      ]),
    );
    check(
      '详情：doing 项保持原位置',
      detailTodoOrder[3]?.text.includes('放行步骤 4') === true,
      detailTodoOrder,
    );
    checkEqual('详情：todo 人类只读', await page.locator('.focus-detail .focus-todos input, .focus-detail .focus-todos button').count(), 0);
    await waitText(page, '.focus-evidence-sender', '周敏');
    check('详情：证据显示发送人', (await page.locator('.focus-evidence-sender').allInnerTexts()).includes('周敏'));
    check('详情：证据显示会话名', (await page.locator('.focus-evidence-room').allInnerTexts()).some((text) => text.includes('灰度验收群')));
    check('详情：修订历史可折叠', await page.locator('.focus-revisions summary').isVisible());
    check('详情：底部归档按钮', await page.locator('.focus-archive-button').isVisible());
    check('详情：标记完成按钮与归档并列', await page.locator('.focus-complete-button').isVisible());
    if (process.env.FOCUS_SHOTS === '1') {
      await page.screenshot({ path: '/tmp/focus-desktop-detail.png' });
    }

    // 关闭浮层后三列回到原宽度。
    await page.keyboard.press('Escape');
    await page.locator('.focus-detail').waitFor({ state: 'detached' });
    const laneWidthsAfterClose = await laneWidths();
    check(
      '详情：关闭后三列宽度不变',
      laneWidthsAfterClose.every(
        (width, index) => Math.abs(width - (laneWidthsBeforeDetail[index] ?? 0)) <= 1,
      ),
      { before: laneWidthsBeforeDetail, after: laneWidthsAfterClose },
    );
    // 卡片轻量完成入口：从「跟进中」移到「已结束」，不归档。
    const trackComplete = page.locator(
      '[data-focus-item="fit_track_1"] .focus-card-action--complete',
    );
    check('卡片：可完成时显示完成入口', await trackComplete.isVisible());
    await trackComplete.click();
    await page.locator('#confirm-dialog').waitFor({ state: 'visible' });
    await page.locator('#confirm-dialog-ok').click();
    await page
      .locator('.focus-lane[data-lane="done"] [data-focus-item="fit_track_1"]')
      .waitFor({ state: 'visible' });
    check(
      '卡片完成：移到已结束列',
      (await page.locator('.focus-lane[data-lane="done"] [data-focus-item="fit_track_1"]').count()) === 1,
    );
    check(
      '卡片完成：提示文案区分归档',
      (await page.locator('.focus-notice').innerText()).includes('已移到「已结束」'),
    );

    // 详情完成入口：从未归档卡移到已结束，随后仍从详情手动归档。
    await page.locator('[data-focus-item="fit_gate"] .focus-card-body').click();
    await page.locator('.focus-detail').waitFor({ state: 'visible' });
    await page.locator('.focus-complete-button').click();
    await page.locator('#confirm-dialog').waitFor({ state: 'visible' });
    await page.locator('#confirm-dialog-ok').click();
    await page
      .locator('.focus-lane[data-lane="done"] [data-focus-item="fit_gate"]')
      .waitFor({ state: 'visible' });
    check(
      '详情完成：移到已结束列',
      (await page.locator('.focus-lane[data-lane="done"] [data-focus-item="fit_gate"]').count()) === 1,
    );
    check(
      '详情完成：副标题计数更新',
      (await page.locator('.focus-board-sub').innerText()).includes('2 件需要我'),
    );
    await page.locator('.focus-lane[data-lane="done"] [data-focus-item="fit_gate"] .focus-card-body').click();
    await page.locator('.focus-detail').waitFor({ state: 'visible' });
    await page.locator('.focus-detail-done').waitFor({ state: 'visible' });
    checkEqual('已结束卡不再显示完成按钮', await page.locator('.focus-complete-button').count(), 0);
    check(
      '已结束卡显示状态文案',
      (await page.locator('.focus-detail-done').innerText()).includes('已结束'),
    );
    check('已结束卡仍可归档', await page.locator('.focus-archive-button').isVisible());

    // 归档确认：从列移除、计数更新、轻提示。
    await page.locator('.focus-archive-button').click();
    await page.locator('#confirm-dialog').waitFor({ state: 'visible' });
    await page.locator('#confirm-dialog-ok').click();
    await page.locator('[data-focus-item="fit_gate"]').waitFor({ state: 'detached' });
    check('归档后卡片从列移除', (await page.locator('[data-focus-item="fit_gate"]').count()) === 0);
    check(
      '归档后副标题计数更新',
      (await page.locator('.focus-board-sub').innerText()).includes('2 件需要我'),
    );
    checkEqual(
      '归档后已归档 tab 计数',
      (await page.locator('.focus-tabs button').nth(1).innerText()).replace(/\s+/gu, ' '),
      '已归档 2',
    );
    check('归档轻提示', (await page.locator('.focus-notice').innerText()).includes('已归档『') || (await page.locator('.focus-notice').innerText()).includes('已归档「'));

    // 已归档只读。
    await page.locator('.focus-tabs button').nth(1).click();
    await page.locator('[data-focus-item="fit_gate"]').waitFor({ state: 'visible' });
    check(
      '归档卡：保留归档标记',
      await page.locator('[data-focus-item="fit_gate"] .focus-card-archived').isVisible(),
    );
    check(
      '归档卡：保留归档样式',
      await page
        .locator('[data-focus-item="fit_gate"]')
        .evaluate((node) => node.classList.contains('focus-card--archived')),
    );
    await page.locator('[data-focus-item="fit_gate"] .focus-card-body').click();
    await page.locator('.focus-detail').waitFor({ state: 'visible' });
    check('已归档详情只读（无归档按钮）', (await page.locator('.focus-archive-button').count()) === 0);
    check('已归档详情显示归档时间', (await page.locator('.focus-detail-foot').innerText()).includes('已归档'));
    await page.keyboard.press('Escape');
    await page.locator('.focus-detail').waitFor({ state: 'detached' });
    await page.locator('.focus-tabs button').nth(0).click();

    // SSE：外部归档后看板自动失效，不需要刷新页面。
    await rawTool(tokenA, 'network_focus_archive', {
      item_id: 'fit_done',
      request_id: requestId('archive_sse'),
      expected_version: 1,
    });
    await page.locator('[data-focus-item="fit_done"]').waitFor({ state: 'detached', timeout: 12_000 });
    check('SSE focus.updated 自动刷新列', (await page.locator('[data-focus-item="fit_done"]').count()) === 0);
    checkEqual(
      'SSE 后已归档计数',
      (await page.locator('.focus-tabs button').nth(1).innerText()).replace(/\s+/gu, ' '),
      '已归档 3',
    );

    // ⌘K：快速跳转、输入自动聚焦、方向键、Esc 顺序。
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.keyboard.press('Meta+k');
    await page.locator('#focus-board').waitFor({ state: 'visible' });
    await page.locator('#focus-quick-input').waitFor({ state: 'visible' });
    checkEqual(
      '⌘K 打开快速跳转并聚焦输入',
      await page.evaluate(() => document.activeElement?.id ?? ''),
      'focus-quick-input',
    );
    await page.locator('#focus-quick-input').fill('RC2');
    await page.locator('.focus-quick-row').first().waitFor({ timeout: 10_000 });
    await page.keyboard.press('ArrowDown');
    checkEqual(
      '快速跳转 ↑↓ 选择',
      await page.locator('#focus-quick-results [role="option"]').nth(1).getAttribute('aria-selected'),
      'true',
    );
    await page.keyboard.press('Escape');
    await page.locator('#focus-quick-input').waitFor({ state: 'detached' });
    check('Esc 先收起搜索', await page.locator('#focus-board').isVisible());
    await page.keyboard.press('Escape');
    await page.locator('.focus-detail').waitFor({ state: 'detached' });
    await page.keyboard.press('Meta+k');
    await page.locator('#focus-quick-input').waitFor({ state: 'visible' });

    // 中文组合输入不提交。
    await page.locator('#focus-quick-input').fill('RC2');
    await page.locator('.focus-quick-row').first().waitFor({ timeout: 10_000 });
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('#focus-quick-input');
      if (!input) return;
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          isComposing: true,
        }),
      );
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    check('中文组合输入 Enter 不提交', await page.locator('#focus-quick-input').isVisible());

    // 事项结果：Enter 打开详情。
    await page.locator('#focus-quick-input').fill('整理本轮灰度复盘');
    await page.locator('.focus-quick-row').first().waitFor({ timeout: 10_000 });
    await page.keyboard.press('Enter');
    await page.locator('#focus-quick-input').waitFor({ state: 'detached' });
    await page.locator('.focus-detail-title').filter({ hasText: '整理本轮灰度复盘' }).waitFor();
    check('事项搜索结果打开详情', (await page.locator('.focus-detail-title').innerText()).includes('整理本轮灰度复盘'));
    await page.keyboard.press('Escape');
    await page.locator('.focus-detail').waitFor({ state: 'detached' });

    // 原消息结果：收起浮窗、跨房定位、返回断点恢复搜索词。
    await page.locator('#focus-quick-trigger').click();
    await page.locator('#focus-quick-input').fill('安装包已经交付');
    await page.locator('.focus-quick-row').first().waitFor({ timeout: 10_000 });
    check(
      '原消息结果显示会话与发言人',
      (await page.locator('.focus-quick-row-sub').first().innerText()).includes('灰度验收群'),
    );
    await page.keyboard.press('Enter');
    await page.locator('#focus-board').waitFor({ state: 'detached', timeout: 10_000 });
    await page.waitForURL(`**/c/${otherRoom}`, { timeout: 10_000 });
    await page.locator('.msg.search-active').first().waitFor({ timeout: 10_000 });
    check('原消息跳转到另一会话并高亮', page.url().includes(`/c/${otherRoom}`));
    await page.locator('#focus-return').waitFor({ state: 'visible' });
    await page.locator('#focus-return').click();
    await page.locator('#focus-board').waitFor({ state: 'visible' });
    await page.locator('#focus-quick-input').waitFor({ state: 'visible' });
    checkEqual(
      '返回看板恢复搜索词',
      await page.locator('#focus-quick-input').inputValue(),
      '安装包已经交付',
    );
    await page
      .locator('#focus-quick-results [role="option"][aria-selected="true"]')
      .first()
      .waitFor({ timeout: 10_000 });
    check(
      '返回看板恢复选中结果',
      (await page.locator('#focus-quick-results [role="option"][aria-selected="true"]').count()) === 1,
    );
    await page.keyboard.press('Escape');
    await page.locator('#focus-quick-input').waitFor({ state: 'detached' });

    // 详情 → 原消息 → 返回同一条事项与列滚动位置。
    await page.locator('[data-focus-item="fit_wait"] .focus-card-body').click();
    await page.locator('.focus-detail').waitFor({ state: 'visible' });
    await page
      .locator('.focus-lane[data-lane="tracking"] .focus-lane-cards')
      .evaluate((node) => {
        node.scrollTop = 180;
        node.dispatchEvent(new Event('scroll', { bubbles: true }));
      });
    await page.waitForTimeout(100);
    await page.locator('.focus-evidence-item .focus-card-action').first().click();
    await page.waitForURL(`**/c/${otherRoom}`, { timeout: 10_000 });
    await page.locator('.msg.search-active').first().waitFor({ timeout: 10_000 });
    await page.locator('#focus-return').click();
    await page.locator('#focus-board').waitFor({ state: 'visible' });
    await page.locator('.focus-detail-title').filter({ hasText: '等周敏交付 RC2 安装包' }).waitFor();
    check('返回看板恢复选中事项', (await page.locator('.focus-detail-title').innerText()).includes('等周敏交付 RC2 安装包'));
    await page.waitForFunction(
      () =>
        (document.querySelector<HTMLElement>(
          '.focus-lane[data-lane="tracking"] .focus-lane-cards',
        )?.scrollTop ?? 0) >= 150,
      undefined,
      { timeout: 5_000 },
    );
    check(
      '返回看板恢复列滚动断点',
      (await page
        .locator('.focus-lane[data-lane="tracking"] .focus-lane-cards')
        .evaluate((node) => node.scrollTop)) >= 150,
    );
    await page.keyboard.press('Escape');
    await page.locator('.focus-detail').waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await page.locator('#focus-board').waitFor({ state: 'detached' });
    check('返回后跳转态清除', (await page.locator('#focus-return').count()) === 0);

    // 草稿：原地收起浮窗不改变输入；输入中 ⌘K 让位给编辑器。
    await page.locator('#body').fill('草稿留在原地');
    await page.keyboard.press('Meta+k');
    await page.waitForTimeout(200);
    check('输入草稿时 ⌘K 不抢焦点', (await page.locator('#focus-board').count()) === 0);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press('Meta+k');
    await page.locator('#focus-board').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#focus-quick-input').waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await page.locator('.focus-detail').waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await page.locator('#focus-board').waitFor({ state: 'detached' });
    checkEqual('原地收起浮窗草稿仍在', await page.locator('#body').inputValue(), '草稿留在原地');
    await desktop.close();

    // ---------- 布局：窄侧栏与手机首页中入口保持在名称行 ----------
    const narrow = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'dark',
    });
    await narrow.addInitScript({ content: initScript(tokenA) });
    await narrow.addInitScript({
      content:
        "try { localStorage.setItem('agent-network-ui-v1', JSON.stringify({ state: { homeLayout: null, sidebarWidth: 280 }, version: 1 })); } catch (error) {}",
    });
    const narrowPage = await narrow.newPage();
    await narrowPage.goto(`${server.base}/`);
    await narrowPage.locator('#focus-entry').waitFor({ state: 'visible' });
    const narrowWidth = await narrowPage
      .locator('#sidebar')
      .evaluate((node) => node.getBoundingClientRect().width);
    check('窄侧栏：宽度为 280', narrowWidth >= 279 && narrowWidth <= 281, narrowWidth);
    const narrowLayout = await entryRowLayout(narrowPage);
    check(
      '窄侧栏：入口仍在名称行右侧',
      Boolean(
        narrowLayout?.sameRow &&
          narrowLayout.sameLine &&
          narrowLayout.entryRightOfName,
      ),
      narrowLayout,
    );
    check(
      '窄侧栏：入口不换行到独立一行',
      Boolean(
        narrowLayout &&
          narrowLayout.rowScrollWidth <= narrowLayout.rowClientWidth + 1 &&
          narrowLayout.entryRight <= narrowLayout.rowRight + 0.5,
      ),
      narrowLayout,
    );
    check('窄侧栏：入口未被遮挡', await entryIsHitTarget(narrowPage));
    const darkColors = await narrowPage.locator('#focus-entry').evaluate((node) => ({
      color: getComputedStyle(node).color,
      sidebarBackground: getComputedStyle(node.closest('.sidebar') ?? document.body).backgroundColor,
    }));
    check(
      '窄侧栏暗色：入口文字可见',
      darkColors.color !== darkColors.sidebarBackground && darkColors.color !== 'rgba(0, 0, 0, 0)',
      darkColors,
    );
    const longNameLayout = await narrowPage.evaluate(() => {
      const name = document.getElementById('account-name');
      const entry = document.getElementById('focus-entry');
      const row = name?.closest('.account-name-row');
      if (!name || !entry || !(row instanceof HTMLElement)) return null;
      name.textContent = '这是一个很长的账号名称用于验证省略号';
      const nameStyle = getComputedStyle(name);
      const nameBox = name.getBoundingClientRect();
      const entryBox = entry.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      return {
        ellipsis:
          nameStyle.textOverflow === 'ellipsis' &&
          nameStyle.whiteSpace === 'nowrap' &&
          name.scrollWidth > name.clientWidth,
        entryRight: entryBox.left >= nameBox.right - 0.5,
        sameLine: entryBox.top >= rowBox.top - 0.5 && entryBox.bottom <= rowBox.bottom + 0.5,
        noOverflow: row.scrollWidth <= row.clientWidth + 1 && entryBox.right <= rowBox.right + 0.5,
      };
    });
    check(
      '窄侧栏：长名称省略且入口仍在行内',
      Boolean(
        longNameLayout?.ellipsis &&
          longNameLayout.entryRight &&
          longNameLayout.sameLine &&
          longNameLayout.noOverflow,
      ),
      longNameLayout,
    );
    await narrow.close();

    const mobileHome = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    await mobileHome.addInitScript({ content: initScript(tokenA) });
    const mobileHomePage = await mobileHome.newPage();
    await mobileHomePage.goto(`${server.base}/`);
    await mobileHomePage.locator('#focus-entry').waitFor({ state: 'visible' });
    const mobileLayout = await entryRowLayout(mobileHomePage);
    check(
      '手机首页：入口仍在名称行右侧',
      Boolean(
        mobileLayout?.sameRow &&
          mobileLayout.sameLine &&
          mobileLayout.entryRightOfName,
      ),
      mobileLayout,
    );
    check(
      '手机首页：入口不换行到独立一行',
      Boolean(
        mobileLayout &&
          mobileLayout.rowScrollWidth <= mobileLayout.rowClientWidth + 1 &&
          mobileLayout.entryRight <= mobileLayout.rowRight + 0.5,
      ),
      mobileLayout,
    );
    check('手机首页：入口未被遮挡', await entryIsHitTarget(mobileHomePage));
    const mobileEntryBox = await mobileHomePage.locator('#focus-entry').boundingBox();
    check(
      '手机首页：入口保留 44px 触控高度',
      Boolean(mobileEntryBox && mobileEntryBox.height >= 44),
      mobileEntryBox,
    );
    await mobileHome.close();

    // ---------- 错误重试：列表请求失败 → 一行错误 → 重试恢复 ----------
    const failContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await failContext.addInitScript({ content: initScript(tokenA) });
    const failPage = await failContext.newPage();
    await failPage.route('**/mcp', async (route) => {
      if (route.request().headers()['mcp-name'] === 'network_focus_list') {
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await failPage.goto(`${server.base}/`);
    await openEntryBoard(failPage);
    await failPage.locator('.focus-state').filter({ hasText: '看板暂时打不开' }).waitFor({ timeout: 10_000 });
    check('列表失败显示一行错误', (await failPage.locator('.focus-state').innerText()).includes('看板暂时打不开'));
    check(
      '错误文案不暴露 HTTP/SQL',
      !/HTTP|SQL|500|fetch/iu.test(await failPage.locator('.focus-state').innerText()),
    );
    await failPage.unroute('**/mcp');
    await failPage.locator('.focus-state .focus-retry').click();
    await failPage.locator('[data-focus-item="fit_retro"]').waitFor({ timeout: 10_000 });
    check('错误重试后恢复三列', await failPage.locator('[data-focus-item="fit_retro"]').isVisible());
    await failContext.close();

    // ---------- 手机：AccountMenu 入口、近全屏、三 tab、详情替换列表 ----------
    const mobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    await mobile.addInitScript({ content: initScript(tokenA) });
    const mobilePage = await mobile.newPage();
    await mobilePage.goto(`${server.base}/c/${gateRoom}`);
    await mobilePage.locator('#account-menu-toggle').waitFor({ state: 'visible' });
    await mobilePage.locator('#account-menu-toggle').click();
    const focusItem = mobilePage.getByRole('menuitem', { name: /我的看板/ });
    await focusItem.waitFor({ timeout: 10_000 });
    check('手机端菜单第一组入口与计数', (await focusItem.innerText()).includes('2 件需要我'));
    await focusItem.click();
    await mobilePage.locator('#focus-board').waitFor({ state: 'visible' });
    checkEqual(
      '手机端：右上动作区不渲染范围 tabs',
      await mobilePage.locator('.focus-board-actions .focus-tabs').count(),
      0,
    );
    const mobileTabs = mobilePage.locator('.focus-board > .focus-tabs');
    check('手机端：范围 tabs 在标题下方可见', await mobileTabs.isVisible());
    const mobileTabsLayout = await mobilePage.evaluate(() => {
      const sub = document.querySelector('.focus-board-sub');
      const tabs = document.querySelector('.focus-board > .focus-tabs');
      if (!(sub instanceof HTMLElement) || !(tabs instanceof HTMLElement)) return null;
      const subBox = sub.getBoundingClientRect();
      const tabsBox = tabs.getBoundingClientRect();
      return {
        subBottom: subBox.bottom,
        tabsTop: tabsBox.top,
        tabsBottom: tabsBox.bottom,
        tabsWidth: tabsBox.width,
        boardWidth: document.getElementById('focus-board')?.getBoundingClientRect().width ?? 0,
        tabCount: tabs.querySelectorAll('[role="tab"]').length,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });
    check(
      '手机端：范围 tabs 位于副标题下方且不溢出',
      Boolean(
        mobileTabsLayout &&
          mobileTabsLayout.tabsTop >= mobileTabsLayout.subBottom - 0.5 &&
          mobileTabsLayout.tabCount === 2 &&
          mobileTabsLayout.tabsWidth <= mobileTabsLayout.boardWidth + 1 &&
          mobileTabsLayout.scrollWidth <= mobileTabsLayout.clientWidth + 1,
      ),
      mobileTabsLayout,
    );
    checkEqual(
      '手机端：卡片显示进度',
      (await mobilePage.locator('[data-focus-item="fit_retro"] .focus-card-meta-progress').innerText()).trim(),
      '1/3 · 33%',
    );
    const mobileTodoOrder = await mobilePage
      .locator('[data-focus-item="fit_retro"] .focus-todo')
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const state = node.querySelector('.focus-todo-state');
          return {
            state: node.getAttribute('data-state'),
            emoji: state?.textContent?.trim(),
            label: state?.getAttribute('aria-label'),
            text: node.textContent?.trim() ?? '',
          };
        }),
      );
    checkEqual(
      '手机端：doing 排到卡片首位',
      JSON.stringify(mobileTodoOrder.map((todo) => todo.state)),
      JSON.stringify(['doing', 'todo', 'done']),
    );
    checkEqual(
      '手机端：emoji 前缀与 aria-label',
      JSON.stringify(mobileTodoOrder.map((todo) => ({ emoji: todo.emoji, label: todo.label }))),
      JSON.stringify([
        { emoji: '🔄', label: '进行中' },
        { emoji: '⬜', label: '待办' },
        { emoji: '✅', label: '已完成' },
      ]),
    );
    check(
      '手机端：doing 项文字可见',
      mobileTodoOrder[0]?.text.includes('整理并发送复盘') === true &&
        mobileTodoOrder[2]?.text.includes('准备复盘材料') === true,
      mobileTodoOrder,
    );
    const mobileCardLayout = await mobilePage
      .locator('[data-focus-item="fit_retro"]')
      .evaluate((node) => {
        const meta = node.querySelector('.focus-card-meta');
        const todos = [...node.querySelectorAll('.focus-todo')];
        return {
          cardScrollWidth: node.scrollWidth,
          cardClientWidth: node.clientWidth,
          metaScrollWidth: meta?.scrollWidth ?? 0,
          metaClientWidth: meta?.clientWidth ?? 0,
          todoOverflow: todos.some((todo) => todo.scrollWidth > todo.clientWidth + 1),
        };
      });
    check(
      '手机端：卡片、meta 与 todo 不横向溢出',
      mobileCardLayout.cardScrollWidth <= mobileCardLayout.cardClientWidth + 1 &&
        mobileCardLayout.metaScrollWidth <= mobileCardLayout.metaClientWidth + 1 &&
        !mobileCardLayout.todoOverflow,
      mobileCardLayout,
    );
    const boardBox = await mobilePage.locator('#focus-board').boundingBox();
    check(
      '手机端近全屏并留边距',
      Boolean(boardBox && boardBox.width >= 370 && boardBox.height >= 820),
      boardBox,
    );
    checkEqual(
      '手机端三栏 tab 数量',
      await mobilePage.locator('.focus-mobile-tabs [role="tab"]').count(),
      3,
    );
    if (process.env.FOCUS_SHOTS === '1') {
      await mobilePage.screenshot({ path: '/tmp/focus-mobile.png' });
    }
    await mobilePage.locator('.focus-mobile-tabs [data-lane="tracking"]').click();
    check('手机端切换栏目', await mobilePage.locator('.focus-lane[data-lane="tracking"]').isVisible());
    check('手机端只显示当前栏目', (await mobilePage.locator('.focus-lane').count()) === 1);
    await mobilePage.locator('[data-focus-item="fit_wait"] .focus-card-body').click();
    await mobilePage.locator('.focus-detail').waitFor({ state: 'visible' });
    check('手机端详情替换列表', (await mobilePage.locator('.focus-lane').count()) === 0);
    const mobileDetailLayout = await mobilePage.evaluate(() => {
      const detail = document.querySelector('.focus-detail');
      const board = document.querySelector('#focus-board');
      if (!(detail instanceof HTMLElement) || !(board instanceof HTMLElement)) return null;
      return {
        position: getComputedStyle(detail).position,
        detailWidth: detail.getBoundingClientRect().width,
        boardWidth: board.getBoundingClientRect().width,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });
    check('手机端详情：不绝对覆盖列表', mobileDetailLayout?.position === 'static', mobileDetailLayout);
    check(
      '手机端详情：不横向溢出',
      Boolean(
        mobileDetailLayout &&
          mobileDetailLayout.detailWidth <= mobileDetailLayout.boardWidth + 1 &&
          mobileDetailLayout.scrollWidth <= mobileDetailLayout.clientWidth + 1,
      ),
      mobileDetailLayout,
    );
    await mobilePage.locator('.focus-detail-back').click();
    await mobilePage.locator('.focus-lane[data-lane="tracking"]').waitFor({ state: 'visible' });
    check('手机端返回栏目', await mobilePage.locator('.focus-lane[data-lane="tracking"]').isVisible());
    await mobilePage.locator('.focus-tabs button').nth(1).click();
    await mobilePage.locator('.focus-archive-grid').waitFor({ state: 'visible' });
    check('手机端已归档列表', (await mobilePage.locator('.focus-archive-grid .focus-card').count()) >= 3);
    await mobile.close();

    // ---------- 首次开启：provisioning 静默准备 → 轮询 active → 空态 ----------
    const enable = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await enable.addInitScript({ content: initScript(tokenC) });
    const enablePage = await enable.newPage();
    await enablePage.goto(`${server.base}/`);
    await enablePage.locator('#focus-entry').waitFor({ state: 'visible' });
    checkEqual('未开启入口文案', (await enablePage.locator('#focus-entry').innerText()).trim(), '开启任务秘书');
    await enablePage.locator('#focus-entry').click();
    await enablePage.locator('#focus-board').waitFor({ state: 'visible' });
    await enablePage.locator('.focus-state').filter({ hasText: '秘书正在准备你的看板' }).waitFor({ timeout: 10_000 });
    check('provisioning 显示安静准备态', (await enablePage.locator('.focus-state').innerText()).includes('秘书正在准备你的看板'));
    await enablePage
      .locator('.focus-state')
      .filter({ hasText: '秘书暂不可用，稍后重试' })
      .waitFor({ timeout: 20_000 });
    check(
      'provisioning 超时只显示一行不可用与重试',
      (await enablePage.locator('.focus-state').innerText()).includes('秘书暂不可用，稍后重试') &&
        (await enablePage.locator('.focus-state .focus-retry').count()) === 1,
    );
    await enablePage.locator('.focus-state .focus-retry').click();
    await enablePage
      .locator('.focus-state')
      .filter({ hasText: '秘书正在准备你的看板' })
      .waitFor({ timeout: 5_000 });
    db.prepare(
      "UPDATE focus_bindings SET status = 'active', enabled_at = ?, updated_at = ? WHERE owner_actor_id = ?",
    ).run(Date.now(), Date.now(), humanC.actor_id);
    await enablePage.locator('.focus-state').filter({ hasText: '秘书还没有整理出需要你处理的事' }).waitFor({ timeout: 12_000 });
    check('active 后加载并显示空态', (await enablePage.locator('.focus-state').innerText()).includes('秘书还没有整理出需要你处理的事'));
    await enable.close();

    check('浏览器无未捕获错误', allErrors.length === 0, allErrors.slice(0, 4));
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
