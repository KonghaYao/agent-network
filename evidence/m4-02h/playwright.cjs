/* eslint-disable no-console */
/**
 * M4-02h Coordinator Web acceptance.
 *
 * Requires a local SSH tunnel to the target:
 *   18090 -> app, 18081 -> Logto
 * and a Playwright install via NODE_PATH. Logto credentials are read from
 * 0600 env files and are never printed or written to evidence.
 *
 * The script uses only human browser sessions and `/api/*`; it never mints or
 * calls an MCP capability token. DB statements are limited to toggling the
 * test project's binding status and run status fixtures used for UI error
 * states; every change is scoped by the generated project/binding/run ids.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { randomUUID } = require('node:crypto');

const BASE = process.env.M4_BASE_URL || 'http://127.0.0.1:18090';
const OUT = path.resolve(__dirname);
const SHOTS = path.join(OUT, 'screenshots');
const envA = process.env.M4_USER_A_ENV || '/tmp/m4-02h/user-a.env';
const envB = process.env.M4_USER_B_ENV || '/tmp/m4-02h/user-b.env';

const checks = [];
const consoleErrors = [];
const pageErrors = [];
const screenshots = [];
const mcpRequests = [];
const startedAt = new Date().toISOString();
let failure = null;
let contextA = null;
let contextB = null;
let projectId = null;
let bindingId = null;
let directRoomId = null;
let mainRunId = null;
let cancelledRunId = null;
let retryRunId = null;

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

const USER_A = readEnv(envA);
const USER_B = readEnv(envB);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  checks.push({ name, ok, ...(detail === '' ? {} : { detail }) });
  if (!ok) throw new Error(`断言失败：${name}${detail === '' ? '' : ` — ${detail}`}`);
}

function sql(statement) {
  const escaped = statement.replace(/'/g, `'\\''`);
  return execFileSync(
    'ssh',
    [
      '-o',
      'BatchMode=yes',
      'webots',
      `docker exec wbnext-m1-postgres-1 psql -U postgres -d webots -Atc '${escaped}'`,
    ],
    { encoding: 'utf8' },
  ).trim();
}

async function shot(page, name) {
  const file = path.join(SHOTS, name);
  await page.screenshot({ path: file, fullPage: true });
  screenshots.push(name);
}

async function login(page, user, label) {
  await page.goto(`${BASE}/`);
  await page.getByRole('link', { name: /使用 Logto 登录/ }).click();
  await page.waitForURL(/\/sign-in/, { timeout: 20000 });
  await page.locator('input[name=identifier]').fill(user.LOGTO_WEB_USERNAME);
  await page.locator('input[name=password]').fill(user.LOGTO_WEB_USER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(`${BASE}/`, { timeout: 30000 }).catch(async () => {
    await page.waitForURL((url) => url.origin === BASE, { timeout: 30000 });
  });
  await page.getByRole('heading', { name: '你的工作空间' }).waitFor({ timeout: 20000 });
  const me = await api(page, '/api/me');
  check(`${label} 使用真实 Logto 登录`, me.status === 200 && me.body.user.id !== undefined);
  return me.body.user;
}

async function api(page, requestPath, options = {}) {
  return page.evaluate(
    async ({ requestPath, method, body }) => {
      const match = document.cookie.match(/(?:^|;\s*)webots_csrf=([^;]+)/);
      const csrf = match ? decodeURIComponent(match[1]) : '';
      const headers = { accept: 'application/json' };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (csrf !== '') headers['x-csrf-token'] = csrf;
      const response = await fetch(requestPath, {
        method,
        credentials: 'same-origin',
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      return { status: response.status, body: parsed ?? {}, text: text.slice(0, 500) };
    },
    { requestPath, method: options.method || 'GET', body: options.body },
  );
}

function track(page, label) {
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (
      /status of (401|403|404|409|413|503)/.test(text) ||
      /Failed to load resource: the server responded with a status of (401|403|404|409)/.test(text)
    ) {
      return;
    }
    consoleErrors.push(`${label}: ${text.slice(0, 240)}`);
  });
  page.on('pageerror', (error) => {
    pageErrors.push(`${label}: ${error.message.slice(0, 240)}`);
  });
  page.on('request', (request) => {
    try {
      const url = new URL(request.url());
      if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) {
        mcpRequests.push(`${label}: ${request.method()} ${url.pathname}`);
      }
    } catch {
      // ignore malformed URLs
    }
  });
}

async function waitForStatus(page, predicate, timeout = 240000) {
  const seen = new Set();
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    const locator = page.locator('[data-testid="coordinator-run-status"]').first();
    if ((await locator.count()) > 0) {
      last = (await locator.innerText().catch(() => '')).trim();
      if (last !== '') seen.add(last);
      if (predicate(last, seen)) return { text: last, seen: [...seen] };
    }
    await sleep(400);
  }
  return { text: last, seen: [...seen] };
}

async function waitForSelectedRunChange(page, previous, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const current = await page
      .locator('.coordinator-run-item[aria-pressed="true"]')
      .first()
      .getAttribute('data-run-id')
      .catch(() => null);
    if (current !== null && current !== previous) return current;
    await sleep(200);
  }
  return null;
}

async function waitForText(page, selector, text, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    const locator = page.locator(selector).first();
    if ((await locator.count()) > 0) {
      last = await locator.innerText().catch(() => '');
      if (last.includes(text)) return last;
    }
    await sleep(150);
  }
  throw new Error(`等待 ${selector} 包含「${text}」超时，当前「${last.slice(0, 80)}」`);
}

async function waitForRunApi(page, runId, terminal, timeout = 120000) {
  const deadline = Date.now() + timeout;
  let last = {};
  while (Date.now() < deadline) {
    const response = await api(page, `/api/projects/${projectId}/coordinator/runs/${runId}`);
    last = response.body.run ?? {};
    if (terminal.includes(String(last.status))) return last;
    await sleep(600);
  }
  return last;
}

function coordinatorPrompt(suffix) {
  return [
    'You are the project Coordinator. Complete exactly this minimal workflow and nothing else.',
    '1. Call network_me once.',
    '2. Call task_list for this project.',
    `3. Call task_create exactly once: project_id from the workflow header, request_id "m4-02h-${suffix}-task", title "M4-02h 验收任务 ${suffix}", description "Coordinator UI acceptance run", todos ["确认需求", "提交结果"]. Do not assign it to anyone.`,
    `4. Call network_send exactly once to the current direct room with a short Chinese receipt. Use client_message_id "m4-02h-${suffix}-receipt" and do not invoke anyone.`,
    'Do not create more than one task. Do not call file tools or any other write tool.',
  ].join('\n');
}

const CANCEL_PROMPT = [
  'Read-only check. Call network_me, then network_rooms, then network_read for the current direct room with limit 50, then task_list, then file_list, then file_search for "m4-02h", then network_inbox.',
  'Inspect each result carefully and answer with a structured Chinese summary. Do not create or update any task or file, and do not send a message.',
].join('\n');

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  track(a, 'A');
  track(b, 'B');

  const meA = await login(a, USER_A, '人类 A');
  const meB = await login(b, USER_B, '人类 B');
  check('两个真实 Logto 人类 user_id 不同', meA.id !== meB.id);
  await b.setViewportSize({ width: 390, height: 844 });

  const suffix = randomUUID().replaceAll('-', '').slice(0, 8);
  const projectResponse = await api(a, '/api/projects', {
    method: 'POST',
    body: {
      requestId: `m4-02h-${suffix}-project`,
      name: `M4-02h Coordinator ${suffix}`,
      description: 'M4-02h Coordinator UI acceptance',
      memberUserIds: [meB.id],
      createGroup: { title: `M4-02h 验收群 ${suffix}` },
    },
  });
  check('创建真实项目并加入人类 B', projectResponse.status === 201, `status=${projectResponse.status}`);
  projectId = projectResponse.body.project.project.id;

  let library = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    library = await api(a, `/api/files/projects/${projectId}/entries?path=/`);
    if (library.status === 200) break;
    await sleep(500);
  }
  check('真实 Library 就绪', library !== null && library.status === 200, `status=${library?.status}`);

  await a.goto(`${BASE}/projects/${projectId}/coordinator`);
  await a.waitForSelector('.coordinator-intro', { timeout: 20000 });
  const introText = await a.locator('.coordinator-intro').innerText();
  check('未启用页面说明每项目/每发起者唯一 Coordinator', introText.includes('每个项目、每位发起者各有一位唯一'));
  check(
    '未启用页面只提供真实启用按钮',
    (await a.getByRole('button', { name: '启用 Coordinator' }).count()) === 1,
  );
  check(
    '未启用页面 1440 无横向溢出',
    (await a.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1,
  );
  await shot(a, '01-coordinator-not-enabled-1440.png');

  const enableButton = a.getByRole('button', { name: '启用 Coordinator' });
  await enableButton.focus();
  await a.keyboard.press('Enter');
  await a.waitForSelector('.coordinator-hero', { timeout: 20000 });
  const heroText = await a.locator('.coordinator-hero').innerText();
  check('键盘 Enter 启用 Coordinator 并显示真实 Agent 名称', heroText.includes('Coordinator ·'));
  check('启用后显示 active 绑定状态', (await a.locator('[data-binding-status="active"]').count()) === 1);

  const snapshot = await api(a, `/api/projects/${projectId}/coordinator`);
  check(
    'GET 快照返回真实 binding、direct room 与空运行历史',
    snapshot.status === 200 &&
      snapshot.body.binding?.status === 'active' &&
      typeof snapshot.body.binding?.directRoomId === 'string' &&
      Array.isArray(snapshot.body.runs) &&
      snapshot.body.runs.length === 0,
  );
  bindingId = snapshot.body.binding.id;
  directRoomId = snapshot.body.binding.directRoomId;
  check('启用后运行卡为空态', (await a.getByRole('heading', { name: '还没有运行' }).count()) === 1);

  const composer = a.locator('#coordinator-composer');
  await composer.fill(coordinatorPrompt(suffix));
  await a.getByRole('button', { name: '发送请求' }).click();
  const runStatus = await waitForStatus(
    a,
    (text) => text === '已完成' || text === '失败' || text === '已取消',
    240000,
  );
  check(
    '真实模型运行经历活跃状态并最终 succeeded',
    runStatus.text === '已完成' &&
      runStatus.seen.some((status) =>
        ['已排队', '正在派发', '处理中', '需要你决定', '状态未知'].includes(status),
      ),
    JSON.stringify(runStatus),
  );
  const activeSnapshot = await api(a, `/api/projects/${projectId}/coordinator`);
  const latestRun = (activeSnapshot.body.runs ?? [])[0] ?? {};
  mainRunId = latestRun.id;
  check('页面运行对应真实 run id', typeof mainRunId === 'string' && mainRunId.length === 36);

  const runApi = await api(a, `/api/projects/${projectId}/coordinator/runs/${mainRunId}`);
  const run = runApi.body.run ?? {};
  check('运行结果包含 tool_calls 与真实模型 usage', run.result?.tool_calls?.count > 0 && run.result?.usage?.calls > 0);
  const expectedTools = ['network_me', 'task_list', 'task_create', 'network_send'];
  const calledTools = (run.result?.tool_calls?.names ?? []).map((name) =>
    String(name).replace(/^mcp__[^_].*?__/, ''),
  );
  check(
    '真实工具循环包含 network_me/task_list/task_create/network_send',
    expectedTools.every((name) => calledTools.includes(name)),
    calledTools.join(','),
  );

  await a.locator('a[data-ref-kind="task"]').first().waitFor({ timeout: 15000 });
  const taskHref = await a.locator('a[data-ref-kind="task"]').first().getAttribute('href');
  check('页面显示 Task 链接', /^\/tasks\/[0-9a-f-]{36}$/.test(taskHref ?? ''), taskHref ?? '');
  const taskResponse = await api(a, `/api${taskHref}`);
  check(
    'Task 链接可打开且标题来自真实运行',
    taskResponse.status === 200 && String(taskResponse.body.task?.title).includes('M4-02h 验收任务'),
    `status=${taskResponse.status}`,
  );

  await a.locator('a[data-ref-kind="message"]').first().waitFor({ timeout: 15000 });
  const messageHref = await a.locator('a[data-ref-kind="message"]').first().getAttribute('href');
  check('页面显示消息链接', (messageHref ?? '').includes(`/messages/${directRoomId}?message=`), messageHref ?? '');

  // Fixed-file rendering is wired to `run.result.file_refs`. The current
  // Coordinator file tools fail closed with NOT_FOUND (ACD has no grant for
  // the late-created Coordinator user), so this real run must not fabricate a
  // file link; the empty state is the truthful result.
  const fileLinks = await a.locator('a[data-ref-kind="file"]').count();
  check(
    '没有固定文件 ref 时显示真实空态且不造假链接',
    fileLinks === 0 &&
      (await a.locator('.coordinator-results').innerText()).includes('本次运行没有固定文件引用'),
    `links=${fileLinks}`,
  );

  const toolText = await a.locator('.coordinator-tool-list').innerText();
  check(
    '页面显示工具摘要',
    ['network_me', 'task_list', 'task_create', 'network_send'].every((name) =>
      toolText.includes(name),
    ),
    toolText.replace(/\n/g, ','),
  );
  check(
    '页面不显示 capability token',
    !(await a.locator('body').innerText()).includes('wbc1.'),
  );
  check(
    '页面运行期间没有请求 MCP 端点',
    mcpRequests.length === 0,
    mcpRequests.join(','),
  );

  const statusAfterRefresh = await api(a, `/api/projects/${projectId}/coordinator`);
  const mainRunAfter = (statusAfterRefresh.body.runs ?? []).find((item) => item.id === mainRunId);
  check('运行终态为 succeeded 且有完成时间', mainRunAfter?.status === 'succeeded' && mainRunAfter?.completedAt !== null);

  await a.waitForTimeout(300);
  await shot(a, '02-coordinator-succeeded-1440.png');

  const runsBeforeReplay = (await api(a, `/api/projects/${projectId}/coordinator`)).body.runs.length;
  const replayKey = `replay-${suffix}`;
  const replayOne = await api(a, `/api/projects/${projectId}/coordinator/messages`, {
    method: 'POST',
    body: { request_key: replayKey, body: CANCEL_PROMPT },
  });
  const replayTwo = await api(a, `/api/projects/${projectId}/coordinator/messages`, {
    method: 'POST',
    body: { request_key: replayKey, body: CANCEL_PROMPT },
  });
  check(
    '相同 request_key 重放返回同一 run 且不新建',
    replayOne.status === 202 &&
      replayTwo.status === 200 &&
      replayTwo.body.replayed === true &&
      replayOne.body.run?.id === replayTwo.body.run?.id,
  );
  const runsAfterReplay = (await api(a, `/api/projects/${projectId}/coordinator`)).body.runs.length;
  check('重放只增加一个运行', runsAfterReplay === runsBeforeReplay + 1, `${runsBeforeReplay}->${runsAfterReplay}`);

  const conflict = await api(a, `/api/projects/${projectId}/coordinator/messages`, {
    method: 'POST',
    body: { request_key: `conflict-${suffix}`, body: CANCEL_PROMPT },
  });
  check('同一 binding 有活跃 run 时新请求返回 409', conflict.status === 409, `status=${conflict.status}`);

  const replayRunId = replayOne.body.run?.id;
  await api(a, `/api/projects/${projectId}/coordinator/runs/${replayRunId}/cancel`, {
    method: 'POST',
    body: { cancel_reason: 'm4-02h replay cleanup' },
  });
  const replayCancelled = await waitForRunApi(a, replayRunId, ['cancelled', 'failed', 'succeeded'], 90000);
  check(
    '重放 run 可取消并到达终态',
    ['cancelled', 'failed', 'succeeded'].includes(String(replayCancelled.status)),
    String(replayCancelled.status),
  );

  await composer.fill(CANCEL_PROMPT);
  await a.getByRole('button', { name: '发送请求' }).click();
  const cancelButton = a.getByRole('button', { name: '取消运行' });
  await cancelButton.waitFor({ timeout: 30000 });
  const beforeCancelSnapshot = await api(a, `/api/projects/${projectId}/coordinator`);
  cancelledRunId = (beforeCancelSnapshot.body.runs ?? []).find((item) =>
    ['pending', 'dispatching', 'running', 'waiting', 'unknown'].includes(item.status),
  )?.id;
  check('取消前存在真实活跃 run', typeof cancelledRunId === 'string');
  await cancelButton.click();
  const cancelled = await waitForStatus(
    a,
    (text) => text === '已取消' || text === '失败' || text === '已完成',
    90000,
  );
  check('页面取消运行并显示已取消', cancelled.text === '已取消', cancelled.text);
  check(
    '取消提示说明已提交的工具写入不回滚',
    (await a.locator('.inline-notice').filter({ hasText: '不会回滚' }).count()) >= 1,
  );
  await shot(a, '03-coordinator-cancelled-1440.png');

  await a.getByRole('button', { name: '重试' }).waitFor({ timeout: 20000 });
  const previousSelected = await a
    .locator('.coordinator-run-item[aria-pressed="true"]')
    .first()
    .getAttribute('data-run-id');
  await a.getByRole('button', { name: '重试' }).click();
  const retrySelection = await waitForSelectedRunChange(a, previousSelected);
  check('重试后页面切换到新的 run 卡', retrySelection !== null, String(retrySelection));
  const retried = await waitForStatus(
    a,
    (text) => text === '已完成' || text === '失败' || text === '已取消',
    180000,
  );
  check('失败/取消后重试可完成', retried.text === '已完成', retried.text);
  const afterRetry = await api(a, `/api/projects/${projectId}/coordinator`);
  retryRunId = (afterRetry.body.runs ?? []).find((item) => item.retryOfRunId === cancelledRunId)?.id;
  check('重试创建关联旧 run 的新 run', typeof retryRunId === 'string' && retryRunId !== cancelledRunId);

  await a.setViewportSize({ width: 390, height: 844 });
  await a.reload();
  await a.waitForSelector('.coordinator-hero', { timeout: 20000 });
  check(
    '390 页面无横向溢出',
    (await a.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1,
    String(await a.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)),
  );
  check(
    '390 单列布局',
    (await a.evaluate(
      () => getComputedStyle(document.querySelector('.coordinator-layout')).gridTemplateColumns.split(' ').length,
    )) === 1,
  );
  const sideBox = await a.locator('.coordinator-side').boundingBox();
  const chatBox = await a.locator('.coordinator-chat').boundingBox();
  check('390 运行卡位于聊天区上方', sideBox !== null && chatBox !== null && sideBox.y <= chatBox.y);
  await shot(a, '04-coordinator-mobile-390.png');

  await a.setViewportSize({ width: 1440, height: 900 });

  const viewerPatch = await api(a, `/api/projects/${projectId}/members/${meB.id}`, {
    method: 'PATCH',
    body: { role: 'viewer' },
  });
  check('项目 owner 可把人类 B 改为 viewer', viewerPatch.status === 200, `status=${viewerPatch.status}`);
  await b.goto(`${BASE}/projects/${projectId}/coordinator`);
  await b.waitForSelector('.coordinator-intro', { timeout: 20000 });
  const viewerText = await b.locator('.coordinator-intro').innerText();
  check('viewer 看到只读说明', viewerText.includes('角色是只读'));
  check(
    'viewer 不显示假启用按钮',
    (await b.getByRole('button', { name: '启用 Coordinator' }).count()) === 0,
  );
  check(
    'viewer 390 页面无横向溢出',
    (await b.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1,
  );
  await shot(b, '05-coordinator-viewer-390.png');

  const memberRestore = await api(a, `/api/projects/${projectId}/members/${meB.id}`, {
    method: 'PATCH',
    body: { role: 'member' },
  });
  check('恢复人类 B 为 member', memberRestore.status === 200);
  await b.reload();
  await b.waitForSelector('.coordinator-intro', { timeout: 20000 });
  check(
    '角色恢复后重新出现启用按钮',
    (await b.getByRole('button', { name: '启用 Coordinator' }).count()) === 1,
  );

  await b.getByRole('button', { name: '启用 Coordinator' }).click();
  await b.waitForSelector('.coordinator-hero', { timeout: 20000 });
  check(
    '人类 B 启用自己独立的 Coordinator binding',
    (await b.locator('[data-binding-status="active"]').count()) === 1,
  );
  const viewerAgain = await api(a, `/api/projects/${projectId}/members/${meB.id}`, {
    method: 'PATCH',
    body: { role: 'viewer' },
  });
  check('再次把已有 binding 的人类 B 改为 viewer', viewerAgain.status === 200);
  await b.reload();
  await b.waitForSelector('.coordinator-hero', { timeout: 20000 });
  check(
    '已有 binding 降为 viewer 后显示只读提示',
    (await b.locator('.inline-notice').filter({ hasText: '你在项目中的角色是只读' }).count()) >= 1,
  );
  check('已有 binding 降为 viewer 后发送框禁用', await b.locator('#coordinator-composer').isDisabled());
  check(
    '已有 binding 降为 viewer 后不显示取消/重试按钮',
    (await b.getByRole('button', { name: '取消运行' }).count()) === 0 &&
      (await b.getByRole('button', { name: '重试' }).count()) === 0,
  );
  await shot(b, '08-coordinator-viewer-binding-390.png');
  const memberRestoreAgain = await api(a, `/api/projects/${projectId}/members/${meB.id}`, {
    method: 'PATCH',
    body: { role: 'member' },
  });
  check('权限变化测试后恢复人类 B 为 member', memberRestoreAgain.status === 200);

  const secondProject = await api(a, '/api/projects', {
    method: 'POST',
    body: { requestId: `m4-02h-${suffix}-second`, name: `M4-02h 私有项目 ${suffix}` },
  });
  const secondId = secondProject.body.project?.project?.id;
  await b.goto(`${BASE}/projects/${secondId}/coordinator`);
  await b.getByText('项目不存在或你无权访问').waitFor({ timeout: 20000 });
  check('非项目成员看到明确 404 提示', true);

  await a.goto(`${BASE}/projects/${projectId}/coordinator`);
  await a.waitForSelector('.coordinator-hero', { timeout: 20000 });
  sql(
    `update webots.coordinator_bindings set status = 'paused', paused_at = now(), paused_reason = 'M4-02h 验收暂停' where id = '${bindingId}'`,
  );
  await a.reload();
  await a.waitForSelector('[data-binding-status="paused"]', { timeout: 20000 });
  check('paused 绑定显示明确提示', (await a.locator('.inline-notice').filter({ hasText: '已暂停' }).count()) >= 1);
  check('paused 时发送框禁用', await a.locator('#coordinator-composer').isDisabled());
  await shot(a, '06-coordinator-paused-1440.png');

  sql(
    `update webots.coordinator_bindings set status = 'active', paused_at = null, paused_reason = null where id = '${bindingId}'`,
  );
  await a.reload();
  await a.waitForSelector('[data-binding-status="active"]', { timeout: 20000 });

  sql(
    `update webots.coordinator_bindings set status = 'revoked', revoked_at = now(), revoked_reason = 'M4-02h 验收撤销', paused_at = null, paused_reason = null where id = '${bindingId}'`,
  );
  await a.reload();
  await a.waitForSelector('[data-binding-status="revoked"]', { timeout: 20000 });
  check('revoked 绑定显示明确提示', (await a.locator('.inline-notice').filter({ hasText: '已撤销' }).count()) >= 1);
  check(
    'revoked 页面显示重新启用按钮',
    (await a.getByRole('button', { name: '重新启用 Coordinator' }).count()) === 1,
  );
  await shot(a, '07-coordinator-revoked-1440.png');
  // Revocation is terminal by DB trigger; leave the test binding revoked and
  // continue with the remaining page smoke checks.

  const smoke = [
    ['/projects', 'h1', '你的工作空间'],
    [`/projects/${projectId}/board`, '#board-title', 'Board'],
    [`/projects/${projectId}/library`, '#library-title', '项目文件'],
    [`/projects/${projectId}/groups`, '#groups-title', '项目群聊'],
    [`/projects/${projectId}/activity`, '#activity-title', 'Activity'],
    ['/tasks', 'h1', '我的任务'],
    ['/messages', '.chat-empty h1', '选择一个会话'],
    [`/projects/${projectId}/coordinator`, '.coordinator-hero', 'Coordinator'],
  ];
  for (const [pathName, selector, text] of smoke) {
    await a.goto(`${BASE}${pathName}`);
    const value = await waitForText(a, selector, text, 20000);
    check(`M1–M4 smoke ${pathName}`, value.includes(text), value.slice(0, 60));
  }

  check('浏览器侧没有 MCP 端点请求', mcpRequests.length === 0, mcpRequests.join(','));
  check('没有未预期的控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '));
  check('没有页面运行时异常', pageErrors.length === 0, pageErrors.join(' | '));

  await a.context().browser()?.close();
}

async function run() {
  try {
    await main();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    console.error(`FAIL ${failure}`);
  } finally {
    try {
      await contextA?.close();
      await contextB?.close();
    } catch {
      // already closed
    }
    const summary = {
      task: 'M4-02h',
      date: new Date().toISOString(),
      environment: {
        base: BASE,
        project_id_prefix: projectId?.slice(0, 8) ?? null,
        binding_id_prefix: bindingId?.slice(0, 8) ?? null,
        direct_room_id_prefix: directRoomId?.slice(0, 8) ?? null,
      },
      run_ids: {
        main: mainRunId,
        cancelled: cancelledRunId,
        retry: retryRunId,
      },
      checks,
      summaries: {
        total: checks.length,
        passed: checks.filter((item) => item.ok).length,
      },
      screenshots,
      console_errors: consoleErrors,
      page_errors: pageErrors,
      mcp_requests: mcpRequests,
      result: failure === null ? 'PASS' : 'FAIL',
      failure,
      started_at: startedAt,
    };
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(summary, null, 2));
    console.log(`${summary.result} ${summary.summaries.passed}/${summary.summaries.total}`);
    if (failure !== null) process.exitCode = 1;
  }
}

void run();
