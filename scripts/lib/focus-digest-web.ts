import type { Browser, Page } from 'playwright';
import { openEntryBoard, type FocusWebFixture } from './focus-web-fixture';
import { initScript } from './web-test-fixture';
import { check, checkEqual } from './harness';

const HOUR = 60 * 60 * 1000;
/** 固定时间戳让「MM/DD HH:mm」断言不受运行时区与当前时间影响。 */
const DIGEST_AT = Date.UTC(2026, 10, 4, 6, 30);
const GATE = {
  digestId: 'digest_web', slotAt: 2, name: '发布协作群', count: 12,
  progress: '验收已通过，等待发布。', at: DIGEST_AT,
};
const GATE_STALE = {
  digestId: 'digest_web_stale', slotAt: 1, name: '发布协作群', count: 3,
  progress: '旧进展不应显示。', at: DIGEST_AT - HOUR,
};
const OTHER = {
  digestId: 'digest_web_other', slotAt: 2, name: '灰度验收与移动端回归协作群', count: 5,
  progress: '灰度批次 3 已观察 24 小时，错误率与延迟均低于阈值，等待明早的放量复核结论。',
  at: DIGEST_AT - 60 * 1000,
};

function expectedTime(at: number): string {
  return new Date(at).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

export function seedFocusDigest(fixture: FocusWebFixture): void {
  const { db, gateRoom, otherRoom, humanA } = fixture;
  const insert = db.prepare(`INSERT INTO focus_digest(digest_id, owner_actor_id, slot_at, created_at,
    window_start, window_end, room_id, room_name, new_message_count, progress, source_from_seq,
    source_to_seq, policy_revision, member_generation)
    SELECT ?, ?, ?, ?, 0, 1, r.room_id, ?, ?, ?, 0, 1, r.policy_revision, rm.member_generation
    FROM rooms r JOIN room_members rm ON rm.room_id = r.room_id
    WHERE r.room_id = ? AND rm.actor_id = ?`);
  for (const row of [GATE, GATE_STALE, OTHER]) {
    const roomId = row.digestId === OTHER.digestId ? otherRoom : gateRoom;
    insert.run(row.digestId, humanA.actor_id, row.slotAt, row.at,
      row.name, row.count, row.progress, roomId, humanA.actor_id);
  }
}

function isMobile(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1440) < 760;
}

export async function checkFocusDigest(page: Page): Promise<void> {
  const digest = page.locator('.focus-digest');
  await digest.locator('tbody tr').first().waitFor();
  const mobile = isMobile(page);
  const headers = digest.locator('thead th');
  checkEqual('最近关注：表头四列', await headers.count(), 4);
  checkEqual('最近关注：表头文案', (await headers.allInnerTexts()).join('|'),
    '群|新消息|一句进展|更新');
  checkEqual('最近关注：列头均为 scope=col', await digest.locator('thead th[scope="col"]').count(), 4);

  const rows = digest.locator('tbody tr');
  checkEqual('最近关注：按群去重后的行数', await rows.count(), 2);
  check('最近关注：旧摘要被去重', !(await digest.innerText()).includes(GATE_STALE.progress));

  const gateRow = rows.filter({ hasText: GATE.name });
  checkEqual('最近关注：群名', (await gateRow.locator('th[scope="row"]').innerText()).trim(), GATE.name);
  checkEqual('最近关注：新消息数', (await gateRow.locator('.focus-digest-count').innerText()).trim(),
    String(GATE.count));
  checkEqual('最近关注：一句进展', (await gateRow.locator('.focus-digest-progress').innerText()).trim(),
    GATE.progress);
  checkEqual('最近关注：更新时间 MM/DD HH:mm', (await gateRow.locator('time').innerText()).trim(),
    expectedTime(GATE.at));
  checkEqual('最近关注：更新时间 datetime', await gateRow.locator('time').getAttribute('datetime'),
    new Date(GATE.at).toISOString());

  const otherRow = rows.filter({ hasText: OTHER.name });
  checkEqual('最近关注：第二条新消息数', (await otherRow.locator('.focus-digest-count').innerText()).trim(),
    String(OTHER.count));
  checkEqual('最近关注：第二条一句进展',
    (await otherRow.locator('.focus-digest-progress').innerText()).trim(), OTHER.progress);
  checkEqual('最近关注：第二条更新时间',
    (await otherRow.locator('time').innerText()).trim(), expectedTime(OTHER.at));

  const roomLayout = await otherRow.locator('th[scope="row"]').evaluate((node) => {
    const name = node.querySelector('.focus-digest-room-name');
    if (!(name instanceof HTMLElement)) return null;
    const style = getComputedStyle(name);
    return {
      title: node.getAttribute('title'),
      width: node.getBoundingClientRect().width,
      ellipsis: style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap',
      clipped: name.scrollWidth > name.clientWidth,
    };
  });
  check('最近关注：群名限宽、title 保留全名',
    Boolean(roomLayout && roomLayout.title === OTHER.name && roomLayout.width <= 162 &&
      roomLayout.ellipsis && roomLayout.clipped), roomLayout);

  const progressStyle = await digest.locator('.focus-digest-progress').first().evaluate((node) => {
    const style = getComputedStyle(node);
    return { whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap,
      textOverflow: style.textOverflow };
  });
  check('最近关注：进展完整换行且不省略',
    progressStyle.whiteSpace === 'normal' && progressStyle.overflowWrap === 'anywhere' &&
      progressStyle.textOverflow !== 'ellipsis', progressStyle);

  checkEqual('最近关注：表头 sticky',
    await headers.first().evaluate((node) => getComputedStyle(node).position), 'sticky');
  checkEqual('最近关注：表格容器最多 240px',
    await digest.locator('.focus-digest-scroll').evaluate((node) => getComputedStyle(node).maxHeight),
    '240px');
  const sticky = await digest.locator('.focus-digest-scroll').evaluate((node) => {
    const previousMax = node.style.maxHeight;
    node.style.maxHeight = '40px';
    node.scrollTop = node.scrollHeight;
    const header = node.querySelector('thead th')!;
    const result = {
      scrollTop: node.scrollTop,
      headerTop: header.getBoundingClientRect().top - node.getBoundingClientRect().top,
    };
    node.style.maxHeight = previousMax;
    node.scrollTop = 0;
    return result;
  });
  check('最近关注：纵向滚动时表头固定', sticky.scrollTop > 0 && sticky.headerTop <= 2, sticky);
  checkEqual('最近关注：不是卡片', await digest.locator('.focus-card').count(), 0);

  const layout = await digest.evaluate((node) => {
    const scroll = node.querySelector<HTMLElement>('.focus-digest-scroll')!;
    const table = node.querySelector<HTMLElement>('.focus-digest-table')!;
    const board = document.getElementById('focus-board');
    const doc = document.documentElement;
    return {
      scrollWidth: scroll.scrollWidth, clientWidth: scroll.clientWidth,
      tableWidth: table.getBoundingClientRect().width,
      docScrollWidth: doc.scrollWidth, docClientWidth: doc.clientWidth,
      boardScrollWidth: board?.scrollWidth ?? 0, boardClientWidth: board?.clientWidth ?? 0,
    };
  });
  if (mobile) {
    check('最近关注：手机端表格可横向滚动',
      layout.tableWidth >= 560 && layout.scrollWidth > layout.clientWidth + 1, layout);
    check('最近关注：手机端看板不横向溢出',
      layout.docScrollWidth <= layout.docClientWidth + 1 &&
        layout.boardScrollWidth <= layout.boardClientWidth + 1, layout);
  } else {
    check('最近关注：桌面端表格不横向溢出',
      layout.scrollWidth <= layout.clientWidth + 1, layout);
  }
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
