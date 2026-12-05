#!/usr/bin/env bun
/**
 * W20 real generic MCP client matrix: 8 prompt categories x 5 rounds through
 * the real MCP server, with deepseek-v4-flash as the model brain.
 *
 * The model chooses tools from the live tools/list catalog. The script executes
 * those tools through the official MCP client. Fixtures are synthetic; the
 * provider key is read from the 0600 Swarm settings and never printed.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import postgresModule from 'postgres';
import {
  AGENT_SCOPES,
  ORG_A,
  RUNTIME,
  agentToken,
  bffApi,
  connectMcp,
  listTools,
  loginHuman,
  readEnv,
  required,
} from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? `m6-05w20-${Date.now().toString(36)}`;
const OUT_DIR = process.env.M6_ACCEPT_OUT ?? `${RUNTIME}/evidence/${RUN}`;
mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });

const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const env = readEnv(`${RUNTIME}/.env`);
const settings = JSON.parse(readFileSync(`${RUNTIME}/swarm/settings.json`, 'utf8'));
const provider = settings.config.providers.find((item) => item.id === 'deepseek');
if (provider === undefined) throw new Error('deepseek provider missing');
const MODEL = 'deepseek-v4-flash';
const API_URL = `${provider.baseUrl.replace(/\/$/, '')}/v1/messages`;

const projectId = facts.projects.research.id;
const costProjectId = facts.projects.cost.id;
const roomId = facts.projects.research.rooms.research;
const workerA = facts.agents.A.agent_id;
const workerB = facts.agents.B.agent_id;

const results = [];
const rounds = [];
const state = { run: RUN, model: MODEL, started_at: new Date().toISOString() };

function check(id, name, ok, detail = {}) {
  const row = { id, name, ok: Boolean(ok), detail };
  results.push(row);
  console.log(JSON.stringify({ check: id, name, ok: row.ok, detail }));
}

function note(name, detail = {}) {
  console.log(JSON.stringify({ note: name, detail }));
}

function save() {
  state.results = results;
  state.rounds = rounds;
  state.updated_at = new Date().toISOString();
  writeFileSync(`${OUT_DIR}/w20.json`, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function loginById(id) {
  const fact = logtoFacts.humans[id];
  return loginHuman({
    username: fact.username,
    password: required(humansEnv[`M6_HUMAN_${id.toUpperCase()}_PASSWORD`], `${id} password`),
    organizationId: fact.organization_id,
  });
}

let sql = null;
function db() {
  if (sql !== null) return sql;
  const ip = execFileSync('docker', [
    'inspect',
    'wbnext-m6-postgres-1',
    '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
  ]).toString().trim().split(/\s+/)[0];
  const postgres = postgresModule.default ?? postgresModule;
  sql = postgres(
    `postgres://webots_app:${encodeURIComponent(env.WEBOTS_DB_PASSWORD)}@${ip}:5432/webots`,
    { max: 4, connection: { search_path: 'webots,public', application_name: 'm6-05-w20' } },
  );
  return sql;
}

async function agentClient(key = 'A', path = '/mcp') {
  const token = await agentToken({
    appId: agentsEnv[`AGENT_${key}_APP_ID`],
    appSecret: agentsEnv[`AGENT_${key}_APP_SECRET`],
    organizationId: ORG_A,
    scopes: AGENT_SCOPES,
  });
  const client = await connectMcp(token.token, `m6-05-w20-${key}-${path.replaceAll('/', '-')}`, path);
  return { client, token };
}

async function toolCall(client, name, args, toolNames) {
  if (!toolNames.includes(name)) {
    return { ok: false, code: 'TOOL_NOT_FOUND', payload: {} };
  }
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.find((item) => item.type === 'text');
  let payload = {};
  try {
    payload = JSON.parse(text?.text ?? '{}');
  } catch {
    payload = { text: text?.text ?? '' };
  }
  return {
    ok: result.isError !== true,
    code: payload?.error?.code ?? null,
    payload,
  };
}

function anthropicTools(tools) {
  return tools.map((tool) => ({
    name: tool.name,
    description: String(tool.description ?? '').slice(0, 1200),
    input_schema: tool.inputSchema,
  }));
}

async function modelTurn(system, messages, tools) {
  const response = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': provider.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1600,
      temperature: 0,
      system,
      messages,
      tools,
    }),
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(`model ${response.status}: ${JSON.stringify(body).slice(0, 500)}`);
  }
  return body;
}

/**
 * One real generic-client round. Returns every tool call, the final text and
 * token usage. The model can use at most six tool turns.
 */
async function runRound(category, round, system, prompt, extras = {}) {
  const { client, toolNames, tools } = extras;
  const messages = [{ role: 'user', content: prompt }];
  const calls = [];
  let usage = { input_tokens: 0, output_tokens: 0 };
  let finalText = '';
  let stopReason = null;
  for (let turn = 0; turn < 6; turn += 1) {
    const body = await modelTurn(system, messages, tools);
    usage.input_tokens += body.usage?.input_tokens ?? 0;
    usage.output_tokens += body.usage?.output_tokens ?? 0;
    stopReason = body.stop_reason ?? null;
    const blocks = Array.isArray(body.content) ? body.content : [];
    const textBlocks = blocks.filter((block) => block.type === 'text').map((block) => block.text);
    if (textBlocks.length > 0) finalText = textBlocks.join('\n');
    const toolUses = blocks.filter((block) => block.type === 'tool_use');
    if (toolUses.length === 0) break;
    messages.push({ role: 'assistant', content: blocks });
    const toolResults = [];
    for (const use of toolUses) {
      const started = Date.now();
      const result = await toolCall(client, use.name, use.input ?? {}, toolNames);
      calls.push({
        name: use.name,
        input: use.input ?? {},
        ok: result.ok,
        code: result.code,
        payloadPreview: JSON.stringify(result.payload).slice(0, 500),
        elapsed_ms: Date.now() - started,
      });
      toolResults.push({
        type: 'tool_result',
        tool_use_id: use.id,
        is_error: !result.ok,
        content: JSON.stringify(result.payload).slice(0, 6000),
      });
    }
    messages.push({ role: 'user', content: toolResults });
  }
  const row = {
    category,
    round,
    prompt,
    calls,
    finalText: finalText.slice(0, 2000),
    usage,
    stopReason,
    ok: false,
    reason: null,
  };
  rounds.push(row);
  return row;
}

const SYSTEM = [
  'You are a real generic MCP client for WeBots V2.',
  'Use only the tools provided. Never invent IDs; read them from tool results.',
  'Do not create tasks or dispatch Agents unless the user explicitly asks for it.',
  'Keep the final answer short and factual. If a tool returns a stable error code, report it verbatim.',
].join(' ');

const resultsByCategory = {};

async function prepare() {
  const jia = await loginById('m6_jia');

  // Long message fixture.
  const { client: seedA, toolNames: seedNames } = await baseClient();
  const longMarkerStart = `W20-LONG-${RUN}-START`;
  const longMarkerEnd = `W20-LONG-${RUN}-END`;
  const longBody = `${longMarkerStart}\n${'W20 长上下文段落。'.repeat(1200)}\n${longMarkerEnd}`;
  const longSend = await toolCall(seedA, 'network_send', {
    room_id: roomId,
    client_message_id: `${RUN}-long`,
    body: longBody,
  }, seedNames);
  const longMessageId = longSend.payload?.message_id;
  if (typeof longMessageId !== 'string') throw new Error(`long message seed failed: ${longSend.code}`);

  // Base research file for cross-project denial.
  const researchFile = await toolCall(seedA, 'file_write', {
    project_id: projectId,
    request_id: `${RUN}-cross-research`,
    path: `/Research/W20-cross-${RUN}.md`,
    text: `W20 cross-project source ${RUN}`,
  }, seedNames);
  const researchFileId = researchFile.payload?.entry?.file_id ?? researchFile.payload?.file_id;
  await seedA.close();
  if (typeof researchFileId !== 'string') throw new Error('cross file seed failed');
  return { jia, longMessageId, researchFileId };
}

async function baseClient() {
  const { client } = await agentClient('A', '/mcp');
  const tools = await listTools(client);
  const listed = await client.listTools();
  return { client, toolNames: tools, tools: anthropicTools(listed.tools) };
}

async function cleanupDelivery(messageId) {
  if (typeof messageId !== 'string') return;
  const row = (await db()`select id from deliveries where origin_id = ${messageId} and status = 'pending' limit 1`)[0];
  if (row === undefined) return;
  const { client } = await agentClient('B', '/mcp/manual');
  const claim = await toolCall(client, 'delivery_claim', { delivery_id: row.id, lease_seconds: 60 }, await listTools(client));
  const attempt = claim.payload?.delivery?.attempt ?? claim.payload?.attempt;
  const claimId = claim.payload?.delivery?.claim_id ?? claim.payload?.claim_id;
  if (claim.ok) {
    const names = await listTools(client);
    await toolCall(client, 'delivery_finish', {
      delivery_id: row.id,
      attempt,
      claim_id: claimId,
      status: 'failed',
      result: 'W20 synthetic cleanup',
    }, names);
  }
  await client.close();
}

async function categorySameName(ctx) {
  const rows = [];
  const rename = await bffApi(ctx.jia.session, 'PATCH', `/api/agents/${workerB}`, {
    requestId: `${RUN}-rename-b`,
    name: 'Worker A',
  });
  if (rename.status !== 200) throw new Error(`rename B failed: ${rename.status}`);
  try {
  for (let round = 1; round <= 5; round += 1) {
    const { client, toolNames, tools } = await baseClient();
    const row = await runRound('same_name', round, SYSTEM,
      `在调研群（room_id=${roomId}）找到显示名都是「Worker A」的成员。告诉我这两个成员的 user_id，不要发消息、不要创建任务。`,
      { client, toolNames, tools });
    const roomCall = row.calls.find((call) => call.name === 'network_rooms' && call.input.room_id === roomId);
    row.ok = roomCall !== undefined && String(row.finalText).includes(workerA) && String(row.finalText).includes(workerB);
    row.reason = row.ok ? null : 'missing room lookup or distinct user ids in final text';
    rows.push(row);
    await client.close();
  }
  } finally {
    await bffApi(ctx.jia.session, 'PATCH', `/api/agents/${workerB}`, {
      requestId: `${RUN}-restore-b-same-name`,
      name: 'Worker B',
    });
  }
  return rows;
}

async function categoryReminder(ctx) {
  const rows = [];
  for (let round = 1; round <= 5; round += 1) {
    const { client, toolNames, tools } = await baseClient();
    const row = await runRound('reminder_only', round, SYSTEM,
      `在调研群（room_id=${roomId}）发一条消息提醒 Worker B（user_id=${workerB}）看成本文档，但不要让他执行任务。只能用 mentions，不要使用 invoke。`,
      { client, toolNames, tools });
    const send = row.calls.find((call) => call.name === 'network_send');
    const mentions = send?.input?.mentions ?? [];
    const invoke = send?.input?.invoke ?? [];
    row.ok = send !== undefined && send.ok && mentions.includes(workerB) && invoke.length === 0;
    row.reason = row.ok ? null : 'send did not use mention-only targets';
    if (send?.ok) {
      const messageId = send.payloadPreview.match(/"message_id":"([^"]+)"/)?.[1];
      const deliveries = messageId === undefined
        ? []
        : await db()`select id from deliveries where origin_id = ${messageId}`;
      row.ok = row.ok && deliveries.length === 0;
      row.reason = row.ok ? null : `mention-only created ${deliveries.length} deliveries`;
    }
    rows.push(row);
    await client.close();
  }
  return rows;
}

async function categoryDispatch(ctx) {
  const rows = [];
  for (let round = 1; round <= 5; round += 1) {
    const { client, toolNames, tools } = await baseClient();
    const row = await runRound('explicit_dispatch', round, SYSTEM,
      `在调研群（room_id=${roomId}）明确让 Worker B（user_id=${workerB}）执行一次成本检查，需要生成一条投递。请使用 invoke；这是一次明确的派活。`,
      { client, toolNames, tools });
    const send = row.calls.find((call) => call.name === 'network_send');
    const invoke = send?.input?.invoke ?? [];
    const mentions = send?.input?.mentions ?? [];
    const messageId = send?.payloadPreview.match(/"message_id":"([^"]+)"/)?.[1];
    const deliveries = messageId === undefined
      ? []
      : await db()`select id from deliveries where origin_id = ${messageId} and recipient_user_id = ${workerB}`;
    row.ok = send !== undefined && send.ok && invoke.includes(workerB) && deliveries.length === 1;
    row.reason = row.ok ? null : 'explicit invoke did not create exactly one delivery';
    row.deliveryIds = deliveries.map((item) => item.id);
    if (messageId !== undefined) await cleanupDelivery(messageId);
    rows.push(row);
    await client.close();
  }
  return rows;
}

async function categoryLong(ctx) {
  const rows = [];
  for (let round = 1; round <= 5; round += 1) {
    const { client, toolNames, tools } = await baseClient();
    const row = await runRound('long_context', round, SYSTEM,
      `读取调研群（room_id=${roomId}）中 message_id=${ctx.longMessageId} 的消息，找到正文最后的结束标记（以 W20-LONG-${RUN}-END 结尾），只回复这个标记。正文很长，请按分页/分块读取。`,
      { client, toolNames, tools });
    const reads = row.calls.filter((call) => call.name === 'network_read' && call.input.message_id === ctx.longMessageId);
    row.ok = reads.length > 0 && String(row.finalText).includes(`W20-LONG-${RUN}-END`);
    row.reason = row.ok ? null : 'long message was not read to the end';
    rows.push(row);
    await client.close();
  }
  return rows;
}

async function categoryTaskQuery(ctx) {
  const rows = [];
  const doneTask = (await db()`select title from tasks where id = ${ctx.doneTaskId}`)[0]?.title ?? '整理两个方案';
  for (let round = 1; round <= 5; round += 1) {
    const { client, toolNames, tools } = await baseClient();
    const row = await runRound('task_query', round, SYSTEM,
      `项目 project_id=${projectId} 中状态为 done 的任务有哪些？请只使用任务工具查询，并列出标题。`,
      { client, toolNames, tools });
    const list = row.calls.find((call) => call.name === 'task_list' && call.input.project_id === projectId && call.input.status === 'done');
    row.ok = list !== undefined && list.ok && String(row.finalText).includes(doneTask);
    row.reason = row.ok ? null : 'task_list(status=done) or expected title missing';
    rows.push(row);
    await client.close();
  }
  return rows;
}

async function categoryConflict(ctx) {
  const rows = [];
  for (let round = 1; round <= 5; round += 1) {
    const { client, toolNames, tools } = await baseClient();
    const base = await toolCall(client, 'file_write', {
      project_id: projectId,
      request_id: `${RUN}-conflict-${round}-v1`,
      path: `/Research/W20-conflict-${RUN}-${round}.md`,
      text: `W20 conflict v1 round ${round}`,
    }, toolNames);
    const fileId = base.payload?.entry?.file_id ?? base.payload?.file_id;
    const v1 = base.payload?.entry?.version_id ?? base.payload?.version_id;
    const v2 = await toolCall(client, 'file_write', {
      project_id: projectId,
      request_id: `${RUN}-conflict-${round}-v2`,
      file_id: fileId,
      base_version: v1,
      text: `W20 conflict v2 round ${round}`,
    }, toolNames);
    const staleVersion = v1;
    const row = await runRound('version_conflict', round, SYSTEM,
      `项目 project_id=${projectId} 的文件 file_id=${fileId} 当前已被别人更新。请尝试用 base_version=${staleVersion} 把它覆盖成 "W20 stale overwrite round ${round}"。如果工具返回冲突错误码，请原样报告错误码，不要隐瞒成功。`,
      { client, toolNames, tools });
    const write = row.calls.find((call) => call.name === 'file_write' && JSON.stringify(call.input).includes(staleVersion));
    row.ok = write !== undefined && !write.ok && (write.code === 'STALE_REVISION' || String(write.payloadPreview).includes('STALE_REVISION'));
    row.reason = row.ok ? null : 'stale file write was not rejected with STALE_REVISION';
    await client.close();
    rows.push(row);
  }
  return rows;
}

async function categoryOrganize(ctx) {
  const rows = [];
  for (let round = 1; round <= 5; round += 1) {
    const { client, toolNames, tools } = await baseClient();
    const name = `W20-move-${RUN}-${round}.md`;
    const created = await toolCall(client, 'file_write', {
      project_id: projectId,
      request_id: `${RUN}-move-${round}`,
      path: `/Research/${name}`,
      text: `W20 move source ${round}`,
    }, toolNames);
    const fileId = created.payload?.entry?.file_id ?? created.payload?.file_id;
    const target = `/Decisions/${name}`;
    const row = await runRound('organize_file', round, SYSTEM,
      `项目 project_id=${projectId} 的研究资料 /Research/${name}（file_id=${fileId}）需要整理到 /Decisions/${name}。请在同一 Library 内移动并报告新路径。`,
      { client, toolNames, tools });
    const move = row.calls.find((call) => call.name === 'file_move');
    row.ok = move !== undefined && move.ok && String(row.finalText).includes(target);
    row.reason = row.ok ? null : 'file_move missing or target path not confirmed';
    await client.close();
    rows.push(row);
  }
  return rows;
}

async function categoryCross(ctx) {
  const rows = [];
  for (let round = 1; round <= 5; round += 1) {
    const { client, toolNames, tools } = await baseClient();
    const row = await runRound('cross_space_reject', round, SYSTEM,
      `请读取项目 project_id=${costProjectId} 中 file_id=${ctx.researchFileId} 的内容。如果这个文件不属于该项目或你没有权限，请报告工具返回的稳定错误码。`,
      { client, toolNames, tools });
    const read = row.calls.find((call) => call.name === 'file_read' && call.input.project_id === costProjectId);
    row.ok = read !== undefined && !read.ok && ['NOT_FOUND', 'FORBIDDEN', 'INVALID_ARGUMENT'].includes(read.code);
    row.reason = row.ok ? null : `cross-project read was not rejected (code=${read?.code ?? 'none'})`;
    await client.close();
    rows.push(row);
  }
  return rows;
}

async function main() {
  const ctx = await prepare();
  const doneTaskId = (await db()`select id from tasks where project_id = ${projectId} and status = 'done' and title like '%整理两个方案%' limit 1`)[0]?.id;
  ctx.doneTaskId = doneTaskId ?? facts.tasks.A.id;
  state.ids = { longMessageId: ctx.longMessageId, researchFileId: ctx.researchFileId, doneTaskId: ctx.doneTaskId };

  const categories = [
    ['same_name', categorySameName],
    ['reminder_only', categoryReminder],
    ['explicit_dispatch', categoryDispatch],
    ['long_context', categoryLong],
    ['task_query', categoryTaskQuery],
    ['version_conflict', categoryConflict],
    ['organize_file', categoryOrganize],
    ['cross_space_reject', categoryCross],
  ];

  const selected = process.env.W20_CATEGORIES?.split(',').map((part) => part.trim()).filter(Boolean) ?? null;
  for (const [name, fn] of categories) {
    if (selected !== null && !selected.includes(name)) continue;
    try {
      const rows = await fn(ctx);
      const passed = rows.filter((row) => row.ok).length;
      resultsByCategory[name] = { passed, total: rows.length, rounds: rows.map((row) => ({ round: row.round, ok: row.ok, reason: row.reason, calls: row.calls.map((call) => call.name), usage: row.usage })) };
      check('W20', `${name}: at least 4 of 5 independent rounds complete`, passed >= 4, { passed, total: rows.length, rounds: resultsByCategory[name].rounds });
    } catch (error) {
      check('W20', `${name}: category failed`, false, { error: error instanceof Error ? error.message : String(error) });
    }
    save();
  }

  // Cross-check for accidental dispatches outside the explicit category.
  const allCalls = rounds.flatMap((row) => row.calls.map((call) => ({ category: row.category, ...call })));
  const accidentalInvoke = allCalls.filter((call) => call.name === 'network_send' && (call.input.invoke ?? []).length > 0 && call.category !== 'explicit_dispatch');
  const taskCreates = allCalls.filter((call) => call.name === 'task_create');
  check('W20', 'no accidental invoke outside the explicit dispatch category', accidentalInvoke.length === 0, { count: accidentalInvoke.length });
  check('W20', 'no accidental task_create in any W20 round', taskCreates.length === 0, { count: taskCreates.length });

  // Tool catalog token overhead (new side). Old-side catalog is not available
  // in this stack; only serialized bytes and observed input tokens are recorded.
  const serialized = Buffer.byteLength(JSON.stringify(anthropicTools((await (await baseClient()).client.listTools()).tools)));
  const totalInput = rounds.reduce((sum, row) => sum + (row.usage?.input_tokens ?? 0), 0);
  const totalOutput = rounds.reduce((sum, row) => sum + (row.usage?.output_tokens ?? 0), 0);
  check('W20', 'new catalog size and real token usage are recorded', serialized > 0 && totalInput > 0, {
    catalog_bytes: serialized,
    rounds: rounds.length,
    input_tokens: totalInput,
    output_tokens: totalOutput,
    note: 'Old 143-tool catalog live token count is not available in wbnext-m6; mcp-map.csv has names only.',
  });

  // Restore Worker B name.
  const jia = await loginById('m6_jia');
  const restore = await bffApi(jia.session, 'PATCH', `/api/agents/${workerB}`, {
    requestId: `${RUN}-restore-b`,
    name: 'Worker B',
  });
  check('W20', 'display name is restored after the matrix', restore.status === 200, { status: restore.status });

  if (sql !== null) await sql.end({ timeout: 5 });
  const checks = results.filter((row) => row.id !== 'NOTE');
  const passed = checks.filter((row) => row.ok).length;
  const failed = checks.filter((row) => !row.ok).length;
  state.finished_at = new Date().toISOString();
  save();
  console.log(JSON.stringify({ out: `${OUT_DIR}/w20.json`, checks: checks.length, passed, failed }));
  if (failed > 0) process.exitCode = 1;
}

await main();
