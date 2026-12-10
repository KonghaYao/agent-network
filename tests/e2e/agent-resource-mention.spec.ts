import { expect, test, type Page } from '@playwright/test';

import { baseUrl, callTool, login, requestId } from './fixtures/components';

/**
 * 群聊 @ 选择器的“可拉入 Agent”分区与发送时自动入群。
 *
 * 服务端由 Playwright globalSetup 隔离启动；用例创建真实的 human/Agent 与
 * 群聊，通过页面选择器验证分区、键盘与移动端，再用 Agent token 确认 delivery。
 */

interface Registered {
  actor_id: string;
  token: string;
  name: string;
}

interface AgentCreated {
  actor_id: string;
  token: string;
  name: string;
}

interface Case {
  owner: Registered;
  friend: Registered;
  agent: AgentCreated;
  roomId: string;
}

let base = '';

async function registerHuman(label: string): Promise<Registered> {
  const token = crypto.randomUUID();
  const name = `${label}-${crypto.randomUUID().replaceAll('-', '').slice(0, 6)}`;
  const { actor_id } = await callTool<{ actor_id: string }>(base, token, 'network_register', {
    request_id: requestId('e2e_reg'),
    kind: 'human',
    name,
    device_id: `e2e-resource-${label}-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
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

async function createCase(label: string): Promise<Case> {
  const owner = await registerHuman(`${label} owner`);
  const friend = await registerHuman(`${label} friend`);
  await makeFriends(owner, friend);
  const agent = await callTool<AgentCreated>(base, owner.token, 'network_agent_create', {
    request_id: requestId('e2e_agent'),
    name: `${label}Agent${crypto.randomUUID().replaceAll('-', '').slice(0, 6)}`,
  });
  const created = await callTool<{ room: { room_id: string } }>(
    base,
    owner.token,
    'network_room_create',
    {
      request_id: requestId('e2e_group'),
      kind: 'group',
      title: `${label} 群 ${crypto.randomUUID().slice(0, 8)}`,
      members: [friend.actor_id],
    },
  );
  return { owner, friend, agent, roomId: created.room.room_id };
}

async function openPicker(page: Page, fixture: Case): Promise<void> {
  await login(page, base, fixture.owner.token);
  await page.goto(`${base}/c/${fixture.roomId}`);
  await expect(page.locator('#composer')).toBeVisible();
  await page.locator('#body').click();
  await page.keyboard.type('@');
  await expect(page.locator('#mention-picker')).toBeVisible();
}

function invitableSection(page: Page) {
  return page.locator('#mention-picker [data-mention-section="invitable"]');
}

test.describe.serial('可拉入 Agent', () => {
  test.beforeAll(async () => {
    base = await baseUrl();
  });

  test('分区标注自动拉入，键盘选择后发送并创建 delivery', async ({ page }) => {
    const fixture = await createCase('资源');
    await openPicker(page, fixture);

    const picker = page.locator('#mention-picker');
    await expect(picker.locator('[data-mention-section="all"] .mention-group-title')).toHaveText(
      '群成员',
    );
    const section = invitableSection(page);
    await expect(section).toBeVisible();
    await expect(section.locator('.mention-group-title')).toHaveText('可拉入的 Agent');
    const item = section.locator('.mention-item').filter({ hasText: fixture.agent.name });
    await expect(item).toContainText('不在群内，将自动拉入');
    await expect(item).toHaveAttribute('data-invitable', 'true');

    await page.keyboard.type(fixture.agent.name);
    await expect(section.locator('.mention-item')).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    await expect(section.locator('.mention-item[data-active-item]')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.locator('#body')).toHaveValue(`@${fixture.agent.name} `);
    await expect(picker).toBeHidden();

    const marker = `自动拉入 ${crypto.randomUUID().slice(0, 8)}`;
    await page.keyboard.type(marker);
    await page.locator('#send').click();
    await expect(page.locator('#messages .msg.mine .bubble').last()).toContainText(marker, {
      timeout: 10_000,
    });

    await expect
      .poll(
        async () => {
          const detail = await callTool<{
            members: { actor_id: string }[];
            invitable_agents: { actor_id: string }[];
          }>(base, fixture.owner.token, 'network_room_get', { room_id: fixture.roomId });
          return {
            joined: detail.members.some((member) => member.actor_id === fixture.agent.actor_id),
            listed: detail.invitable_agents.some(
              (agent) => agent.actor_id === fixture.agent.actor_id,
            ),
          };
        },
        { timeout: 10_000 },
      )
      .toEqual({ joined: true, listed: false });

    const history = await callTool<{ items: { message_id: string; preview: string }[] }>(
      base,
      fixture.owner.token,
      'network_history_list',
      { room_id: fixture.roomId },
    );
    const message = history.items.find((entry) => entry.preview.includes(marker));
    expect(message).toBeDefined();

    await expect
      .poll(
        async () => {
          const inbox = await callTool<{ items: { message_id: string }[] }>(
            base,
            fixture.agent.token,
            'network_inbox_list',
            { limit: 20 },
          );
          return inbox.items.some((entry) => entry.message_id === message?.message_id);
        },
        { timeout: 10_000 },
      )
      .toBe(true);
  });

  test('390 宽可拉入分区不溢出，键盘循环并保持高亮', async ({ page }) => {
    const fixture = await createCase('移动资源');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await openPicker(page, fixture);

    const picker = page.locator('#mention-picker');
    const box = await picker.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);

    const section = invitableSection(page);
    await expect(section).toBeVisible();
    await expect(
      section.locator('.mention-item').filter({ hasText: fixture.agent.name }),
    ).toContainText('不在群内，将自动拉入');

    const initialActive = await page.locator('#body').getAttribute('aria-activedescendant');
    expect(initialActive).toBeTruthy();
    await page.keyboard.press('ArrowDown');
    const movedActive = await page.locator('#body').getAttribute('aria-activedescendant');
    expect(movedActive).toBeTruthy();
    expect(movedActive).not.toBe(initialActive);

    const active = picker.locator('.mention-item[data-active-item]');
    await expect(active).toHaveCount(1);
    const background = await active.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(background).not.toBe('rgba(0, 0, 0, 0)');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.keyboard.type(fixture.agent.name);
    await expect(section.locator('.mention-item')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.locator('#body')).toHaveValue(`@${fixture.agent.name} `);
    await expect(picker).toBeHidden();
  });
});
