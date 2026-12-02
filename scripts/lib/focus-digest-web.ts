import type { Browser, Page } from 'playwright';
import { openEntryBoard, type FocusWebFixture } from './focus-web-fixture';
import { initScript } from './web-test-fixture';
import { check, checkEqual } from './harness';

export function seedFocusDigest(fixture: FocusWebFixture): void {
  const { db, gateRoom, humanA } = fixture;
  db.prepare(`INSERT INTO focus_digest(digest_id, owner_actor_id, slot_at, created_at, window_start,
    window_end, room_id, room_name, new_message_count, progress, source_from_seq, source_to_seq,
    policy_revision, member_generation)
    SELECT 'digest_web', ?, 0, ?, 0, 1, r.room_id, '发布协作群', 12, '验收已通过，等待发布。', 0, 1,
      r.policy_revision, rm.member_generation FROM rooms r JOIN room_members rm ON rm.room_id = r.room_id
      WHERE r.room_id = ? AND rm.actor_id = ?`)
    .run(humanA.actor_id, Date.now(), gateRoom, humanA.actor_id);
}

export async function checkFocusDigest(page: Page): Promise<void> {
  const digest = page.locator('.focus-digest');
  await digest.locator('li').waitFor();
  checkEqual('最近关注：纯文本 list 单条', await digest.locator('ul > li').count(), 1);
  check('最近关注：群名、数量、一句进展', (await digest.locator('li').innerText())
    .includes('发布协作群 · 12 条新消息 · 验收已通过，等待发布。'));
  check('最近关注：标记更新时间', (await digest.locator('time').innerText()).includes('更新'));
  checkEqual('最近关注：不是卡片', await digest.locator('.focus-card').count(), 0);
  const layout = await digest.evaluate((node) => {
    const row = node.querySelector('li')!;
    const text = node.querySelector('.focus-digest-text')!;
    return { scroll: node.scrollWidth, width: node.clientWidth,
      row: row.getBoundingClientRect().width, text: getComputedStyle(text).whiteSpace };
  });
  check('最近关注：单行且无水平溢出', layout.scroll <= layout.width + 1 && layout.text === 'nowrap', layout);
}

export async function checkFocusDigestStates(browser: Browser, fixture: FocusWebFixture): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await context.addInitScript({ content: initScript(fixture.tokenA) });
    const page = await context.newPage();
    let fail = true;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/mcp', async (route) => {
      if (route.request().headers()['mcp-name'] === 'network_focus_digest_list' && fail) {
        await held;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          jsonrpc: '2.0', id: route.request().postDataJSON().id,
          result: { isError: true, content: [{ type: 'text', text: JSON.stringify({
            code: 'INTERNAL_ERROR', message: '测试错误',
          }) }] },
        }) });
        return;
      }
      await route.continue();
    });
    await page.goto(`${fixture.server.base}/`);
    await page.locator('#focus-entry[data-enabled="1"]').waitFor();
    await openEntryBoard(page);
    await page.locator('.focus-digest [role="status"]').waitFor();
    check('最近关注：保留加载态', (await page.locator('.focus-digest').innerText()).includes('正在读取最近关注'));
    release();
    await page.locator('.focus-digest [role="alert"]').waitFor({ timeout: 15_000 });
    check('最近关注：MCP isError 触发错误态', (await page.locator('.focus-digest').innerText()).includes('最近关注暂时不可用'));
    fail = false;
    await page.locator('.focus-digest button').click();
    await checkFocusDigest(page);
  } finally { await context.close(); }
}
