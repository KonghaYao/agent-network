/** 真 Bun 进程 + SQLite + 本机假 Swarm；验证自动 tick 和真实 MCP 回调，不调用模型或远端。 */
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { rawTool } from './lib/web-test-fixture';
import { reservePort, startTestServer } from './lib/test-server';
import { checkEqual, checksPassed } from './lib/harness';
import type { RoomBoardResult } from '../src/contracts/room-board';
import { ROOM_BOARD_SECRETARY_INSTRUCTIONS } from '../src/focus/swarm-client';

const serviceToken = crypto.randomUUID();
const token = crypto.randomUUID();
const port = reservePort();
const base = `http://127.0.0.1:${port}`;
process.env.AGENTNET_URL = base;
let sessions = 0;
let submissions = 0;
let callbackError = false;
const json = (value: unknown, status = 200) => Response.json(value, { status });
const fake = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === '/v1/agents/sessions' && request.method === 'POST') {
    const body = await request.json() as { agent: { model: string; instructions: string } };
    checkEqual('房间会话使用配置的同一个模型', body.agent.model, 'test-focus-model');
    checkEqual('房间会话使用独立秘书角色', body.agent.instructions, ROOM_BOARD_SECRETARY_INSTRUCTIONS);
    sessions++;
    return json({ id: `room-session-${sessions}`, rootSessionId: `room-root-${sessions}` });
  }
  if (path.endsWith('/events') && request.method === 'GET') {
    return new Response(': test stream\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  if (path.endsWith('/events') && request.method === 'POST') {
    try {
      const body = await request.json() as { events: { input: { content: { text: string }[] }[] }[] };
      const text = body.events[0]!.input[0]!.content[0]!.text;
      const roomId = /^room_id: (.+)$/m.exec(text)![1]!;
      const attempt = /^attempt_ref: (.+)$/m.exec(text)![1]!;
      const context = await rawTool<RoomBoardResult & { messages: { message_id: string }[] }>(serviceToken,
        'network_room_board_context', { room_id: roomId, attempt_ref: attempt });
      const old = context.items[0];
      await rawTool(serviceToken, 'network_room_board_commit', { room_id: roomId, attempt_ref: attempt,
        request_id: crypto.randomUUID(), items: [{ item_id: old?.item_id, expected_version: old?.version,
          title: '群交付', column_key: old ? 'done' : 'tracking', evidence: [context.messages.at(-1)!.message_id],
          todos: old ? undefined : [{ text: '执行', state: 'doing' }, { text: '检查', state: 'done' }],
          todo_states: old ? old.todos.map((todo) => ({ id: todo.id, state: 'done' })) : undefined }] });
      submissions++;
      return json({ inputId: `room-input-${submissions}`, accepted: true }, 202);
    } catch {
      callbackError = true;
      return json({ error: { message: 'test_callback_failed' } }, 500);
    }
  }
  return json({ error: { message: 'test_route_missing' } }, 404);
} });
const server = await startTestServer({ port, tag: 'room-board-worker', env: {
  PUBLIC_ORIGIN: base, WEBOTS_SWARM_BASE_URL: `http://127.0.0.1:${fake.port}/v1`,
  WEBOTS_SWARM_API_KEY: crypto.randomUUID(), WEBOTS_FOCUS_MODEL: 'test-focus-model',
  WEBOTS_FOCUS_MCP_URL: `${base}/mcp`, WEBOTS_FOCUS_SERVICE_TOKEN: serviceToken,
} });
const req = () => ({ request_id: crypto.randomUUID() });
async function waitForBoard(roomId: string, version: number) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (callbackError) throw new Error('test_callback_failed');
    const board = await rawTool<RoomBoardResult>(token, 'network_room_board_get', { room_id: roomId });
    if (board.items[0]?.version === version) return board.items[0];
    await Bun.sleep(100);
  }
  throw new Error('room_board_worker_timeout');
}
try {
  await rawTool(token, 'network_register', { ...req(), kind: 'human', name: '群秘书测试' });
  const agent = await rawTool<{ actor_id: string }>(token, 'network_agent_create', { ...req(), name: '成员' });
  const group = await rawTool<{ room: { room_id: string } }>(token, 'network_room_create', {
    ...req(), kind: 'group', members: [agent.actor_id],
  });
  const roomId = group.room.room_id;
  const send = () => rawTool(token, 'network_message_send', { ...req(), room_id: roomId,
    client_message_id: crypto.randomUUID(), body: '核对并推进群交付', invoke: [] });
  for (let i = 0; i < 9; i++) await send();
  checkEqual('第九条尚未开启', (await rawTool<RoomBoardResult>(token, 'network_room_board_get', { room_id: roomId })).room_board, null);
  await send();
  const initial = await waitForBoard(roomId, 1);
  checkEqual('第十条自动触发 worker 写卡和 todo', initial.progress, 50);
  await send();
  const updated = await waitForBoard(roomId, 2);
  checkEqual('新消息自动更新原卡', updated.item_id, initial.item_id);
  checkEqual('todo 状态更新重新计算进度', updated.progress, 100);
  checkEqual('两个批次各派发一次', submissions, 2);
  const db = new Database(join(server.dataDir, 'agent-network.sqlite'), { readonly: true });
  try {
    checkEqual('无个人 Focus 绑定', (db.query('SELECT COUNT(*) n FROM focus_bindings').get() as { n: number }).n, 0);
    checkEqual('无个人 Focus job', (db.query('SELECT COUNT(*) n FROM focus_jobs').get() as { n: number }).n, 0);
    checkEqual('两个房间 job 均已完成', (db.query("SELECT COUNT(*) n FROM room_board_jobs WHERE status='completed'").get() as { n: number }).n, 2);
  } finally { db.close(); }
  console.log(`群秘书自动 worker 验收通过：${checksPassed()} 项`);
} finally {
  await server.dispose();
  fake.stop(true);
}
