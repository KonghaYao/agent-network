import { expect, test, type Page } from '@playwright/test';

import { baseUrl, callTool, login, requestId } from './fixtures/components';

/**
 * 姓名类型标签只在 UI：群消息发送者、direct 头部、群成员与资料卡同时
 * 保留原姓名文本，并在其后显示「人」/「Agent」。
 */

interface Registered {
  actor_id: string;
}

interface AgentCreated extends Registered {
  token: string;
}

interface RoomCreated {
  room: { room_id: string };
}

let base = '';
let tokenA = '';
let tokenB = '';
let humanNameA = '';
let humanNameB = '';
let agentName = '';
let groupId = '';
let directAgentId = '';
let directHumanId = '';

async function loginAs(page: Page, token: string) {
  await login(page, base, token);
}

async function expectNoPageOverflow(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
}

test.beforeAll(async () => {
  base = await baseUrl();
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 8);
  tokenA = crypto.randomUUID();
  tokenB = crypto.randomUUID();
  humanNameA = `徽章 A ${suffix}`;
  humanNameB = `徽章 B ${suffix}`;
  agentName = `徽章 Agent ${suffix}`;

  const { actor_id: actorA } = await callTool<Registered>(base, tokenA, 'network_register', {
    request_id: requestId('badge_reg'),
    kind: 'human',
    name: humanNameA,
    device_id: `badge-${suffix}-a`,
  });
  const { actor_id: actorB } = await callTool<Registered>(base, tokenB, 'network_register', {
    request_id: requestId('badge_reg'),
    kind: 'human',
    name: humanNameB,
    device_id: `badge-${suffix}-b`,
  });
  const requested = await callTool<{ request: { contact_request_id: string } }>(
    base,
    tokenA,
    'network_contact_request',
    { request_id: requestId('badge_contact'), actor_id: actorB },
  );
  await callTool(base, tokenB, 'network_contact_request_respond', {
    request_id: requestId('badge_contact'),
    contact_request_id: requested.request.contact_request_id,
    action: 'accept',
  });

  const agent = await callTool<AgentCreated>(base, tokenA, 'network_agent_create', {
    request_id: requestId('badge_agent'),
    name: agentName,
  });

  const group = await callTool<RoomCreated>(base, tokenA, 'network_room_create', {
    request_id: requestId('badge_group'),
    kind: 'group',
    title: `徽章群 ${suffix}`,
    members: [actorB, agent.actor_id],
  });
  groupId = group.room.room_id;
  await callTool(base, tokenA, 'network_message_send', {
    request_id: requestId('badge_send'),
    client_message_id: requestId('badge_send'),
    room_id: groupId,
    body: '人类发送者徽章',
    invoke: [],
  });
  await callTool(base, agent.token, 'network_message_send', {
    request_id: requestId('badge_send'),
    client_message_id: requestId('badge_send'),
    room_id: groupId,
    body: 'Agent 发送者徽章',
    invoke: [],
  });

  const directAgent = await callTool<RoomCreated>(base, tokenA, 'network_room_create', {
    request_id: requestId('badge_direct'),
    kind: 'direct',
    members: [agent.actor_id],
  });
  directAgentId = directAgent.room.room_id;
  const directHuman = await callTool<RoomCreated>(base, tokenA, 'network_room_create', {
    request_id: requestId('badge_direct'),
    kind: 'direct',
    members: [actorB],
  });
  directHumanId = directHuman.room.room_id;
});

test.describe.serial('姓名类型标签', () => {
  test('群消息发送者显示姓名与原 kind 标签', async ({ page }) => {
    await loginAs(page, tokenA);
    await page.goto(`${base}/c/${groupId}`);

    const ownMessage = page.locator('#messages .msg').filter({ hasText: '人类发送者徽章' });
    await expect(ownMessage.locator('.msg-sender-name')).toHaveText(humanNameA);
    await expect(ownMessage.locator('.msg-sender .actor-kind-badge')).toHaveText('人');
    await expect(ownMessage.locator('.msg-sender .actor-kind-badge')).toHaveAttribute(
      'data-actor-kind',
      'human',
    );
    await expect(ownMessage.locator('.msg-sender .actor-kind-badge')).toHaveAttribute(
      'aria-label',
      '人类',
    );

    const agentMessage = page.locator('#messages .msg').filter({ hasText: 'Agent 发送者徽章' });
    await expect(agentMessage.locator('.msg-sender-name')).toHaveText(agentName);
    await expect(agentMessage.locator('.msg-sender .actor-kind-badge')).toHaveText('Agent');
    await expect(agentMessage.locator('.msg-sender .actor-kind-badge')).toHaveAttribute(
      'data-actor-kind',
      'agent',
    );
    const badgeStyle = await agentMessage.locator('.msg-sender .actor-kind-badge').evaluate(
      (node) => {
        const style = getComputedStyle(node);
        return { fontSize: style.fontSize, whiteSpace: style.whiteSpace };
      },
    );
    expect(badgeStyle).toEqual({ fontSize: '10px', whiteSpace: 'nowrap' });
  });

  test('direct 头部保留姓名并显示对端 kind 标签', async ({ page }) => {
    await loginAs(page, tokenA);
    await page.goto(`${base}/c/${directAgentId}`);
    await expect(page.locator('#title')).toHaveText(agentName);
    const agentBadge = page.locator('.title-row .chat-title-badge');
    await expect(agentBadge).toHaveText('Agent');
    await expect(agentBadge).toHaveAttribute('data-actor-kind', 'agent');
    await expect(agentBadge).toHaveAttribute('aria-label', 'Agent');

    await page.goto(`${base}/c/${directHumanId}`);
    await expect(page.locator('#title')).toHaveText(humanNameB);
    const humanBadge = page.locator('.title-row .chat-title-badge');
    await expect(humanBadge).toHaveText('人');
    await expect(humanBadge).toHaveAttribute('data-actor-kind', 'human');
    await expect(humanBadge).toHaveAttribute('aria-label', '人类');
  });

  test('群成员列表给人和 Agent 都加标签，密集行与 390 不溢出', async ({ page }) => {
    await loginAs(page, tokenA);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${base}/c/${groupId}`);
    await page.locator('#members-button').click();
    const members = page.locator('#members-modal');
    await expect(members).toBeVisible();

    const humanRow = members.locator('.spa-member').filter({ hasText: humanNameB });
    await expect(humanRow.locator('.member-roster-name-text')).toHaveText(humanNameB);
    await expect(humanRow.locator('.actor-kind-badge')).toHaveText('人');
    await expect(humanRow.locator('.actor-kind-badge')).toHaveAttribute('data-actor-kind', 'human');

    const agentRow = members.locator('.spa-member').filter({ hasText: agentName });
    await expect(agentRow.locator('.member-roster-name-text')).toHaveText(agentName);
    await expect(agentRow.locator('.actor-kind-badge')).toHaveText('Agent');
    await expect(agentRow.locator('.actor-kind-badge')).toHaveAttribute('data-actor-kind', 'agent');

    for (const badge of [
      humanRow.locator('.actor-kind-badge'),
      agentRow.locator('.actor-kind-badge'),
    ]) {
      const box = await badge.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThan(0);
      expect(box!.height).toBeLessThanOrEqual(20);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    }
    await expectNoPageOverflow(page);
  });

  test('资料卡姓名后显示 kind 标签，390 暗色不溢出', async ({ page }) => {
    await loginAs(page, tokenA);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${base}/c/${directAgentId}`);
    await page.locator('#title').click();
    const intro = page.locator('#actor-intro-dialog');
    await expect(intro).toBeVisible();
    await expect(intro.locator('#actor-intro-name')).toHaveText(agentName);
    await expect(intro.locator('.actor-intro-head .actor-kind-badge')).toHaveText('Agent');
    await expect(intro.locator('.actor-intro-head .actor-kind-badge')).toHaveAttribute(
      'aria-label',
      'Agent',
    );
    await expectNoPageOverflow(page);

    await page.keyboard.press('Escape');
    await page.goto(`${base}/c/${directHumanId}`);
    await page.locator('#title').click();
    await expect(intro).toBeVisible();
    await expect(intro.locator('#actor-intro-name')).toHaveText(humanNameB);
    await expect(intro.locator('.actor-intro-head .actor-kind-badge')).toHaveText('人');
    await expect(intro.locator('.actor-intro-head .actor-kind-badge')).toHaveAttribute(
      'aria-label',
      '人类',
    );
    await expectNoPageOverflow(page);
  });
});
