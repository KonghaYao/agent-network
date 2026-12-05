/* eslint-disable no-console */
/**
 * M5-10 real-stack acceptance: room workspace, member grants, message
 * attachments, fixed versions and copy-to-library.
 *
 * Requires the local V2 stack on 18090, Logto on 18081/18083, PostgreSQL on
 * 55432 and a local ACD on 18082. It never prints credentials or message
 * bodies, never deletes the database and never touches the old 8792 service.
 */
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const postgresModule = require('postgres');
const postgres = postgresModule.default ?? postgresModule;

const BASE = process.env.M5_BASE_URL || 'http://127.0.0.1:18090';
const ACD_BASE = process.env.M5_ACD_BASE || 'http://127.0.0.1:18082';
const OUT = path.join(__dirname, '../../../evidence/m5/m5-10');
const SHOTS = path.join(OUT, 'screenshots');
const SETTINGS = '/tmp/m5-settings';
const RUNTIME = '/tmp/wbnext-m510-runtime';
const APP_ENV = path.join(SETTINGS, 'app.env');
const M2M_ENV = path.join(SETTINGS, 'm2m.env');
const USER_A_ENV = path.join(SETTINGS, 'user-a.env');
const USER_B_ENV = path.join(SETTINGS, 'user-b.env');
const AGENTS_FILE = path.join(SETTINGS, 'm5-09b-agents.json');
const ACD_ENV = path.join(RUNTIME, 'acd.env');
const ACD_PRIVATE_KEY = path.join(RUNTIME, 'acd-private.pem');
const ACD_BIN = path.join('/tmp/acd-src', 'acd');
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

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

function userJwt(userId, appEnv) {
  const key = fs.readFileSync(ACD_PRIVATE_KEY, 'utf8');
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      iss: 'webots-next-m510',
      aud: 'acd-m510',
      sub: userId,
      iat: now,
      nbf: now,
      exp: now + 45,
    }),
  );
  const signature = crypto.sign(null, Buffer.from(`${header}.${payload}`), key);
  return `${header}.${payload}.${signature.toString('base64url')}`;
}

const appEnv = readEnv(APP_ENV);
const acdServiceToken = readEnv(ACD_ENV).ACD_SERVICE_TOKEN;
const acdDatabaseUrl =
  process.env.M5_ACD_DATABASE_URL ??
  readEnv(path.join(RUNTIME, 'acd-db.env')).ACD_DATABASE_URL;
if (typeof acdDatabaseUrl !== 'string' || acdDatabaseUrl === '') {
  throw new Error('M5_ACD_DATABASE_URL or /tmp/wbnext-m510-runtime/acd-db.env is required');
}
const dbUrl = appEnv.DATABASE_URL.replace('host.docker.internal', '127.0.0.1');
const sql = postgres(dbUrl, {
  max: 3,
  connection: { search_path: 'webots,public', application_name: 'm5-10-acceptance' },
});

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
  return { status: response.status, body, text };
}

async function upload(session, roomId, file) {
  const form = new FormData();
  form.append('file', new Blob([file.data], { type: file.type }), file.name);
  form.append('request_id', file.requestId ?? crypto.randomUUID());
  const headers = { accept: 'application/json', cookie: session.cookie };
  if (session.csrf !== '') headers['x-csrf-token'] = session.csrf;
  const response = await fetch(`${BASE}/api/network/rooms/${roomId}/attachments`, {
    method: 'POST',
    headers,
    body: form,
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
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

async function resolveAgents() {
  const token = await managementToken();
  const saved = JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf8'));
  const resolved = [];
  for (const row of saved.slice(0, 2)) {
    const secret = await appSecret(token, row.appId);
    const accessToken = await agentAccessToken({ appId: row.appId, secret });
    resolved.push({ ...row, token: accessToken });
  }
  return resolved;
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
            name: 'm5-10-acceptance',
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
  return { status: response.status, body, text };
}

async function acd(pathname, options = {}) {
  const response = await fetch(`${ACD_BASE}${pathname}`, {
    method: options.method ?? 'GET',
    headers: {
      authorization: `Bearer ${options.token ?? acdServiceToken}`,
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
  return { status: response.status, body, text };
}

async function roomSpace(roomId) {
  const rows = await sql`
    select id, acd_space_id, status, request_key, last_error
    from file_spaces where room_id = ${roomId} and purpose = 'room'
  `;
  return rows[0] ?? null;
}

async function waitAcd(ok, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${ACD_BASE}/readyz`);
      if (response.ok === ok) return;
    } catch {
      if (!ok) return;
    }
    await sleep(300);
  }
  throw new Error(ok ? 'ACD 未恢复' : 'ACD 未停止');
}

function startAcd() {
  const child = spawn(ACD_BIN, ['serve'], {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      ACD_DATABASE_URL: acdDatabaseUrl,
      ACD_BLOB_DIR: path.join(RUNTIME, 'acd-blobs'),
      ACD_ACTORS_FILE: path.join(RUNTIME, 'acd-actors.json'),
      ACD_ADDR: '127.0.0.1:18082',
      ACD_TRUSTED_ISSUER: 'webots-next-m510',
      ACD_TRUSTED_AUDIENCE: 'acd-m510',
      ACD_TRUSTED_PUBLIC_KEY_FILE: path.join(RUNTIME, 'acd-public.pem'),
      ACD_TRUSTED_MAX_TTL: '60s',
    },
  });
  child.unref();
}

function stopAcd() {
  try {
    execFileSync('pkill', ['-f', '(^|/)acd serve$']);
  } catch {
    // Already stopped.
  }
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: false });
  screenshots.push(name);
}

function assertNoOverflow(page, label) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  })).then(({ scrollWidth, innerWidth }) => {
    check(`${label} 无横向溢出`, scrollWidth <= innerWidth + 1, { scrollWidth, innerWidth });
  });
}

function pngBytes() {
  return Buffer.from(
    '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',
    'base64',
  );
}

function pdfBytes() {
  return Buffer.from(
    'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA1IDAgUiA+PiA+PiAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA0OCA+PgpzdHJlYW0KQlQgL0YxIDI0IFRmIDQwIDEwMCBUZCAoTTUtMTAgUERGIHByZXZpZXcpIFRqIEVUCmVuZHN0cmVhbQplbmRvYmoKNSAwIG9iago8PCAvVHlwZSAvRm9udCAvU3VidHlwZSAvVHlwZTEgL0Jhc2VGb250IC9IZWx2ZXRpY2EgPj4KZW5kb2JqCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMTUgMDAwMDAgbiAKMDAwMDAwMDI0MSAwMDAwMCBuIAowMDAwMDAwMzM5IDAwMDAwIG4gCnRyYWlsZXIKPDwgL1Jvb3QgMSAwIFIgL1NpemUgNiA+PgpzdGFydHhyZWYKNDA5CiUlRU9GCg==',
    'base64',
  );
}

async function main() {
  const agents = await resolveAgents();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  for (const [page, label] of [
    [pageA, 'A'],
    [pageB, 'B'],
  ]) {
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`${label}:${message.text()}`);
    });
    page.on('pageerror', (error) => pageErrors.push(`${label}:${error.message}`));
  }
  await login(pageA, readEnv(USER_A_ENV));
  await login(pageB, readEnv(USER_B_ENV));
  const sessionA = await sessionFromPage(pageA);
  const sessionB = await sessionFromPage(pageB);
  const meA = (await api(sessionA, '/api/me')).body.user;
  const meB = (await api(sessionB, '/api/me')).body.user;
  check('两个真实人类登录', meA.id !== meB.id);

  // Room 1: A + B + Agent A.
  const createdRoom = await api(sessionA, '/api/network/rooms/group', {
    method: 'POST',
    body: {
      title: `M5-10 Attachments ${RUN_ID}`,
      memberUserIds: [meB.id, agents[0].userId, agents[1].userId],
    },
  });
  check('创建附件测试房间', createdRoom.status === 200 || createdRoom.status === 201);
  const roomId = createdRoom.body.room.id;

  const textData = Buffer.from('M5-10 fixed text attachment\n中文内容\n');
  const textUpload = await upload(sessionA, roomId, {
    name: `说明-${RUN_ID}.txt`,
    type: 'text/plain',
    data: textData,
  });
  check('A 上传文本附件', textUpload.status === 201, textUpload.body);
  const textAtt = textUpload.body.attachment;
  check('上传返回固定版本与哈希', textAtt.versionSeq === 1 && textAtt.hash.length === 64);

  const sendText = await api(sessionA, `/api/network/rooms/${roomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-10-text-${RUN_ID}`,
      body: '文本附件',
      attachments: [{ fileId: textAtt.fileId, versionId: textAtt.versionId }],
    },
  });
  check('消息发送写入附件', sendText.status === 200 && sendText.body.message.attachments.length === 1);
  const textRef = sendText.body.message.attachments[0];
  check(
    '附件卡显示名称/大小/类型/作者/版本',
    textRef.name === `说明-${RUN_ID}.txt` &&
      textRef.sizeBytes === textData.length &&
      textRef.mimeType === 'text/plain' &&
      textRef.authorUserId === meA.id &&
      textRef.versionSeq === 1,
    textRef,
  );

  const readText = await api(sessionB, `/api/network/rooms/${roomId}/attachments/${textRef.fileRefId}`);
  check(
    'B 读取文本预览',
    readText.status === 200 && readText.body.contentText.includes('中文内容'),
  );
  const contentText = await fetch(
    `${BASE}/api/network/rooms/${roomId}/attachments/${textRef.fileRefId}/content`,
    { headers: { cookie: sessionB.cookie } },
  );
  const contentTextBody = Buffer.from(await contentText.arrayBuffer());
  check(
    'B 下载内容一致',
    contentText.status === 200 && contentTextBody.equals(textData),
  );

  const pngUpload = await upload(sessionA, roomId, {
    name: `pixel-${RUN_ID}.png`,
    type: 'image/png',
    data: pngBytes(),
  });
  const pdfUpload = await upload(sessionA, roomId, {
    name: `报告-${RUN_ID}.pdf`,
    type: 'application/pdf',
    data: pdfBytes(),
  });
  const binUpload = await upload(sessionA, roomId, {
    name: `blob-${RUN_ID}.bin`,
    type: 'application/octet-stream',
    data: Buffer.from([0, 1, 2, 3, 255]),
  });
  check('图片/PDF/二进制上传', [pngUpload, pdfUpload, binUpload].every((item) => item.status === 201));
  const mixed = await api(sessionA, `/api/network/rooms/${roomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-10-mixed-${RUN_ID}`,
      body: '',
      attachments: [pngUpload, pdfUpload, binUpload].map((item) => ({
        fileId: item.body.attachment.fileId,
        versionId: item.body.attachment.versionId,
      })),
    },
  });
  check('一条消息多附件', mixed.status === 200 && mixed.body.message.attachments.length === 3);
  const [pngRef, pdfRef, binRef] = mixed.body.message.attachments;
  const pngRead = await api(sessionB, `/api/network/rooms/${roomId}/attachments/${pngRef.fileRefId}`);
  const pdfRead = await api(sessionB, `/api/network/rooms/${roomId}/attachments/${pdfRef.fileRefId}`);
  const binRead = await api(sessionB, `/api/network/rooms/${roomId}/attachments/${binRef.fileRefId}`);
  check('图片预览标记', pngRead.body.previewable === true && pngRead.body.inlineText === false);
  check('PDF 预览标记', pdfRead.body.previewable === true && pdfRef.mimeType === 'application/pdf');
  check('二进制只下载', binRead.body.previewable === false);
  const pngContent = await fetch(
    `${BASE}/api/network/rooms/${roomId}/attachments/${pngRef.fileRefId}/content`,
    { headers: { cookie: sessionB.cookie } },
  );
  check(
    '图片内容按 inline 返回',
    pngContent.status === 200 &&
      pngContent.headers.get('content-type') === 'image/png' &&
      (pngContent.headers.get('content-disposition') ?? '').startsWith('inline'),
  );
  const binContent = await fetch(
    `${BASE}/api/network/rooms/${roomId}/attachments/${binRef.fileRefId}/content?download=1`,
    { headers: { cookie: sessionB.cookie } },
  );
  check(
    '二进制下载 disposition=attachment',
    binContent.status === 200 &&
      (binContent.headers.get('content-disposition') ?? '').startsWith('attachment'),
  );

  // 16 MiB boundary.
  const exact = await upload(sessionA, roomId, {
    name: `exact-${RUN_ID}.bin`,
    type: 'application/octet-stream',
    data: Buffer.alloc(16 * 1024 * 1024, 7),
  });
  check('16 MiB 边界接受', exact.status === 201 && exact.body.attachment.sizeBytes === 16 * 1024 * 1024);
  const over = await upload(sessionA, roomId, {
    name: `over-${RUN_ID}.bin`,
    type: 'application/octet-stream',
    data: Buffer.alloc(16 * 1024 * 1024 + 1, 7),
  });
  check('16 MiB + 1 拒绝', over.status === 413 || over.status === 400, over.status);

  // Cross-room and non-member isolation.
  const room2 = await api(sessionA, '/api/network/rooms/group', {
    method: 'POST',
    body: { title: `M5-10 Other ${RUN_ID}`, memberUserIds: [meB.id] },
  });
  const room2Id = room2.body.room.id;
  const cross = await api(sessionB, `/api/network/rooms/${room2Id}/attachments/${textRef.fileRefId}`);
  check('跨空间附件 404', cross.status === 404);

  const privateRoom = await api(sessionA, '/api/network/rooms/group', {
    method: 'POST',
    body: { title: `M5-10 Private ${RUN_ID}`, memberUserIds: [agents[0].userId] },
  });
  const privateRoomId = privateRoom.body.room.id;
  const privateUpload = await upload(sessionA, privateRoomId, {
    name: `private-${RUN_ID}.txt`,
    type: 'text/plain',
    data: Buffer.from('private'),
  });
  const privateSent = await api(sessionA, `/api/network/rooms/${privateRoomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-10-private-${RUN_ID}`,
      body: 'private',
      attachments: [
        {
          fileId: privateUpload.body.attachment.fileId,
          versionId: privateUpload.body.attachment.versionId,
        },
      ],
    },
  });
  const privateRef = privateSent.body.message.attachments[0].fileRefId;
  const nonMember = await api(sessionB, `/api/network/rooms/${privateRoomId}/attachments/${privateRef}`);
  check('未加入房间附件 404', nonMember.status === 404);

  // Agent A reads metadata; Agent B sends the same pinned version.
  const agentRead = await mcpCall(agents[0].token, 'network_read', {
    room_id: roomId,
    limit: 50,
  });
  const agentMessages = agentRead.messages ?? [];
  const agentMessage = agentMessages.find((message) => message.message_id === sendText.body.message.id);
  check(
    'Agent A 读到附件元数据',
    agentMessage !== undefined &&
      agentMessage.attachments?.[0]?.file_ref_id === textRef.fileRefId,
  );
  const agentSend = await mcpCall(agents[1].token, 'network_send', {
    room_id: roomId,
    client_message_id: `m5-10-agent-${RUN_ID}`,
    body: 'Agent B 复用固定版本',
    attachments: [{ file_id: textAtt.fileId, version_id: textAtt.versionId }],
  });
  check(
    'Agent B 发送固定附件',
    agentSend.message?.attachments?.[0]?.file_ref_id === textRef.fileRefId,
  );
  const agentApiRead = await agentApi(
    agents[1].token,
    `/api/network/rooms/${roomId}/attachments/${textRef.fileRefId}`,
  );
  check('Agent B HTTP 读取附件', agentApiRead.status === 200);

  // Duplicate upload with the same request id.
  const duplicateId = crypto.randomUUID();
  const duplicate1 = await upload(sessionB, roomId, {
    name: `dup-${RUN_ID}.txt`,
    type: 'text/plain',
    data: Buffer.from('duplicate'),
    requestId: duplicateId,
  });
  const duplicate2 = await upload(sessionB, roomId, {
    name: `dup-${RUN_ID}.txt`,
    type: 'text/plain',
    data: Buffer.from('duplicate'),
    requestId: duplicateId,
  });
  check(
    '重复上传幂等',
    duplicate1.status === 201 &&
      duplicate2.status === 201 &&
      duplicate1.body.attachment.versionId === duplicate2.body.attachment.versionId,
  );

  // Grant reconciliation: remove, re-add, role change and dissolve.
  const removeRoom = await api(sessionA, '/api/network/rooms/group', {
    method: 'POST',
    body: { title: `M5-10 Removal ${RUN_ID}`, memberUserIds: [meB.id] },
  });
  const removeRoomId = removeRoom.body.room.id;
  const removeUpload = await upload(sessionA, removeRoomId, {
    name: `remove-${RUN_ID}.txt`,
    type: 'text/plain',
    data: Buffer.from('remove'),
  });
  const removeSent = await api(sessionA, `/api/network/rooms/${removeRoomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-10-remove-${RUN_ID}`,
      body: '',
      attachments: [
        {
          fileId: removeUpload.body.attachment.fileId,
          versionId: removeUpload.body.attachment.versionId,
        },
      ],
    },
  });
  const removeRef = removeSent.body.message.attachments[0].fileRefId;
  const removeSpace = await roomSpace(removeRoomId);
  const beforeRemoveGrants = await acd(`/v2/spaces/${removeSpace.acd_space_id}/grants`);
  check(
    '成员初始 writer Grant',
    beforeRemoveGrants.body.grants.some(
      (grant) => grant.actor_id === `wb_${meB.id}` && grant.role === 'writer',
    ),
  );
  const removed = await api(sessionA, `/api/network/rooms/${removeRoomId}/members/${meB.id}`, {
    method: 'DELETE',
  });
  check('移除成员成功', removed.status === 200 || removed.status === 204);
  const removedRead = await api(sessionB, `/api/network/rooms/${removeRoomId}/attachments/${removeRef}`);
  check('移除后附件 404', removedRead.status === 404);
  const afterRemoveGrants = await acd(`/v2/spaces/${removeSpace.acd_space_id}/grants`);
  check(
    '移除后 ACD Grant 撤销',
    !afterRemoveGrants.body.grants.some((grant) => grant.actor_id === `wb_${meB.id}`),
  );
  const added = await api(sessionA, `/api/network/rooms/${removeRoomId}/members`, {
    method: 'POST',
    body: { userId: meB.id },
  });
  check('重新加入成员', added.status === 200 || added.status === 201);
  const afterAddGrants = await acd(`/v2/spaces/${removeSpace.acd_space_id}/grants`);
  check(
    '重新加入补发 Grant',
    afterAddGrants.body.grants.some(
      (grant) => grant.actor_id === `wb_${meB.id}` && grant.role === 'writer',
    ),
  );
  const roleChanged = await api(
    sessionA,
    `/api/network/rooms/${removeRoomId}/members/${meB.id}`,
    { method: 'PATCH', body: { role: 'admin' } },
  );
  check('角色变化成功', roleChanged.status === 200);
  const afterRoleGrants = await acd(`/v2/spaces/${removeSpace.acd_space_id}/grants`);
  check(
    '角色变化后 Grant 对账',
    afterRoleGrants.body.grants.some(
      (grant) => grant.actor_id === `wb_${meB.id}` && grant.role === 'writer',
    ),
  );
  const readdedRead = await api(sessionB, `/api/network/rooms/${removeRoomId}/attachments/${removeRef}`);
  check('重新加入后可读', readdedRead.status === 200);
  const dissolved = await api(sessionA, `/api/network/rooms/${removeRoomId}/dissolve`, {
    method: 'POST',
  });
  check('解散房间成功', dissolved.status === 200);
  const afterDissolveGrants = await acd(`/v2/spaces/${removeSpace.acd_space_id}/grants`);
  check(
    '解散后全部 Grant 撤销',
    afterDissolveGrants.body.grants.every((grant) => !grant.actor_id.startsWith('wb_')),
  );
  const dissolvedRead = await api(sessionA, `/api/network/rooms/${removeRoomId}/attachments/${removeRef}`);
  check('解散后附件 404', dissolvedRead.status === 404);

  // ACD outage: no ready claim, then retry the same workspace.
  stopAcd();
  await waitAcd(false);
  const outageRoom = await api(sessionA, '/api/network/rooms/group', {
    method: 'POST',
    body: { title: `M5-10 Outage ${RUN_ID}`, memberUserIds: [meB.id] },
  });
  const outageRoomId = outageRoom.body.room.id;
  const outageUpload = await upload(sessionA, outageRoomId, {
    name: `outage-${RUN_ID}.txt`,
    type: 'text/plain',
    data: Buffer.from('outage'),
  });
  check('ACD 停机上传失败', outageUpload.status >= 500, outageUpload.status);
  const outageSpace = await roomSpace(outageRoomId);
  check(
    'ACD 停机不误报 ready',
    outageSpace !== null && outageSpace.status === 'error' && outageSpace.acd_space_id === null,
    outageSpace,
  );
  startAcd();
  await waitAcd(true);
  const retried = await api(sessionA, `/api/network/rooms/${outageRoomId}/workspace/retry`, {
    method: 'POST',
  });
  check('ACD 恢复后 workspace retry ready', retried.status === 200 && retried.body.space.status === 'ready');
  const retryUpload = await upload(sessionA, outageRoomId, {
    name: `outage-${RUN_ID}.txt`,
    type: 'text/plain',
    data: Buffer.from('outage'),
  });
  check('ACD 恢复后上传成功', retryUpload.status === 201);

  // Fixed version copied into the project Library survives a source update.
  const projectCreated = await api(sessionA, '/api/projects', {
    method: 'POST',
    body: {
      name: `M5-10 Library ${RUN_ID}`,
      memberUserIds: [meB.id],
      requestId: `m5-10-project-${RUN_ID}`,
    },
  });
  check('创建项目 Library', projectCreated.status === 201, projectCreated.status);
  const projectId = projectCreated.body.project.project.id;
  const copyUpload = await upload(sessionA, roomId, {
    name: `delivery-${RUN_ID}.md`,
    type: 'text/markdown',
    data: Buffer.from('version one'),
  });
  const copySent = await api(sessionA, `/api/network/rooms/${roomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-10-copy-${RUN_ID}`,
      body: '',
      attachments: [
        {
          fileId: copyUpload.body.attachment.fileId,
          versionId: copyUpload.body.attachment.versionId,
        },
      ],
    },
  });
  const copyRef = copySent.body.message.attachments[0].fileRefId;
  const copied = await api(sessionA, `/api/files/projects/${projectId}/room-refs`, {
    method: 'POST',
    body: {
      room_id: roomId,
      file_ref_id: copyRef,
      request_id: `m5-10-copy-${RUN_ID}`,
    },
  });
  check('固定版本复制到项目 Library', copied.status === 201 && copied.body.fileRefId !== copyRef);

  const sourceSpace = await roomSpace(roomId);
  const jwt = userJwt(meA.id, appEnv);
  const currentFile = await acd(`/v2/spaces/${sourceSpace.acd_space_id}/files/${copyUpload.body.attachment.fileId}`, {
    token: jwt,
  });
  const updated = await acd(`/v2/spaces/${sourceSpace.acd_space_id}/writes`, {
    method: 'POST',
    token: jwt,
    body: {
      request_id: `m5-10-source-v2-${RUN_ID}`,
      file_id: copyUpload.body.attachment.fileId,
      base_version: currentFile.body.head.id,
      data_base64: Buffer.from('version two').toString('base64'),
    },
  });
  check('ACD 源文件更新到 v2', updated.status === 200 || updated.status === 201, updated.status);
  const roomPinned = await api(sessionA, `/api/network/rooms/${roomId}/attachments/${copyRef}`);
  check('消息固定版本仍读 v1', roomPinned.status === 200 && roomPinned.body.contentText === 'version one');
  const libraryPinned = await api(
    sessionA,
    `/api/files/projects/${projectId}/refs/${copied.body.fileRefId}`,
  );
  check(
    'Library 固定版本仍读 v1',
    libraryPinned.status === 200 && libraryPinned.body.contentText === 'version one',
  );

  // UI: upload via composer, send, preview and download at 1440/390.
  const uiRoom = await api(sessionA, '/api/network/rooms/group', {
    method: 'POST',
    body: { title: `M5-10 UI ${RUN_ID}`, memberUserIds: [meB.id] },
  });
  const uiRoomId = uiRoom.body.room.id;
  await pageA.goto(`${BASE}/messages/${uiRoomId}`, { waitUntil: 'domcontentloaded' });
  await pageA.getByPlaceholder(/输入消息/).waitFor({ timeout: 20000 });
  await pageA.setInputFiles('[data-testid=attachment-input]', {
    name: `ui-note-${RUN_ID}.txt`,
    mimeType: 'text/plain',
    buffer: Buffer.from('UI preview text'),
  });
  await pageA.getByText(/已上传 v1/).waitFor({ timeout: 20000 });
  await pageA.getByPlaceholder(/输入消息/).fill('UI 附件消息');
  await pageA.getByRole('button', { name: '发送', exact: true }).click();
  await pageA.getByText(`ui-note-${RUN_ID}.txt`).waitFor({ timeout: 20000 });
  await pageA.getByRole('button', { name: '预览' }).last().click();
  await pageA.getByRole('dialog', { name: /预览/ }).waitFor();
  await pageA.getByText('UI preview text').waitFor();
  await shot(pageA, 'm5-10-1440-text-preview.png');
  await pageA.getByRole('button', { name: '关闭预览' }).click();

  const uiPdfUpload = await upload(sessionA, uiRoomId, {
    name: `ui-pdf-${RUN_ID}.pdf`,
    type: 'application/pdf',
    data: pdfBytes(),
  });
  const uiPngUpload = await upload(sessionA, uiRoomId, {
    name: `ui-image-${RUN_ID}.png`,
    type: 'image/png',
    data: pngBytes(),
  });
  const uiMixed = await api(sessionA, `/api/network/rooms/${uiRoomId}/messages`, {
    method: 'POST',
    body: {
      clientMessageId: `m5-10-ui-mixed-${RUN_ID}`,
      body: 'UI 预览',
      attachments: [uiPdfUpload, uiPngUpload].map((item) => ({
        fileId: item.body.attachment.fileId,
        versionId: item.body.attachment.versionId,
      })),
    },
  });
  check('UI 预览用 PDF/图片消息发送', uiMixed.status === 200);
  const uiPdfRef = uiMixed.body.message.attachments.find(
    (item) => item.mimeType === 'application/pdf',
  );
  const uiPngRef = uiMixed.body.message.attachments.find(
    (item) => item.mimeType === 'image/png',
  );
  await pageA.reload({ waitUntil: 'domcontentloaded' });
  await pageA.getByText(`ui-pdf-${RUN_ID}.pdf`).waitFor({ timeout: 20000 });
  await pageA
    .getByTestId(`attachment-${uiPdfRef.fileRefId}`)
    .getByRole('button', { name: '预览' })
    .click();
  await pageA.locator('.attachment-preview object').waitFor({ timeout: 10000 });
  await shot(pageA, 'm5-10-1440-pdf-preview.png');
  await pageA.getByRole('button', { name: '关闭预览' }).click();
  await pageA
    .getByTestId(`attachment-${uiPngRef.fileRefId}`)
    .getByRole('button', { name: '预览' })
    .click();
  await pageA.locator('.attachment-preview img').waitFor({ timeout: 10000 });
  await shot(pageA, 'm5-10-1440-image-preview.png');
  await pageA.getByRole('button', { name: '关闭预览' }).click();
  await assertNoOverflow(pageA, '1440 消息页');
  await pageA.setViewportSize({ width: 390, height: 844 });
  await pageA.reload({ waitUntil: 'domcontentloaded' });
  await pageA.getByText(`ui-note-${RUN_ID}.txt`).waitFor({ timeout: 20000 });
  await assertNoOverflow(pageA, '390 消息页');
  await shot(pageA, 'm5-10-390-attachment-card.png');

  check('页面无未捕获异常', pageErrors.length === 0, pageErrors);
  const relevantConsoleErrors = consoleErrors.filter(
    (line) =>
      !line.includes('favicon') &&
      !line.includes('Download the React DevTools') &&
      !line.includes('status of 401 (Unauthorized)'),
  );
  check('页面无控制台错误', relevantConsoleErrors.length === 0, relevantConsoleErrors);

  await browser.close();
  await sql.end({ timeout: 3 });
  return { agents };
}

(async () => {
  try {
    await main();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    console.error(`FAIL ${failure}`);
  } finally {
    try {
      const response = await fetch(`${ACD_BASE}/readyz`);
      if (!response.ok) startAcd();
    } catch {
      startAcd();
    }
    const result = {
      runId: RUN_ID,
      startedAt,
      finishedAt: new Date().toISOString(),
      ok: failure === null && checks.every((check) => check.ok),
      checks,
      screenshots,
      failure,
      consoleErrors,
      pageErrors,
    };
    fs.writeFileSync(path.join(OUT, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`${result.ok ? 'PASS' : 'FAIL'} ${checks.filter((item) => item.ok).length}/${checks.length}`);
    process.exit(result.ok ? 0 : 1);
  }
})();
