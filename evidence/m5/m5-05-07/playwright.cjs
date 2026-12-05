/* eslint-disable no-console */
/**
 * M5-05/06/07 real-stack acceptance for the V2 settings, Agent lifecycle and
 * device UI.
 *
 * Requirements:
 *  - app on http://127.0.0.1:18090 (logto_m504 + webots_m5_settings)
 *  - two real Logto human accounts in env files
 *  - real Logto Agent M2M app credentials in agents.env
 *  - a Playwright installation via NODE_PATH and CHROME_PATH
 *
 * No credential, token, claim code or pairing code is printed or written to
 * result.json. Screenshots blur one-time plaintext codes.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.M5_BASE_URL || 'http://127.0.0.1:18090';
const OUT = __dirname;
const SHOTS = path.join(OUT, 'screenshots');
const APP_ENV = process.env.M5_APP_ENV || '/tmp/m5-settings/app.env';
const AGENTS_ENV = process.env.M5_AGENTS_ENV || '/tmp/m5-settings/agents.env';
const USER_A_ENV = process.env.M5_USER_A_ENV || '/tmp/m5-settings/user-a.env';
const USER_B_ENV = process.env.M5_USER_B_ENV || '/tmp/m5-settings/user-b.env';
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);

const checks = [];
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
const startedAt = new Date().toISOString();
let failure = null;
let agentIdPrefix = null;
let projectIdPrefix = null;

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

const APP = readEnv(APP_ENV);
const AGENTS = readEnv(AGENTS_ENV);
const ISSUER = APP.LOGTO_ISSUER.replace(/\/$/, '');
const ORG = APP.MCP_ORGANIZATION_ID;
const RESOURCE = APP.LOGTO_API_RESOURCE;
const SCOPES =
  APP.LOGTO_API_SCOPES || 'network:read network:write task:read task:write file:read file:write';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  if (!ok) throw new Error(`断言失败：${name}${detail === undefined ? '' : ` — ${detail}`}`);
}

async function shot(page, name, fullPage = true) {
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
  screenshots.push(name);
}

async function waitText(page, text, timeout = 20000) {
  await page.getByText(text, { exact: false }).first().waitFor({ timeout });
}

async function login(page, user) {
  await page.goto(`${BASE}/`);
  await page.getByRole('link', { name: /使用 Logto 登录/ }).click();
  await page.waitForURL(/\/sign-in/, { timeout: 20000 });
  await page.locator('input[name=identifier]').fill(user.LOGTO_WEB_USERNAME);
  await page.locator('input[name=password]').fill(user.LOGTO_WEB_PASSWORD ?? user.LOGTO_WEB_USER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.origin === BASE, { timeout: 30000 });
  await page.getByRole('heading', { name: '你的工作空间' }).waitFor({ timeout: 20000 });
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
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      return { status: response.status, body: parsed };
    },
    { requestPath, method: options.method ?? 'GET', body: options.body },
  );
}

async function openAgent(page, agentId) {
  await page.goto(`${BASE}/settings/agents/${agentId}`);
  await page.getByRole('heading', { name: '概览' }).waitFor({ timeout: 20000 });
}

async function appToken(creds) {
  const response = await fetch(`${ISSUER}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: creds.id,
      client_secret: creds.secret,
      resource: RESOURCE,
      organization_id: ORG,
      scope: SCOPES,
    }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || typeof body.access_token !== 'string') {
    throw new Error(`Agent M2M token failed with ${response.status}`);
  }
  return body.access_token;
}

async function agentHttp(token, requestPath) {
  const response = await fetch(`${BASE}${requestPath}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });
  return { status: response.status };
}

async function confirmClaim(token, code, deviceName) {
  const response = await fetch(`${BASE}/api/agent-claims/confirm`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ code, deviceName, platform: 'macOS' }),
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

function blurCodes(page) {
  return page.evaluate(() => {
    for (const element of document.querySelectorAll('.claim-code-value')) {
      element.style.filter = 'blur(7px)';
      element.dataset.blurred = '1';
    }
  });
}

function assertAgentState(page, label) {
  return page.locator('.agent-state').filter({ hasText: label }).first().waitFor();
}

async function main() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH,
  });
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const ctxA2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const bPage = await ctxB.newPage();
  const aPage = await ctxA.newPage();
  const a2Page = await ctxA2.newPage();

  for (const [page, label] of [
    [aPage, 'A'],
    [bPage, 'B'],
    [a2Page, 'A2'],
  ]) {
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`${label}:${message.text()}`);
    });
    page.on('pageerror', (error) => pageErrors.push(`${label}:${error.message}`));
  }

  // 1. Real Logto logins. B first so the organization projection is complete
  // before owner-side manager/transfer pickers read it.
  await login(bPage, readEnv(USER_B_ENV));
  const bMe = await api(bPage, '/api/me');
  check('B 使用真实 Logto 登录', bMe.status === 200 && Boolean(bMe.body?.user?.id));
  const bUserId = bMe.body.user.id;
  const bName = bMe.body.user.displayName;
  check('B 属于真实组织 Member', bMe.body.organization?.name === 'WeBots V2 Demo' && bMe.body.organization.roles.includes('Member'));

  await login(aPage, readEnv(USER_A_ENV));
  const aMe = await api(aPage, '/api/me');
  check('A 使用真实 Logto 登录', aMe.status === 200 && Boolean(aMe.body?.user?.id));
  const aUserId = aMe.body.user.id;
  check('A 属于真实组织 Owner', aMe.body.organization?.name === 'WeBots V2 Demo' && aMe.body.organization.roles.includes('Owner'));
  check('A 有真实组织 scopes', aMe.body.scopes.includes('network:write'));

  // 2. Settings shell, overview and empty Agent state.
  await aPage.goto(`${BASE}/settings`);
  await aPage.getByRole('heading', { name: '管理空间' }).first().waitFor();
  check('设置壳有 Agents/设备/组织导航', await aPage.locator('[data-testid=settings-nav-agents]').count() === 1 && await aPage.locator('[data-testid=settings-nav-devices]').count() === 1 && await aPage.locator('[data-testid=settings-nav-organization]').count() === 1);
  await waitText(aPage, '服务正常', 20000);
  check('概览读取真实 /healthz 与 /readyz', (await aPage.locator('.check-list li').count()) >= 2);
  check('概览显示真实组织名', await aPage.getByText('WeBots V2 Demo').first().isVisible());
  await shot(aPage, '01-settings-overview-1440.png');

  await aPage.goto(`${BASE}/settings/agents`);
  await aPage.getByRole('heading', { name: 'Agent 托管' }).waitFor();
  await waitText(aPage, '还没有可管理的 Agent');
  await shot(aPage, '02-agents-empty-1440.png');
  check('初始 Agent 列表为空态', await aPage.getByText('还没有可管理的 Agent').count() === 1);

  // 3. Create the Agent through the real UI.
  const agentName = `M5 Settings Agent ${RUN_ID}`;
  await aPage.locator('[data-testid=create-agent]').click();
  const createDialog = aPage.locator('.dialog');
  await createDialog.locator('input').first().fill(agentName);
  await createDialog.locator('textarea').first().fill('M5-05/06/07 真实验收 Agent');
  await createDialog.getByRole('button', { name: '创建 Agent' }).click();
  await aPage.waitForURL(/\/settings\/agents\/[0-9a-f-]{36}$/, { timeout: 30000 });
  const agentId = aPage.url().split('/').pop();
  agentIdPrefix = agentId.slice(0, 8);
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  check('UI 创建 Agent 并进入详情', /^[0-9a-f-]{36}$/.test(agentId));
  check('新 Agent Owner 是当前人类', (await aPage.locator('[data-testid=agent-owner]').innerText()).includes('WeBots 甲'));
  check('新 Agent 未认领且活跃', (await aPage.locator('.claim-summary').innerText()).includes('未认领'));

  // B cannot see the Agent or its device inventory before being a manager.
  const bGetBefore = await api(bPage, `/api/agents/${agentId}`);
  const bDevicesBefore = await api(bPage, `/api/agents/${agentId}/devices`);
  check('非 owner/manager 读取 Agent 返回 403', bGetBefore.status === 403);
  check('非 owner/manager 读取 Agent 设备返回 403', bDevicesBefore.status === 403);
  await bPage.goto(`${BASE}/settings/agents/${agentId}`);
  await bPage.getByRole('heading', { name: '你不是这个 Agent 的 Owner/Manager' }).waitFor();
  check('非 owner/manager 详情显示权限错误', await bPage.getByText('直接访问链接不会授予权限').count() === 1);
  await bPage.goto(`${BASE}/settings/agents`);
  await bPage.getByRole('heading', { name: 'Agent 托管' }).waitFor();
  await bPage.getByText(/共 \d+ 个/).first().waitFor();
  check('非 owner/manager 列表不泄露 Agent', await bPage.getByText(agentName).count() === 0);

  // 4. Configure through the real UI.
  const configuredName = `${agentName} 配置`;
  const config = aPage.locator('[data-testid=agent-config]');
  await config.locator('input').first().fill(configuredName);
  await config.locator('textarea').first().fill('已通过设置页配置的描述');
  await config.getByRole('button', { name: '保存配置' }).click();
  await waitText(aPage, '配置已更新。');
  await aPage.getByRole('heading', { name: configuredName }).waitFor();
  check('UI 配置名称/描述并回读', await config.locator('textarea').first().inputValue() === '已通过设置页配置的描述');

  // 5. Manager add/remove, owner immutability and manager-only actions.
  const managers = aPage.locator('[data-testid=agent-managers]');
  await managers.locator('select').selectOption(bUserId);
  await managers.getByRole('button', { name: '添加 Manager' }).click();
  await aPage.locator('[data-testid=agent-manager]').filter({ hasText: bName }).waitFor();
  check('Owner 行没有移除按钮', await aPage.locator('[data-testid=agent-owner]').getByRole('button', { name: '移除' }).count() === 0);
  check('Owner 可以移除新增 Manager', await aPage.locator('[data-testid=agent-manager]').getByRole('button', { name: '移除' }).count() === 1);

  await openAgent(bPage, agentId);
  check('Manager 可以读取详情', await bPage.getByText('Manager').first().isVisible());
  check('Manager 隐藏 Owner 归档动作', await bPage.getByRole('button', { name: '归档' }).count() === 0);
  check('Manager 隐藏 Owner 恢复动作', await bPage.getByRole('button', { name: '恢复 Agent' }).count() === 0);
  check('Manager 看不到发起移交按钮', await bPage.getByRole('button', { name: '发起移交' }).count() === 0);
  check('Manager 可以修改配置和发认领码', await bPage.locator('[data-testid=agent-config]').getByRole('button', { name: '保存配置' }).count() === 1 && await bPage.locator('[data-testid=agent-claims]').getByRole('button', { name: '生成认领码' }).count() === 1);
  check('Manager 不能移除其他 Manager', await bPage.locator('[data-testid=agent-manager]').getByRole('button', { name: '移除' }).count() === 0);
  const bDevicesAsManager = await api(bPage, `/api/agents/${agentId}/devices`);
  check('Manager 可以读取 Agent 设备', bDevicesAsManager.status === 200);
  await shot(bPage, '03-agent-manager-1440.png');

  await managers.locator('[data-testid=agent-manager]').getByRole('button', { name: '移除' }).click();
  await aPage.locator('.dialog').getByRole('button', { name: '移除 Manager' }).click();
  await waitText(aPage, '已移除 Manager');
  await openAgent(bPage, agentId).catch(() => undefined);
  await bPage.getByRole('heading', { name: '你不是这个 Agent 的 Owner/Manager' }).waitFor();
  const bDevicesAfterRemove = await api(bPage, `/api/agents/${agentId}/devices`);
  check('移除 Manager 后详情返回 403 错误页', await bPage.getByText('直接访问链接不会授予权限').count() === 1);
  check('移除 Manager 后设备接口 403', bDevicesAfterRemove.status === 403);

  // 6. Claim code once-only display and real Agent claim.
  const claims = aPage.locator('[data-testid=agent-claims]');
  await claims.getByRole('button', { name: '生成认领码' }).click();
  const reveal = aPage.locator('[data-testid=revealed-claim-code]');
  await reveal.waitFor();
  const code1 = await reveal.locator('.claim-code-value').innerText();
  check('认领码明文只在生成响应显示', code1.startsWith('wbc_') && code1.length > 20);
  await blurCodes(aPage);
  await shot(aPage, '04-claim-code-visible-1440.png', false);
  await aPage.evaluate(() => {
    for (const element of document.querySelectorAll('.claim-code-value')) element.style.filter = '';
  });
  await reveal.getByRole('button', { name: '我已保存，关闭' }).click();
  await aPage.reload();
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  check('刷新后不回显认领码明文', await aPage.locator('.claim-code-value').count() === 0 && (await aPage.locator('body').innerText()).includes(code1) === false);
  const codeList1 = await api(aPage, `/api/agents/${agentId}/claim-codes`);
  check('认领码列表只返回元数据', codeList1.status === 200 && codeList1.body.claimCodes.every((row) => row.code === undefined && row.codeHash === undefined));

  const tokenA = await appToken({ id: AGENTS.AGENT_1_APP_ID, secret: AGENTS.AGENT_1_APP_SECRET });
  const claim1 = await confirmClaim(tokenA, code1, 'M5-05 Worker A device 1');
  check('真实 Agent M2M 认领成功', claim1.status === 200 && Boolean(claim1.body?.claim?.device?.id));
  const device1Id = claim1.body.claim.device.id;
  const oldTokenBeforeDisable = await agentHttp(tokenA, '/api/network/rooms?limit=5');
  check('认领后 Agent token 可访问 API', oldTokenBeforeDisable.status === 200);
  await aPage.reload();
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  await waitText(aPage, '已认领');
  await aPage.locator('[data-testid=agent-devices]').getByText('M5-05 Worker A device 1').waitFor({ timeout: 20000 });
  check('设备数回读为 1', await aPage.locator('.agent-overview').innerText().then((text) => text.includes('1 台')));
  check('Agent 设备出现在详情', await aPage.locator('[data-testid=agent-devices]').getByText('M5-05 Worker A device 1').count() === 1);
  const usedCode = (await api(aPage, `/api/agents/${agentId}/claim-codes`)).body.claimCodes.find((row) => row.status === 'used');
  check('认领码列表显示已使用', Boolean(usedCode));
  const usedRevoke = await api(aPage, `/api/agents/${agentId}/claim-codes/${usedCode.id}`, { method: 'DELETE' });
  check('撤销已使用认领码返回 409', usedRevoke.status === 409);
  await shot(aPage, '05-agent-claimed-1440.png');

  // Manually revoke one Agent device through the real UI. The identity
  // binding must survive, so the Agent token remains valid.
  const device1Card = aPage.locator(`[data-testid="agent-device-${device1Id}"]`);
  await device1Card.getByRole('button', { name: '撤销设备' }).click();
  await aPage.locator('.dialog').getByRole('button', { name: '撤销设备' }).click();
  await waitText(aPage, '设备已撤销');
  await aPage.reload();
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  await aPage.locator(`[data-testid="agent-device-${device1Id}"]`).waitFor({ timeout: 20000 });
  check('手动撤销 Agent 设备显示已撤销', await aPage.locator(`[data-testid="agent-device-${device1Id}"]`).getByText('已撤销').count() >= 1);
  check('手动撤销设备后概览设备数为 0', (await aPage.locator('.agent-overview').innerText()).includes('0 台'));
  check('撤销设备不撤销仍有效的身份绑定', (await agentHttp(tokenA, '/api/network/rooms?limit=5')).status === 200);
  await shot(aPage, '06-agent-device-revoked-1440.png', false);

  // Claim a second device with another unbound subject before disable.
  await claims.getByRole('button', { name: '生成认领码' }).click();
  await reveal.waitFor();
  const code2 = await reveal.locator('.claim-code-value').innerText();
  await reveal.getByRole('button', { name: '我已保存，关闭' }).click();
  const tokenB = await appToken({ id: AGENTS.AGENT_2_APP_ID, secret: AGENTS.AGENT_2_APP_SECRET });
  const claim2 = await confirmClaim(tokenB, code2, 'M5-05 Worker A device 2');
  check('第二个未绑定 M2M subject 可认领', claim2.status === 200 && Boolean(claim2.body?.claim?.device?.id));
  const device2Id = claim2.body.claim.device.id;
  await aPage.reload();
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  await aPage.locator('[data-testid=agent-devices]').getByText('M5-05 Worker A device 2').waitFor({ timeout: 20000 });
  check('重新认领后设备数回到 1', await aPage.locator('.agent-overview').innerText().then((text) => text.includes('1 台')));
  check('重新认领会轮换旧 M2M subject', (await agentHttp(tokenA, '/api/network/rooms?limit=5')).status !== 200);

  // 7. Pause / resume.
  const lifecycle = aPage.locator('[data-testid=agent-lifecycle]');
  await lifecycle.getByRole('button', { name: '暂停' }).click();
  await aPage.locator('.dialog').getByRole('button', { name: '确认暂停' }).click();
  await assertAgentState(aPage, '已暂停');
  await waitText(aPage, '该 Agent 已暂停');
  await shot(aPage, '07-agent-paused-1440.png', false);
  await lifecycle.getByRole('button', { name: '恢复运行' }).click();
  await assertAgentState(aPage, '运行中');
  check('暂停/恢复后状态回到运行中', await aPage.getByRole('button', { name: '暂停' }).count() === 1);

  // 8. Disable revokes the remaining device and both M2M subjects.
  await lifecycle.getByRole('button', { name: '禁用' }).click();
  await aPage.locator('.dialog').getByRole('button', { name: '确认禁用' }).click();
  await aPage.locator('[data-testid=revocation-result]').waitFor();
  const revocationText = await aPage.locator('[data-testid=revocation-result]').innerText();
  check('禁用显示撤销数量', revocationText.includes('设备 1') && revocationText.includes('身份绑定 1'));
  await assertAgentState(aPage, '已禁用');
  await waitText(aPage, '该 Agent 已禁用');
  const secondTokenAfterDisable = await agentHttp(tokenB, '/api/network/rooms?limit=5');
  check('禁用后旧 Agent token 失效', secondTokenAfterDisable.status !== 200);
  await aPage.locator('[data-testid=agent-devices]').getByText('已撤销').first().waitFor({ timeout: 20000 });
  check('禁用后设备显示已撤销', await aPage.locator('[data-testid=agent-devices]').getByText('已撤销').count() >= 1);
  await shot(aPage, '08-agent-disabled-1440.png', false);

  await lifecycle.getByRole('button', { name: '恢复 Agent' }).click();
  await assertAgentState(aPage, '运行中');
  await aPage.reload();
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  check('恢复后 Agent 回到未认领', (await aPage.locator('.claim-summary').innerText()).includes('未认领'));

  // 9. Claim after restore with a third, unbound subject.
  await claims.getByRole('button', { name: '生成认领码' }).click();
  await reveal.waitFor();
  const code3 = await reveal.locator('.claim-code-value').innerText();
  await reveal.getByRole('button', { name: '我已保存，关闭' }).click();
  const tokenC = await appToken({ id: AGENTS.AGENT_3_APP_ID, secret: AGENTS.AGENT_3_APP_SECRET });
  const claim3 = await confirmClaim(tokenC, code3, 'M5-05 Worker A device 3');
  check('恢复后第三个 M2M subject 可重新认领', claim3.status === 200 && Boolean(claim3.body?.claim?.device?.id));
  const device3Id = claim3.body.claim.device.id;
  await aPage.reload();
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  await aPage.locator('[data-testid=agent-devices]').getByText('M5-05 Worker A device 3').waitFor({ timeout: 20000 });
  check('第三次认领后设备数回到 1', await aPage.locator('.agent-overview').innerText().then((text) => text.includes('1 台')));

  // Active claim code manual revocation.
  await claims.getByRole('button', { name: '生成认领码' }).click();
  await reveal.waitFor();
  const code4 = await reveal.locator('.claim-code-value').innerText();
  await reveal.getByRole('button', { name: '我已保存，关闭' }).click();
  await claims.locator('tr').filter({ hasText: '有效' }).last().getByRole('button', { name: '撤销' }).click();
  await aPage.locator('.dialog').getByRole('button', { name: '撤销认领码' }).click();
  await aPage.locator('.claim-code-revoked').first().waitFor({ timeout: 20000 });
  check('活动认领码可以手动撤销', (await claims.innerText()).includes('已撤销') && (await aPage.locator('body').innerText()).includes(code4) === false);

  // Leave one active claim code for transfer acceptance to revoke.
  await claims.getByRole('button', { name: '生成认领码' }).click();
  await reveal.waitFor();
  const code5 = await reveal.locator('.claim-code-value').innerText();
  check('转移前活动认领码已生成', code5.startsWith('wbc_'));
  await reveal.getByRole('button', { name: '我已保存，关闭' }).click();
  await aPage.reload();
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  check('关闭后页面无认领码明文', (await aPage.locator('body').innerText()).includes(code5) === false);

  // 10. Human pairing in a second browser context, activity and revocation.
  await aPage.goto(`${BASE}/settings/devices`);
  await aPage.getByRole('heading', { name: '设备管理' }).waitFor();
  await aPage.getByRole('button', { name: '生成配对码' }).click();
  const pairDialog = aPage.locator('.dialog');
  await pairDialog.locator('input').first().fill('M5-05 Browser A2');
  await pairDialog.getByRole('button', { name: '生成配对码' }).click();
  const pairingReveal = aPage.locator('[data-testid=revealed-pairing-code]');
  await pairingReveal.waitFor();
  const pairingCode = await pairingReveal.locator('.claim-code-value').innerText();
  check('人类配对码只在生成时返回明文', pairingCode.length >= 6);
  await blurCodes(aPage);
  await shot(aPage, '08-pairing-code-visible-1440.png', false);
  await aPage.evaluate(() => {
    for (const element of document.querySelectorAll('.claim-code-value')) element.style.filter = '';
  });

  await login(a2Page, readEnv(USER_A_ENV));
  await a2Page.goto(`${BASE}/settings/devices`);
  await a2Page.getByRole('heading', { name: '设备管理' }).waitFor();
  await a2Page.getByPlaceholder('输入配对码，在当前浏览器完成配对').fill(pairingCode);
  await a2Page.getByRole('button', { name: '确认配对' }).click();
  await waitText(a2Page, '已配对');
  check('第二浏览器上下文完成真实配对', await a2Page.getByText('M5-05 Browser A2').first().isVisible());

  const deviceListAfterPair = await api(aPage, '/api/network/devices');
  const humanDevice = deviceListAfterPair.body.devices.find((device) => device.name === 'M5-05 Browser A2');
  check('配对后人类设备列表出现新设备', Boolean(humanDevice) && humanDevice.status === 'active');
  const reuse = await api(aPage, '/api/network/devices/pairing-codes/confirm', {
    method: 'POST',
    body: { code: pairingCode },
  });
  check('配对码一次性使用返回 409', reuse.status === 409);

  const opened = await api(a2Page, `/api/network/devices/${humanDevice.id}/connections`, {
    method: 'POST',
    body: {},
  });
  check('第二浏览器上下文建立真实连接', opened.status === 200 && Boolean(opened.body?.connection?.id));
  await api(a2Page, `/api/network/connections/${opened.body.connection.id}/close`, {
    method: 'POST',
    body: {},
  });

  await aPage.reload();
  await aPage.getByRole('heading', { name: '设备管理' }).waitFor();
  await waitText(aPage, 'M5-05 Browser A2');
  await waitText(aPage, '最近连接');
  check('人类设备显示最近活动', (await aPage.getByText('最近连接').count()) >= 1);
  const bDeviceList = await api(bPage, '/api/network/devices');
  check('B 看不到 A 的人类设备', bDeviceList.body.devices.every((device) => device.id !== humanDevice.id));
  await shot(aPage, '09-human-devices-activity-1440.png');

  const humanCard = aPage.locator(`[data-testid="human-device-${humanDevice.id}"]`);
  await humanCard.getByRole('button', { name: '撤销设备' }).click();
  await aPage.locator('.dialog').getByRole('button', { name: '撤销设备' }).click();
  await waitText(aPage, '设备已撤销');
  const revokedHuman = await api(aPage, '/api/network/devices');
  check('人类设备撤销后状态为 revoked', revokedHuman.body.devices.find((device) => device.id === humanDevice.id)?.status === 'revoked');

  // 11. Device page Agent view is consistent with the detail count.
  await aPage.goto(`${BASE}/settings/devices?agentId=${agentId}`);
  await aPage.getByRole('heading', { name: '设备管理' }).waitFor();
  await aPage.locator('[data-testid=agent-device-selector]').waitFor();
  await aPage.waitForFunction((id) => document.querySelector('[data-testid=agent-device-selector]')?.value === id, agentId);
  await waitText(aPage, '活跃设备 1 台');
  check('设备页按 Agent 筛选并展示一致的数量', await aPage.locator('[data-testid=agent-device-selector]').inputValue() === agentId && (await aPage.locator('[data-testid=agent-devices-panel]').innerText()).includes('活跃设备 1 台'));
  check('设备页展示与详情相同的 Agent 设备', await aPage.locator(`[data-testid="managed-agent-device-${device3Id}"]`).count() === 1);
  await shot(aPage, '10-agent-devices-page-1440.png');

  // 12. Ownership transfer cancel / reject / accept.
  await openAgent(aPage, agentId);
  async function startTransfer(confirmShot) {
    const transfer = aPage.locator('[data-testid=agent-transfers]');
    await transfer.locator('select').selectOption(bUserId);
    await transfer.getByRole('button', { name: '发起移交' }).click();
    await aPage.locator('.dialog').getByText('发起 Agent 移交？').waitFor();
    if (confirmShot !== undefined) await shot(aPage, confirmShot, false);
    await aPage.locator('.dialog').getByRole('button', { name: '确认发起' }).click();
    await aPage.locator('[data-testid=pending-transfer]').waitFor();
  }

  await startTransfer('11-transfer-confirm-1440.png');
  check('发起移交后显示待接受', await aPage.locator('[data-testid=pending-transfer]').innerText().then((text) => text.includes(bName)));
  await aPage.locator('[data-testid=pending-transfer]').getByRole('button', { name: '取消移交' }).click();
  await aPage.locator('.dialog').getByRole('button', { name: '确认取消' }).click();
  await waitText(aPage, '移交请求已取消');
  await aPage.reload();
  await aPage.getByRole('heading', { name: '概览' }).waitFor();
  await waitText(aPage, '已取消');
  check('Owner 可以取消待接受移交', await aPage.locator('[data-testid=pending-transfer]').count() === 0);

  await startTransfer();
  await bPage.goto(`${BASE}/settings/agents`);
  await bPage.getByRole('heading', { name: 'Agent 托管' }).waitFor();
  await bPage.locator('[data-testid^="incoming-transfer-"]').waitFor();
  check('目标人类看到待确认移交', await bPage.getByText('待我确认的移交（1）').count() === 1);
  await shot(bPage, '12-incoming-transfer-1440.png');
  await bPage.locator('[data-testid^="incoming-transfer-"]').getByRole('button', { name: '拒绝' }).click();
  await bPage.locator('.dialog').getByRole('button', { name: '确认拒绝' }).click();
  await waitText(bPage, '已拒绝');
  await bPage.waitForFunction(() => document.querySelectorAll('[data-testid^="incoming-transfer-"]').length === 0);
  check('目标人类可以拒绝移交', await bPage.getByText('已拒绝').count() >= 1);
  await openAgent(aPage, agentId);
  await waitText(aPage, '已拒绝');
  check('旧 Owner 看到移交被拒绝', (await aPage.locator('[data-testid=agent-transfers]').innerText()).includes('已拒绝'));

  await startTransfer();
  await bPage.goto(`${BASE}/settings/agents`);
  await bPage.getByRole('heading', { name: 'Agent 托管' }).waitFor();
  await bPage.locator('[data-testid^="incoming-transfer-"]').waitFor();
  await bPage.locator('[data-testid^="incoming-transfer-"]').getByRole('button', { name: '接受' }).click();
  await bPage.locator('.dialog').getByRole('button', { name: '确认接受' }).click();
  await waitText(bPage, '已接受');
  await openAgent(bPage, agentId);
  check('接受后 B 成为 Owner', await bPage.getByText('Owner').first().isVisible() && await bPage.locator('[data-testid=agent-owner]').innerText().then((text) => text.includes(bName)));
  check('移交后 B 看到未认领', (await bPage.locator('.claim-summary').innerText()).includes('未认领'));
  await bPage.locator('[data-testid=agent-devices]').getByText('已撤销').first().waitFor({ timeout: 20000 });
  check('移交后旧设备已撤销', await bPage.locator('[data-testid=agent-devices]').getByText('已撤销').count() >= 1);
  await bPage.locator('[data-testid^="claim-code-"]').getByText('已撤销').first().waitFor({ timeout: 20000 });
  check('移交后旧活动认领码已撤销', (await bPage.locator('[data-testid^="claim-code-"]').getByText('已撤销').count()) >= 1);
  await shot(bPage, '13-agent-new-owner-1440.png');

  await aPage.goto(`${BASE}/settings/agents/${agentId}`);
  await aPage.getByRole('heading', { name: '你不是这个 Agent 的 Owner/Manager' }).waitFor();
  const aAfter = await api(aPage, `/api/agents/${agentId}`);
  check('移交后旧 Owner 详情 403', aAfter.status === 403);
  await aPage.goto(`${BASE}/settings/agents`);
  await aPage.getByRole('heading', { name: 'Agent 托管' }).waitFor();
  await aPage.getByText(/共 \d+ 个/).first().waitFor();
  check('移交后旧 Owner 列表不再显示 Agent', await aPage.getByText(configuredName).count() === 0);
  const tokenBAfter = await agentHttp(tokenB, '/api/network/rooms?limit=5');
  const tokenCAfter = await agentHttp(tokenC, '/api/network/rooms?limit=5');
  check('移交后旧 Agent token 失效', tokenBAfter.status !== 200 && tokenCAfter.status !== 200);

  const bClaims = bPage.locator('[data-testid=agent-claims]');
  await bClaims.getByRole('button', { name: '生成认领码' }).click();
  await bPage.locator('[data-testid=revealed-claim-code]').waitFor();
  const code6 = await bPage.locator('[data-testid=revealed-claim-code] .claim-code-value').innerText();
  check('新 Owner 可以生成新认领码', code6.startsWith('wbc_'));
  await bPage.locator('[data-testid=revealed-claim-code]').getByRole('button', { name: '我已保存，关闭' }).click();
  check('旧认领码明文不会在 B 页面出现', (await bPage.locator('body').innerText()).includes(code5) === false);

  // 13. Permission / empty / not-found states.
  await bPage.goto(`${BASE}/settings/agents/11111111-1111-4111-8111-111111111111`);
  await bPage.getByRole('heading', { name: 'Agent 不存在或无权访问' }).waitFor();
  check('随机 Agent ID 显示 404 空态', await bPage.getByText('直接访问链接不会授予权限').count() === 1);
  const notFound = await api(bPage, '/api/agents/11111111-1111-4111-8111-111111111111');
  check('随机 Agent ID API 返回 404', notFound.status === 404 && notFound.body.error.code === 'NOT_FOUND');
  await bPage.goto(`${BASE}/settings/agents`);
  await bPage.getByRole('heading', { name: 'Agent 托管' }).waitFor();
  await waitText(bPage, configuredName, 20000);
  check('B 迁移后列表包含新 Agent', await bPage.getByText(configuredName).count() >= 1);

  // 14. Offline banner is real, then recovers.
  await aPage.goto(`${BASE}/settings/agents`);
  await aPage.getByRole('heading', { name: 'Agent 托管' }).waitFor();
  await ctxA.setOffline(true);
  await aPage.locator('[data-testid=offline-banner]').waitFor();
  check('断网显示离线提示', (await aPage.locator('[data-testid=offline-banner]').innerText()).includes('网络已断开'));
  await shot(aPage, '14-offline-1440.png', false);
  await ctxA.setOffline(false);
  await waitText(aPage, '网络已恢复');

  // 15. ErrorBoundary catches a genuine render failure from a malformed /api/me.
  const beforeConsole = consoleErrors.length;
  const beforePageErrors = pageErrors.length;
  await ctxA.route('**/api/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ user: null, organization: null, organizations: [], scopes: [] }),
    }),
  );
  await aPage.goto(`${BASE}/settings`);
  await aPage.getByRole('heading', { name: '这个页面没有正常渲染' }).waitFor();
  check('ErrorBoundary 捕获真实渲染异常', await aPage.getByRole('button', { name: '重新加载' }).count() === 1);
  await shot(aPage, '15-error-boundary-1440.png', false);
  await ctxA.unroute('**/api/me');
  // This crash is intentional; keep it out of the unexpected error counters.
  consoleErrors.splice(beforeConsole);
  pageErrors.splice(beforePageErrors);
  await aPage.goto(`${BASE}/settings`);
  await aPage.getByRole('heading', { name: '管理空间' }).first().waitFor();

  // 16. Organization page is read-only and uses real projection.
  await aPage.goto(`${BASE}/settings/organization`);
  await aPage.getByRole('heading', { name: '只读组织信息' }).waitFor();
  check('组织页显示真实组织名', await aPage.getByText('WeBots V2 Demo').first().isVisible());
  check('组织页显示 Owner 角色与 scopes', (await aPage.locator('body').innerText()).includes('所有者（Owner）') && (await aPage.locator('body').innerText()).includes('network:write'));
  check('组织页没有编辑入口', await aPage.getByRole('button', { name: /保存|邀请|修改/ }).count() === 0);
  await shot(aPage, '16-organization-1440.png');

  // 17. Existing project / messages / coordinator smoke.
  const project = await api(aPage, '/api/projects', {
    method: 'POST',
    body: { requestId: `m5-smoke-${RUN_ID}`, name: `M5 Smoke ${RUN_ID}`, description: 'settings smoke' },
  });
  check('项目创建 smoke 未退化', project.status === 201 && Boolean(project.body?.project?.project?.id));
  const projectId = project.body.project.project.id;
  projectIdPrefix = projectId.slice(0, 8);
  await aPage.goto(`${BASE}/projects/${projectId}/board`);
  await aPage.locator('#board-title').waitFor();
  check('项目 Board smoke 未退化', (await aPage.locator('#board-title').innerText()).includes('Board'));
  const beforeCoordinatorConsole = consoleErrors.length;
  await aPage.goto(`${BASE}/projects/${projectId}/coordinator`);
  await aPage.locator('#coordinator-title').waitFor();
  check('Coordinator smoke 未退化', (await aPage.locator('#coordinator-title').count()) === 1);
  const coordinatorConsole = consoleErrors.slice(beforeCoordinatorConsole);
  consoleErrors.splice(beforeCoordinatorConsole);
  for (const entry of coordinatorConsole) {
    // ACD/Swarm are intentionally not configured in this UI stack; a 503 on
    // the Coordinator read is the documented smoke expectation, not a UI bug.
    if (!/status of 503/.test(entry)) consoleErrors.push(entry);
  }
  await aPage.goto(`${BASE}/messages`);
  await aPage.getByRole('heading', { name: '选择一个会话' }).waitFor();
  check('Messages smoke 未退化', await aPage.getByRole('heading', { name: '选择一个会话' }).count() === 1);

  // 18. 390px responsive screenshots and no horizontal overflow. B owns the
  // Agent by now, so the screenshots show real content instead of empty states.
  await bPage.setViewportSize({ width: 390, height: 844 });
  await bPage.goto(`${BASE}/settings/agents`);
  await bPage.getByRole('heading', { name: 'Agent 托管' }).waitFor();
  await waitText(bPage, configuredName);
  const listOverflow = await bPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('390 Agents 列表无横向溢出', listOverflow <= 1, `overflow=${listOverflow}`);
  await shot(bPage, '17-agents-390.png');
  await bPage.goto(`${BASE}/settings/agents/${agentId}`);
  await bPage.getByRole('heading', { name: '概览' }).waitFor();
  const detailOverflow = await bPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('390 Agent 详情无横向溢出', detailOverflow <= 1, `overflow=${detailOverflow}`);
  await shot(bPage, '18-agent-detail-390.png', false);
  await bPage.goto(`${BASE}/settings/devices?agentId=${agentId}`);
  await bPage.getByRole('heading', { name: '设备管理' }).waitFor();
  await bPage.waitForFunction((id) => document.querySelector('[data-testid=agent-device-selector]')?.value === id, agentId);
  const devicesOverflow = await bPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('390 设备页无横向溢出', devicesOverflow <= 1, `overflow=${devicesOverflow}`);
  await shot(bPage, '19-devices-390.png');
  await bPage.setViewportSize({ width: 1440, height: 900 });

  // 19. Archive is owner-only, confirmed, and turns the page read-only.
  await bPage.setViewportSize({ width: 1440, height: 900 });
  await openAgent(bPage, agentId);
  const bCodeList = await api(bPage, `/api/agents/${agentId}/claim-codes`);
  const activeBeforeArchive = bCodeList.body.claimCodes.find((row) => row.status === 'active');
  check('归档前存在活动认领码', Boolean(activeBeforeArchive));
  const bLifecycle = bPage.locator('[data-testid=agent-lifecycle]');
  await bLifecycle.getByRole('button', { name: '归档' }).click();
  await bPage.locator('.dialog').getByRole('heading', { name: '归档 Agent？' }).waitFor();
  await shot(bPage, '20-archive-confirm-1440.png', false);
  await bPage.locator('.dialog').getByRole('button', { name: '确认归档' }).click();
  await waitText(bPage, 'Agent 已归档');
  await assertAgentState(bPage, '已归档');
  await waitText(bPage, '已归档的 Agent 不能配置');
  check('归档后隐藏生命周期写操作', await bPage.getByRole('button', { name: '归档' }).count() === 0 && await bPage.getByRole('button', { name: '禁用' }).count() === 0 && await bPage.getByRole('button', { name: '暂停' }).count() === 0);
  check('归档后配置输入只读', await bPage.locator('[data-testid=agent-config] input').first().isDisabled());
  check('归档后不能生成认领码', await bPage.locator('[data-testid=agent-claims]').getByRole('button', { name: '生成认领码' }).isDisabled());
  const archivedCodes = await api(bPage, `/api/agents/${agentId}/claim-codes`);
  check('归档撤销活动认领码', archivedCodes.body.claimCodes.find((row) => row.id === activeBeforeArchive.id)?.status === 'revoked');
  await shot(bPage, '21-agent-archived-1440.png', false);

  // 20. Final unexpected error guard.
  const unexpectedConsole = consoleErrors.filter(
    (entry) => !/Failed to load resource: the server responded with a status of (401|403|404|409)/.test(entry),
  );
  check('无未预期浏览器控制台错误', unexpectedConsole.length === 0, unexpectedConsole.join(' | '));
  check('无未预期页面运行时异常', pageErrors.length === 0, pageErrors.join(' | '));

  await browser.close();
  return { agentId, projectId };
}

(async () => {
  let result = null;
  try {
    result = await main();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    console.error('FAILED:', failure);
  }

  const output = {
    milestone: 'M5-05/06/07',
    startedAt,
    finishedAt: new Date().toISOString(),
    baseUrl: BASE,
    passed: checks.filter((item) => item.ok).length,
    failed: checks.filter((item) => !item.ok).length,
    total: checks.length,
    failure,
    agentIdPrefix,
    projectIdPrefix,
    checks,
    screenshots,
    consoleErrors,
    pageErrors,
    notes: [
      'Real Logto human login (two humans) and real Agent M2M claim tokens.',
      'Screenshots blur one-time claim/pairing plaintext.',
      'No token, client secret, claim code or pairing code is stored in this result.',
    ],
  };
  fs.writeFileSync(path.join(OUT, 'result.json'), `${JSON.stringify(output, null, 2)}\n`);
  console.log(
    JSON.stringify({
      passed: output.passed,
      failed: output.failed,
      total: output.total,
      failure: output.failure,
    }),
  );
  process.exit(output.failed === 0 && failure === null ? 0 : 1);
})();
