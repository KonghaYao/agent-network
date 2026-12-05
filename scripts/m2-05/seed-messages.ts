/**
 * Writes the 10k synthetic message dataset through NetworkService.sendMessage,
 * i.e. the same transaction path used by the HTTP/MCP APIs.
 */
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import {
  AGENT_A,
  AGENT_B,
  HUMAN_1,
  HUMAN_2,
  bootstrap,
  principal,
  writeJson,
} from './fixture.ts';

const COUNT = Number(process.env.M205_MESSAGE_COUNT ?? '10000');
const OUT = process.env.M205_OUT ?? 'evidence/m2-05';

const SHORT = [
  '今天的联调记录已经同步，接口返回正常。',
  '这条是普通人类消息，用来验证分页顺序和未读边界。',
  'Agent 已收到背景信息，稍后补充执行结果。',
  'Reply 链路的引用文本也要在长历史里保持可读。',
  'Mention 只提醒，不自动创建 Delivery。',
  '这是一条 **Markdown** 消息，包含 `inline code` 与列表。',
  '长历史翻页时，时间胶囊和发送者信息不能错位。',
  '合成数据，仅用于隔离环境压测。',
];

const LONG_ZH = [
  '# 万条历史下的中文长消息',
  '',
  '这是一段用于验证长文本渲染与分页边界的合成中文内容。它不包含任何真实聊天、个人信息或凭据。',
  '',
  '> 目标：在 10,000 条历史的房间里，确认首屏只加载最近一页，older 分页按游标向前推进，滚动位置在插入历史时不跳动，并且横向不出现溢出。',
  '',
  '测试同时覆盖：不同发送者、人类与 Agent 混合、回复引用、@ 提醒、显式派活、Markdown 与纯文本、中文标点与换行。分页契约仍然是 beforeSeq/afterSeq 与 nextCursor，没有引入新的接口或改变可见性边界。',
  '',
  '下面重复一段可读的中文段落，用于把单条消息撑到约四千字符，检查气泡宽度、换行和滚动性能：',
  '',
].join('\n');

function longBody(seed: number): string {
  const sentence =
    '在隔离测试库中，消息按房间序列单调递增，读取端以水位线判断是否有更新；慢客户端只影响自己的读取进度，不会改变其他成员的顺序。';
  let body = LONG_ZH;
  while (body.length < 4_000) body += `${sentence}\n\n`;
  return `${body}（合成段落编号 ${String(seed)}）\n`;
}

function senderFor(index: number): string {
  const bucket = index % 20;
  if (bucket < 10) return HUMAN_1;
  if (bucket < 16) return HUMAN_2;
  if (bucket < 18) return AGENT_A;
  return AGENT_B;
}

function kindFor(userId: string): 'human' | 'agent' {
  return userId === AGENT_A || userId === AGENT_B ? 'agent' : 'human';
}

async function main(): Promise<void> {
  const started = Date.now();
  const { network, groupRoomId, directRoomId } = await bootstrap();

  const messageIds: string[] = [];
  const longMessageIds: string[] = [];
  let replyCount = 0;
  let mentionCount = 0;
  let invokeCount = 0;
  let longBodyBytes = 0;
  const rows: string[] = ['room_seq,message_id,sender_kind,sender_id,body_chars,reply,mention,invoke,long'];

  const progress: { at: number; ms: number }[] = [];

  for (let index = 0; index < COUNT; index += 1) {
    const sender = senderFor(index);
    const senderPrincipal = principal(sender, kindFor(sender));
    const isLong = index % 997 === 0;
    const isReply = index > 0 && index % 11 === 0;
    const targets: { userId: string; mention?: boolean; invoke?: boolean }[] = [];

    if (index % 17 === 0) {
      const target = sender === AGENT_A ? AGENT_B : AGENT_A;
      targets.push({ userId: target, mention: true });
      mentionCount += 1;
    }
    if (index % 23 === 0 && sender !== HUMAN_2) {
      targets.push({ userId: HUMAN_2, mention: true });
      mentionCount += 1;
    }
    if (index % 41 === 0) {
      const target = sender === AGENT_B ? AGENT_A : AGENT_B;
      if (!targets.some((item) => item.userId === target)) {
        targets.push({ userId: target, invoke: true });
        invokeCount += 1;
      }
    }

    let body: string;
    if (isLong) {
      body = longBody(index);
      longMessageIds.push('');
      longBodyBytes += Buffer.byteLength(body, 'utf8');
    } else {
      const line = SHORT[index % SHORT.length]!;
      body = `${line} #${String(index + 1)}`;
    }
    const bodyFormat = index % 5 === 0 ? 'markdown' : 'text';
    const replyTo = isReply ? messageIds[index - 1] : null;
    if (replyTo !== null) {
      replyCount += 1;
      body = `> 回复上一条\n\n${body}`;
    }

    const result = await network.messages.sendMessage(senderPrincipal, groupRoomId, {
      clientMessageId: `m205-${String(index)}-${createHash('sha1').update(String(index)).digest('hex').slice(0, 8)}`,
      body,
      bodyFormat,
      ...(replyTo === null ? {} : { replyToMessageId: replyTo }),
      ...(targets.length === 0 ? {} : { targets }),
    });

    messageIds.push(result.message.id);
    if (isLong) longMessageIds[longMessageIds.length - 1] = result.message.id;
    rows.push(
      [
        result.message.roomSeq,
        result.message.id,
        kindFor(sender),
        sender,
        String(body.length),
        replyTo === null ? '0' : '1',
        targets.some((item) => item.mention) ? '1' : '0',
        targets.some((item) => item.invoke) ? '1' : '0',
        isLong ? '1' : '0',
      ].join(','),
    );

    if ((index + 1) % 1000 === 0) {
      progress.push({ at: index + 1, ms: Date.now() - started });
      console.error(`seeded ${String(index + 1)}/${String(COUNT)} in ${String(Date.now() - started)}ms`);
    }
  }

  const detail = await network.rooms.getRoom(principal(HUMAN_1), groupRoomId);
  const dataset = {
    generatedAt: new Date().toISOString(),
    count: COUNT,
    groupRoomId,
    directRoomId,
    orgId: '11111111-1111-4111-8111-111111111111',
    headSeq: detail.headSeq,
    lastMessageSeq: detail.lastMessageSeq,
    members: detail.members.map((member) => ({
      userId: member.userId,
      name: member.displayName,
      kind: member.kind,
    })),
    timingMs: Date.now() - started,
    progress,
    longMessageIds,
    longBodyBytes,
    replyCount,
    mentionCount,
    invokeCount,
    distinctSenders: 4,
  };
  await writeJson(`${OUT}/dataset.json`, dataset);
  await writeFile(`${OUT}/messages.csv`, `${rows.join('\n')}\n`, { mode: 0o600 });
  console.log(JSON.stringify(dataset, null, 2));
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
