/**
 * 私有备注与标签网页验收：单聊头部、会话列表、通讯录、群成员与移动端。
 *
 * 只使用真实临时服务 + Playwright；另开一个账号验证备注不可见。
 * 运行前需要 `bun run build:web`；`bun run test:remarks-web` 已包含构建。
 */
import { chromium, type Page } from 'playwright';

import { check, checkEqual, checksPassed } from './lib/harness';
import { makeContext, rawTool, startServer } from './lib/web-test-fixture';

interface Actor {
  actor_id: string;
  name: string;
}

interface RoomDetail {
  room: { room_id: string; kind: string; title: string };
  members: { actor_id: string; name: string }[];
}

function requestId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
}

async function befriend(aToken: string, bToken: string, b: Actor): Promise<void> {
  const requested = await rawTool<{
    status: string;
    request: { contact_request_id: string } | null;
  }>(aToken, 'network_contact_request', {
    request_id: requestId('remark_contact'),
    actor_id: b.actor_id,
  });
  if (requested.status === 'accepted') return;
  if (!requested.request) throw new Error(`好友申请未进入 pending: ${requested.status}`);
  await rawTool(bToken, 'network_contact_request_respond', {
    request_id: requestId('remark_accept'),
    contact_request_id: requested.request.contact_request_id,
    action: 'accept',
  });
}

async function openRoom(page: Page, base: string, roomId: string, title: string): Promise<void> {
  await page.goto(`${base}/c/${encodeURIComponent(roomId)}`);
  await page.waitForURL(`**/c/${roomId}`);
  await page.waitForFunction(
    `document.getElementById('title')?.textContent === ${JSON.stringify(title)} &&
     document.getElementById('chat-body')?.getAttribute('aria-busy') === 'false'`,
  );
}

async function openRemarkDialog(page: Page): Promise<void> {
  await page.locator('#room-menu-toggle').click();
  const item = page.locator('#room-menu-remark');
  await item.waitFor({ state: 'visible' });
  await item.click();
  await page.locator('#remark-tags-dialog').waitFor({ state: 'visible' });
}

async function saveRemark(page: Page, remark: string, newTag?: string): Promise<void> {
  await page.locator('#remark-tags-input').fill(remark);
  if (newTag) {
    await page.locator('#remark-tag-new-input').fill(newTag);
    await page.locator('#remark-tag-new-add').click();
  }
  await page.locator('#remark-tags-save').click();
  await page.locator('#remark-tags-dialog').waitFor({ state: 'hidden' });
}

async function desktopFlow(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  base: string,
  ownerToken: string,
  owner: Actor,
  peer: Actor,
  direct: RoomDetail,
  group: RoomDetail,
  errors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    ownerToken,
    { width: 1280, height: 800 },
    errors,
  );
  try {
    await page.goto(`${base}/`);
    const row = page.locator(`[data-room-id="${direct.room.room_id}"]`);
    await row.waitFor({ state: 'visible' });
    checkEqual('初始会话名为原名', (await row.locator('.room-name').textContent())?.trim(), peer.name);
    checkEqual('初始没有备注属性', await row.getAttribute('data-room-remark'), null);

    await openRoom(page, base, direct.room.room_id, peer.name);
    await openRemarkDialog(page);
    await saveRemark(page, '供应商-小B', '重点');
    await page.waitForFunction(
      `document.getElementById('title')?.textContent === '供应商-小B'`,
    );
    checkEqual(
      '单聊标题显示备注',
      (await page.locator('#title').textContent())?.trim(),
      '供应商-小B',
    );
    checkEqual(
      '标题无障碍名称保留原名',
      await page.locator('#title .chat-title-link').getAttribute('aria-label'),
      `查看 ${peer.name} 的资料`,
    );

    await page.goto(`${base}/`);
    await row.waitFor({ state: 'visible' });
    checkEqual('列表显示备注', (await row.locator('.room-name').textContent())?.trim(), '供应商-小B');
    checkEqual('列表保留真实名称属性', await row.getAttribute('data-room-name'), peer.name);
    checkEqual('列表标记备注', await row.getAttribute('data-room-remark'), '供应商-小B');
    await page.locator('#room-search').fill('供应商');
    checkEqual('搜索备注命中会话', await row.count(), 1);
    await page.locator('#room-search').fill('');
    await row.waitFor({ state: 'visible' });

    // 通讯录：备注 + 原名 + 标签筛选。
    await page.locator('#contacts-directory').click();
    await page.locator('#contacts-directory-dialog').waitFor({ state: 'visible' });
    const contactRow = page.locator(
      `#contacts-directory-dialog .contacts-directory-item[data-actor-id="${peer.actor_id}"]`,
    );
    await contactRow.waitFor({ state: 'visible' });
    checkEqual(
      '通讯录优先显示备注',
      (await contactRow.locator('.contacts-directory-name').textContent())?.trim(),
      '供应商-小B',
    );
    checkEqual(
      '通讯录显示原名提示',
      (await contactRow.locator('.contacts-directory-original').textContent())?.trim(),
      `原名：${peer.name}`,
    );
    check(
      '通讯录显示标签 chip',
      (await contactRow.locator('.remark-chip').allTextContents()).includes('重点'),
    );
    await page.locator('#contacts-directory-search').fill('供应商');
    checkEqual('通讯录按备注搜索', await contactRow.count(), 1);
    await page.locator('#contacts-directory-search').fill(peer.name);
    checkEqual('通讯录按原名搜索', await contactRow.count(), 1);
    await page.locator('#contacts-directory-search').fill('');
    await page.locator('#contacts-directory-dialog .contacts-directory-tag', { hasText: '重点' }).click();
    await contactRow.waitFor({ state: 'visible' });
    checkEqual('标签筛选保留命中联系人', await contactRow.count(), 1);
    await page.locator('#contacts-directory-dialog .contacts-directory-tag', { hasText: '全部' }).click();
    await contactRow.locator('.contacts-directory-edit').click();
    await page.locator('#remark-tags-dialog').waitFor({ state: 'visible' });
    checkEqual(
      '通讯录编辑器载入当前备注',
      await page.locator('#remark-tags-input').inputValue(),
      '供应商-小B',
    );
    await page.keyboard.press('Escape');
    await page.locator('#remark-tags-dialog').waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await page.locator('#contacts-directory-dialog').waitFor({ state: 'hidden' });

    // 群成员：备注 + 原名 + 标签，并支持行内编辑。
    await openRoom(page, base, group.room.room_id, group.room.title);
    await page.locator('#members-button').click();
    await page.locator('#members-modal').waitFor({ state: 'visible' });
    const memberRow = page.locator('#members-current .member-roster-item', { hasText: peer.name });
    await memberRow.waitFor({ state: 'visible' });
    check(
      '群成员显示备注',
      (await memberRow.locator('.member-roster-name-text').textContent())?.includes('供应商-小B'),
    );
    checkEqual(
      '群成员显示原名',
      (await memberRow.locator('.member-roster-original').textContent())?.trim(),
      `原名：${peer.name}`,
    );
    check(
      '群成员显示标签',
      (await memberRow.locator('.remark-chip').allTextContents()).includes('重点'),
    );
    await page.locator('#members-current-search').fill('供应商');
    checkEqual('群成员按备注搜索', await memberRow.count(), 1);
    await page.locator('#members-current-search').fill('');
    await memberRow.locator('.member-remark-action').click();
    await page.locator('#remark-tags-dialog').waitFor({ state: 'visible' });
    await saveRemark(page, '群里的B');
    await memberRow
      .locator('.member-roster-name-text', { hasText: '群里的B' })
      .waitFor({ state: 'visible' });
    await page.locator('#members-close').click();
    await page.locator('#members-modal').waitFor({ state: 'hidden' });

    // 清空备注与标签：通讯录回到真实名称。
    await page.goto(`${base}/`);
    await page.locator('#contacts-directory').click();
    await page.locator('#contacts-directory-dialog').waitFor({ state: 'visible' });
    await contactRow.waitFor({ state: 'visible' });
    await contactRow.locator('.contacts-directory-edit').click();
    await page.locator('#remark-tags-dialog').waitFor({ state: 'visible' });
    await page.locator('#remark-tags-clear').click();
    await page.locator('#remark-tags-save').click();
    await page.locator('#remark-tags-dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(
      `document.querySelector('.contacts-directory-item[data-actor-id="${peer.actor_id}"] .contacts-directory-name')?.textContent === ${JSON.stringify(peer.name)}`,
    );
    checkEqual(
      '清空后备注消失',
      (await contactRow.locator('.contacts-directory-name').textContent())?.trim(),
      peer.name,
    );
    checkEqual(
      '清空后原名提示消失',
      await contactRow.locator('.contacts-directory-original').count(),
      0,
    );
    const serverList = await rawTool<{
      items: { actor_id: string; remark: string; tags: unknown[] }[];
    }>(ownerToken, 'network_contacts_list', {});
    const serverContact = serverList.items.find((item) => item.actor_id === peer.actor_id);
    checkEqual('服务端备注已清空', serverContact?.remark, '');
    checkEqual('服务端标签已清空', serverContact?.tags.length, 0);

    const tagChip = page.locator('#contacts-directory-dialog .contacts-directory-tag-wrap', {
      hasText: '重点',
    });
    await tagChip.waitFor({ state: 'visible' });
    await tagChip.locator('.contacts-directory-tag-delete').click();
    await page.locator('#confirm-dialog').waitFor({ state: 'visible' });
    await page.locator('#confirm-dialog-ok').click();
    await page.locator('#confirm-dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(
      `![...document.querySelectorAll('#contacts-directory-dialog .contacts-directory-tag')]
        .some((node) => node.textContent?.includes('重点'))`,
    );
    const tagsAfterDelete = await rawTool<{ items: unknown[] }>(
      ownerToken,
      'network_contacts_tag_list',
      {},
    );
    checkEqual('标签删除后服务端字典为空', tagsAfterDelete.items.length, 0);
  } finally {
    await context.close();
  }
}

async function otherAccountFlow(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  base: string,
  peerToken: string,
  owner: Actor,
  direct: RoomDetail,
  errors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    peerToken,
    { width: 1280, height: 800 },
    errors,
  );
  try {
    // A 重新设置备注，用于验证 B 的界面与服务端读取都看不到。
    const hiddenLookup = await rawTool<{ items: unknown[] }>(
      peerToken,
      'network_contacts_remarks_get',
      { actor_ids: [owner.actor_id] },
    );
    checkEqual('另一账号读不到备注', hiddenLookup.items.length, 0);
    await page.goto(`${base}/`);
    const row = page.locator(`[data-room-id="${direct.room.room_id}"]`);
    await row.waitFor({ state: 'visible' });
    checkEqual('另一账号列表显示真实名称', (await row.locator('.room-name').textContent())?.trim(), owner.name);
    checkEqual('另一账号列表没有备注', await row.getAttribute('data-room-remark'), null);
    await openRoom(page, base, direct.room.room_id, owner.name);
    checkEqual('另一账号标题不显示备注', (await page.locator('#title').textContent())?.trim(), owner.name);
  } finally {
    await context.close();
  }
}

async function mobileFlow(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  base: string,
  ownerToken: string,
  peer: Actor,
  direct: RoomDetail,
  errors: string[],
): Promise<void> {
  const { context, page } = await makeContext(
    browser,
    ownerToken,
    { width: 390, height: 844 },
    errors,
    true,
    false,
    { hasTouch: true },
  );
  try {
    await page.goto(`${base}/`);
    const entry = page.locator('#contacts-directory');
    await entry.waitFor({ state: 'visible' });
    await entry.click();
    await page.locator('#contacts-directory-dialog').waitFor({ state: 'visible' });
    await page.locator('#contacts-directory-dialog .contacts-directory-item').first().waitFor({
      state: 'visible',
    });
    const metrics = (await page.evaluate(`(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      editCount: document.querySelectorAll('.contacts-directory-edit').length,
      editHeight: document.querySelector('.contacts-directory-edit')?.getBoundingClientRect().height ?? 0,
    }))()`)) as {
      documentWidth: number;
      viewport: number;
      editCount: number;
      editHeight: number;
    };
    check('移动端通讯录无水平溢出', metrics.documentWidth <= metrics.viewport + 1, metrics);
    check('移动端通讯录有编辑入口', metrics.editCount > 0, metrics);
    check('移动端编辑按钮可触达', metrics.editHeight >= 40, metrics);
    await page.keyboard.press('Escape');
    await page.locator('#contacts-directory-dialog').waitFor({ state: 'hidden' });

    await openRoom(page, base, direct.room.room_id, peer.name);
    await page.locator('#account-menu-toggle').click();
    await page.getByRole('menuitem', { name: '通讯录' }).click();
    await page.locator('#contacts-directory-dialog').waitFor({ state: 'visible' });
    const width = (await page.evaluate(`(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))()`)) as { documentWidth: number; viewport: number };
    check('移动端聊天页通讯录无水平溢出', width.documentWidth <= width.viewport + 1, width);
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  const server = await startServer();
  process.env.AGENTNET_URL = server.base;
  const browser = await chromium.launch();
  const errors: string[] = [];
  try {
    const ownerToken = crypto.randomUUID();
    const peerToken = crypto.randomUUID();
    const owner = await rawTool<Actor>(ownerToken, 'network_register', {
      request_id: requestId('remark_web_reg'),
      kind: 'human',
      name: 'Alice 备注',
    });
    const peer = await rawTool<Actor>(peerToken, 'network_register', {
      request_id: requestId('remark_web_reg'),
      kind: 'human',
      name: 'Bob 原名',
    });
    await befriend(ownerToken, peerToken, peer);
    const direct = await rawTool<RoomDetail>(ownerToken, 'network_room_create', {
      request_id: requestId('remark_web_room'),
      kind: 'direct',
      members: [peer.actor_id],
    });
    const group = await rawTool<RoomDetail>(ownerToken, 'network_room_create', {
      request_id: requestId('remark_web_room'),
      kind: 'group',
      title: '备注测试群',
      members: [peer.actor_id],
    });

    await desktopFlow(browser, server.base, ownerToken, owner, peer, direct, group, errors);
    await rawTool(ownerToken, 'network_contacts_remark_set', {
      request_id: requestId('remark_web_hidden'),
      actor_id: peer.actor_id,
      remark: '只有 A 可见',
      tag_names: ['私密'],
    });
    await otherAccountFlow(browser, server.base, peerToken, owner, direct, errors);
    await rawTool(ownerToken, 'network_contacts_remark_set', {
      request_id: requestId('remark_web_cleanup'),
      actor_id: peer.actor_id,
      remark: '',
    });
    await mobileFlow(browser, server.base, ownerToken, peer, direct, errors);
    checkEqual('浏览器无未预期错误', errors.join('\n'), '');
    console.log(`备注与标签网页验收通过: ${checksPassed()} 项`);
  } finally {
    await browser.close();
    await server.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
