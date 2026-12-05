#!/usr/bin/env bun
/**
 * M4-02e/f real-stack acceptance.
 *
 * Runs on the target host. It creates one human web session row for the demo
 * user, drives the real HTTP API, uses the real deepseek-v4-flash Swarm session,
 * and asserts Board/Network/Coordinator rows. Tokens and secrets are read from
 * 0600 env files and never printed or written to evidence.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const APP_BASE = process.env.APP_BASE ?? 'http://127.0.0.1:18090';
const SWARM_BASE = process.env.SWARM_BASE ?? 'http://127.0.0.1:18084';
const RUNTIME_DIR = process.env.RUNTIME_DIR ?? '/opt/webots-next-runtime';
const APP_CONTAINER = process.env.APP_CONTAINER ?? 'wbnext-m1-app-1';
const ORG_ID = 'mbprd6p0bkvy';
const SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
];

type Json = Record<string, unknown>;
interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: unknown;
}

const checks: Check[] = [];
const evidence: Json = {};

function check(name: string, ok: boolean, detail?: unknown): void {
  checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
}

function readEnv(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  const text = readFileSync(path, 'utf8');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^['"]|['"]$/g, '');
    values[key] = value;
  }
  return values;
}

function required<T>(value: T | undefined | null, name: string): T {
  if (value === undefined || value === null || value === '') throw new Error(`${name} is required`);
  return value;
}

const appSecrets = readEnv(`${RUNTIME_DIR}/app-secrets.env`);
const swarmEnv = readEnv(`${RUNTIME_DIR}/swarm/swarm.env`);
const migrateEnv = readEnv(`${RUNTIME_DIR}/runtime-migrate.env`);
const webUserEnv = readEnv(`${RUNTIME_DIR}/logto-web-user.env`);
const networkEnv = readEnv(`${RUNTIME_DIR}/network-test.env`);

const tokenSecret = required(appSecrets.COORDINATOR_TOKEN_SECRET, 'COORDINATOR_TOKEN_SECRET');
const swarmKey = required(swarmEnv.SWARM_API_KEY, 'SWARM_API_KEY');
const databaseUrl = required(migrateEnv.DATABASE_URL, 'DATABASE_URL');

function dockerPostgresUrl(url: string): string {
  const process = Bun.spawnSync([
    'docker',
    'inspect',
    'wbnext-m1-postgres-1',
    '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
  ]);
  const ip = process.stdout.toString().trim().split(/\s+/)[0];
  if (ip === undefined) throw new Error('postgres container IP is unavailable');
  return url.replace(/@postgres:5432\//, `@${ip}:5432/`);
}

const sql = postgres(dockerPostgresUrl(databaseUrl), {
  max: 4,
  connection: { search_path: 'webots,public', application_name: 'm4-02ef-acceptance' },
});

const runId = randomBytes(6).toString('hex');
const nonce = `m4-02ef-${runId}`;
const startedAt = new Date(Date.now() - 2000).toISOString().replace('Z', 'Z');

interface ApiResponse {
  readonly status: number;
  readonly body: Json;
}

let sessionCookie = '';
let csrfToken = '';

async function api(method: string, path: string, body?: unknown): Promise<ApiResponse> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    cookie: sessionCookie,
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['x-csrf-token'] = csrfToken;
  const response = await fetch(`${APP_BASE}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown = {};
  try {
    parsed = text.length === 0 ? {} : JSON.parse(text);
  } catch {
    parsed = { raw: text.slice(0, 200) };
  }
  return { status: response.status, body: parsed as Json };
}

interface McpResponse {
  readonly status: number;
  readonly isError: boolean;
  readonly payload: unknown;
  readonly text: string;
}

async function mcp(
  token: string | null,
  method: string,
  params: unknown,
): Promise<McpResponse> {
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
  };
  const callName = asRecord(params)?.name;
  if (typeof callName === 'string') headers['mcp-name'] = callName;
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${APP_BASE}/mcp/coordinator`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: randomBytes(8).toString('hex'),
      method,
      params: {
        ...(params as object),
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'm4-02ef', version: '0.1.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text.length === 0 ? null : JSON.parse(text);
  } catch {
    payload = null;
  }
  const result = asRecord(asRecord(payload)?.result);
  const content = Array.isArray(result?.content) ? result.content : [];
  const first = asRecord(content[0]);
  const resultText = typeof first?.text === 'string' ? first.text : '';
  return {
    status: response.status,
    isError: result?.isError === true,
    payload,
    text: resultText,
  };
}

async function tool(token: string, name: string, args: Json): Promise<Json> {
  const response = await mcp(token, 'tools/call', { name, arguments: args });
  if (response.status !== 200) {
    return { http_status: response.status };
  }
  try {
    return (response.text.length === 0 ? {} : JSON.parse(response.text)) as Json;
  } catch {
    return { raw: response.text.slice(0, 200) };
  }
}

function mintToken(binding: Json): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    v: 1,
    b: binding.id,
    c: binding.coordinatorUserId,
    p: binding.projectId,
    r: binding.requestingUserId,
    o: binding.organizationId,
    iat: now,
    exp: now + 3600,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signingInput = `wbc1.${payload}`;
  const key = createHmac('sha256', Buffer.from(tokenSecret, 'utf8'))
    .update('coordinator-token')
    .digest();
  const signature = createHmac('sha256', key).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

async function swarmGet(path: string): Promise<unknown> {
  const response = await fetch(`${SWARM_BASE}${path}`, {
    headers: { authorization: `Bearer ${swarmKey}`, accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Swarm GET ${path} -> ${response.status}`);
  return response.json();
}

function asRecord(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function findValue(value: unknown, key: string): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return findValue(JSON.parse(trimmed), key);
      } catch {
        return null;
      }
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findValue(entry, key);
      if (found !== null) return found;
    }
    return null;
  }
  const record = asRecord(value);
  if (record === null) return null;
  const direct = record[key];
  if (typeof direct === 'string') return direct;
  for (const entry of Object.values(record)) {
    const found = findValue(entry, key);
    if (found !== null) return found;
  }
  return null;
}

function itemText(item: Json): string {
  const content = Array.isArray(item.content) ? item.content : [];
  return content
    .map((entry) => {
      const block = asRecord(entry);
      return typeof block?.text === 'string' ? block.text : '';
    })
    .join('');
}

async function waitForRun(
  projectId: string,
  runIdValue: string,
  terminal: readonly string[],
  timeoutMs: number,
): Promise<Json> {
  const deadline = Date.now() + timeoutMs;
  let last: Json = {};
  while (Date.now() < deadline) {
    const response = await api(
      'GET',
      `/api/projects/${projectId}/coordinator/runs/${runIdValue}`,
    );
    last = asRecord(response.body.run) ?? {};
    if (terminal.includes(String(last.status))) return last;
    await Bun.sleep(750);
  }
  return last;
}

async function waitForRunning(
  projectId: string,
  runIdValue: string,
  timeoutMs: number,
): Promise<Json> {
  const deadline = Date.now() + timeoutMs;
  let last: Json = {};
  while (Date.now() < deadline) {
    const response = await api(
      'GET',
      `/api/projects/${projectId}/coordinator/runs/${runIdValue}`,
    );
    last = asRecord(response.body.run) ?? {};
    if (last.status === 'running' || last.swarmInputId !== null) return last;
    if (['succeeded', 'failed', 'cancelled'].includes(String(last.status))) return last;
    await Bun.sleep(300);
  }
  return last;
}

async function waitHealthy(): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${APP_BASE}/healthz`);
      if (response.ok) {
        const ready = await fetch(`${APP_BASE}/readyz`);
        if (ready.ok) return true;
      }
    } catch {
      // still restarting
    }
    await Bun.sleep(1000);
  }
  return false;
}

async function submitRun(projectId: string, key: string, text: string): Promise<ApiResponse> {
  return api('POST', `/api/projects/${projectId}/coordinator/messages`, {
    request_key: key,
    body: text,
  });
}

function taskPrompt(title: string, assignee: string, runKey: string): string {
  return [
    'Create exactly one project task. Do not create more than one task.',
    `Task title: ${title}`,
    'Description: M4-02e/f real coordinator acceptance task.',
    `Assignee user id: ${assignee}`,
    'Todos: "确认需求", "提交结果"',
    `Use task_create request_id "${runKey}-task" and the project_id from the workflow header.`,
    `After creating it, send the receipt with network_send and include the task title and task id.`,
    'Do not invoke the assignee from network_send; task_create already created the assignment delivery.',
  ].join('\n');
}

async function main(): Promise<void> {
  const humanRow = (await sql`
    select u.id
    from identity_bindings b
    join users u on u.id = b.user_id
    where b.subject = ${required(webUserEnv.LOGTO_WEB_USER_ID, 'LOGTO_WEB_USER_ID')}
      and b.binding_type = 'oidc_user'
      and b.revoked_at is null
    limit 1
  `) as { id: string }[];
  const human1 = humanRow[0]?.id;
  if (human1 === undefined) throw new Error('demo human user is not provisioned');

  const agentRow = (await sql`
    select u.id
    from identity_bindings b
    join users u on u.id = b.user_id
    where b.subject = ${required(networkEnv.TEST_LOGTO_AGENT_B_ID, 'TEST_LOGTO_AGENT_B_ID')}
      and b.binding_type = 'm2m_app'
      and b.revoked_at is null
    limit 1
  `) as { id: string }[];
  const agentB = agentRow[0]?.id;
  if (agentB === undefined) throw new Error('Agent B is not provisioned');

  const inserted = (await sql`
    insert into web_sessions (
      user_id, active_organization_id, refresh_token_enc, scopes, expires_at
    ) values (
      ${human1}, ${ORG_ID}, decode('', 'hex'), ${[...SCOPES]},
      now() + interval '3 hours'
    )
    returning id
  `) as { id: string }[];
  const sessionId = inserted[0]?.id;
  if (sessionId === undefined) throw new Error('web session insert failed');
  csrfToken = randomBytes(16).toString('hex');
  sessionCookie = `webots_session=${sessionId}; webots_csrf=${csrfToken}`;

  try {
    const projectResponse = await api('POST', '/api/projects', {
      requestId: `${nonce}-project`,
      name: `M4-02ef Coordinator ${runId}`,
      memberUserIds: [agentB],
      createGroup: { title: `M4-02ef Room ${runId}`, memberUserIds: [agentB] },
    });
    const projectDetail = asRecord(projectResponse.body.project);
    const project = asRecord(projectDetail?.project);
    const projectId = String(project?.id ?? '');
    check('project created with a linked project room', projectResponse.status === 201 && projectId.length > 0, {
      status: projectResponse.status,
      project_id: projectId,
    });

    const secondProject = await api('POST', '/api/projects', {
      requestId: `${nonce}-project-2`,
      name: `M4-02ef Other ${runId}`,
    });
    const secondId = String(
      asRecord(asRecord(asRecord(secondProject.body.project)?.project))?.id ?? '',
    );

    const mainKey = `${nonce}-main`;
    const firstSubmit = await submitRun(
      projectId,
      mainKey,
      taskPrompt(`M4-02ef Task ${runId}`, agentB, mainKey),
    );
    const firstRun = asRecord(firstSubmit.body.run);
    const binding = asRecord(firstSubmit.body.binding);
    const firstRunId = String(firstRun?.id ?? '');
    const bindingId = String(binding?.id ?? '');
    const coordinatorUserId = String(binding?.coordinatorUserId ?? '');
    const directRoomId = String(binding?.directRoomId ?? '');
    check(
      'binding is active and uses exactly one coordinator logical id',
      firstSubmit.status === 202 &&
        binding?.status === 'active' &&
        String(binding?.swarmLogicalId) === `coordinator-${bindingId}`,
      { status: firstSubmit.status, binding_id: bindingId },
    );

    const mainRun = await waitForRun(projectId, firstRunId, ['succeeded', 'failed', 'cancelled'], 180_000);
    check('real model run succeeded', mainRun.status === 'succeeded', {
      status: mainRun.status,
      error_class: mainRun.errorClass,
      error_code: mainRun.errorCode,
    });

    const itemsPayload = asRecord(
      await swarmGet(`/v1/agents/sessions/${binding?.swarmLogicalId}/items?limit=200&order=asc`),
    );
    const items = Array.isArray(itemsPayload?.data) ? (itemsPayload.data as Json[]) : [];
    const calls = items.filter((item) => item.type === 'function_call');
    const outputs = new Map<string, Json>();
    for (const item of items) {
      if (item.type === 'function_call_output' && typeof item.call_id === 'string') {
        outputs.set(item.call_id, item);
      }
    }
    const toolNames = calls
      .map((call) => String(call.name ?? ''))
      .filter((name) => name.length > 0);
    const called = (suffix: string): boolean => toolNames.some((name) => name.endsWith(suffix));
    check('tool loop called network_me, task_list, task_create and network_send', [
      'network_me',
      'task_list',
      'task_create',
      'network_send',
    ].every(called), { tool_names: toolNames });

    const networkMeCall = calls.find((call) => String(call.name ?? '').endsWith('network_me'));
    const networkMeOutput = networkMeCall === undefined
      ? null
      : outputs.get(String(networkMeCall.call_id ?? ''));
    const networkMeUserId =
      networkMeOutput === undefined ? null : findValue(networkMeOutput.output, 'user_id');
    check('network_me returned the Coordinator identity', networkMeUserId === coordinatorUserId, {
      coordinator_user_id: coordinatorUserId,
      network_me_user_id: networkMeUserId,
    });

    const taskTitle = `M4-02ef Task ${runId}`;
    const tasks = (await sql`
      select id, title, status, assignee_user_id
      from tasks
      where project_id = ${projectId} and title = ${taskTitle}
    `) as { id: string; title: string; status: string; assignee_user_id: string | null }[];
    const task = tasks[0];
    check('task_create produced one Board task with the explicit assignee', tasks.length === 1 && task?.assignee_user_id === agentB, {
      task_count: tasks.length,
      assignee_ok: task?.assignee_user_id === agentB,
    });

    const todos = task === undefined
      ? []
      : ((await sql`select title from todos where task_id = ${task.id} order by sort_key, id`) as { title: string }[]);
    check('task has the two requested Todos', todos.length === 2, {
      todo_count: todos.length,
      titles: todos.map((todo) => todo.title),
    });

    const deliveries = task === undefined
      ? []
      : ((await sql`
          select id, status, recipient_user_id, dedupe_key
          from deliveries
          where origin_kind = 'task_assignment' and origin_id = ${task.id}
        `) as Json[]);
    check(
      'exactly one task_assignment Delivery was created for the assignee',
      deliveries.length === 1 && deliveries[0]?.recipient_user_id === agentB,
      { delivery_count: deliveries.length, status: deliveries[0]?.status },
    );

    const receipts = (await sql`
      select id, body, room_seq
      from messages
      where room_id = ${directRoomId}
        and sender_user_id = ${coordinatorUserId}
      order by room_seq desc
      limit 5
    `) as { id: string; body: string; room_seq: string }[];
    const receipt = receipts.find((message) => message.body.includes(taskTitle));
    check('Coordinator sent a network_send receipt to the direct room', receipt !== undefined, {
      receipt_count: receipts.length,
      message_id: receipt?.id,
    });

    const messageEvents = receipt === undefined
      ? []
      : ((await sql`
          select type, actor_user_id, on_behalf_of_user_id
          from events
          where entity_type = 'message' and entity_id = ${receipt.id}
        `) as Json[]);
    check(
      'message event records actor=Coordinator and on_behalf_of=requester',
      messageEvents.some(
        (event) =>
          event.actor_user_id === coordinatorUserId &&
          event.on_behalf_of_user_id === human1,
      ),
      { events: messageEvents.map((event) => event.type) },
    );

    const taskEvents = task === undefined
      ? []
      : ((await sql`
          select type, actor_user_id, on_behalf_of_user_id
          from events
          where entity_type = 'task' and entity_id = ${task.id}
        `) as Json[]);
    check(
      'task event records actor=Coordinator and on_behalf_of=requester',
      taskEvents.some(
        (event) =>
          event.type === 'board.task.created' &&
          event.actor_user_id === coordinatorUserId &&
          event.on_behalf_of_user_id === human1,
      ),
      { events: taskEvents.map((event) => event.type) },
    );

    const replay = await submitRun(projectId, mainKey, 'this body must not be used on replay');
    const replayRun = asRecord(replay.body.run);
    const replayTasks = (await sql`
      select count(*)::int as count from tasks where project_id = ${projectId} and title = ${taskTitle}
    `) as { count: number }[];
    const replayDeliveries = task === undefined
      ? [{ count: 0 } as { count: number }]
      : ((await sql`
          select count(*)::int as count from deliveries
          where origin_kind = 'task_assignment' and origin_id = ${task.id}
        `) as { count: number }[]);
    check(
      'same request_key replays the same run and keeps task/delivery counts at one',
      replay.status === 200 &&
        replayRun?.id === firstRunId &&
        replayTasks[0]?.count === 1 &&
        replayDeliveries[0]?.count === 1,
      { status: replay.status, run_id: replayRun?.id, task_count: replayTasks[0]?.count },
    );

    const recoveryKey = `${nonce}-recovery`;
    const recoverySubmit = await submitRun(
      projectId,
      recoveryKey,
      taskPrompt(`M4-02ef Recovery ${runId}`, agentB, recoveryKey),
    );
    const recoveryRunId = String(asRecord(recoverySubmit.body.run)?.id ?? '');
    const concurrent = await submitRun(
      projectId,
      `${nonce}-concurrent`,
      'This second run must be rejected while the first is active.',
    );
    check('a second concurrent run for the same binding is rejected with 409', concurrent.status === 409, {
      status: concurrent.status,
      code: asRecord(concurrent.body.error)?.code,
    });

    const running = await waitForRunning(projectId, recoveryRunId, 60_000);
    const restart = Bun.spawnSync(['docker', 'restart', APP_CONTAINER]);
    const healthy = restart.exitCode === 0 && (await waitHealthy());
    check('app restarted and became healthy with the run non-terminal', healthy && !['succeeded', 'failed', 'cancelled'].includes(String(running.status)), {
      restart_exit: restart.exitCode,
      status_before_restart: running.status,
      swarm_input_id: running.swarmInputId,
    });

    const recovered = await waitForRun(
      projectId,
      recoveryRunId,
      ['succeeded', 'failed', 'cancelled'],
      180_000,
    );
    const recoveredTasks = (await sql`
      select id from tasks where project_id = ${projectId} and title = ${`M4-02ef Recovery ${runId}`}
    `) as { id: string }[];
    const recoveredDeliveries = recoveredTasks[0] === undefined
      ? []
      : ((await sql`
          select id from deliveries
          where origin_kind = 'task_assignment' and origin_id = ${recoveredTasks[0].id}
        `) as Json[]);
    check(
      'run recovered after app restart without duplicate task or delivery',
      recovered.status === 'succeeded' &&
        recoveredTasks.length === 1 &&
        recoveredDeliveries.length === 1,
      {
        status: recovered.status,
        task_count: recoveredTasks.length,
        delivery_count: recoveredDeliveries.length,
      },
    );

    const cancelKey = `${nonce}-cancel`;
    const cancelSubmit = await submitRun(
      projectId,
      cancelKey,
      'Read-only check: call network_me, then network_rooms, then network_inbox. Do not create or update any task or file. Then answer briefly.',
    );
    const cancelRunId = String(asRecord(cancelSubmit.body.run)?.id ?? '');
    const cancelBefore = await waitForRunning(projectId, cancelRunId, 30_000);
    const cancelResponse = await api(
      'POST',
      `/api/projects/${projectId}/coordinator/runs/${cancelRunId}/cancel`,
      { cancel_reason: 'm4-02ef acceptance cancel' },
    );
    const cancelled = await waitForRun(projectId, cancelRunId, ['cancelled', 'failed', 'succeeded'], 60_000);
    check(
      'cancel request reaches the Swarm controller and ends in cancelled',
      cancelResponse.status === 200 &&
        cancelled.status === 'cancelled' &&
        Number(cancelled.cancelAttempts) >= 1,
      {
        status_before_cancel: cancelBefore.status,
        final_status: cancelled.status,
        cancel_attempts: cancelled.cancelAttempts,
        last_confirmed_event: cancelled.lastConfirmedEvent,
      },
    );

    const retryResponse = await api(
      'POST',
      `/api/projects/${projectId}/coordinator/runs/${cancelRunId}/retry`,
      {},
    );
    const retriedRun = asRecord(retryResponse.body.run);
    const retriedRunId = String(retriedRun?.id ?? '');
    const retried = await waitForRun(
      projectId,
      retriedRunId,
      ['succeeded', 'failed', 'cancelled'],
      120_000,
    );
    const projectTaskCount = (await sql`
      select count(*)::int as count from tasks where project_id = ${projectId}
    `) as { count: number }[];
    check(
      'retry creates a new linked run without duplicating the cancelled request',
      retryResponse.status === 202 &&
        retriedRun?.retryOfRunId === cancelRunId &&
        retriedRun?.id !== cancelRunId &&
        retried.status === 'succeeded' &&
        projectTaskCount[0]?.count === 2,
      {
        status: retryResponse.status,
        retry_of_run_id: retriedRun?.retryOfRunId,
        final_status: retried.status,
        project_task_count: projectTaskCount[0]?.count,
      },
    );

    const fullToken = mintToken(binding ?? {});
    const list = await mcp(fullToken, 'tools/list', {});
    const listed = asRecord(asRecord(list.payload)?.result);
    const toolList = Array.isArray(listed?.tools) ? listed.tools : [];
    const names = toolList.map((tool) => String(asRecord(tool)?.name ?? ''));
    check('a full binding token sees exactly 17 tools', list.status === 200 && names.length === 17, {
      count: names.length,
      tool_names: names,
    });

    const otherProjectTaskList = await tool(fullToken, 'task_list', { project_id: secondId });
    check(
      'a cross-project tool parameter returns FORBIDDEN',
      asRecord(otherProjectTaskList.error)?.code === 'FORBIDDEN',
      { project_id: secondId, code: asRecord(otherProjectTaskList.error)?.code },
    );

    const coordinatorRoleRows = (await sql`
      select role from project_members
      where project_id = ${projectId} and user_id = ${coordinatorUserId} and removed_at is null
    `) as { role: string }[];
    await sql`
      update project_members set role = 'viewer'
      where project_id = ${projectId} and user_id = ${coordinatorUserId} and removed_at is null
    `;
    const viewerToken = mintToken(binding ?? {});
    const viewerList = await mcp(viewerToken, 'tools/list', {});
    const viewerTools = asRecord(asRecord(viewerList.payload)?.result)?.tools;
    const viewerNames = Array.isArray(viewerTools)
      ? viewerTools.map((tool) => String(asRecord(tool)?.name ?? ''))
      : [];
    await sql`
      update project_members set role = ${coordinatorRoleRows[0]?.role ?? 'member'}
      where project_id = ${projectId} and user_id = ${coordinatorUserId} and removed_at is null
    `;
    check('a viewer-effective token sees exactly 11 read-only tools', viewerList.status === 200 && viewerNames.length === 11, {
      count: viewerNames.length,
    });

    await sql`
      update coordinator_bindings
      set status = 'paused', paused_at = now(), updated_at = now()
      where id = ${bindingId}
    `;
    const paused = await mcp(fullToken, 'tools/call', { name: 'network_me', arguments: {} });
    await sql`
      update coordinator_bindings
      set status = 'active', paused_at = null, paused_reason = null, updated_at = now()
      where id = ${bindingId}
    `;
    check('a paused binding token is rejected with 403', paused.status === 403, { status: paused.status });

    const projectRoomIds = (await sql`
      select room_id from project_rooms where project_id = ${projectId}
    `) as { room_id: string }[];
    const roomIds = projectRoomIds.map((row) => row.room_id);
    const coordinatorRoleForRemoval = (await sql`
      select role from project_members
      where project_id = ${projectId} and user_id = ${coordinatorUserId} and removed_at is null
    `) as { role: string }[];
    await sql`
      update project_members set role = 'owner'
      where project_id = ${projectId} and user_id = ${coordinatorUserId} and removed_at is null
    `;
    await sql`
      update room_memberships set left_at = now()
      where user_id = ${human1} and room_id = any(${roomIds}::uuid[]) and left_at is null
    `;
    await sql`
      update project_members set removed_at = now()
      where project_id = ${projectId} and user_id = ${human1} and removed_at is null
    `;
    const removed = await mcp(fullToken, 'tools/call', { name: 'network_me', arguments: {} });
    await sql`
      update project_members set removed_at = null
      where project_id = ${projectId} and user_id = ${human1}
    `;
    await sql`
      update room_memberships set left_at = null
      where user_id = ${human1} and room_id = any(${roomIds}::uuid[])
    `;
    await sql`
      update project_members set role = ${coordinatorRoleForRemoval[0]?.role ?? 'member'}
      where project_id = ${projectId} and user_id = ${coordinatorUserId} and removed_at is null
    `;
    check('a removed requester is rejected with 403', removed.status === 403, { status: removed.status });

    const tampered = `${fullToken.slice(0, -4)}${fullToken.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`;
    const tamperedResponse = await mcp(tampered, 'tools/call', { name: 'network_me', arguments: {} });
    const missingResponse = await mcp(null, 'tools/call', { name: 'network_me', arguments: {} });
    check('tampered and missing tokens are rejected with 401', tamperedResponse.status === 401 && missingResponse.status === 401, {
      tampered: tamperedResponse.status,
      missing: missingResponse.status,
    });

    const process = Bun.spawnSync([
      'docker',
      'logs',
      '--since',
      startedAt,
      APP_CONTAINER,
    ]);
    const logs = `${process.stdout.toString()}\n${process.stderr.toString()}`;
    const authorized = logs
      .split('\n')
      .filter((line) => line.includes('mcp_coordinator_authorized'));
    check(
      'app logs show representative identities and never the capability token',
      authorized.length > 0 &&
        authorized.some((line) => line.includes(bindingId) && line.includes(human1)) &&
        !logs.includes(fullToken) &&
        !logs.includes(viewerToken),
      {
        authorized_events: authorized.length,
        token_in_log: logs.includes(fullToken),
      },
    );

    const sessionReady = logs
      .split('\n')
      .filter((line) => line.includes('coordinator_session_ready'));
    check(
      'session creation log shows model, coordinator MCP URL, environment none and 17 allowed tools',
      sessionReady.some(
        (line) =>
          line.includes('deepseek-v4-flash') &&
          line.includes('http://app:18090/mcp/coordinator') &&
          line.includes('"allowed_tools":17') &&
          line.includes('"environment":"none"'),
      ),
      { session_ready_events: sessionReady.length },
    );

    evidence.summary = {
      nonce,
      project_id: projectId,
      binding_id: bindingId,
      coordinator_user_id: coordinatorUserId,
      main_run_id: firstRunId,
      main_run_status: mainRun.status,
      recovery_run_id: recoveryRunId,
      recovery_status: recovered.status,
      cancel_run_id: cancelRunId,
      cancel_status: cancelled.status,
      task_id: task?.id,
      task_delivery_count: deliveries.length,
      tool_names: toolNames,
      tool_count_full: names.length,
      tool_count_viewer: viewerNames.length,
      authorized_log_events: authorized.length,
      checks: checks.map(({ name, ok }) => ({ name, ok })),
    };
  } finally {
    await sql`delete from web_sessions where id = ${sessionId}`;
    await sql.end({ timeout: 2 });
  }

  const failed = checks.filter((entry) => !entry.ok);
  console.log(
    JSON.stringify(
      {
        ok: failed.length === 0,
        total: checks.length,
        passed: checks.length - failed.length,
        failed: failed.map((entry) => entry.name),
        evidence,
      },
      null,
      2,
    ),
  );
  if (failed.length > 0) process.exitCode = 1;
}

await main();
