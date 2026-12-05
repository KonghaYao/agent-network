/* eslint-disable no-console */
/**
 * M5-11 dataset: a dedicated synthetic room with 10,000 messages. Uses the
 * real BFF send path (room locks, seq allocation, events) and the real ACD
 * workspace for a handful of fixed-version attachments. It never prints
 * cookies or tokens and never deletes existing rooms/messages.
 *
 * Optional env:
 *   M5_11_TOTAL=10000        number of messages to seed (smoke: 1000)
 *   M5_11_OUT=/tmp/...       output directory
 *   M5_11_ROOM_SUFFIX=...    room title suffix
 */
const { chromium } = require('/Users/konghayao/code/ai/agent-network/node_modules/playwright');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const postgresModule = require('postgres');
const postgres = postgresModule.default ?? postgresModule;

const BASE = process.env.M5_11_BASE_URL || 'http://127.0.0.1:18090';
const TOTAL = Number(process.env.M5_11_TOTAL || '10000');
const OUT = process.env.M5_11_OUT || path.join(__dirname, '../../../evidence/m5/m5-11');
const SETTINGS = '/tmp/m5-settings';
const APP_ENV = path.join(SETTINGS, 'app.env');
const USER_A_ENV = path.join(SETTINGS, 'user-a.env');
const USER_B_ENV = path.join(SETTINGS, 'user-b.env');
const AGENTS_FILE = path.join(SETTINGS, 'm5-09b-agents.json');
const M2M_ENV = path.join(SETTINGS, 'm2m.env');
const CHROME =
  process.env.CHROME_PATH ||
  '/Users/konghayao/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const ROOM_SUFFIX = process.env.M5_11_ROOM_SUFFIX || RUN_ID;
const UNIQUE_TOKEN = `M5-11-UNIQUE-SEARCH-${ROOM_SUFFIX}`;
const UNIQUE_INDEX = Math.max(1, Math.floor(TOTAL * 0.4242));
const BATCH_SIZE = 24;

fs.mkdirSync(OUT, { recursive: true });

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(name, ok, detail) {
  if (!ok) throw new Error(`断言失败：${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
  console.log(`PASS ${name}`);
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

async function sendMessage(session, roomId, index, extra = {}) {
  const body = {
    clientMessageId: `m5-11-${ROOM_SUFFIX}-${index}-${crypto.randomUUID().slice(0, 8)}`,
    ...extra,
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await api(session, `/api/network/rooms/${roomId}/messages`, {
      method: 'POST',
      body,
    });
    if (result.status === 200) return result.body.message;
    if (attempt === 2) {
      throw new Error(`发送消息 #${index} 失败：${result.status}`);
    }
    await sleep(120);
  }
  throw new Error('unreachable');
}

async function upload(session, roomId, file) {
  const form = new FormData();
  form.append('file', new Blob([file.data], { type: file.type }), file.name);
  form.append('request_id', crypto.randomUUID());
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
  if (response.status !== 201) throw new Error(`附件上传失败：${response.status}`);
  return body.attachment;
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

async function management(token, method, requestPath) {
  const m2m = readEnv(M2M_ENV);
  const response = await fetch(`${m2m.LOGTO_M2M_API_BASE}${requestPath}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
  });
  const body = await response.json();
  return body;
}

async function resolveAgents(appEnv) {
  const token = await managementToken();
  const saved = JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf8'));
  const resolved = [];
  for (const row of saved.slice(0, 2)) {
    const secrets = await management(token, 'GET', `/applications/${row.appId}/secrets`);
    const list = Array.isArray(secrets) ? secrets : [];
    const secret = list.find((item) => item.name === 'Default secret')?.value ?? list[0]?.value;
    const response = await fetch(`${appEnv.LOGTO_ISSUER.replace(/\/$/, '')}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: row.appId,
        client_secret: secret,
        resource: appEnv.LOGTO_API_RESOURCE,
        organization_id: appEnv.MCP_ORGANIZATION_ID,
        scope: appEnv.LOGTO_API_SCOPES,
      }),
    });
    const body = await response.json();
    if (!body.access_token) throw new Error(`Agent token 获取失败：${response.status}`);
    resolved.push({ userId: row.userId, name: row.name, token: body.access_token });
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
          'io.protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': {
            name: 'm5-11-seed',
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
  return text ? JSON.parse(text) : null;
}

function pngBytes() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAAIRUlEQVR4nO3ae1BU1wHH8bOwPDTgoyqpKb5wDAoq2mKQ1CRG6wNfmRrFaiVxbAWcpDaJIzVGYh2NGB1p4kzHKhHTGJtJrTTxERWjYmwQMLa6EDCr8QGxxpqpGqnKa7cD1zJUHhETlJ9+P3/tvZxz9ywz3z13F2yBc6caAJo87vQCANw6AgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgzH4zg4qS1jf9SgDcqNOLMaZB7MCAMAIG7vZb6Jvf0AF8ezf/oZUdGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBBGwIAwAgaEETAgjIABYQQMCCNgQBgBA8IIGBwC/0bA5wAAAABJRU5ErkJggg==',
    'base64',
  );
}

async function main() {
  const appEnv = readEnv(APP_ENV);
  const dbUrl = appEnv.DATABASE_URL.replace('host.docker.internal', '127.0.0.1');
  const sql = postgres(dbUrl, {
    max: 2,
    connection: { search_path: 'webots,public', application_name: 'm5-11-seed' },
  });
  const agents = await resolveAgents(appEnv);
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  await login(pageA, readEnv(USER_A_ENV));
  await login(pageB, readEnv(USER_B_ENV));
  const sessionA = await sessionFromPage(pageA);
  const sessionB = await sessionFromPage(pageB);
  const meA = (await api(sessionA, '/api/me')).body.user;
  const meB = (await api(sessionB, '/api/me')).body.user;
  check('两个人类身份可用', meA.id !== meB.id);

  const created = await api(sessionA, '/api/network/rooms/group', {
    method: 'POST',
    body: {
      title: `M5-11 10k ${ROOM_SUFFIX}`,
      memberUserIds: [meB.id, agents[0].userId, agents[1].userId],
    },
  });
  check('创建独立 10k 测试房间', created.status === 200 || created.status === 201, created.status);
  const roomId = created.body.room.id;

  const files = [
    { name: `m5-11-说明-${ROOM_SUFFIX}.txt`, type: 'text/plain', data: Buffer.from('M5-11 attachment\n中文内容\n') },
    { name: `m5-11-截图-${ROOM_SUFFIX}.png`, type: 'image/png', data: pngBytes() },
    { name: `m5-11-资料-${ROOM_SUFFIX}.txt`, type: 'text/plain', data: Buffer.from('fixed v1\n') },
    { name: `m5-11-报告-${ROOM_SUFFIX}.txt`, type: 'text/plain', data: Buffer.from('report\n') },
    { name: `m5-11-日志-${ROOM_SUFFIX}.txt`, type: 'text/plain', data: Buffer.from('log\n') },
    { name: `m5-11-图片2-${ROOM_SUFFIX}.png`, type: 'image/png', data: pngBytes() },
    { name: `m5-11-清单-${ROOM_SUFFIX}.txt`, type: 'text/plain', data: Buffer.from('list\n') },
    { name: `m5-11-归档-${ROOM_SUFFIX}.txt`, type: 'text/plain', data: Buffer.from('archive\n') },
  ];
  const attachments = [];
  for (const file of files) attachments.push(await upload(sessionA, roomId, file));
  check('ACD 固定版本附件已上传', attachments.length === files.length);

  const agentStart = Math.max(1, TOTAL - 29);
  const agentEnd = Math.max(agentStart, TOTAL - 10);
  const ids = new Array(TOTAL + 1);
  const attachmentIndexes = [];
  const replyIndexes = [];
  const longIndexes = [];
  const sendStarted = Date.now();
  let sent = 0;
  const latencies = [];

  const bodyFor = (index) => {
    if (index === UNIQUE_INDEX) {
      return `历史搜索锚点 ${UNIQUE_TOKEN} 检索消息 #${index}`;
    }
    if (index === TOTAL - 9) {
      return `## M5-11 近端长文 ${index}\n\n${'长段落内容。'.repeat(300)}`;
    }
    if (index % 257 === 0) {
      return `长消息 #${index}\n\n${'长段落内容。'.repeat(320)}`;
    }
    if (index % 17 === 0) {
      return `## M5-11 报告 ${index}\n\n- 第一条\n- 第二条\n- 第三条\n\n\`\`\`ts\nconst value = ${index};\n\`\`\``;
    }
    if (index % 7 === 0) {
      return `M5-11 消息 #${index} · markdown **重点** 与 [链接](https://example.invalid/${index})`;
    }
    return `M5-11 消息 #${index} · 虚拟时间线载荷 ${'x'.repeat(index % 37)}`;
  };

  for (let start = 1; start <= TOTAL; start += BATCH_SIZE) {
    const batch = [];
    for (let index = start; index < Math.min(start + BATCH_SIZE, TOTAL + 1); index += 1) {
      const isAgent = index >= agentStart && index <= agentEnd;
      const extra = { body: bodyFor(index) };
      if (index % 17 === 0) extra.bodyFormat = 'markdown';
      if (index % 500 === 0) {
        const attachment = attachments[attachmentIndexes.length % attachments.length];
        extra.attachments = [{ fileId: attachment.fileId, versionId: attachment.versionId }];
        attachmentIndexes.push(index);
      }
      if (index % 100 === 0 && index > 50 && ids[index - 50] !== undefined) {
        extra.replyToMessageId = ids[index - 50];
        replyIndexes.push(index);
      }
      if (index === TOTAL - 9) longIndexes.push(index);
      if (index % 257 === 0) longIndexes.push(index);
      if (isAgent) {
        const agent = agents[index % 2];
        const started = Date.now();
        const payload = await mcpCall(agent.token, 'network_send', {
          request_id: crypto.randomUUID(),
          client_message_id: `m5-11-agent-${ROOM_SUFFIX}-${index}`,
          room_id: roomId,
          body: extra.body,
          ...(extra.bodyFormat === undefined ? {} : { body_format: extra.bodyFormat }),
        });
        ids[index] = payload.message_id ?? payload.message?.id;
        latencies.push(Date.now() - started);
      } else {
        batch.push({
          index,
          promise: sendMessage(index % 5 === 0 ? sessionB : sessionA, roomId, index, extra),
        });
      }
    }
    const started = Date.now();
    const rows = await Promise.all(batch.map((item) => item.promise.then((message) => ({ index: item.index, message }))));
    for (const row of rows) ids[row.index] = row.message.id;
    latencies.push(Date.now() - started);
    sent += rows.length;
    if (sent % (BATCH_SIZE * 10) === 0 || sent + (agentEnd - agentStart + 1) >= TOTAL) {
      console.log(`seeded ${sent}/${TOTAL - (agentEnd - agentStart + 1)} human messages`);
    }
  }
  const sendMs = Date.now() - sendStarted;

  const pinIndexes = [Math.floor(TOTAL * 0.1), Math.floor(TOTAL * 0.25), Math.floor(TOTAL * 0.5), Math.floor(TOTAL * 0.777), TOTAL - 5];
  const pinned = [];
  for (const index of pinIndexes) {
    const messageId = ids[index];
    if (messageId === undefined) continue;
    const result = await api(sessionA, `/api/network/messages/${messageId}/pin`, { method: 'POST', body: {} });
    if (result.status === 200) pinned.push({ index, messageId });
  }
  const recallIndexes = [
    Math.floor(TOTAL * 0.05),
    Math.floor(TOTAL * 0.4),
    Math.floor(TOTAL * 0.9),
    TOTAL - 7,
  ];
  const recalled = [];
  for (const index of recallIndexes) {
    const messageId = ids[index];
    if (messageId === undefined) continue;
    const result = await api(sessionA, `/api/network/messages/${messageId}/recall`, { method: 'POST', body: {} });
    if (result.status === 200) recalled.push({ index, messageId });
  }

  const detail = await api(sessionA, `/api/network/rooms/${roomId}`);
  check('房间 head 覆盖全部消息', detail.status === 200 && Number(detail.body.room.headSeq) >= TOTAL, detail.body?.room?.headSeq);

  const [{ count: dbCount }] = await sql`
    select count(*)::int as count from messages where room_id = ${roomId}
  `;
  const [{ count: dbTombstones }] = await sql`
    select count(*)::int as count from messages where room_id = ${roomId} and tombstone = true
  `;
  const [{ count: dbReplies }] = await sql`
    select count(*)::int as count from messages where room_id = ${roomId} and reply_to_message_id is not null
  `;
  const [{ count: dbPins }] = await sql`
    select count(*)::int as count from room_pins where room_id = ${roomId}
  `;
  const [{ count: dbAttachments }] = await sql`
    select count(*)::int as count from message_attachments where message_id in (select id from messages where room_id = ${roomId})
  `;
  check('数据库消息条数与种子一致', dbCount === TOTAL, dbCount);
  check(
    '混合内容包含回复',
    dbReplies >= Math.floor(TOTAL / 100) - 2,
    dbReplies,
  );
  check(
    '混合内容包含附件引用',
    dbAttachments >= Math.floor(TOTAL / 500) - 1,
    dbAttachments,
  );
  check('混合内容包含置顶与撤回', dbPins >= 3 && dbTombstones >= 3, { dbPins, dbTombstones });
  const pinRows = await sql`
    select p.message_id, m.room_seq
    from room_pins p join messages m on m.id = p.message_id
    where p.room_id = ${roomId}
    order by m.room_seq asc
  `;
  const recallRows = await sql`
    select id as message_id, room_seq
    from messages
    where room_id = ${roomId} and tombstone = true
    order by room_seq asc
  `;

  const uniqueRow = await sql`
    select id, room_seq from messages where room_id = ${roomId} and body like ${`%${UNIQUE_TOKEN}%`} limit 1
  `;
  check('历史搜索锚点存在', uniqueRow.length === 1);
  const lastRows = await sql`
    select id, room_seq from messages where room_id = ${roomId} order by room_seq desc limit 3
  `;
  const firstRows = await sql`
    select id, room_seq from messages where room_id = ${roomId} order by room_seq asc limit 1
  `;
  const agentRows = await sql`
    select m.id, m.room_seq, u.display_name as sender_display_name
    from messages m
    join users u on u.id = m.sender_user_id
    where m.room_id = ${roomId} and m.sender_user_id = ${agents[0].userId}
    order by m.room_seq asc limit 1
  `;
  check('Agent 发送者样本存在', agentRows.length === 1);

  await browser.close();
  await sql.end({ timeout: 3 });

  const result = {
    runId: ROOM_SUFFIX,
    createdAt: new Date().toISOString(),
    base: BASE,
    roomId,
    roomTitle: `M5-11 10k ${ROOM_SUFFIX}`,
    total: TOTAL,
    expectedHeadSeq: String(detail.body.room.headSeq),
    senders: {
      humanA: meA.id,
      humanB: meB.id,
      agents: agents.map((agent) => ({ userId: agent.userId, name: agent.name })),
    },
    uniqueSearch: {
      index: UNIQUE_INDEX,
      messageId: uniqueRow[0].id,
      roomSeq: String(uniqueRow[0].room_seq),
      token: UNIQUE_TOKEN,
    },
    attachments: {
      uploaded: attachments.length,
      messageCount: dbAttachments,
      attachmentIndexes,
      fileRefId: attachments[0].fileRefId,
    },
    replies: { count: dbReplies, indexes: replyIndexes },
    longMessages: { count: longIndexes.length, indexes: longIndexes.slice(0, 20) },
    pinned: pinRows.map((row) => ({
      messageId: row.message_id,
      roomSeq: String(row.room_seq),
    })),
    recalled: recallRows.map((row) => ({
      messageId: row.message_id,
      roomSeq: String(row.room_seq),
    })),
    lastMessages: lastRows.map((row) => ({ id: row.id, roomSeq: String(row.room_seq) })),
    firstMessage: { id: firstRows[0].id, roomSeq: String(firstRows[0].room_seq) },
    agentFeature: {
      messageId: agentRows[0].id,
      roomSeq: String(agentRows[0].room_seq),
      name: agentRows[0].sender_display_name,
    },
    timings: {
      sendMs,
      humanMessages: sent,
      agentMessages: agentEnd - agentStart + 1,
      batchP95Ms: latencies.sort((a, b) => a - b)[Math.floor(latencies.length * 0.95)] ?? 0,
      batchMaxMs: latencies.at(-1) ?? 0,
    },
  };
  fs.writeFileSync(path.join(OUT, 'dataset.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`PASS dataset ${TOTAL} messages room=${roomId.slice(0, 8)} head=${result.expectedHeadSeq} in ${sendMs}ms`);
}

(async () => {
  try {
    await main();
  } catch (error) {
    console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
})();
