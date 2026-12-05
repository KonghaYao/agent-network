/* eslint-disable no-console */
/**
 * M3-04b Library Web acceptance. Requires a local SSH tunnel to the target:
 *   18090 -> app, 18081 -> Logto, and NODE_PATH pointing at a Playwright install.
 * Credentials are read from 0600 env files and never printed.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BASE = process.env.M3_BASE_URL || 'http://127.0.0.1:18090';
const OUT = path.resolve(__dirname);
const SHOTS = path.join(OUT, 'screenshots');
const envA = process.env.M3_USER_A_ENV || '/tmp/m3-04b-user-a.env';
const envB = process.env.M3_USER_B_ENV || '/tmp/m3-04b-user-b.env';
const SSH_HOST = process.env.M3_SSH_HOST || 'webots';
const ACD_CONTAINER = process.env.M3_ACD_CONTAINER || 'wbnext-m1-acd-1';

const checks = [];
const consoleErrors = [];
const pageErrors = [];
const screenshots = [];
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

const USER_A = readEnv(envA);
const USER_B = readEnv(envB);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  checks.push({ name, ok, ...(detail === '' ? {} : { detail }) });
  if (!ok) throw new Error(`断言失败：${name}${detail === '' ? '' : ` — ${detail}`}`);
}

async function shot(page, name) {
  const file = path.join(SHOTS, name);
  await page.screenshot({ path: file, fullPage: true });
  screenshots.push(name);
}

async function waitForText(page, selector, text, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const locator = page.locator(selector).first();
    if ((await locator.count()) > 0) {
      const value = await locator.innerText().catch(() => '');
      if (value.includes(text)) return value;
    }
    await sleep(150);
  }
  throw new Error(`等待 ${selector} 包含「${text}」超时`);
}

async function waitForCount(page, selector, minimum, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const count = await page.locator(selector).count();
    if (count >= minimum) return count;
    await sleep(150);
  }
  throw new Error(`等待 ${selector} 至少 ${minimum} 个超时`);
}

async function waitForCondition(page, fn, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(fn)) return;
    await sleep(200);
  }
  throw new Error(`等待条件超时：${label}`);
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
      return { status: response.status, body: parsed, text: text.slice(0, 500) };
    },
    { requestPath, method: options.method || 'GET', body: options.body },
  );
}

async function toBase64(page, text) {
  return page.evaluate((value) => {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }, text);
}

function track(page, label) {
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (
      /status of (401|403|404|409|413|503)/.test(text) ||
      /Failed to load resource: the server responded with a status of 401/.test(text)
    ) {
      return;
    }
    consoleErrors.push(`${label}: ${text.slice(0, 240)}`);
  });
  page.on('pageerror', (error) => {
    pageErrors.push(`${label}: ${error.message.slice(0, 240)}`);
  });
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  track(a, 'A');
  track(b, 'B');

  const meA = await login(a, USER_A, '人类 A');
  const meB = await login(b, USER_B, '人类 B');
  check('两个真实 Logto 人类 user_id 不同', meA.id !== meB.id, `${meA.id.slice(0, 8)} / ${meB.id.slice(0, 8)}`);

  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 8);
  const projectName = `M3-04b Library ${suffix}`;
  const created = await api(a, '/api/projects', {
    method: 'POST',
    body: {
      requestId: crypto.randomUUID(),
      name: projectName,
      description: 'M3-04b Library 验收项目',
      memberUserIds: [meB.id],
    },
  });
  check('创建真实项目并加入人类 B', created.status === 201, `status=${created.status}`);
  const projectId = created.body.project.project.id;
  const projectUrl = `${BASE}/projects/${projectId}/library`;

  let listing = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    listing = await api(a, `/api/files/projects/${projectId}/entries?path=/`);
    if (listing.status === 200) break;
    await sleep(500);
  }
  check('真实 ACD Library 就绪并返回固定模板', listing !== null && listing.status === 200);
  const templates = (listing.body.entries || []).map((entry) => entry.name).sort();
  check(
    '固定模板包含 Research/Decisions/Deliverables',
    ['Decisions', 'Deliverables', 'Research'].every((name) => templates.includes(name)),
    templates.join(','),
  );

  await a.goto(`${projectUrl}?path=/`);
  await a.waitForSelector('#library-title');
  await waitForCount(a, '.library-entry-name', 3);
  const treeText = await a.locator('.library-tree').innerText();
  check(
    'Library 目录树显示三个固定目录',
    ['Research', 'Decisions', 'Deliverables'].every((name) => treeText.includes(name)),
  );
  check(
    '1440 Library 列表无横向溢出',
    (await a.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1,
  );
  await shot(a, '01-library-tree-1440.png');

  const researchTree = a.locator('.library-tree').getByRole('button', { name: 'Research', exact: true });
  await researchTree.focus();
  await a.keyboard.press('Enter');
  await waitForText(a, '.library-breadcrumbs', 'Research');
  check('目录树可用键盘 Enter 打开', a.url().includes('path=%2FResearch') || a.url().includes('path=/Research'));

  await a.getByRole('button', { name: '新建文件' }).click();
  const dialog = a.getByRole('dialog');
  await dialog.waitFor();
  check('新建文件弹窗打开并获得焦点', await a.evaluate(() => document.activeElement?.tagName === 'INPUT'));
  await a.getByRole('textbox', { name: '文件名', exact: true }).fill(
    `M3-04b 中文验收 很长的文件名用于验证布局不会挤出页面 ${suffix}`,
  );
  const originalBody = [
    '# 协作验收',
    '',
    '正文关键词：海风蓝鲸。这里是中文正文，用于验证正文搜索。',
    '',
    '| 项目 | 状态 | 说明 |',
    '| --- | --- | --- |',
    '| Library | 可用 | 版本化 |',
    '| 编辑 | 冲突 | 保留本地输入 |',
    '',
    '```ts',
    "const longLine = '这是一段很长的代码行，用来确认代码块只在自身内部滚动而不会把页面撑宽。'.repeat(6);",
    '```',
  ].join('\n');
  await a.getByRole('textbox', { name: '初始内容', exact: true }).fill(originalBody);
  await a.getByRole('button', { name: '创建文件' }).click();
  await a.waitForSelector('#library-file-title', { timeout: 20000 });
  await waitForText(a, '.library-version-badge', '当前 v1');
  const fileTitle = await a.locator('#library-file-title').innerText();
  check('新建 Markdown 文件生成 v1', fileTitle.includes('M3-04b 中文验收'));
  check('Markdown 表格安全渲染', (await a.locator('.library-md-table').count()) === 1);
  check('Markdown 代码块安全渲染', (await a.locator('.library-md-code').count()) === 1);
  check(
    '长文件名与 Markdown 表格/代码块不撑破 1440 布局',
    (await a.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1,
  );
  await shot(a, '02-markdown-preview-1440.png');
  const fileUrl = a.url();
  const fileId = new URL(fileUrl).searchParams.get('file');

  await b.goto(fileUrl);
  await b.waitForSelector('#library-file-title');
  check('人类 B 可读取 A 创建的文件', (await b.locator('.library-markdown').innerText()).includes('海风蓝鲸'));
  check('人类 B 作为项目成员有编辑入口', (await b.getByRole('button', { name: '编辑' }).count()) === 1);

  await b.getByRole('button', { name: '编辑' }).click();
  const baseContent = await b.locator('.library-editor-area').inputValue();
  const localContent = `${baseContent}\n\nB 的本地修改：保留输入。`;
  await b.locator('.library-editor-area').fill(localContent);
  check('B 基于 v1 打开编辑器', (await b.locator('.library-editor-head').innerText()).includes('v1'));

  await a.reload();
  await a.waitForSelector('#library-file-title');
  await a.getByRole('button', { name: '编辑' }).click();
  const aBase = await a.locator('.library-editor-area').inputValue();
  await a.locator('.library-editor-area').fill(`${aBase}\n\nA 的更新：v2 远端内容。`);
  await a.getByRole('button', { name: '保存新版本' }).click();
  await waitForText(a, '.library-version-badge', '当前 v2');
  check('A 基于当前版本保存 v2', true);

  await b.getByRole('button', { name: '保存新版本' }).click();
  await b.locator('.library-conflict').waitFor({ timeout: 20000 });
  const conflictText = await b.locator('.library-conflict').innerText();
  check('B 的旧 base_version 触发冲突并显示最新 v2', conflictText.includes('远端已有 v2'));
  check('冲突保留 B 的本地输入', (await b.locator('.library-editor-area').inputValue()).includes('B 的本地修改'));
  await shot(b, '03-edit-conflict-1440.png');

  await b.getByRole('button', { name: '采用远端最新' }).click();
  const merged = await b.locator('.library-editor-area').inputValue();
  check('采用远端最新后编辑器包含 A 的更新', merged.includes('A 的更新：v2'));
  await b.locator('.library-editor-area').fill(`${merged}\n\nB 合并后的内容：v3。`);
  await b.getByRole('button', { name: '保存新版本' }).click();
  await waitForText(b, '.library-version-badge', '当前 v3');
  const mergedText = await b.locator('.library-markdown').innerText();
  check('B 合并后保存 v3 且同时包含双方内容', mergedText.includes('A 的更新：v2') && mergedText.includes('B 合并后的内容：v3'));

  await b.getByRole('tab', { name: '历史版本' }).click();
  await waitForCount(b, '.library-history-row', 3);
  const historyRows = b.locator('.library-history-row');
  const rowCount = await historyRows.count();
  check('历史列表显示 v1/v2/v3', rowCount >= 3);
  await shot(b, '04-history-1440.png');
  await historyRows.nth(rowCount - 1).getByRole('button', { name: '查看固定版本' }).click();
  await waitForText(b, '.library-pinned', '固定版本 v1');
  const pinnedText = await b.locator('.library-markdown').innerText();
  check('固定版本 v1 在 v3 后仍可读', pinnedText.includes('海风蓝鲸') && !pinnedText.includes('A 的更新'));
  await shot(b, '05-pinned-version-1440.png');

  await a.reload();
  await a.waitForSelector('#library-file-title');
  await a.getByRole('button', { name: '编辑' }).click();
  const aCurrent = await a.locator('.library-editor-area').inputValue();
  await a.locator('.library-editor-area').fill(`${aCurrent}\n\nA 的 v4 更新。`);
  await a.getByRole('button', { name: '保存新版本' }).click();
  await waitForText(a, '.library-version-badge', '当前 v4');

  await b.reload();
  await b.waitForSelector('.library-pinned');
  const pinnedAfter = await b.locator('.library-markdown').innerText();
  check('源文件更新到 v4 后固定 v1 仍可读', pinnedAfter.includes('海风蓝鲸') && !pinnedAfter.includes('A 的 v4'));
  await b.getByRole('button', { name: '回到最新版本' }).click();
  await waitForText(b, '.library-version-badge', '当前 v4');
  check('回到最新版本显示 v4', (await b.locator('.library-markdown').innerText()).includes('A 的 v4'));

  await b.getByRole('tab', { name: '历史版本' }).click();
  await waitForCount(b, '.library-history-row', 4);
  const rowsForRestore = b.locator('.library-history-row');
  const restoreCount = await rowsForRestore.count();
  await rowsForRestore.nth(restoreCount - 1).getByRole('button', { name: '恢复为新版本' }).click();
  await waitForText(b, '.library-version-badge', '当前 v5');
  const restoredText = await b.locator('.library-markdown').innerText();
  check('恢复固定 v1 生成新版本 v5', (await b.locator('.inline-notice').first().innerText()).includes('恢复为新的 v5'));
  check('恢复后的内容来自 v1 而非 v4', restoredText.includes('海风蓝鲸') && !restoredText.includes('A 的 v4'));

  await b.getByRole('button', { name: '← 返回文件列表' }).click();
  await b.waitForSelector('#library-title');
  await b.getByRole('searchbox').fill('海风蓝鲸');
  await b.getByRole('button', { name: '搜索', exact: true }).click();
  await waitForCount(b, '.library-search-hit', 1);
  const bodySearch = await b.locator('.library-search-results').innerText();
  check('中文正文搜索命中文件', bodySearch.includes('中文验收'));
  await shot(b, '06-chinese-search-1440.png');

  await b.getByRole('searchbox').fill('中文验收');
  await b.getByRole('button', { name: '搜索', exact: true }).click();
  await waitForCount(b, '.library-search-hit', 1);
  check('中文文件名搜索命中文件', (await b.locator('.library-search-results').innerText()).includes('M3-04b 中文验收'));

  const metadataBody = '# 元数据决策\n\n这是一份带元数据的决策记录。';
  const metadataBase64 = await toBase64(a, metadataBody);
  const metadataWrite = await api(a, `/api/files/projects/${projectId}/writes`, {
    method: 'POST',
    body: {
      request_id: crypto.randomUUID(),
      path: '/Decisions/元数据决策.md',
      data_base64: metadataBase64,
      metadata: { 标签: '海风' },
    },
  });
  check('创建带 metadata 的文件', metadataWrite.status === 201, `status=${metadataWrite.status}`);

  await b.getByRole('button', { name: '清除' }).click();
  await b.getByRole('button', { name: '元数据筛选' }).click();
  await b.getByRole('textbox', { name: '元数据键', exact: true }).fill('标签');
  await b.getByRole('textbox', { name: '精确值', exact: true }).fill('海风');
  await b.getByRole('button', { name: '搜索', exact: true }).click();
  await waitForCount(b, '.library-search-hit', 1);
  check('metadata 精确筛选命中文件', (await b.locator('.library-search-results').innerText()).includes('元数据决策'));
  await b.getByRole('button', { name: '清除' }).click();

  await b.goto(`${projectUrl}?path=/Research`);
  await b.waitForSelector('#library-title');
  await waitForCount(b, '.library-entry-name', 1);
  await b.getByRole('button', { name: /M3-04b 中文验收/ }).click();
  await b.waitForSelector('#library-file-title');
  await b.getByRole('button', { name: '移动/重命名' }).click();
  const movedName = `交付-已移动-${suffix}.md`;
  await b.getByRole('textbox', { name: '新路径', exact: true }).fill(`/Deliverables/${movedName}`);
  await b.getByRole('button', { name: '移动文件' }).click();
  await waitForText(b, '.inline-notice', '文件已移动到');
  await waitForText(b, '.library-file-path', `/Deliverables/${movedName}`);
  check('同空间移动并更新文件路径', (await b.locator('.library-file-path').innerText()).includes(`/Deliverables/${movedName}`));
  await shot(b, '07-move-1440.png');

  await b.locator('.library-tree').getByRole('button', { name: 'Deliverables', exact: true }).click();
  await waitForCount(b, '.library-entry-name', 1);
  check('Deliverables 目录出现移动后的文件', (await b.locator('.library-results, .library-listing').innerText()).includes(movedName));
  await b.locator('.library-tree').getByRole('button', { name: 'Research', exact: true }).click();
  await waitForText(b, '.library-breadcrumbs', 'Research');
  await b.waitForFunction(
    (name) => !(document.querySelector('.library-main')?.textContent || '').includes(name),
    movedName,
    { timeout: 20000 },
  );
  check('Research 目录不再列出移动后的文件', true);

  await b.locator('.library-tree').getByRole('button', { name: 'Deliverables', exact: true }).click();
  await b.waitForSelector('#library-title');
  const uploadText = `上传正文：海风蓝鲸。${suffix}`;
  await b.locator('.library-head-actions input[type=file]').setInputFiles({
    name: `上传验收-${suffix}.txt`,
    mimeType: 'text/plain',
    buffer: Buffer.from(uploadText, 'utf8'),
  });
  await b.waitForSelector('#library-file-title', { timeout: 20000 });
  check('UI 上传纯文本文件并打开', (await b.locator('.library-file-title-row').innerText()).includes(`上传验收-${suffix}.txt`));
  check('上传文本可查看原文', (await b.locator('.library-source').innerText()).includes('上传正文：海风蓝鲸'));

  await b.getByRole('button', { name: '← 返回文件列表' }).click();
  await b.waitForSelector('#library-title');
  const binaryBuffer = Buffer.alloc(300 * 1024, 0x41);
  await b.locator('.library-head-actions input[type=file]').setInputFiles({
    name: `二进制-${suffix}.bin`,
    mimeType: 'application/octet-stream',
    buffer: binaryBuffer,
  });
  await b.waitForSelector('#library-file-title', { timeout: 20000 });
  await waitForText(b, '.library-download-panel', '此文件不在页面内预览');
  check('二进制不伪造预览', (await b.locator('.library-markdown').count()) === 0 && (await b.locator('.library-source').count()) === 0);
  const downloadHref = await b.locator('.library-download-panel a').getAttribute('href');
  check('大文件/二进制生成临时下载链接', typeof downloadHref === 'string' && downloadHref.includes('/files/download?ticket='));
  const downloadResponse = await fetch(new URL(downloadHref, BASE));
  const downloaded = Buffer.from(await downloadResponse.arrayBuffer());
  check('临时下载链接可下载原始二进制', downloadResponse.status === 200 && downloaded.length === binaryBuffer.length);
  await b.getByRole('button', { name: '撤销本次下载链接' }).click();
  await waitForText(b, '.library-download-panel', '下载链接已撤销');
  const revokedResponse = await fetch(new URL(downloadHref, BASE));
  check('撤销读取下载链接后返回 404', revokedResponse.status === 404);
  await shot(b, '08-binary-download-1440.png');

  await b.locator('.library-tree').getByRole('button', { name: 'Deliverables', exact: true }).click();
  await b.waitForSelector('#library-title');
  await b.getByRole('button', { name: new RegExp(movedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  await b.waitForSelector('#library-file-title');
  await b.getByRole('button', { name: '分享', exact: true }).click();
  await b.getByRole('button', { name: /创建 5 分钟下载链接/ }).click();
  await b.waitForSelector('.dialog input[readonly]');
  const shareUrl = await b.locator('.dialog input[readonly]').inputValue();
  check('显式分享显示临时下载链接与 5 分钟说明', (await b.locator('.dialog').innerText()).includes('5 分钟'));
  const shareResponse = await fetch(shareUrl);
  check('显式分享链接可下载', shareResponse.status === 200);
  await b.getByRole('button', { name: '撤销分享' }).click();
  await waitForText(b, '.dialog', '分享已撤销');
  const revokedShare = await fetch(shareUrl);
  check('撤销显式分享后返回 404', revokedShare.status === 404);
  await b.getByRole('button', { name: '关闭' }).click();

  const roleChange = await api(a, `/api/projects/${projectId}/members/${meB.id}`, {
    method: 'PATCH',
    body: { role: 'viewer' },
  });
  check('A 将 B 改为 viewer 只读角色', roleChange.status === 200);
  await b.goto(`${projectUrl}?path=/Deliverables`);
  await b.waitForSelector('#library-title');
  await waitForText(b, '.inline-notice', '只读');
  check('viewer 列表页隐藏新建/上传', (await b.getByRole('button', { name: '新建文件' }).count()) === 0 && (await b.getByRole('button', { name: '上传文件' }).count()) === 0);
  await b.getByRole('button', { name: new RegExp(movedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  await b.waitForSelector('#library-file-title');
  check(
    'viewer 文件页隐藏编辑/移动/分享但保留下载',
    (await b.getByRole('button', { name: '编辑' }).count()) === 0 &&
      (await b.getByRole('button', { name: '移动/重命名' }).count()) === 0 &&
      (await b.getByRole('button', { name: '分享' }).count()) === 0 &&
      (await b.getByRole('button', { name: '下载原文' }).count()) === 1,
  );
  await shot(b, '09-readonly-viewer-1440.png');
  const forbiddenWrite = await api(b, `/api/files/projects/${projectId}/writes`, {
    method: 'POST',
    body: {
      request_id: crypto.randomUUID(),
      path: '/Research/越权写入.txt',
      data_base64: await toBase64(b, 'viewer should not write'),
    },
  });
  check('viewer 直接写文件返回 403', forbiddenWrite.status === 403, `status=${forbiddenWrite.status}`);
  await api(a, `/api/projects/${projectId}/members/${meB.id}`, {
    method: 'PATCH',
    body: { role: 'member' },
  });

  const randomProject = crypto.randomUUID();
  const notFound = await api(b, `/api/files/projects/${randomProject}/entries?path=/`);
  check('未授权/不存在的项目 Library 返回 404', notFound.status === 404, `status=${notFound.status}`);

  await a.goto(`${projectUrl}?path=/OutsideTemplate`);
  await waitForText(a, '.state-block', '路径不在固定模板内');
  check('模板外路径显示明确错误', true);
  await shot(a, '10-template-outside-1440.png');
  await a.getByRole('button', { name: '返回 Library 根目录' }).click();
  await a.waitForSelector('#library-title');
  const outsideWrite = await api(a, `/api/files/projects/${projectId}/writes`, {
    method: 'POST',
    body: {
      request_id: crypto.randomUUID(),
      path: '/OutsideTemplate/x.md',
      data_base64: await toBase64(a, 'outside template'),
    },
  });
  check(
    '模板外写入被服务端拒绝',
    outsideWrite.status === 403 || outsideWrite.status === 404,
    `status=${outsideWrite.status}`,
  );

  execFileSync('ssh', ['-o', 'BatchMode=yes', SSH_HOST, 'docker', 'stop', ACD_CONTAINER], {
    stdio: 'ignore',
  });
  try {
    await a.goto(`${projectUrl}?path=/`);
    await waitForText(a, '.state-block', 'Library 暂时不可用', 30000);
    check('ACD 停止时 Library 显示错误与重试', (await a.getByRole('button', { name: '重试', exact: true }).count()) === 1);
    await shot(a, '11-acd-unavailable-1440.png');
  } finally {
    execFileSync('ssh', ['-o', 'BatchMode=yes', SSH_HOST, 'docker', 'start', ACD_CONTAINER], {
      stdio: 'ignore',
    });
  }
  let acdHealthy = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const status = execFileSync(
      'ssh',
      ['-o', 'BatchMode=yes', SSH_HOST, 'docker', 'inspect', '-f', '{{.State.Health.Status}}', ACD_CONTAINER],
      { encoding: 'utf8' },
    ).trim();
    if (status === 'healthy') {
      acdHealthy = true;
      break;
    }
    await sleep(1000);
  }
  check('ACD 恢复 healthy', acdHealthy);
  await a.getByRole('button', { name: '重试', exact: true }).click();
  await waitForCount(a, '.library-entry-name', 3, 30000);
  check('ACD 恢复后重试加载 Library', (await a.locator('.library-tree').innerText()).includes('Research'));

  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobile = await mobileContext.newPage();
  track(mobile, 'mobile');
  await login(mobile, USER_A, '移动端人类 A');
  await mobile.goto(`${projectUrl}?path=/Deliverables`);
  await mobile.waitForSelector('#library-title');
  await waitForCount(mobile, '.library-entry-name', 1);
  check(
    '390×844 Library 列表无横向溢出',
    (await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1,
  );
  check('390 目录仍可访问', await mobile.locator('.library-tree').isVisible());
  await shot(mobile, '12-library-390.png');
  await mobile.getByRole('button', { name: new RegExp(movedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  await mobile.waitForSelector('#library-file-title');
  check(
    '390×844 文件预览无横向溢出',
    (await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1,
  );
  check('390 文件详情单栏且目录隐藏', (await mobile.locator('.library-tree').isVisible()) === false);
  await shot(mobile, '13-file-390.png');

  await a.goto(`${BASE}/projects/${projectId}/board`);
  await a.waitForSelector('#board-title', { timeout: 20000 });
  check('M3-04a Board 页面未退化', (await a.locator('#board-title').innerText()).includes('Board'));
  await a.goto(`${BASE}/messages`);
  await a.waitForTimeout(1500);
  check('M2 Messages 页面未退化', (await a.locator('body').innerText()).length > 0);

  check('无未预期浏览器控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '));
  check('无页面运行时异常', pageErrors.length === 0, pageErrors.join(' | '));

  await browser.close();
  return { projectId, fileId, projectName };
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
    milestone: 'M3-04b',
    startedAt,
    finishedAt: new Date().toISOString(),
    baseUrl: BASE,
    passed: checks.filter((item) => item.ok).length,
    failed: checks.filter((item) => !item.ok).length,
    total: checks.length,
    failure,
    projectIdPrefix: result?.projectId?.slice(0, 8) ?? null,
    checks,
    screenshots,
    consoleErrors,
    pageErrors,
  };
  fs.writeFileSync(path.join(OUT, 'result.json'), `${JSON.stringify(output, null, 2)}\n`);
  console.log(JSON.stringify({ passed: output.passed, failed: output.failed, total: output.total, failure }));
  process.exit(output.failed === 0 && failure === null ? 0 : 1);
})();
