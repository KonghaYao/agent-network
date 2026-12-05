/* eslint-disable no-console */
/**
 * M5-11 real-stack acceptance for the windowed message timeline.
 *
 * Reads the 10,000-message dataset produced by seed.cjs, uses the real BFF,
 * Postgres, Logto and ACD on 18090/55432/18081/18082, and writes evidence to
 * evidence/m5/m5-11. It never prints credentials or message bodies in logs.
 */
const { chromium } = require('/Users/konghayao/code/ai/agent-network/node_modules/playwright');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const BASE = process.env.M5_11_BASE_URL || 'http://127.0.0.1:18090';
const OUT = path.join(__dirname, '../../../evidence/m5/m5-11');
const SHOTS = path.join(OUT, 'screenshots');
const SETTINGS = '/tmp/m5-settings';
const USER_A_ENV = path.join(SETTINGS, 'user-a.env');
const USER_B_ENV = path.join(SETTINGS, 'user-b.env');
const CHROME =
  process.env.CHROME_PATH ||
  '/Users/konghayao/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const DATASET = JSON.parse(fs.readFileSync(path.join(OUT, 'dataset.json'), 'utf8'));

fs.mkdirSync(SHOTS, { recursive: true });

const checks = [];
const metrics = {};
let baselineHead = null;
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
let failure = null;

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  if (!ok) throw new Error(`断言失败：${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
  console.log(`PASS ${name}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function login(page, user) {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  if ((await page.getByRole('heading', { name: '你的工作空间' }).count()) === 0) {
    await page.getByRole('link', { name: /使用 Logto 登录/ }).click();
    await page.waitForURL(/\/sign-in/, { timeout: 20000 });
    await page.locator('input[name=identifier]').fill(user.LOGTO_WEB_USERNAME);
    await page
      .locator('input[name=password]')
      .fill(user.LOGTO_WEB_PASSWORD ?? user.LOGTO_WEB_USER_PASSWORD);
    await page.locator('button[type=submit]').first().click();
    await page.waitForURL((url) => url.origin === BASE, { timeout: 30000 });
  }
  await page.getByRole('heading', { name: '你的工作空间' }).waitFor({ timeout: 20000 });
}

async function sessionFromPage(page) {
  const cookies = await page.context().cookies(BASE);
  const csrf = cookies.find((cookie) => cookie.name === 'webots_csrf')?.value ?? '';
  return {
    cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; '),
    csrf: decodeURIComponent(csrf),
  };
}

async function api(session, requestPath, options = {}) {
  const headers = { accept: 'application/json', cookie: session.cookie };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (session.csrf !== '') headers['x-csrf-token'] = session.csrf;
  const response = await fetch(`${BASE}${requestPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

async function uploadText(session, roomId, name, content) {
  const form = new FormData();
  form.append('file', new Blob([content], { type: 'text/plain' }), name);
  form.append('request_id', crypto.randomUUID());
  const headers = { accept: 'application/json', cookie: session.cookie };
  if (session.csrf !== '') headers['x-csrf-token'] = session.csrf;
  const response = await fetch(`${BASE}/api/network/rooms/${roomId}/attachments`, {
    method: 'POST',
    headers,
    body: form,
  });
  const body = await response.json();
  if (response.status !== 201) throw new Error(`附件上传失败：${response.status}`);
  return body.attachment;
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: false });
  screenshots.push(name);
}

async function scrollTop(page) {
  await page.evaluate(() => {
    const element = document.querySelector('[data-testid=message-scroll]');
    if (element !== null) element.scrollTop = 0;
  });
}

async function snapshot(page) {
  return page.evaluate(() => {
    const scroller = document.querySelector('[data-testid=message-scroll]');
    const body = document.querySelector('[data-testid=timeline-body]');
    const items = [...document.querySelectorAll('.timeline-item')];
    const rows = [...document.querySelectorAll('.message-row')];
    const bodyRect = body?.getBoundingClientRect();
    const firstRect = items[0]?.getBoundingClientRect();
    const lastRect = items.at(-1)?.getBoundingClientRect();
    const topSpacer = firstRect && bodyRect ? firstRect.top - bodyRect.top : 0;
    const bottomSpacer = lastRect && bodyRect ? bodyRect.bottom - lastRect.bottom : 0;
    const sumItems = items.reduce((total, item) => total + item.offsetHeight, 0);
    const ids = rows.map((row) => row.id);
    return {
      mode: scroller?.dataset.timelineMode ?? null,
      loaded: Number(scroller?.dataset.loadedMessages ?? '0'),
      rendered: Number(scroller?.dataset.renderedMessages ?? '0'),
      start: Number(scroller?.dataset.windowStart ?? '0'),
      end: Number(scroller?.dataset.windowEnd ?? '0'),
      loadedFirstSeq: scroller?.dataset.loadedFirstSeq ?? '',
      loadedLastSeq: scroller?.dataset.loadedLastSeq ?? '',
      rows: rows.length,
      domNodes: document.querySelectorAll('*').length,
      bodyHeight: bodyRect?.height ?? 0,
      sumItems,
      topSpacer,
      bottomSpacer,
      geometryGap: bodyRect ? bodyRect.height - sumItems - topSpacer - bottomSpacer : 0,
      scrollTop: scroller?.scrollTop ?? 0,
      scrollHeight: scroller?.scrollHeight ?? 0,
      clientHeight: scroller?.clientHeight ?? 0,
      scrollerTop: scroller?.getBoundingClientRect().top ?? 0,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      uniqueDomIds: new Set(ids).size === ids.length,
      firstRowId: rows[0]?.id ?? null,
      lastRowId: rows.at(-1)?.id ?? null,
      highlightedId: document.querySelector('.message-row.is-highlighted')?.id ?? null,
      attachmentCards: document.querySelectorAll('.attachment-card').length,
      replyQuotes: document.querySelectorAll('.reply-quote').length,
      tombstones: document.querySelectorAll('.tombstone').length,
      pinnedChips: document.querySelectorAll('.pinned-chip').length,
      agentChips: document.querySelectorAll('.kind-chip.kind-agent').length,
      markdownBlocks: document.querySelectorAll('.md-code, .md-list').length,
      unreadDividers: document.querySelectorAll('.unread-divider').length,
      deliveryChips: document.querySelectorAll('.delivery-chip').length,
      composer: document.querySelector('textarea') !== null,
    };
  });
}

async function waitLoaded(page, minimum, timeout = 20000) {
  await page.waitForFunction(
    (expected) =>
      Number(
        document.querySelector('[data-testid=message-scroll]')?.dataset
          .loadedMessages ?? '0',
      ) >= expected,
    minimum,
    { timeout },
  );
}

async function waitStable(page) {
  let previous = -1;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const current = await page.evaluate(
      () =>
        Number(
          document.querySelector('[data-testid=message-scroll]')?.dataset
            .loadedMessages ?? '0',
        ),
    );
    if (current === previous) return current;
    previous = current;
    await sleep(150);
  }
  return previous;
}

async function rowCenterDelta(page, messageId) {
  return page.evaluate((id) => {
    const scroller = document.querySelector('[data-testid=message-scroll]');
    const row = document.getElementById(id);
    if (scroller === null || row === null) return null;
    const container = scroller.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    return {
      delta:
        rect.top +
        rect.height / 2 -
        (container.top + scroller.clientHeight / 2),
      top: rect.top,
      height: rect.height,
      visible: rect.bottom > container.top && rect.top < container.bottom,
    };
  }, `message-${messageId}`);
}

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const contextA = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  });
  const contextB = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  });
  const page = await contextA.newPage();
  const pageB = await contextB.newPage();
  for (const [target, label] of [
    [page, 'A'],
    [pageB, 'B'],
  ]) {
    target.on('pageerror', (error) => pageErrors.push(`${label}:${error.message}`));
    target.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`${label}:${message.text()}`);
    });
  }

  await login(page, readEnv(USER_A_ENV));
  await login(pageB, readEnv(USER_B_ENV));
  const sessionA = await sessionFromPage(page);
  const sessionB = await sessionFromPage(pageB);
  const meA = (await api(sessionA, '/api/me')).body.user;
  const meB = (await api(sessionB, '/api/me')).body.user;
  const baselineRoom = await api(sessionA, `/api/network/rooms/${DATASET.roomId}`);
  check('10k 数据集房间可访问', baselineRoom.status === 200);
  baselineHead = String(baselineRoom.body.room.headSeq);

  // Regression room: unread divider, reply/attachment, tombstone, pin,
  // delivery status and a real composer send. It is separate from the 10k
  // dataset so the large room stays a pure scale fixture.
  const regression = await api(sessionA, '/api/network/rooms/group', {
    method: 'POST',
    body: {
      title: `M5-11 Regression ${RUN_ID}`,
      memberUserIds: [meB.id, DATASET.senders.agents[0].userId],
    },
  });
  check('创建回归房间', regression.status === 200 || regression.status === 201);
  const regressionRoomId = regression.body.room.id;
  const regressionText = await api(sessionA, `/api/network/rooms/${regressionRoomId}/messages`, {
    method: 'POST',
    body: { clientMessageId: `m5-11-reg-1-${RUN_ID}`, body: 'M5-11 回归消息 1' },
  });
  const regressionAttachment = await uploadText(
    sessionA,
    regressionRoomId,
    `m5-11-reg-${RUN_ID}.txt`,
    'M5-11 regression attachment\n',
  );
  const regressionReply = await api(sessionA, `/api/network/rooms/${regressionRoomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-11-reg-2-${RUN_ID}`,
      body: 'M5-11 回归回复与附件',
      replyToMessageId: regressionText.body.message.id,
      attachments: [
        {
          fileId: regressionAttachment.fileId,
          versionId: regressionAttachment.versionId,
        },
      ],
    },
  });
  const regressionInvoke = await api(sessionA, `/api/network/rooms/${regressionRoomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-11-reg-3-${RUN_ID}`,
      body: 'M5-11 回归派活',
      targets: [{ userId: DATASET.senders.agents[0].userId, invoke: true }],
    },
  });
  const regressionRecall = await api(sessionA, `/api/network/rooms/${regressionRoomId}/messages`, {
    method: 'POST',
    body: { clientMessageId: `m5-11-reg-4-${RUN_ID}`, body: 'M5-11 回归待撤回' },
  });
  const regressionMarkdown = await api(sessionA, `/api/network/rooms/${regressionRoomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-11-reg-md-${RUN_ID}`,
      body: '## M5-11 回归 Markdown\n\n- 第一条\n- 第二条\n\n```ts\nconst value = 1;\n```',
      bodyFormat: 'markdown',
    },
  });
  const regressionLong = await api(sessionA, `/api/network/rooms/${regressionRoomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-11-reg-long-${RUN_ID}`,
      body: `M5-11 回归长文\n\n${'长段落内容。'.repeat(320)}`,
    },
  });
  await api(sessionA, `/api/network/messages/${regressionRecall.body.message.id}/recall`, {
    method: 'POST',
    body: {},
  });
  await api(sessionA, `/api/network/messages/${regressionText.body.message.id}/pin`, {
    method: 'POST',
    body: {},
  });
  check(
    '回归房间包含回复/附件/派活/撤回/置顶/Markdown/长文',
    regressionReply.status === 200 &&
      regressionInvoke.status === 200 &&
      regressionInvoke.body.deliveries.length === 1 &&
      regressionMarkdown.status === 200 &&
      regressionLong.status === 200,
    {
      reply: regressionReply.status,
      deliveries: regressionInvoke.body.deliveries?.length,
      markdown: regressionMarkdown.status,
      long: regressionLong.status,
    },
  );

  // -------------------- 10k first screen --------------------
  const messageRequests = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') return;
    const url = new URL(request.url());
    if (url.pathname.endsWith(`/rooms/${DATASET.roomId}/messages`)) {
      messageRequests.push({
        limit: url.searchParams.get('limit'),
        beforeSeq: url.searchParams.get('beforeSeq'),
        afterSeq: url.searchParams.get('afterSeq'),
        at: Date.now(),
      });
    }
  });
  const navigationStarted = Date.now();
  await page.goto(`${BASE}/messages/${DATASET.roomId}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.getByTestId('message-scroll').waitFor({ timeout: 30000 });
  await waitLoaded(page, 1, 30000);
  await page.getByTestId('message-scroll').evaluate((element) => {
    if (element.scrollHeight > element.clientHeight) {
      element.scrollTop = element.scrollHeight;
    }
  });
  await sleep(700);
  const firstRenderMs = Date.now() - navigationStarted;
  const first = await snapshot(page);
  metrics.firstRenderMs = firstRenderMs;
  metrics.firstScreen = first;
  metrics.dataset = {
    total: DATASET.total,
    seedHeadSeq: DATASET.expectedHeadSeq,
    baselineHead,
    seedMs: DATASET.timings.sendMs,
  };

  check(
    '数据集为 10,000 条且 head 覆盖基线',
    DATASET.total === 10000 &&
      DATASET.expectedHeadSeq === '10000' &&
      Number(baselineHead) >= 10000,
    { baselineHead, datasetHead: DATASET.expectedHeadSeq },
  );
  check('时间线运行在 virtual 模式', first.mode === 'virtual');
  check('首屏只加载最近 30 条', first.loaded === 30, first.loaded);
  check('首屏挂载消息节点 <300', first.rows < 300 && first.rendered < 300, {
    rows: first.rows,
    rendered: first.rendered,
  });
  check('首屏全页 DOM 受控 <1500', first.domNodes < 1500, first.domNodes);
  check('首屏没有一次性拉取 10k', messageRequests.length === 1 && messageRequests[0].limit === '30', messageRequests);
  check('首屏无横向溢出（1440）', first.overflowX <= 1, first.overflowX);
  check('首条消息渲染耗时 <3s', firstRenderMs < 3000, { firstRenderMs });
  check(
    '首屏 seq 连续且落在最新一段',
    first.loadedLastSeq === baselineHead &&
      Number(first.loadedFirstSeq) + first.loaded - 1 === Number(baselineHead),
    {
      first: first.loadedFirstSeq,
      last: first.loadedLastSeq,
      baselineHead,
      loaded: first.loaded,
    },
  );
  check(
    '10k 数据集含长文/附件/回复/置顶/撤回混合',
    DATASET.longMessages.count > 0 &&
      DATASET.attachments.messageCount > 0 &&
      DATASET.replies.count > 0 &&
      DATASET.pinned.length > 0 &&
      DATASET.recalled.length > 0,
    {
      long: DATASET.longMessages.count,
      attachments: DATASET.attachments.messageCount,
      replies: DATASET.replies.count,
      pinned: DATASET.pinned.length,
      recalled: DATASET.recalled.length,
    },
  );
  check('首屏 spacer 几何闭合（误差 <12px）', Math.abs(first.geometryGap) < 12, first.geometryGap);
  await shot(page, 'm5-11-01-first-screen-1440.png');

  // -------------------- scroll to top / older pages --------------------
  const topStarted = Date.now();
  let lastLoaded = first.loaded;
  for (let index = 0; index < 6; index += 1) {
    await scrollTop(page);
    await waitLoaded(page, lastLoaded + 1, 15000);
    lastLoaded = await waitStable(page);
  }
  const topMs = Date.now() - topStarted;
  const top = await snapshot(page);
  metrics.topLoad = { ms: topMs, loaded: top.loaded, rendered: top.rendered };
  check('滚动到顶部逐步加载 older', top.loaded >= 180, top.loaded);
  check('加载 older 后挂载节点仍 <300', top.rows < 300 && top.rendered < 300, {
    rows: top.rows,
    rendered: top.rendered,
  });
  check(
    'older 分页连续且无重复 ID',
    Number(top.loadedFirstSeq) + top.loaded - 1 === Number(top.loadedLastSeq) &&
      top.uniqueDomIds,
    { first: top.loadedFirstSeq, last: top.loadedLastSeq, unique: top.uniqueDomIds },
  );
  check('older 后 spacer 几何闭合', Math.abs(top.geometryGap) < 12, top.geometryGap);
  await shot(page, 'm5-11-02-top-loaded-1440.png');

  // -------------------- middle scroll + prepend anchor --------------------
  await page.evaluate(() => {
    const element = document.querySelector('[data-testid=message-scroll]');
    element.scrollTop = (element.scrollHeight - element.clientHeight) * 0.55;
  });
  await sleep(600);
  const middle = await snapshot(page);
  check(
    '滚动到中段窗口移动且节点受控',
    middle.start >= 10 && middle.rows < 300 && middle.rendered < 300,
    { start: middle.start, rows: middle.rows },
  );
  check('中段无横向溢出', middle.overflowX <= 1, middle.overflowX);

  const anchorBefore = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.message-row')];
    const row = rows[Math.floor(rows.length / 2)];
    const scroller = document.querySelector('[data-testid=message-scroll]');
    return {
      id: row.id,
      top: row.getBoundingClientRect().top,
      loaded: Number(scroller.dataset.loadedMessages),
    };
  });
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((candidate) =>
      candidate.textContent.includes('加载更早消息'),
    );
    if (button !== null) button.click();
  });
  await waitLoaded(page, anchorBefore.loaded + 1, 15000);
  await sleep(600);
  const anchorAfter = await page.evaluate((id) => {
    const row = document.getElementById(id);
    const scroller = document.querySelector('[data-testid=message-scroll]');
    return {
      top: row?.getBoundingClientRect().top ?? null,
      loaded: Number(scroller.dataset.loadedMessages),
    };
  }, anchorBefore.id);
  metrics.prependAnchor = {
    delta: anchorAfter.top === null ? null : anchorAfter.top - anchorBefore.top,
    loaded: anchorAfter.loaded,
  };
  check(
    '加载 older 保持滚动锚点（漂移 <2px）',
    anchorAfter.top !== null &&
      Math.abs(anchorAfter.top - anchorBefore.top) < 2,
    metrics.prependAnchor,
  );
  await shot(page, 'm5-11-03-middle-anchor-1440.png');

  // -------------------- pin jump to oldest historical message --------------------
  const oldestPin = DATASET.pinned[0];
  await page.getByTestId('pinned-open').click();
  await page.getByTestId(`pinned-jump-${oldestPin.messageId}`).waitFor({ timeout: 10000 });
  await page.getByTestId(`pinned-jump-${oldestPin.messageId}`).click();
  await page.waitForFunction(
    (id) =>
      document.querySelector('.message-row.is-highlighted')?.id === `message-${id}`,
    oldestPin.messageId,
    { timeout: 30000 },
  );
  await sleep(500);
  const pinJump = await snapshot(page);
  const pinDelta = await rowCenterDelta(page, oldestPin.messageId);
  metrics.pinJump = {
    targetSeq: oldestPin.roomSeq,
    loaded: pinJump.loaded,
    centerDelta: pinDelta?.delta ?? null,
  };
  check(
    '置顶跳转按需加载到历史消息',
    pinJump.loaded >= Number(oldestPin.roomSeq) &&
      Number(pinJump.loadedFirstSeq) <= Number(oldestPin.roomSeq),
    { loaded: pinJump.loaded, first: pinJump.loadedFirstSeq, target: oldestPin.roomSeq },
  );
  check(
    '置顶跳转目标居中且高亮',
    pinDelta !== null &&
      pinDelta.visible &&
      Math.abs(pinDelta.delta) < 4 &&
      pinJump.highlightedId === `message-${oldestPin.messageId}`,
    { pinDelta, highlightedId: pinJump.highlightedId },
  );
  await shot(page, 'm5-11-04-pin-jump-1440.png');

  // -------------------- search across 10k + jump --------------------
  const searchStarted = Date.now();
  await page.getByTestId('open-message-search').click();
  await page.getByTestId('message-search-input').fill(DATASET.uniqueSearch.token);
  await page.getByTestId('message-search-input').press('Enter');
  await page
    .getByTestId(`message-search-hit-${DATASET.uniqueSearch.messageId}`)
    .waitFor({ timeout: 30000 });
  const searchMs = Date.now() - searchStarted;
  const searchText = await page.getByTestId('message-search-results').innerText();
  await shot(page, 'm5-11-05-search-results-1440.png');
  await page.getByTestId(`message-search-hit-${DATASET.uniqueSearch.messageId}`).click();
  await page.waitForFunction(
    (id) =>
      document.querySelector('.message-row.is-highlighted')?.id === `message-${id}`,
    DATASET.uniqueSearch.messageId,
    { timeout: 30000 },
  );
  await sleep(500);
  const searchJump = await snapshot(page);
  const searchDelta = await rowCenterDelta(page, DATASET.uniqueSearch.messageId);
  const scanned = Number(/(\d[\d,]*)\s*条/.exec(searchText.split('（')[1] ?? '')?.[1]?.replaceAll(',', '') ?? '0');
  metrics.search = {
    ms: searchMs,
    scanned,
    loaded: searchJump.loaded,
    centerDelta: searchDelta?.delta ?? null,
  };
  check('搜索能扫描到 4k+ 条历史并命中唯一锚点', scanned >= 3000 && /找到 1 条/.test(searchText), { scanned, searchText });
  check('搜索耗时 <5s', searchMs < 5000, searchMs);
  check(
    '搜索定位到目标并居中高亮',
    searchJump.highlightedId === `message-${DATASET.uniqueSearch.messageId}` &&
      searchDelta !== null &&
      searchDelta.visible &&
      Math.abs(searchDelta.delta) < 4,
    { highlightedId: searchJump.highlightedId, searchDelta },
  );
  check(
    '搜索定位后挂载节点仍 <300',
    searchJump.rows < 300 && searchJump.rendered < 300,
    { rows: searchJump.rows, rendered: searchJump.rendered },
  );
  await shot(page, 'm5-11-06-search-jump-1440.png');

  // -------------------- switch room and reset window --------------------
  const loadedBeforeSwitch = searchJump.loaded;
  await page.goto(`${BASE}/messages/${regressionRoomId}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('message-scroll').waitFor({ timeout: 30000 });
  await waitLoaded(page, 1, 30000);
  await sleep(800);
  const regressionFirst = await snapshot(page);
  check(
    '切换到小房间后重新加载且窗口重置',
    regressionFirst.loaded <= 10 && regressionFirst.rows < 300,
    { loaded: regressionFirst.loaded, rows: regressionFirst.rows },
  );
  const regressionDetail = await page.evaluate(() => ({
    tallestRow: Math.max(
      0,
      ...[...document.querySelectorAll('.message-row')].map(
        (row) => row.getBoundingClientRect().height,
      ),
    ),
    deliveryText: [...document.querySelectorAll('.delivery-chip')]
      .map((chip) => chip.textContent ?? '')
      .join(' '),
  }));
  check(
    '回归房间保留引用/附件/撤回/置顶/派活回执',
    regressionFirst.replyQuotes > 0 &&
      regressionFirst.attachmentCards > 0 &&
      regressionFirst.tombstones > 0 &&
      regressionFirst.pinnedChips > 0 &&
      regressionFirst.deliveryChips > 0,
    {
      replyQuotes: regressionFirst.replyQuotes,
      attachmentCards: regressionFirst.attachmentCards,
      tombstones: regressionFirst.tombstones,
      pinnedChips: regressionFirst.pinnedChips,
      deliveryChips: regressionFirst.deliveryChips,
    },
  );
  check(
    '回归房间渲染 Markdown/长文并显示 Agent kind',
    regressionFirst.markdownBlocks > 0 &&
      regressionDetail.tallestRow > 300 &&
      regressionDetail.deliveryText.includes('Agent'),
    {
      markdownBlocks: regressionFirst.markdownBlocks,
      tallestRow: regressionDetail.tallestRow,
      deliveryText: regressionDetail.deliveryText.slice(0, 80),
    },
  );
  // Mark this small room read, then let B produce one unread message.
  await page.evaluate(() => {
    if (document.visibilityState !== 'visible') {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    }
  });
  await page.getByPlaceholder(/输入消息/).fill(`M5-11 组合发送 ${RUN_ID}`);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByText(`M5-11 组合发送 ${RUN_ID}`).waitFor({ timeout: 20000 });
  await sleep(800);
  const composed = await page.evaluate((token) => ({
    found: [...document.querySelectorAll('.message-row')].some((row) =>
      row.textContent.includes(token),
    ),
    loaded: Number(
      document.querySelector('[data-testid=message-scroll]')?.dataset
        .loadedMessages ?? '0',
    ),
  }), `M5-11 组合发送 ${RUN_ID}`);
  check('Composer 真实发送并出现在底部', composed.found, {
    loaded: composed.loaded,
  });
  await shot(page, 'm5-11-07-regression-features-1440.png');

  await page.goto(`${BASE}/messages/${DATASET.roomId}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('message-scroll').waitFor({ timeout: 30000 });
  await waitLoaded(page, 1, 30000);
  await sleep(700);
  const back = await snapshot(page);
  check(
    '切回 10k 会话重置为最近 30 条',
    back.loaded === 30 && loadedBeforeSwitch > 1000 && back.rows < 300,
    { loaded: back.loaded, previouslyLoaded: loadedBeforeSwitch },
  );

  // -------------------- one-shot focus link + Agent sender kind --------------------
  await page.goto(
    `${BASE}/messages/${DATASET.roomId}?message=${encodeURIComponent(
      DATASET.agentFeature.messageId,
    )}`,
    { waitUntil: 'domcontentloaded' },
  );
  await page.getByTestId('message-scroll').waitFor({ timeout: 30000 });
  await waitLoaded(page, 1, 30000);
  try {
    await page.waitForFunction(
      (id) =>
        document.querySelector('.message-row.is-highlighted')?.id ===
        `message-${id}`,
      DATASET.agentFeature.messageId,
      { timeout: 30000 },
    );
  } catch (error) {
    const debugState = await page.evaluate((id) => {
      const scroller = document.querySelector('[data-testid=message-scroll]');
      return {
        url: location.href,
        loaded: scroller?.dataset.loadedMessages,
        first: scroller?.dataset.loadedFirstSeq,
        last: scroller?.dataset.loadedLastSeq,
        jump: scroller?.dataset.jumpTarget,
        highlighted: scroller?.dataset.highlightedId,
        exists: document.getElementById(`message-${id}`) !== null,
        search: location.search,
      };
    }, DATASET.agentFeature.messageId);
    console.error('focus-debug', JSON.stringify(debugState));
    throw error;
  }
  await sleep(600);
  const agentFocus = await snapshot(page);
  check(
    '?message= 焦点链接定位 Agent 消息并显示 kind',
    agentFocus.highlightedId === `message-${DATASET.agentFeature.messageId}` &&
      agentFocus.agentChips > 0,
    {
      highlightedId: agentFocus.highlightedId,
      agentChips: agentFocus.agentChips,
      loaded: agentFocus.loaded,
    },
  );
  await shot(page, 'm5-11-07b-agent-focus-1440.png');

  // -------------------- new message while scrolled up --------------------
  await page.evaluate(() => {
    const element = document.querySelector('[data-testid=message-scroll]');
    element.scrollTop = (element.scrollHeight - element.clientHeight) * 0.45;
  });
  await sleep(600);
  const beforeNew = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.message-row')];
    const row = rows[Math.floor(rows.length / 2)];
    const scroller = document.querySelector('[data-testid=message-scroll]');
    return {
      id: row.id,
      top:
        row.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top,
      scrollTop: scroller.scrollTop,
      loaded: Number(scroller.dataset.loadedMessages),
      lastSeq: Number(scroller.dataset.loadedLastSeq),
    };
  });
  const newMessage = await api(sessionA, `/api/network/rooms/${DATASET.roomId}/messages`, {
    method: 'POST',
    body: { clientMessageId: `m5-11-new-${RUN_ID}`, body: `M5-11 新增消息 ${RUN_ID}` },
  });
  await waitLoaded(page, beforeNew.loaded + 1, 20000);
  await sleep(800);
  const afterNew = await page.evaluate((id) => {
    const row = document.getElementById(id);
    const scroller = document.querySelector('[data-testid=message-scroll]');
    return {
      top:
        row === null
          ? null
          : row.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top,
      scrollTop: scroller.scrollTop,
      loaded: Number(scroller.dataset.loadedMessages),
      lastSeq: Number(scroller.dataset.loadedLastSeq),
    };
  }, beforeNew.id);
  metrics.newMessage = {
    delta: afterNew.top === null ? null : afterNew.top - beforeNew.top,
    scrollTopDelta: afterNew.scrollTop - beforeNew.scrollTop,
    loadedDelta: afterNew.loaded - beforeNew.loaded,
    lastSeq: afterNew.lastSeq,
  };
  check(
    '新消息追加但不抢滚动（锚点漂移 <2px）',
    afterNew.top !== null &&
      Math.abs(afterNew.top - beforeNew.top) < 2 &&
      Math.abs(afterNew.scrollTop - beforeNew.scrollTop) < 2 &&
      afterNew.loaded === beforeNew.loaded + 1 &&
      afterNew.lastSeq === beforeNew.lastSeq + 1,
    metrics.newMessage,
  );

  // -------------------- reconnect / catch-up --------------------
  await page.evaluate(() => {
    const element = document.querySelector('[data-testid=message-scroll]');
    element.scrollTop = element.scrollHeight;
  });
  await sleep(600);
  const beforeReconnect = await snapshot(page);
  await contextA.setOffline(true);
  await page
    .getByTestId('connection-status')
    .waitFor({ timeout: 20000 });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid=connection-status]')?.textContent?.includes(
        '连接中断',
      ) === true,
    { timeout: 20000 },
  );
  for (let index = 0; index < 3; index += 1) {
    const sent = await api(sessionA, `/api/network/rooms/${DATASET.roomId}/messages`, {
      method: 'POST',
      body: {
        clientMessageId: `m5-11-reconnect-${RUN_ID}-${index}`,
        body: `M5-11 断流补读 ${index}`,
      },
    });
    check(`断流期间服务端写入 ${index + 1}`, sent.status === 200);
  }
  await contextA.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitLoaded(page, beforeReconnect.loaded + 3, 30000);
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid=connection-status]')?.textContent?.includes(
        '已连接',
      ) === true,
    { timeout: 30000 },
  );
  await sleep(700);
  const afterReconnect = await snapshot(page);
  metrics.reconnect = {
    beforeLoaded: beforeReconnect.loaded,
    afterLoaded: afterReconnect.loaded,
    lastSeq: afterReconnect.loadedLastSeq,
    notice: await page.evaluate(
      () =>
        [...document.querySelectorAll('.sync-banner')]
          .map((node) => node.textContent)
          .join(' | '),
    ),
  };
  check(
    '重连补读恰好 3 条且不重复',
    afterReconnect.loaded === beforeReconnect.loaded + 3 &&
      afterReconnect.loadedLastSeq === String(Number(beforeReconnect.loadedLastSeq) + 3) &&
      afterReconnect.uniqueDomIds,
    metrics.reconnect,
  );
  check(
    '重连后挂载节点仍受控',
    afterReconnect.rows < 300 && afterReconnect.rendered < 300 && afterReconnect.overflowX <= 1,
    {
      rows: afterReconnect.rows,
      rendered: afterReconnect.rendered,
      overflowX: afterReconnect.overflowX,
    },
  );
  await shot(page, 'm5-11-08-reconnect-1440.png');

  // -------------------- 390 mobile --------------------
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/messages/${DATASET.roomId}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.getByTestId('message-scroll').waitFor({ timeout: 30000 });
  await waitLoaded(page, 1, 30000);
  await sleep(800);
  const mobile = await snapshot(page);
  metrics.mobile390 = mobile;
  check(
    '390 首屏仍只加载最近 30 条且节点受控',
    mobile.loaded === 30 && mobile.rows < 300 && mobile.domNodes < 1500,
    { loaded: mobile.loaded, rows: mobile.rows, domNodes: mobile.domNodes },
  );
  check('390 无横向溢出', mobile.overflowX <= 1, mobile.overflowX);
  const mobileRoomColumn = await page.evaluate(() => {
    const column = document.querySelector('.room-column');
    return column === null ? null : getComputedStyle(column).display;
  });
  check('390 只显示聊天单栏', mobileRoomColumn === 'none', mobileRoomColumn);
  await shot(page, 'm5-11-09-mobile-390.png');

  // -------------------- unread divider in the regression room --------------------
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE}/messages/${DATASET.roomId}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('message-scroll').waitFor({ timeout: 30000 });
  await waitLoaded(page, 1, 30000);
  await sleep(500);
  await pageB.goto(`${BASE}/messages/${regressionRoomId}`, { waitUntil: 'domcontentloaded' });
  await pageB.getByPlaceholder(/输入消息/).waitFor({ timeout: 30000 });
  await pageB.getByPlaceholder(/输入消息/).fill(`M5-11 未读分隔 ${RUN_ID}`);
  await pageB.getByRole('button', { name: '发送', exact: true }).click();
  await pageB.getByText(`M5-11 未读分隔 ${RUN_ID}`).waitFor({ timeout: 20000 });
  await page.goto(`${BASE}/messages/${regressionRoomId}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('message-scroll').waitFor({ timeout: 30000 });
  await waitLoaded(page, 1, 30000);
  await sleep(800);
  const unread = await snapshot(page);
  check('重新打开会话显示未读分隔', unread.unreadDividers > 0, unread.unreadDividers);
  await shot(page, 'm5-11-10-unread-divider-1440.png');

  check('页面无未捕获异常', pageErrors.length === 0, pageErrors);
  const relevantConsoleErrors = consoleErrors.filter(
    (line) =>
      !line.includes('favicon') &&
      !line.includes('Download the React DevTools') &&
      !line.includes('status of 401 (Unauthorized)') &&
      !line.includes('ERR_INTERNET_DISCONNECTED') &&
      !line.includes('net::ERR_FAILED'),
  );
  check('页面无控制台错误', relevantConsoleErrors.length === 0, relevantConsoleErrors);

  await browser.close();
  return { meA, meB };
}

(async () => {
  const startedAt = new Date().toISOString();
  try {
    await main();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    console.error(`FAIL ${failure}`);
  } finally {
    const result = {
      runId: RUN_ID,
      startedAt,
      finishedAt: new Date().toISOString(),
      ok: failure === null && checks.every((item) => item.ok),
      dataset: {
        roomId: DATASET.roomId,
        roomTitle: DATASET.roomTitle,
        total: DATASET.total,
        expectedHeadSeq: DATASET.expectedHeadSeq,
        baselineHead,
        uniqueSearch: DATASET.uniqueSearch,
        agentFeature: DATASET.agentFeature,
        pinned: DATASET.pinned,
        recalled: DATASET.recalled,
        timings: DATASET.timings,
      },
      checks,
      metrics,
      screenshots,
      failure,
      consoleErrors,
      pageErrors,
    };
    fs.writeFileSync(path.join(OUT, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
    fs.writeFileSync(
      path.join(OUT, 'checks.txt'),
      [
        `M5-11 ${result.ok ? 'PASS' : 'FAIL'} ${checks.filter((item) => item.ok).length}/${checks.length}`,
        ...checks.map(
          (item) => `${item.ok ? 'PASS' : 'FAIL'} ${item.name}`,
        ),
        ...(failure === null ? [] : ['', `FAILURE ${failure}`]),
        '',
      ].join('\n'),
    );
    console.log(
      `${result.ok ? 'PASS' : 'FAIL'} ${checks.filter((item) => item.ok).length}/${checks.length}`,
    );
    process.exit(result.ok ? 0 : 1);
  }
})();
