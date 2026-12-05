/* eslint-disable no-console */
/**
 * M5-09b real-stack acceptance: contacts, group invitations/join requests,
 * member governance, pinned messages and recall.
 *
 * Requirements:
 *  - V2 app on http://127.0.0.1:18090 with real PostgreSQL and Logto
 *  - two real Logto human accounts (`user-a.env`, `user-b.env`)
 *  - two real Agent identities. Existing `/tmp/m5-settings/m5-09b-agents.json`
 *    is reused when its M2M bindings still resolve; otherwise this script
 *    provisions real agents through the Agent management API + Logto
 *    Management API (never a mock login).
 *
 * It never deletes the database, never touches 8792, and never prints tokens.
 *
 * NODE_PATH=<playwright node_modules> node scripts/m5/m5-09b/acceptance.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.M5_BASE_URL || 'http://127.0.0.1:18090';
const OUT = path.join(__dirname, '../../../evidence/m5/m5-09b');
const SHOTS = path.join(OUT, 'screenshots');
const APP_ENV = process.env.M5_APP_ENV || '/tmp/m5-settings/app.env';
const M2M_ENV = process.env.M5_M2M_ENV || '/tmp/m5-settings/m2m.env';
const USER_A_ENV = process.env.M5_USER_A_ENV || '/tmp/m5-settings/user-a.env';
const USER_B_ENV = process.env.M5_USER_B_ENV || '/tmp/m5-settings/user-b.env';
const AGENTS_FILE = process.env.M5_AGENTS_FILE || '/tmp/m5-settings/m5-09b-agents.json';
const CHROME =
  process.env.CHROME_PATH ||
  '/Users/konghayao/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);

const checks = [];
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
const startedAt = new Date().toISOString();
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
  if (!ok) throw new Error(`断言失败：${name}${detail === undefined ? '' : ` — ${detail}`}`);
  console.log(`PASS ${name}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function shot(page, name, fullPage = true) {
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
  screenshots.push(name);
}

async function blurSensitive(page) {
  await page.addStyleTag({
    content:
      'code, .candidate-id, .governance-foot span:last-child, [data-testid="governance-foot-id"] { filter: blur(6px); }',
  });
}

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

async function managementToken() {
  const m2m = readEnv(M2M_ENV);
  const response = await fetch(m2m.LOGTO_M2M_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: m2m.LOGTO_M2M_APP_ID,
      client_secret: m2m.LOGTO_M2M_APP_SECRET,
      resource: m2m.LOGTO_M2M_RESOURCE,
      scope: m2m.LOGTO_M2M_SCOPE,
    }),
  });
  const body = await response.json();
  if (!body.access_token) throw new Error(`Logto Management token 获取失败：${response.status}`);
  return body.access_token;
}

async function management(token, method, requestPath, body) {
  const m2m = readEnv(M2M_ENV);
  const response = await fetch(`${m2m.LOGTO_M2M_API_BASE}${requestPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

async function appSecret(token, appId) {
  const result = await management(token, 'GET', `/applications/${appId}/secrets`);
  const list = Array.isArray(result.body) ? result.body : [];
  const secret = list.find((item) => item.name === 'Default secret')?.value ?? list[0]?.value;
  if (typeof secret !== 'string') throw new Error('M2M app secret 不可读');
  return secret;
}

async function agentAccessToken(app) {
  const appEnv = readEnv(APP_ENV);
  const response = await fetch(`${appEnv.LOGTO_ISSUER.replace(/\/$/, '')}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: app.appId,
      client_secret: app.secret,
      resource: appEnv.LOGTO_API_RESOURCE,
      organization_id: appEnv.MCP_ORGANIZATION_ID,
      scope: appEnv.LOGTO_API_SCOPES,
    }),
  });
  const body = await response.json();
  if (!body.access_token) throw new Error(`Agent token 获取失败：${response.status}`);
  return body.access_token;
}

async function mcpCall(token, name, args) {
  const response = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/call',
      'mcp-name': name,
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method: 'tools/call',
      params: {
        name,
        arguments: args,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': {
            name: 'm5-09b-acceptance',
            version: '0.1.0',
          },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message ?? 'MCP 调用失败');
  const result = payload.result;
  if (!result) throw new Error('MCP 响应缺少 result');
  if (result.isError === true) {
    const text = result.content?.find((item) => item.type === 'text')?.text;
    throw new Error(text ?? 'MCP 工具失败');
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content?.find((item) => item.type === 'text')?.text;
  if (!text) throw new Error('MCP 响应缺少正文');
  return JSON.parse(text);
}

async function agentApi(token, requestPath, options = {}) {
  const response = await fetch(`${BASE}${requestPath}`, {
    method: options.method ?? 'GET',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${token}`,
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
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

async function ensureApp(mgmtToken, name) {
  const list = await management(mgmtToken, 'GET', '/applications?page=1&page_size=100');
  let app = (Array.isArray(list.body) ? list.body : []).find((row) => row.name === name);
  if (!app) {
    const created = await management(mgmtToken, 'POST', '/applications', {
      name,
      description: 'M5-09b acceptance agent',
      type: 'MachineToMachine',
    });
    if (![200, 201].includes(created.status)) {
      throw new Error(`创建 Logto M2M app 失败：${created.status}`);
    }
    app = created.body;
  }
  const appEnv = readEnv(APP_ENV);
  await management(mgmtToken, 'POST', `/organizations/${appEnv.MCP_ORGANIZATION_ID}/applications`, {
    applicationIds: [app.id],
  });
  const roles = await management(mgmtToken, 'GET', '/organization-roles?page=1&page_size=100');
  const role = (Array.isArray(roles.body) ? roles.body : []).find(
    (row) => row.name === 'Agent' && row.type === 'MachineToMachine',
  );
  if (!role) throw new Error('Logto 组织缺少 Agent M2M 角色');
  await management(
    mgmtToken,
    'POST',
    `/organizations/${appEnv.MCP_ORGANIZATION_ID}/applications/roles`,
    { applicationIds: [app.id], organizationRoleIds: [role.id] },
  );
  return { appId: app.id, secret: await appSecret(mgmtToken, app.id) };
}

async function resolveAgents(aPage) {
  const appEnv = readEnv(APP_ENV);
  let token;
  try {
    token = await managementToken();
  } catch {
    token = null;
  }
  if (token !== null) {
    try {
      const saved = JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf8'));
      if (Array.isArray(saved) && saved.length >= 2) {
        const resolved = [];
        for (const row of saved.slice(0, 2)) {
          const secret = await appSecret(token, row.appId);
          const accessToken = await agentAccessToken({ appId: row.appId, secret });
          const me = await mcpCall(accessToken, 'network_me', {});
          if (me.user_id !== row.userId) throw new Error('Agent binding mismatch');
          resolved.push({ ...row, token: accessToken });
        }
        if (resolved.length === 2) return resolved;
      }
    } catch {
      // Fall through to provisioning.
    }
  }

  if (token === null) throw new Error('无法获取 Logto Management token，且没有可复用的 Agent');

  const stamp = `${RUN_ID}${Math.random().toString(36).slice(2, 6)}`;
  const agents = [];
  for (const suffix of ['A', 'B']) {
    const displayName = `M5-09b Agent ${suffix} ${stamp}`;
    const app = await ensureApp(token, displayName);
    const created = await api(aPage, '/api/agents', {
      method: 'POST',
      body: { requestId: `m5-09b-agent-${suffix}-${stamp}`, name: displayName },
    });
    if (![200, 201].includes(created.status)) {
      throw new Error(`创建 Agent 失败：${created.status}`);
    }
    const agentId = created.body.agent.id;
    const claimCode = await api(aPage, `/api/agents/${agentId}/claim-codes`, {
      method: 'POST',
      body: { requestId: `m5-09b-claim-${suffix}-${stamp}` },
    });
    if (claimCode.status !== 201) throw new Error(`创建认领码失败：${claimCode.status}`);
    const accessToken = await agentAccessToken(app);
    const claimed = await fetch(`${BASE}/api/agent-claims/confirm`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        code: claimCode.body.code,
        deviceName: 'M5-09b acceptance device',
        platform: 'macOS',
      }),
    });
    if (claimed.status !== 200) throw new Error(`Agent 认领失败：${claimed.status}`);
    const me = await mcpCall(accessToken, 'network_me', {});
    agents.push({
      suffix,
      userId: me.user_id,
      name: me.name,
      agentId,
      appId: app.appId,
      token: accessToken,
    });
  }
  fs.writeFileSync(
    AGENTS_FILE,
    `${JSON.stringify(agents.map(({ token: _token, ...rest }) => rest), null, 2)}\n`,
  );
  fs.chmodSync(AGENTS_FILE, 0o600);
  return agents;
}

async function openContacts(page) {
  await page.goto(`${BASE}/contacts`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: '联系人', exact: true }).waitFor({ timeout: 20000 });
  await page.getByTestId('contacts-page').waitFor({ timeout: 20000 });
  await page
    .waitForFunction(() => !document.body.innerText.includes('正在读取联系人…'), undefined, {
      timeout: 20000,
    })
    .catch(() => undefined);
}

async function addHumanContact(page, displayName) {
  await page.getByRole('button', { name: '添加联系人' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ timeout: 10000 });
  await dialog.getByLabel('搜索组织成员').fill(displayName);
  await dialog.getByRole('button', { name: new RegExp(displayName) }).first().click();
  await dialog.getByTestId('add-contact-submit').click();
  await page.getByText('联系人请求已发送').waitFor({ timeout: 20000 });
}

async function addAgentContact(page, userId) {
  await page.getByRole('button', { name: '添加联系人' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ timeout: 10000 });
  await dialog.getByLabel('Agent 或组织成员 User ID').fill(userId);
  await dialog.getByRole('button', { name: '使用 User ID' }).click();
  await dialog.getByTestId('add-contact-submit').click();
  await page.getByText('联系人请求已发送').waitFor({ timeout: 20000 });
}

async function pendingOutgoing(page, recipientUserId) {
  const response = await api(page, '/api/network/contact-requests?direction=outgoing&status=pending');
  return (response.body?.requests ?? []).find((row) => row.recipientUserId === recipientUserId);
}

async function pendingIncomingAgent(agent, requesterUserId) {
  const response = await agentApi(
    agent.token,
    '/api/network/contact-requests?direction=incoming&status=pending',
  );
  return (response.body?.requests ?? []).find((row) => row.requesterUserId === requesterUserId);
}

async function openGovernance(page) {
  await page.getByTestId('open-group-governance').click();
  await page.getByTestId('group-governance').waitFor({ timeout: 10000 });
}

async function inviteViaGovernance(page, displayName, userId) {
  const panel = page.getByTestId('group-governance');
  await panel.getByRole('tab', { name: /^邀请/ }).click();
  const candidate = panel.locator('.candidate-row').filter({ hasText: displayName }).first();
  await candidate.waitFor({ timeout: 15000 });
  await candidate.locator('input[type=checkbox]').check();
  await panel.getByTestId('governance-invite-submit').click();
  await panel.getByText('已发送 1 个群邀请').waitFor({ timeout: 20000 });
}

async function main() {
  const USER_A = readEnv(USER_A_ENV);
  const USER_B = readEnv(USER_B_ENV);
  fs.rmSync(SHOTS, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({ headless: true, executablePath: CHROME });
  const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  for (const page of [a, b]) {
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300));
    });
    page.on('pageerror', (error) => pageErrors.push(error.message.slice(0, 300)));
  }

  try {
    const health = await fetch(`${BASE}/healthz`);
    const ready = await fetch(`${BASE}/readyz`);
    check('18090 /healthz 就绪', health.status === 200);
    check('18090 /readyz 就绪', ready.status === 200);

    await login(a, USER_A);
    await login(b, USER_B);
    const meA = await api(a, '/api/me');
    const meB = await api(b, '/api/me');
    check('两个真实 Logto 人类会话可用', meA.status === 200 && meB.status === 200);
    const aId = meA.body.user.id;
    const bId = meB.body.user.id;
    const aName = meA.body.user.displayName;
    const bName = meB.body.user.displayName;
    check('两个人类是不同身份', aId !== bId, `${aId}/${bId}`);

    const agents = await resolveAgents(a);
    check(
      '两个真实 Agent 身份可用',
      agents.length === 2 && agents.every((agent) => agent.userId && agent.token),
    );
    const agentA = agents[0];
    const agentB = agents[1];

    // Reset the A/B and A/Agent social edges so contact request lifecycle is real.
    for (const target of [bId, agentA.userId, agentB.userId]) {
      await api(a, `/api/network/contacts/${encodeURIComponent(target)}`, { method: 'DELETE' });
      await api(a, `/api/network/blocks/${encodeURIComponent(target)}`, { method: 'DELETE' });
    }
    await api(b, `/api/network/contacts/${encodeURIComponent(aId)}`, { method: 'DELETE' });
    await api(b, `/api/network/blocks/${encodeURIComponent(aId)}`, { method: 'DELETE' });
    for (const page of [a, b]) {
      for (const direction of ['incoming', 'outgoing']) {
        const pending = await api(
          page,
          `/api/network/contact-requests?direction=${direction}&status=pending`,
        );
        for (const request of pending.body?.requests ?? []) {
          await api(
            page,
            `/api/network/contact-requests/${request.id}/${
              direction === 'outgoing' ? 'cancel' : 'decline'
            }`,
            { method: 'POST' },
          );
        }
      }
    }

    // 1. Contact request can be declined, cancelled, then accepted through the UI.
    await openContacts(a);
    check('联系人页加载真实数据', (await a.getByTestId('contacts-page').count()) === 1);
    check('联系人初始空态可用', (await a.getByText('还没有联系人').count()) === 1);
    await addHumanContact(a, bName);
    const declinedRequest = await pendingOutgoing(a, bId);
    check('联系人请求已创建', declinedRequest !== undefined);
    await openContacts(b);
    const declineButton = b.getByTestId(`request-decline-${declinedRequest.id}`);
    await declineButton.waitFor({ timeout: 20000 });
    await declineButton.click();
    await b.getByText('已拒绝联系人请求').waitFor({ timeout: 20000 });
    await openContacts(a);
    check('拒绝后 A 的联系人列表不含 B', (await a.getByTestId(`contact-row-${bId}`).count()) === 0);

    await addHumanContact(a, bName);
    const cancelledRequest = await pendingOutgoing(a, bId);
    await a.getByTestId(`request-cancel-${cancelledRequest.id}`).click();
    await a.getByText('已取消联系人请求').waitFor({ timeout: 20000 });
    await openContacts(b);
    check('取消后 B 不再收到请求', (await b.getByTestId(`incoming-request-${cancelledRequest.id}`).count()) === 0);

    await addHumanContact(a, bName);
    const acceptedRequest = await pendingOutgoing(a, bId);
    await openContacts(b);
    const acceptButton = b.getByTestId(`request-accept-${acceptedRequest.id}`);
    await acceptButton.waitFor({ timeout: 20000 });
    await acceptButton.click();
    await b.getByText(`已接受 ${aName} 的联系人请求`).waitFor({ timeout: 20000 });
    await openContacts(a);
    await a.getByTestId(`contact-row-${bId}`).waitFor({ timeout: 20000 });
    check('接受后 A 的联系人列表出现 B', true);

    // 2. Search, message interop, report, block/unblock.
    await a.getByLabel('搜索联系人').fill(bName);
    await a.getByRole('button', { name: '搜索', exact: true }).click();
    await a.getByText(`搜索“${bName}”的结果。`).waitFor({ timeout: 20000 });
    await a.getByTestId(`contact-row-${bId}`).waitFor({ timeout: 20000 });
    check('联系人搜索走真实 /contacts/search', (await a.getByTestId(`contact-row-${bId}`).count()) === 1);
    await a.getByRole('button', { name: '清除' }).click();

    await a.getByTestId(`contact-message-${bId}`).click();
    await a.waitForURL(/\/messages\/[^/]+$/, { timeout: 20000 });
    const directRoomId = a.url().split('/').pop();
    check('联系人可打开私聊', typeof directRoomId === 'string' && directRoomId.length > 0);
    await a.getByTestId('message-scroll').waitFor({ timeout: 20000 });
    check('私聊不显示群治理入口', (await a.getByTestId('open-group-governance').count()) === 0);
    await openContacts(a);

    await a.getByTestId(`contact-report-${bId}`).click();
    const reportDialog = a.getByRole('dialog');
    await reportDialog.getByLabel('举报原因').fill('M5-09b 真实验收举报：请忽略');
    await reportDialog.getByRole('button', { name: '提交举报' }).click();
    await a.getByText(`已提交对 ${bName} 的举报`).waitFor({ timeout: 20000 });
    check('举报最小表单提交成功', true);

    // 3. Add both Agents as contacts by real User ID, then accept as Agents.
    await addAgentContact(a, agentA.userId);
    await addAgentContact(a, agentB.userId);
    for (const agent of agents) {
      const request = await pendingIncomingAgent(agent, aId);
      check(`Agent ${agent.suffix} 收到联系人请求`, request !== undefined);
      const response = await agentApi(
        agent.token,
        `/api/network/contact-requests/${request.id}/accept`,
        { method: 'POST' },
      );
      check(`Agent ${agent.suffix} 接受联系人请求`, response.status === 200);
    }
    await openContacts(a);
    await a.getByTestId(`contact-row-${agentA.userId}`).waitFor({ timeout: 20000 });
    await a.getByTestId(`contact-row-${agentB.userId}`).waitFor({ timeout: 20000 });
    check(
      '联系人列表展示两个 Agent',
      (await a.getByTestId(`contact-row-${agentA.userId}`).innerText()).includes('Agent') &&
        (await a.getByTestId(`contact-row-${agentB.userId}`).innerText()).includes('Agent'),
    );
    await blurSensitive(a);
    await shot(a, '01-contacts-1440.png');

    await a.getByTestId(`contact-block-${bId}`).click();
    const blockDialog = a.getByRole('dialog');
    await blockDialog.getByLabel('原因（可选）').fill('M5-09b 拉黑验收');
    await blockDialog.getByRole('button', { name: '拉黑', exact: true }).click();
    await a.getByText(`已拉黑 ${bName}`).waitFor({ timeout: 20000 });
    await a.getByTestId(`block-row-${bId}`).waitFor({ timeout: 20000 });
    const blockedSend = await api(b, `/api/network/rooms/${directRoomId}/messages`, {
      method: 'POST',
      body: {
        clientMessageId: `m5-09b-blocked-${RUN_ID}`,
        body: '拉黑后不应发送成功',
        bodyFormat: 'text',
        replyToMessageId: null,
        targets: [],
      },
    });
    check('拉黑后私聊发送返回 403', blockedSend.status === 403, String(blockedSend.status));
    await a.getByTestId(`block-unblock-${bId}`).click();
    await a.getByText(`已解除对 ${bName} 的拉黑`).waitFor({ timeout: 20000 });
    await a.getByTestId(`block-row-${bId}`).waitFor({ state: 'detached', timeout: 20000 });
    check('解除拉黑后列表移除该行', (await a.getByTestId(`block-row-${bId}`).count()) === 0);

    // 4. Create the main group, invite Agent A through the governance UI.
    const group = await api(a, '/api/network/rooms/group', {
      method: 'POST',
      body: { title: `M5-09b E2E ${RUN_ID}`, memberUserIds: [bId] },
    });
    check('群聊创建成功', group.status === 200 && Boolean(group.body?.room?.id));
    const roomId = group.body.room.id;
    await a.goto(`${BASE}/messages/${roomId}`, { waitUntil: 'domcontentloaded' });
    await a.getByRole('heading', { name: `M5-09b E2E ${RUN_ID}` }).waitFor({ timeout: 20000 });
    check('群聊头部显示群治理入口', (await a.getByTestId('open-group-governance').count()) === 1);
    await openGovernance(a);
    check('群主看到成员/邀请/加入申请三个分区', (await a.getByRole('tab').count()) === 3);
    await inviteViaGovernance(a, agentA.name, agentA.userId);

    let invitations = await api(a, `/api/network/rooms/${roomId}/invitations?status=pending`);
    check('群邀请写入待处理列表', (invitations.body?.invitations ?? []).length === 1);
    const inviteA = invitations.body.invitations[0];
    const acceptInvite = await agentApi(
      agentA.token,
      `/api/network/invitations/${inviteA.id}/accept`,
      { method: 'POST' },
    );
    check('Agent A 通过真实 Bearer 接受群邀请', acceptInvite.status === 200);
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.getByTestId('open-group-governance').waitFor({ timeout: 20000 });
    await openGovernance(a);
    await a.getByTestId(`governance-member-${agentA.userId}`).waitFor({ timeout: 20000 });
    check(
      '成员列表显示 Agent A 且标记 Agent',
      (await a.getByTestId(`governance-member-${agentA.userId}`).innerText()).includes('Agent'),
    );

    // 5. Invite Agent B and cancel the invitation through the UI.
    await inviteViaGovernance(a, agentB.name, agentB.userId);
    invitations = await api(a, `/api/network/rooms/${roomId}/invitations?status=pending`);
    const inviteB = (invitations.body?.invitations ?? []).find(
      (row) => row.inviteeUserId === agentB.userId,
    );
    check('Agent B 的邀请可取消', inviteB !== undefined);
    await a.getByTestId(`cancel-invite-${inviteB.id}`).click();
    await a.getByText(`已取消对 ${agentB.name} 的邀请`).waitFor({ timeout: 20000 });
    const afterCancel = await api(a, `/api/network/rooms/${roomId}/invitations?status=pending`);
    check('取消邀请后待处理为 0', (afterCancel.body?.invitations ?? []).length === 0);

    // 6. Agent B requests to join; owner approves in the UI.
    const join = await agentApi(agentB.token, `/api/network/rooms/${roomId}/join-requests`, {
      method: 'POST',
      body: { message: 'M5-09b Agent B 申请加入' },
    });
    check('Agent B 提交加入申请', join.status === 200 && Boolean(join.body?.request?.id));
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.getByTestId('open-group-governance').waitFor({ timeout: 20000 });
    await openGovernance(a);
    await a.getByRole('tab', { name: /^加入申请/ }).click();
    await a.getByTestId(`join-approve-${join.body.request.id}`).click();
    await a.getByText(`已批准 ${agentB.name} 加入群聊`).waitFor({ timeout: 20000 });
    await a.getByRole('tab', { name: /^成员/ }).click();
    await a.getByTestId(`governance-member-${agentB.userId}`).waitFor({ timeout: 20000 });
    check('批准后 Agent B 出现在成员列表', true);
    await blurSensitive(a);
    await shot(a, '02-group-governance-1440.png');

    // 7. Ordinary member has no overreach UI and gets 403 from the API.
    await b.goto(`${BASE}/messages/${roomId}`, { waitUntil: 'domcontentloaded' });
    await b.getByTestId('open-group-governance').waitFor({ timeout: 20000 });
    await openGovernance(b);
    const bPanel = b.getByTestId('group-governance');
    check('普通成员看不到邀请分区', (await bPanel.getByRole('tab', { name: /^邀请/ }).count()) === 0);
    check(
      '普通成员看不到加入申请分区',
      (await bPanel.getByRole('tab', { name: /^加入申请/ }).count()) === 0,
    );
    check('普通成员看不到解散按钮', (await b.getByTestId('governance-dissolve').count()) === 0);
    check('普通成员看不到转让按钮', (await b.getByTestId(`governance-transfer-${aId}`).count()) === 0);
    check('普通成员仍可离开群聊', (await b.getByTestId('governance-leave').count()) === 1);
    await b.getByRole('button', { name: '关闭群管理' }).click();

    const memberInvite = await api(b, `/api/network/rooms/${roomId}/invitations`, {
      method: 'POST',
      body: { inviteeUserId: agentA.userId, role: 'member' },
    });
    check('普通成员邀请成员返回 403', memberInvite.status === 403, String(memberInvite.status));
    const memberDissolve = await api(b, `/api/network/rooms/${roomId}/dissolve`, {
      method: 'POST',
    });
    check('普通成员解散群聊返回 403', memberDissolve.status === 403, String(memberDissolve.status));

    // 8. Real project-room constraint: Agent A is not a project member.
    const project = await api(a, '/api/projects', {
      method: 'POST',
      body: {
        requestId: `m5-09b-project-${RUN_ID}`,
        name: `M5-09b Project ${RUN_ID}`,
        memberUserIds: [bId],
        createGroup: { title: `M5-09b Project Room ${RUN_ID}` },
      },
    });
    check('项目群创建成功', project.status === 201 && (project.body?.project?.rooms ?? []).length === 1);
    const projectId = project.body.project.project.id;
    const projectRoomId = project.body.project.rooms[0].roomId;
    await a.goto(`${BASE}/messages/${projectRoomId}`, { waitUntil: 'domcontentloaded' });
    await a.getByTestId('open-group-governance').waitFor({ timeout: 20000 });
    await openGovernance(a);
    await a.getByRole('tab', { name: /^邀请/ }).click();
    const projectCandidate = a
      .getByTestId('group-governance')
      .locator('.candidate-row')
      .filter({ hasText: agentA.name })
      .first();
    await projectCandidate.waitFor({ timeout: 15000 });
    await projectCandidate.locator('input[type=checkbox]').check();
    await a.getByTestId('governance-invite-submit').click();
    await a.getByText('该项目群只能加入项目成员；请先把对方加入项目。').waitFor({
      timeout: 20000,
    });
    const projectInvites = await api(
      a,
      `/api/network/rooms/${projectRoomId}/invitations?status=pending`,
    );
    check('项目群非项目成员邀请被拒绝且无邀请记录', (projectInvites.body?.invitations ?? []).length === 0);
    await blurSensitive(a);
    await shot(a, '03-project-group-error-1440.png');
    await a.getByRole('button', { name: '关闭群管理' }).click();

    // 9. Agent A sends a message; owner pins/unpins through keyboard-accessible actions.
    const agentMessage = await mcpCall(agentA.token, 'network_send', {
      room_id: roomId,
      client_message_id: `m5-09b-pin-${RUN_ID}`,
      body: `Agent A 置顶验收 ${RUN_ID}`,
      body_format: 'text',
    });
    const pinMessageId = agentMessage.message_id;
    await a.goto(`${BASE}/messages/${roomId}`, { waitUntil: 'domcontentloaded' });
    await a.getByTestId('message-scroll').getByText(`Agent A 置顶验收 ${RUN_ID}`).waitFor({ timeout: 20000 });
    const pinButton = a.getByTestId(`message-pin-${pinMessageId}`);
    await pinButton.focus();
    await a.keyboard.press('Enter');
    await a.getByTestId('pinned-bar').waitFor({ timeout: 20000 });
    check(
      '置顶条展示消息内容',
      (await a.getByTestId('pinned-preview').innerText()).includes(`Agent A 置顶验收 ${RUN_ID}`),
    );
    const pinsAfterPin = await api(a, `/api/network/rooms/${roomId}/pins`);
    check('服务端置顶列表包含该消息', (pinsAfterPin.body?.pins ?? []).some((row) => row.messageId === pinMessageId));
    await a.getByTestId('pinned-preview').click();
    check(
      '置顶条可跳转到消息',
      await a.locator(`#message-${pinMessageId}`).evaluate((element) =>
        element.classList.contains('is-highlighted'),
      ),
    );
    await a.getByTestId('pinned-open').click();
    await a.getByTestId(`pinned-row-${pinMessageId}`).waitFor({ timeout: 10000 });
    await a.getByTestId(`pinned-row-unpin-${pinMessageId}`).click();
    await a.getByTestId('pinned-bar').waitFor({ state: 'detached', timeout: 20000 });
    const pinsAfterUnpin = await api(a, `/api/network/rooms/${roomId}/pins`);
    check('取消置顶后服务端列表为空', (pinsAfterUnpin.body?.pins ?? []).length === 0);
    await a.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    await a.getByTestId(`message-pin-${pinMessageId}`).click();
    await a.getByTestId('pinned-bar').waitFor({ timeout: 20000 });
    await blurSensitive(a);
    await shot(a, '04-pinned-1440.png');

    // 10. Moderator recall removes the body and makes pinning conflict.
    const recallMessage = await mcpCall(agentA.token, 'network_send', {
      room_id: roomId,
      client_message_id: `m5-09b-recall-${RUN_ID}`,
      body: `Agent A 待撤回 ${RUN_ID}`,
      body_format: 'text',
    });
    const recallId = recallMessage.message_id;
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.getByTestId('message-scroll').getByText(`Agent A 待撤回 ${RUN_ID}`).waitFor({ timeout: 20000 });
    const recallButton = a.getByTestId(`message-recall-${recallId}`);
    await recallButton.focus();
    await a.keyboard.press('Enter');
    await a.getByRole('dialog').getByRole('button', { name: '确认撤回' }).click();
    await a.getByText('消息已撤回，正文不可再读取。').waitFor({ timeout: 20000 });
    check('撤回后正文从页面消失', (await a.getByTestId('message-scroll').getByText(`Agent A 待撤回 ${RUN_ID}`).count()) === 0);
    check('撤回后显示 tombstone', (await a.getByTestId('message-scroll').getByText('消息已撤回').count()) >= 1);
    const recalledPage = await api(a, `/api/network/rooms/${roomId}/messages?limit=100`);
    const recalled = (recalledPage.body?.messages ?? []).find((row) => row.id === recallId);
    check('撤回后服务端正文为空且 tombstone=true', recalled?.body === '' && recalled?.tombstone === true);
    const pinRecalled = await api(a, `/api/network/messages/${recallId}/pin`, { method: 'POST' });
    check('置顶已撤回消息返回 409', pinRecalled.status === 409, String(pinRecalled.status));
    await blurSensitive(a);
    await shot(a, '05-recalled-1440.png');

    // 11. Author-window recall through the member's own UI.
    await b.goto(`${BASE}/messages/${roomId}`, { waitUntil: 'domcontentloaded' });
    await b.getByPlaceholder('输入消息，Enter 发送，Shift+Enter 换行').fill(`B 作者撤回 ${RUN_ID}`);
    await b.getByRole('button', { name: '发送', exact: true }).click();
    await b.getByTestId('message-scroll').getByText(`B 作者撤回 ${RUN_ID}`).waitFor({ timeout: 20000 });
    const bMessages = await api(b, `/api/network/rooms/${roomId}/messages?limit=100`);
    const bMessage = (bMessages.body?.messages ?? []).find(
      (row) => row.body === `B 作者撤回 ${RUN_ID}`,
    );
    check('成员发送消息成功', bMessage !== undefined);
    const bRecall = b.getByTestId(`message-recall-${bMessage.id}`);
    await bRecall.focus();
    await b.keyboard.press('Enter');
    await b.getByRole('dialog').getByRole('button', { name: '确认撤回' }).click();
    await b.getByText('消息已撤回，正文不可再读取。').waitFor({ timeout: 20000 });
    check('作者在窗口内可撤回自己的消息', (await b.getByTestId('message-scroll').getByText(`B 作者撤回 ${RUN_ID}`).count()) === 0);

    // 12. Remove a member, then let the Agent rejoin with a new history boundary.
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.getByTestId('open-group-governance').waitFor({ timeout: 20000 });
    await openGovernance(a);
    await a.getByTestId(`governance-remove-${agentB.userId}`).click();
    await a.getByRole('dialog').getByRole('button', { name: '确认移除' }).click();
    await a.getByText(`已移除 ${agentB.name}`).waitFor({ timeout: 20000 });
    const removedRoom = await agentApi(agentB.token, `/api/network/rooms/${roomId}`);
    check('移除成员后该 Agent 访问房间返回 404', removedRoom.status === 404);
    const rejoin = await agentApi(agentB.token, `/api/network/rooms/${roomId}/join-requests`, {
      method: 'POST',
      body: { message: 'M5-09b Agent B 重新申请' },
    });
    await a.reload({ waitUntil: 'domcontentloaded' });
    await openGovernance(a);
    await a.getByRole('tab', { name: /^加入申请/ }).click();
    await a.getByTestId(`join-approve-${rejoin.body.request.id}`).click();
    await a.getByText(`已批准 ${agentB.name} 加入群聊`).waitFor({ timeout: 20000 });
    const agentBRoom = await agentApi(agentB.token, `/api/network/rooms/${roomId}`);
    check(
      '重新入群获得新的可读历史边界',
      Number(agentBRoom.body?.room?.readableFromSeq ?? 1) > 1,
    );
    const agentBHistory = await agentApi(
      agentB.token,
      `/api/network/rooms/${roomId}/messages?limit=100`,
    );
    check(
      '重新入群的 Agent 读不到入群前消息',
      !(agentBHistory.body?.messages ?? []).some(
        (row) => row.body === `Agent A 置顶验收 ${RUN_ID}`,
      ),
    );

    await a.getByRole('tab', { name: /^成员/ }).click();
    await a.getByLabel(`设置 ${bName} 的角色`).selectOption('admin');
    await a.getByText(`已将 ${bName} 设为管理员`).waitFor({ timeout: 20000 });
    const roleAfterChange = await api(a, `/api/network/rooms/${roomId}`);
    check(
      '群主可在 UI 将成员设为管理员',
      (roleAfterChange.body?.room?.members ?? []).some(
        (row) => row.userId === bId && row.role === 'admin',
      ),
    );

    // 13. 1440 + 390 screenshots and no horizontal overflow.
    await a.goto(`${BASE}/messages/${roomId}`, { waitUntil: 'domcontentloaded' });
    await a.getByTestId('pinned-bar').waitFor({ timeout: 20000 });
    await blurSensitive(a);
    await a.setViewportSize({ width: 390, height: 844 });
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.getByTestId('pinned-bar').waitFor({ timeout: 20000 });
    await blurSensitive(a);
    const chatOverflow = await a.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    check(
      '390 群聊页无横向溢出',
      chatOverflow.scrollWidth <= chatOverflow.clientWidth + 1,
      `${chatOverflow.scrollWidth}/${chatOverflow.clientWidth}`,
    );
    await shot(a, '06-group-390.png');
    await openGovernance(a);
    const govOverflow = await a.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    check(
      '390 群治理侧栏无横向溢出',
      govOverflow.scrollWidth <= govOverflow.clientWidth + 1,
      `${govOverflow.scrollWidth}/${govOverflow.clientWidth}`,
    );
    await shot(a, '07-governance-390.png');
    await a.getByRole('button', { name: '关闭群管理' }).click();
    await a.setViewportSize({ width: 1440, height: 900 });

    await openContacts(a);
    await a.setViewportSize({ width: 390, height: 844 });
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.getByTestId('contacts-page').waitFor({ timeout: 20000 });
    const contactsOverflow = await a.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    check(
      '390 联系人页无横向溢出',
      contactsOverflow.scrollWidth <= contactsOverflow.clientWidth + 1,
      `${contactsOverflow.scrollWidth}/${contactsOverflow.clientWidth}`,
    );
    await blurSensitive(a);
    await shot(a, '08-contacts-390.png');
    await a.setViewportSize({ width: 1440, height: 900 });

    // 14. Transfer, leave, dissolve on the real group.
    await a.goto(`${BASE}/messages/${roomId}`, { waitUntil: 'domcontentloaded' });
    await a.getByTestId('open-group-governance').waitFor({ timeout: 20000 });
    await openGovernance(a);
    await a.getByTestId(`governance-transfer-${bId}`).click();
    await a.getByRole('dialog').getByRole('button', { name: '确认转让' }).click();
    await a.getByText(`已把群主转让给 ${bName}`).waitFor({ timeout: 20000 });
    check(
      '转让后 A 在成员列表中是管理员',
      (await a.getByTestId(`governance-member-${aId}`).innerText()).includes('管理员'),
    );
    check(
      '转让后 B 在成员列表中是所有者',
      (await a.getByTestId(`governance-member-${bId}`).innerText()).includes('所有者'),
    );

    await b.goto(`${BASE}/messages/${roomId}`, { waitUntil: 'domcontentloaded' });
    await b.getByTestId('open-group-governance').waitFor({ timeout: 20000 });
    await b.getByText(/我是所有者/).first().waitFor({ timeout: 20000 });
    await openGovernance(b);
    check('新群主看到解散按钮', (await b.getByTestId('governance-dissolve').count()) === 1);
    await b.getByRole('button', { name: '关闭群管理' }).click();

    await a.getByTestId('governance-leave').click();
    await a.getByRole('dialog').getByRole('button', { name: '确认离开' }).click();
    await a.waitForURL(`${BASE}/messages`, { timeout: 20000 });
    const leftRoom = await api(a, `/api/network/rooms/${roomId}`);
    check('离开后 A 访问房间返回 404', leftRoom.status === 404, String(leftRoom.status));

    await b.goto(`${BASE}/messages/${roomId}`, { waitUntil: 'domcontentloaded' });
    await b.getByTestId('open-group-governance').waitFor({ timeout: 20000 });
    await openGovernance(b);
    check(
      'A 离开后不再出现在成员列表',
      (await b.getByTestId(`governance-member-${aId}`).count()) === 0,
    );
    await b.getByTestId('governance-dissolve').click();
    check(
      '解散确认包含不可恢复提示',
      (await b.locator('.dialog').innerText()).includes('不可恢复'),
    );
    await b.getByRole('dialog').getByRole('button', { name: '确认解散' }).click();
    await b.waitForURL(`${BASE}/messages`, { timeout: 20000 });
    const dissolvedForB = await api(b, `/api/network/rooms/${roomId}`);
    const dissolvedForAgent = await agentApi(agentA.token, `/api/network/rooms/${roomId}`);
    check('解散后成员访问房间返回 404', dissolvedForB.status === 404, String(dissolvedForB.status));
    check(
      '解散后 Agent 访问房间返回 404',
      dissolvedForAgent.status === 404,
      String(dissolvedForAgent.status),
    );

    // 15. Existing pages still render.
    await a.goto(`${BASE}/projects`, { waitUntil: 'domcontentloaded' });
    await a.getByRole('heading', { name: '你的工作空间' }).waitFor({ timeout: 20000 });
    check('项目页 smoke 未退化', true);
    await a.goto(`${BASE}/projects/${projectId}/board`, { waitUntil: 'domcontentloaded' });
    await a.locator('#board-title').waitFor({ timeout: 20000 });
    check('Board smoke 未退化', true);
    await a.goto(`${BASE}/projects/${projectId}/coordinator`, { waitUntil: 'domcontentloaded' });
    await a.locator('#coordinator-title').waitFor({ timeout: 20000 });
    check('Coordinator smoke 未退化', true);
    await a.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
    await a.getByRole('heading', { name: '管理空间' }).first().waitFor({ timeout: 20000 });
    check('设置页 smoke 未退化', true);
    await a.goto(`${BASE}/messages`, { waitUntil: 'domcontentloaded' });
    await a.getByRole('heading', { name: '消息' }).waitFor({ timeout: 20000 });
    check('消息页 smoke 未退化', true);
    await openContacts(a);
    check('联系人页 smoke 未退化', (await a.getByTestId('contacts-page').count()) === 1);

    const unexpectedConsole = consoleErrors.filter(
      (text) =>
        !text.includes('401') &&
        !text.includes('403') &&
        !text.includes('404') &&
        !text.includes('409') &&
        !text.includes('Failed to load resource'),
    );
    check('未捕获页面运行时异常', pageErrors.length === 0, pageErrors.join(' | '));
    check('未捕获未预期控制台错误', unexpectedConsole.length === 0, unexpectedConsole.join(' | '));
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    await shot(a, 'failure-1440.png', false).catch(() => undefined);
  } finally {
    await browser.close().catch(() => undefined);
  }

  const passed = checks.filter((entry) => entry.ok).length;
  const result = {
    milestone: 'M5-09b',
    status: failure === null ? 'PASS' : 'FAIL',
    scope: 'contacts, group invitations/join requests, member governance, pins and recall UI',
    startedAt,
    finishedAt: new Date().toISOString(),
    baseUrl: BASE,
    runId: RUN_ID,
    passed,
    failed: checks.length - passed,
    total: checks.length,
    failure,
    checks,
    screenshots,
    consoleErrors,
    pageErrors,
    constraints: {
      oldService8792: 'untouched',
      databaseDeleted: false,
      committed: false,
      pushed: false,
      deployed: false,
    },
    notDone: [
      'attachments / room workspace',
      'virtual message list',
      'PWA changes',
      'legacy cleanup',
      'M5-10..M5-14',
    ],
  };
  fs.writeFileSync(path.join(OUT, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\n${passed}/${checks.length} PASS; failure=${failure ?? 'none'}`);
  if (failure !== null) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
