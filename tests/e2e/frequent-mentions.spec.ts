import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { baseUrl, callTool, login, requestId } from './fixtures/components';

interface Registered {
  actor_id: string;
  token: string;
  name: string;
}

let base = '';
let sender: Registered;
let frequent1: Registered;
let frequent2: Registered;
let memberOnly: Registered;
let roomId = '';

async function registerHuman(label: string): Promise<Registered> {
  const token = crypto.randomUUID();
  const name = `${label}-${crypto.randomUUID().replaceAll('-', '').slice(0, 6)}`;
  const { actor_id } = await callTool<{ actor_id: string }>(base, token, 'network_register', {
    request_id: requestId('e2e_reg'),
    kind: 'human',
    name,
    device_id: `e2e-frequent-${label}-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
  });
  return { actor_id, token, name };
}

async function makeFriends(left: Registered, right: Registered): Promise<void> {
  const requested = await callTool<{ request: { contact_request_id: string } }>(
    base,
    left.token,
    'network_contact_request',
    { request_id: requestId('e2e_contact'), actor_id: right.actor_id },
  );
  await callTool(base, right.token, 'network_contact_request_respond', {
    request_id: requestId('e2e_contact'),
    contact_request_id: requested.request.contact_request_id,
    action: 'accept',
  });
}

async function sendMention(target: Registered, body: string): Promise<void> {
  await callTool(base, sender.token, 'network_message_send', {
    request_id: requestId('e2e_send'),
    client_message_id: requestId('e2e_cm'),
    room_id: roomId,
    body,
    invoke: [],
    mentions: [target.actor_id],
  });
}

test.describe.serial('常 @ 的人', () => {
  test.beforeAll(async () => {
    base = await baseUrl();
    sender = await registerHuman('发送者');
    frequent1 = await registerHuman('常用一');
    frequent2 = await registerHuman('常用二');
    memberOnly = await registerHuman('仅成员');
    for (const peer of [frequent1, frequent2, memberOnly]) await makeFriends(sender, peer);
    const created = await callTool<{ room: { room_id: string } }>(
      base,
      sender.token,
      'network_room_create',
      {
        request_id: requestId('e2e_group'),
        kind: 'group',
        title: `常 @ 验收 ${crypto.randomUUID().slice(0, 8)}`,
        members: [frequent1.actor_id, frequent2.actor_id, memberOnly.actor_id],
      },
    );
    roomId = created.room.room_id;
    // 两次 @ frequent1，一次 @ frequent2；memberOnly 从未被 @。
    await sendMention(frequent1, '验收提及一');
    await sendMention(frequent1, '验收提及二');
    await sendMention(frequent2, '验收提及三');
  });

  test('分区展示、去重、点击与键盘选择，发送后计数刷新', async ({ page }) => {
    await login(page, base, sender.token);
    await page.goto(`${base}/c/${roomId}`);
    await expect(page.locator('#composer')).toBeVisible();

    await page.locator('#body').click();
    await page.keyboard.type('@');
    const picker = page.locator('#mention-picker');
    await expect(picker).toBeVisible();

    const frequent = picker.locator('[data-mention-section="frequent"]');
    await expect(frequent).toBeVisible();
    await expect(frequent.locator('.mention-group-title')).toHaveText('常 @ 的人');
    const frequentItems = frequent.locator('.mention-item');
    await expect(frequentItems).toHaveCount(2);
    // 常 @ 行只显示名字：用户反馈次数与类型挤占名字空间。
    await expect(frequentItems.first()).toHaveText(frequent1.name);
    await expect(frequent.locator('.mention-count, .mention-kind')).toHaveCount(0);

    // 下方全部成员排除重复：只有从未被 @ 的 memberOnly，仍保留类型标识。
    const all = picker.locator('[data-mention-section="all"]');
    await expect(all.locator('.mention-group-title')).toHaveText('全部成员');
    await expect(all.locator('.mention-item')).toHaveCount(1);
    await expect(all.locator('.mention-item')).toContainText(memberOnly.name);
    await expect(all.locator('.mention-item .mention-kind')).toHaveText('人');

    // 常用项与全部成员不允许同一 actor 出现两次。
    const actorIds = await picker.locator('.mention-item').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-actor-id')),
    );
    expect(new Set(actorIds).size).toBe(actorIds.length);
    expect(actorIds).toHaveLength(3);

    const violations = await new AxeBuilder({ page }).include('#mention-picker').analyze();
    expect(
      violations.violations.filter(
        (violation) => violation.impact === 'critical' || violation.impact === 'serious',
      ),
    ).toEqual([]);

    // 点击常用项即插入 @名字，不额外弹确认。
    await frequentItems.first().click();
    await expect(page.locator('#body')).toHaveValue(`@${frequent1.name} `);
    await expect(picker).toBeHidden();

    // 清空后键盘：首项是常用项，ArrowDown 后 Enter 选择，焦点留在输入框。
    await page.fill('#body', '');
    await page.locator('#body').click();
    await page.keyboard.type('@');
    await expect(picker).toBeVisible();
    const firstActive = await page.locator('#body').getAttribute('aria-activedescendant');
    expect(firstActive).toBeTruthy();
    await page.keyboard.press('ArrowDown');
    const movedActive = await page.locator('#body').getAttribute('aria-activedescendant');
    expect(movedActive).toBeTruthy();
    expect(movedActive).not.toBe(firstActive);
    await page.keyboard.press('Enter');
    await expect(page.locator('#body')).toHaveValue(new RegExp(`^@${frequent2.name} $`));
    await expect(picker).toBeHidden();

    // 发送后刷新建议：frequent1 的计数从 2 变为 3，重开选择器即可看到。
    await page.fill('#body', '');
    await page.locator('#body').click();
    await page.keyboard.type('@');
    await expect(frequentItems.first()).toHaveText(frequent1.name);
    await page.keyboard.type(frequent1.name);
    await page.keyboard.press('Enter');
    await expect(page.locator('#body')).toHaveValue(`@${frequent1.name} `);
    await page.keyboard.type('发送后刷新');
    await page.locator('#send').click();
    await expect(page.locator('#messages .msg.mine .bubble').last()).toContainText('发送后刷新', {
      timeout: 10_000,
    });

    await expect
      .poll(
        async () => {
          const detail = await callTool<{
            mention_suggestions: { actor_id: string; mention_count: number }[];
          }>(base, sender.token, 'network_room_get', { room_id: roomId });
          return detail.mention_suggestions.find((item) => item.actor_id === frequent1.actor_id)
            ?.mention_count;
        },
        { timeout: 10_000 },
      )
      .toBe(3);

    await page.fill('#body', '');
    await page.locator('#body').click();
    await page.keyboard.type('@');
    await expect(picker).toBeVisible();
    await expect(
      picker.locator('[data-mention-section="frequent"] .mention-item').first(),
    ).toHaveText(frequent1.name);
    await expect(picker.locator('[data-mention-section="frequent"] .mention-count')).toHaveCount(0);
  });

  test('无历史时不显示常 @ 分区，仍可选择全部成员', async ({ page }) => {
    const peer = await registerHuman('新成员');
    await makeFriends(sender, peer);
    const created = await callTool<{ room: { room_id: string } }>(
      base,
      sender.token,
      'network_room_create',
      {
        request_id: requestId('e2e_group'),
        kind: 'group',
        title: `无历史 ${crypto.randomUUID().slice(0, 8)}`,
        members: [peer.actor_id],
      },
    );
    await login(page, base, sender.token);
    await page.goto(`${base}/c/${created.room.room_id}`);
    await expect(page.locator('#composer')).toBeVisible();
    await page.locator('#body').click();
    await page.keyboard.type('@');
    const picker = page.locator('#mention-picker');
    await expect(picker).toBeVisible();
    await expect(picker.locator('[data-mention-section="frequent"]')).toHaveCount(0);
    await expect(picker.locator('[data-mention-section="all"] .mention-item')).toHaveCount(1);
    await expect(picker.locator('[data-mention-section="all"] .mention-item')).toContainText(
      peer.name,
    );
    await picker.locator('[data-mention-section="all"] .mention-item').click();
    await expect(page.locator('#body')).toHaveValue(`@${peer.name} `);
  });

  test('390 宽下常 @ 分区不横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, base, sender.token);
    await page.goto(`${base}/c/${roomId}`);
    await expect(page.locator('#composer')).toBeVisible();
    await page.locator('#body').click();
    await page.keyboard.type('@');
    const picker = page.locator('#mention-picker');
    await expect(picker).toBeVisible();
    await expect(picker.locator('[data-mention-section="frequent"]')).toBeVisible();

    const box = await picker.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // 名字单行占满行宽；常 @ 行没有次数/类型挤占，浮层内部也不横向滚动。
    const row = picker.locator('[data-mention-section="frequent"] .mention-item').first();
    const layout = await row.evaluate((item) => {
      const label = item.querySelector('span');
      if (!label) throw new Error('missing mention label');
      const itemStyle = getComputedStyle(item);
      const labelStyle = getComputedStyle(label);
      return {
        labelWidth: label.getBoundingClientRect().width,
        available:
          item.clientWidth -
          Number.parseFloat(itemStyle.paddingLeft) -
          Number.parseFloat(itemStyle.paddingRight),
        overflow: labelStyle.overflow,
        textOverflow: labelStyle.textOverflow,
        whiteSpace: labelStyle.whiteSpace,
      };
    });
    expect(Math.abs(layout.labelWidth - layout.available)).toBeLessThanOrEqual(1);
    expect(layout.overflow).toBe('hidden');
    expect(layout.textOverflow).toBe('ellipsis');
    expect(layout.whiteSpace).toBe('nowrap');
    expect(await picker.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
});
