#!/usr/bin/env bun
/**
 * M5-13 fault matrix against the isolated V2 fixture.
 *
 * Fixture (created outside this script; see evidence README):
 *   - wbnext-m513-pg      one-off PostgreSQL 17 with a clone of the V2 schema
 *   - wbnext-m513-app     new app image on :18095, same Logto/ACD/Swarm credentials
 *   - tcp proxies         :18096 -> real ACD :18082, :18097 -> real Swarm :18084
 *
 * The script never stops the main app, main PostgreSQL/Logto, ACD, Swarm or the
 * old 8792 service. A proxy kill only makes the isolated app's dependency
 * unreachable; the real dependency stays up for other users.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createSwarmClient, SwarmError } from '@webots/peri-swarm';
import { FileStateStore, NetworkClient, emptyState, type StreamPage } from '@webots/sdk';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import postgres from 'postgres';
import { startWorker, waitForExit } from '../m4-02g/runtime.ts';

const ROOT = join(import.meta.dir, '../..');
const OUT = process.env.FAULTS_OUT ?? join(ROOT, 'evidence/m5/m5-12-13');
const APP = process.env.APP_BASE ?? 'http://127.0.0.1:18095';
const RUNTIME_DIR = process.env.RUNTIME_DIR ?? '/opt/webots-next-runtime';
const PG_CONTAINER = process.env.PG_CONTAINER ?? 'wbnext-m513-pg';
const PG_PORT = Number(process.env.PG_PORT ?? '55433');
const PROXY_HOST = process.env.PROXY_HOST ?? '172.17.0.1';
const ACD_PROXY_PORT = Number(process.env.ACD_PROXY_PORT ?? '18096');
const SWARM_PROXY_PORT = Number(process.env.SWARM_PROXY_PORT ?? '18097');
const PROJECT_ID = process.env.FAULT_PROJECT_ID ?? 'e5bb7df2-9774-46d9-b868-9b74080a574b';
const ROOM_ID = process.env.FAULT_ROOM_ID ?? '7f2ec7c3-fc4b-4841-959b-86d96544079b';
const AGENT_A = 'e8232878-b287-4594-9dbe-fe5fabe45b1b';
const TOKEN_ENDPOINT = 'http://127.0.0.1:18081/oidc/token';
const ORGANIZATION_ID = 'mbprd6p0bkvy';
const SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
] as const;
const WORKER_TIMEOUT_MS = 240_000;
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(2, 14);

interface Check {
  readonly id: string;
  readonly category: string;
  readonly assertion: string;
  readonly ok: boolean;
  readonly observed: unknown;
  readonly command: string;
  readonly recovery?: string;
}

const checks: Check[] = [];
const commands: string[] = [];
const proxies: { acd: Bun.Subprocess | null; swarm: Bun.Subprocess | null } = {
  acd: null,
  swarm: null,
};

function readEnvFile(content: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const index = line.indexOf('=');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    if (/^[A-Z0-9_]+$/.test(key)) values[key] = line.slice(index + 1).trim();
  }
  return values;
}

async function envFile(name: string): Promise<Record<string, string>> {
  return readEnvFile(await readFile(join(RUNTIME_DIR, name), 'utf8'));
}

function required<T>(value: T | undefined | null, name: string): T {
  if (value === undefined || value === null || value === '') throw new Error(`${name} is required`);
  return value;
}

function command(cmd: readonly string[]): string {
  return cmd.join(' ');
}

function run(cmd: readonly string[]): { code: number; stdout: string; stderr: string } {
  commands.push(command(cmd));
  const proc = Bun.spawnSync([...cmd], { stdout: 'pipe', stderr: 'pipe' });
  return {
    code: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

function check(
  id: string,
  category: string,
  assertion: string,
  ok: boolean,
  observed: unknown,
  cmd: string,
  recovery?: string,
): void {
  checks.push({ id, category, assertion, ok, observed, command: cmd, ...(recovery === undefined ? {} : { recovery }) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${assertion}`);
}

async function tokenFor(id: string, secret: string, resource: string): Promise<string> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: id,
      client_secret: secret,
      resource,
      organization_id: ORGANIZATION_ID,
      scope: SCOPES.join(' '),
    }),
  });
  const body = (await response.json()) as { access_token?: unknown };
  if (!response.ok || typeof body.access_token !== 'string') {
    throw new Error(`token endpoint returned ${response.status}`);
  }
  return body.access_token;
}

async function connectMcp(path: string, token: string, name: string): Promise<Client> {
  const client = new Client(
    { name, version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${APP}${path}`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function tool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; payload: Record<string, unknown> | null; code: string | null; message: string | null }> {
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.find((item) => item.type === 'text');
    const raw = text?.type === 'text' ? text.text : '';
    let payload: Record<string, unknown> | null = null;
    try {
      payload = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      payload = null;
    }
    const error = payload?.error;
    const record =
      typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : null;
    return {
      ok: result.isError !== true,
      payload,
      code: typeof record?.code === 'string' ? record.code : null,
      message: typeof record?.message === 'string' ? record.message : null,
    };
  } catch (error) {
    const record = error as { code?: unknown; message?: unknown };
    return {
      ok: false,
      payload: null,
      code:
        typeof record.code === 'string'
          ? record.code
          : typeof record.code === 'number'
            ? String(record.code)
            : null,
      message: typeof record.message === 'string' ? record.message : String(error),
    };
  }
}

async function rawMcp(
  token: string,
  method: string,
  params: Record<string, unknown>,
  mcpMethod: string,
  mcpName: string,
): Promise<{ status: number; body: Record<string, unknown> | null; text: string }> {
  const response = await fetch(`${APP}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': mcpMethod,
      'mcp-name': mcpName,
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method,
      params: {
        ...params,
        _meta: {
          'io.protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'm5-13-fault', version: '0.1.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  const text = await response.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
}

async function waitFor(
  fn: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 250,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await Bun.sleep(intervalMs);
  }
  return false;
}

async function httpJson(
  path: string,
  headers: Record<string, string> = {},
  method = 'GET',
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> | null; text: string }> {
  const response = await fetch(`${APP}${path}`, {
    method,
    headers: { accept: 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, text };
}

async function startProxy(
  port: number,
  targetPort: number,
  blackhole: boolean,
): Promise<Bun.Subprocess> {
  const proc = Bun.spawn({
    cmd: ['bun', join(ROOT, 'scripts/m5/m5-12-13/tcp-proxy.ts')],
    cwd: ROOT,
    env: {
      ...process.env,
      PROXY_HOST,
      PROXY_PORT: String(port),
      PROXY_TARGET_HOST: '127.0.0.1',
      PROXY_TARGET_PORT: String(targetPort),
      ...(blackhole ? { PROXY_BLACKHOLE: '1' } : {}),
    },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  if (!blackhole) {
    const ready = await waitFor(
      async () => {
        try {
          const response = await fetch(`http://${PROXY_HOST}:${port}/healthz`);
          await response.body?.cancel();
          return response.ok;
        } catch {
          return false;
        }
      },
      5_000,
    );
    if (!ready) throw new Error(`proxy :${port} did not become ready`);
  } else {
    await Bun.sleep(300);
  }
  return proc;
}

async function stopProxy(proc: Bun.Subprocess | null): Promise<void> {
  if (proc === null) return;
  proc.kill('SIGTERM');
  await Promise.race([proc.exited, Bun.sleep(2_000)]);
}

function eventType(record: Record<string, unknown>): string | null {
  return typeof record.event === 'string' ? record.event : null;
}

function parseEvents(text: string): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    try {
      events.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // Ignore non-JSON output.
    }
  }
  return events;
}

async function deliveryForTask(
  sql: postgres.Sql,
  taskId: string,
): Promise<{
  id: string;
  status: string;
  attempt: number;
  claim_id: string | null;
  last_error: string | null;
} | null> {
  const rows = (await sql`
    select id, status, attempt, claim_id, last_error
    from deliveries
    where origin_id = ${taskId} and origin_kind = 'task_assignment'
    order by created_at desc
    limit 1
  `) as unknown as {
    id: string;
    status: string;
    attempt: number;
    claim_id: string | null;
    last_error: string | null;
  }[];
  return rows[0] ?? null;
}

async function retryDelivery(
  token: string,
  deliveryId: string,
  attempt: number,
  claimId: string,
): Promise<{ status: number; text: string }> {
  const response = await fetch(`${APP}/api/network/deliveries/${deliveryId}/retry`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ attempt, claimId }),
  });
  return { status: response.status, text: await response.text() };
}

async function workerStateForAgent(sql: postgres.Sql): Promise<{
  deviceId: string;
  bindingId: string;
}> {
  const rows = (await sql`
    select d.id as device_id, b.id as binding_id
    from devices d
    join device_bindings b on b.device_id = d.id and b.status = 'active'
    where d.owner_user_id = ${AGENT_A} and d.status = 'active'
    order by d.created_at desc
    limit 1
  `) as unknown as { device_id: string; binding_id: string }[];
  const row = rows[0];
  if (row === undefined) throw new Error('no active Agent A device');
  return { deviceId: row.device_id, bindingId: row.binding_id };
}

async function runWorkerScenario(options: {
  readonly label: string;
  readonly swarmUrl: string;
  readonly model: string;
  readonly deliveryId: string;
  readonly statePath: string;
  readonly runsPath: string;
  readonly swarmKey: string;
  readonly tokenEndpoint: string;
  readonly resource: string;
  readonly appId: string;
  readonly appSecret: string;
}): Promise<{
  exit: number | null;
  logPath: string;
  events: Record<string, unknown>[];
  failed: Record<string, unknown> | null;
  completed: Record<string, unknown> | null;
  sessionReady: Record<string, unknown> | null;
}> {
  const logPath = join(OUT, `${options.label}.log`);
  await rm(logPath, { force: true });
  await rm(`${logPath}.err`, { force: true });
  const worker = await startWorker({
    label: options.label,
    dir: OUT,
    repoDir: ROOT,
    env: {
      WEBOTS_WORKER_ONCE: '1',
      WEBOTS_BASE_URL: APP,
      WEBOTS_SWARM_URL: options.swarmUrl,
      WEBOTS_SWARM_API_KEY: options.swarmKey,
      WEBOTS_SWARM_CWD: '/var/lib/peri-swarm/workspace',
      WEBOTS_MODEL: options.model,
      WEBOTS_MCP_URL: 'http://app-m51213:18095/mcp',
      WEBOTS_VERIFY_MCP_URL: `${APP}/mcp`,
      WEBOTS_MANUAL_MCP_URL: `${APP}/mcp/manual`,
      WEBOTS_LOGTO_TOKEN_ENDPOINT: options.tokenEndpoint,
      WEBOTS_LOGTO_RESOURCE: options.resource,
      WEBOTS_LOGTO_ORGANIZATION_ID: ORGANIZATION_ID,
      WEBOTS_AGENT_APP_ID: options.appId,
      WEBOTS_AGENT_APP_SECRET: options.appSecret,
      WEBOTS_WORKER_DEVICE_NAME: 'm5-13-worker',
      WEBOTS_WORKER_STATE_FILE: options.statePath,
      WEBOTS_WORKER_RUNS_FILE: options.runsPath,
      WEBOTS_TARGET_DELIVERY_ID: options.deliveryId,
      WEBOTS_WORKER_TIMEOUT_MS: String(WORKER_TIMEOUT_MS),
      WEBOTS_WORKER_POLL_MS: '250',
    },
    args: ['--once'],
  });
  commands.push(`bun apps/worker/src/main.ts --once  # ${options.label}`);
  const exit = await waitForExit(worker, WORKER_TIMEOUT_MS);
  if (exit === null) {
    worker.proc.kill('SIGKILL');
    await worker.exit();
  }
  const text = await readFile(logPath, 'utf8').catch(() => '');
  const events = parseEvents(text);
  const last = (name: string): Record<string, unknown> | null =>
    [...events].reverse().find((event) => eventType(event) === name) ?? null;
  return {
    exit,
    logPath,
    events,
    failed: last('worker_delivery_failed'),
    completed: last('worker_delivery_completed'),
    sessionReady: last('worker_session_ready'),
  };
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  const networkEnv = await envFile('network-test.env');
  const appEnv = readEnvFile(await readFile('/tmp/wbnext-m513/app.env', 'utf8'));
  const pgEnv = readEnvFile(await readFile('/tmp/wbnext-m513/postgres.env', 'utf8'));
  const resource = required(networkEnv.TEST_LOGTO_RESOURCE, 'TEST_LOGTO_RESOURCE');
  const appId = required(networkEnv.TEST_LOGTO_AGENT_A_ID, 'TEST_LOGTO_AGENT_A_ID');
  const appSecret = required(
    networkEnv.TEST_LOGTO_AGENT_A_SECRET,
    'TEST_LOGTO_AGENT_A_SECRET',
  );
  const swarmKey = required(appEnv.SWARM_API_KEY, 'SWARM_API_KEY');
  const pgPassword = required(pgEnv.POSTGRES_PASSWORD, 'POSTGRES_PASSWORD');
  const databaseUrl = `postgres://postgres:${pgPassword}@127.0.0.1:${PG_PORT}/webots`;
  const sql = postgres(databaseUrl, {
    max: 3,
    connection: { search_path: 'webots,public', application_name: 'm5-13-faults' },
  });
  const token = await tokenFor(appId, appSecret, resource);
  const mcp = await connectMcp('/mcp', token, 'm5-13-faults');

  // A fresh proxy pair is owned by this run. Stale proxies from a failed run
  // are killed first; only test ports are affected.
  run(['pkill', '-f', 'm5-12-13/tcp-proxy.ts']);
  await Bun.sleep(200);
  proxies.acd = await startProxy(ACD_PROXY_PORT, 18082, false);
  proxies.swarm = await startProxy(SWARM_PROXY_PORT, 18084, false);

  const health = await httpJson('/healthz');
  const ready = await httpJson('/readyz');
  check('F01', 'baseline', 'isolated app healthz=200 and readyz=200', health.status === 200 && ready.status === 200, { healthz: health.status, readyz: ready.status, checks: ready.body?.checks }, 'GET /healthz; GET /readyz');

  const sessionRows = (await sql`
    select s.id
    from web_sessions s
    join organization_members m
      on m.user_id = s.user_id and m.organization_id = s.active_organization_id
    where s.revoked_at is null and s.expires_at > now()
    limit 1
  `) as unknown as { id: string }[];
  const sessionId = sessionRows[0]?.id;
  if (sessionId === undefined) throw new Error('no valid session in isolated DB');
  const cookie = `webots_session=${sessionId}`;
  const roomsBaseline = await httpJson('/api/network/rooms', { cookie });
  check('F02', 'baseline', '/api/network/rooms with a real session returns 200', roomsBaseline.status === 200, { status: roomsBaseline.status }, 'GET /api/network/rooms (session cookie)');

  const beforeDb = await sql`
    select
      (select count(*) from messages where room_id = ${ROOM_ID}) as messages,
      (select count(*) from tasks) as tasks,
      (select count(*) from deliveries) as deliveries
  ` as unknown as { messages: string; tasks: string; deliveries: string }[];

  // --- DB outage -----------------------------------------------------------
  run(['docker', 'stop', '-t', '5', PG_CONTAINER]);
  const stopped = await waitFor(async () => {
    const result = run(['docker', 'inspect', '-f', '{{.State.Running}}', PG_CONTAINER]);
    return result.stdout.trim() !== 'true';
  }, 15_000);
  check('F03', 'database', 'isolated PostgreSQL stops without touching the main database', stopped, { container: PG_CONTAINER, running: false }, `docker stop -t 5 ${PG_CONTAINER}`, 'docker start');

  const roomsDown = await httpJson('/api/network/rooms', { cookie });
  const downBody = roomsDown.body as { error?: { code?: string } } | null;
  check(
    'F04',
    'database',
    '/api/network/rooms returns 503 UNAVAILABLE (not 500) while the DB is down',
    roomsDown.status === 503 && downBody?.error?.code === 'UNAVAILABLE',
    { status: roomsDown.status, body: roomsDown.body },
    'GET /api/network/rooms (session cookie)',
  );
  const readyDown = await httpJson('/readyz');
  const healthDown = await httpJson('/healthz');
  const postgresCheck = (readyDown.body?.checks as { name: string; status: string }[] | undefined)?.find((entry) => entry.name === 'postgres');
  check(
    'F05',
    'database',
    'readiness is 503 with postgres unreachable while liveness stays 200',
    readyDown.status === 503 && healthDown.status === 200 && postgresCheck?.status === 'unreachable',
    { readyz: readyDown.status, healthz: healthDown.status, postgres: postgresCheck },
    'GET /readyz; GET /healthz',
  );
  const writeDown = await rawMcp(token, 'tools/call', { name: 'network_send', arguments: { room_id: ROOM_ID, client_message_id: `db-down-${RUN_ID}`, body: 'must not persist' } }, 'tools/call', 'network_send');
  check(
    'F06',
    'database',
    'an MCP write during the DB outage is rejected with 503 and no business row',
    writeDown.status === 503,
    { status: writeDown.status, body: writeDown.body },
    'POST /mcp tools/call network_send',
  );

  run(['docker', 'start', PG_CONTAINER]);
  const restarted = await waitFor(async () => {
    const result = run(['docker', 'exec', PG_CONTAINER, 'pg_isready', '-U', 'postgres', '-d', 'webots']);
    return result.code === 0;
  }, 30_000);
  await waitFor(async () => (await httpJson('/readyz')).status === 200, 20_000);
  const roomsUp = await httpJson('/api/network/rooms', { cookie });
  const afterDb = await sql`
    select
      (select count(*) from messages where room_id = ${ROOM_ID}) as messages,
      (select count(*) from tasks) as tasks,
      (select count(*) from deliveries) as deliveries
  ` as unknown as { messages: string; tasks: string; deliveries: string }[];
  check(
    'F07',
    'database',
    'after restart the app reconnects with no lost or partial rows',
    restarted && roomsUp.status === 200 && JSON.stringify(beforeDb) === JSON.stringify(afterDb),
    { rooms: roomsUp.status, before: beforeDb[0], after: afterDb[0] },
    `docker start ${PG_CONTAINER}; GET /readyz; GET /api/network/rooms`,
    'recovered',
  );

  const clientMessageId = `m5-13-idem-${RUN_ID}`;
  const firstSend = await tool(mcp, 'network_send', {
    room_id: ROOM_ID,
    client_message_id: clientMessageId,
    body: 'M5-13 recovery idempotency probe',
  });
  const secondSend = await tool(mcp, 'network_send', {
    room_id: ROOM_ID,
    client_message_id: clientMessageId,
    body: 'M5-13 recovery idempotency probe',
  });
  const firstMessageId = typeof firstSend.payload?.message_id === 'string' ? firstSend.payload.message_id : null;
  const secondMessageId = typeof secondSend.payload?.message_id === 'string' ? secondSend.payload.message_id : null;
  const afterIdem = (await sql`
    select count(*)::int as count from messages where room_id = ${ROOM_ID}
  `) as unknown as { count: number }[];
  check(
    'F08',
    'database',
    'a retried send after recovery uses the idempotency key and creates exactly one message',
    firstSend.ok &&
      secondSend.ok &&
      firstMessageId !== null &&
      firstMessageId === secondMessageId &&
      secondSend.payload?.replayed === true &&
      afterIdem[0]?.count === Number(beforeDb[0]?.messages) + 1,
    { first_ok: firstSend.ok, second_ok: secondSend.ok, same_message_id: firstMessageId === secondMessageId, replayed: secondSend.payload?.replayed, messages: afterIdem[0]?.count },
    'network_send twice with the same client_message_id',
    'recovered',
  );

  // --- ACD outage, timeout and recovery -----------------------------------
  const filesBaseline = await tool(mcp, 'file_list', { project_id: PROJECT_ID });
  const baselineEntries = Array.isArray(filesBaseline.payload?.entries)
    ? filesBaseline.payload.entries.length
    : -1;
  check(
    'F09',
    'acd',
    'file_list succeeds through the ACD proxy before injection',
    filesBaseline.ok && baselineEntries >= 0,
    { ok: filesBaseline.ok, entries: baselineEntries },
    'POST /mcp tools/call file_list',
  );

  await stopProxy(proxies.acd);
  proxies.acd = null;
  const filesDown = await tool(mcp, 'file_list', { project_id: PROJECT_ID });
  check(
    'F10',
    'acd',
    'ACD unreachable returns an explicit UNAVAILABLE tool error, not an empty success',
    !filesDown.ok && filesDown.code === 'UNAVAILABLE',
    { ok: filesDown.ok, code: filesDown.code, message: filesDown.message },
    'kill ACD proxy; POST /mcp tools/call file_list',
    'restart proxy',
  );

  proxies.acd = await startProxy(ACD_PROXY_PORT, 18082, true);
  const timeoutStarted = Date.now();
  const filesTimeout = await tool(mcp, 'file_list', { project_id: PROJECT_ID });
  const timeoutElapsed = Date.now() - timeoutStarted;
  check(
    'F11',
    'acd',
    'ACD blackhole hits the 5s adapter timeout and returns UNAVAILABLE',
    !filesTimeout.ok && filesTimeout.code === 'UNAVAILABLE' && timeoutElapsed >= 4_500,
    { ok: filesTimeout.ok, code: filesTimeout.code, elapsed_ms: timeoutElapsed },
    'blackhole ACD proxy; POST /mcp tools/call file_list',
  );

  await stopProxy(proxies.acd);
  proxies.acd = await startProxy(ACD_PROXY_PORT, 18082, false);
  const filesRecovered = await tool(mcp, 'file_list', { project_id: PROJECT_ID });
  const recoveredEntries = Array.isArray(filesRecovered.payload?.entries)
    ? filesRecovered.payload.entries.length
    : -1;
  check(
    'F12',
    'acd',
    'after ACD recovery file_list returns the same entry count',
    filesRecovered.ok && recoveredEntries === baselineEntries,
    { ok: filesRecovered.ok, entries: recoveredEntries, baseline: baselineEntries },
    'restart ACD proxy; POST /mcp tools/call file_list',
    'recovered',
  );

  // --- Swarm outage -------------------------------------------------------
  await stopProxy(proxies.swarm);
  proxies.swarm = null;
  const swarm = createSwarmClient({
    baseUrl: `http://${PROXY_HOST}:${SWARM_PROXY_PORT}`,
    apiKey: swarmKey,
  });
  let swarmDownError: string | null = null;
  try {
    await swarm.getSession(`m5-13-missing-${RUN_ID}`);
  } catch (error) {
    swarmDownError = error instanceof SwarmError ? error.category : 'non-swarm-error';
  }
  const readySwarmDown = await httpJson('/readyz');
  const healthSwarmDown = await httpJson('/healthz');
  check(
    'F13',
    'swarm',
    'Swarm unreachable yields SwarmError unavailable; readiness 503 while liveness 200',
    swarmDownError === 'unavailable' && readySwarmDown.status === 503 && healthSwarmDown.status === 200,
    { error: swarmDownError, readyz: readySwarmDown.status, healthz: healthSwarmDown.status },
    'kill Swarm proxy; GET /v1/agents/sessions/:id; GET /readyz',
    'restart proxy',
  );

  proxies.swarm = await startProxy(SWARM_PROXY_PORT, 18084, false);
  let swarmRecovered: string | null = null;
  try {
    await swarm.getSession(`m5-13-missing-${RUN_ID}`);
  } catch (error) {
    swarmRecovered = error instanceof SwarmError ? error.category : 'non-swarm-error';
  }
  check(
    'F14',
    'swarm',
    'after Swarm recovery the same probe reaches the service (not_found)',
    swarmRecovered === 'not_found',
    { error: swarmRecovered },
    'restart Swarm proxy; GET /v1/agents/sessions/:id',
    'recovered',
  );

  // --- Worker: Swarm down, model rejected, then real recovery -------------
  const taskTitle = `M5-13 fault task ${RUN_ID}`;
  const created = await tool(mcp, 'task_create', {
    project_id: PROJECT_ID,
    request_id: `m5-13-task-${RUN_ID}`,
    title: taskTitle,
    source_room_id: ROOM_ID,
    assignee_user_id: AGENT_A,
  });
  const taskId =
    typeof created.payload?.task === 'object' && created.payload.task !== null
      ? String((created.payload.task as Record<string, unknown>).id)
      : null;
  if (!created.ok || taskId === null) throw new Error('fault task creation failed');
  const delivery = await deliveryForTask(sql, taskId);
  if (delivery === null) throw new Error('fault delivery missing');
  check(
    'F15',
    'dispatch',
    'task_create with one assignee creates exactly one assignment delivery',
    (await sql`select count(*)::int as count from deliveries where origin_id = ${taskId} and origin_kind = 'task_assignment'` as unknown as { count: number }[])[0]?.count === 1,
    { task_id: taskId, delivery_id: delivery.id, status: delivery.status },
    'POST /mcp tools/call task_create',
  );

  const device = await workerStateForAgent(sql);
  const statePath = join(OUT, 'worker-state.json');
  const runsPath = join(OUT, 'worker-runs.json');
  await writeFile(
    statePath,
    `${JSON.stringify({ cursors: {}, processedEventIds: [], processedDeliveryIds: [], deviceId: device.deviceId, bindingId: device.bindingId, connectionId: null }, null, 2)}\n`,
    { mode: 0o600 },
  );
  const workerEnv = {
    swarmUrl: `http://${PROXY_HOST}:${SWARM_PROXY_PORT}`,
    statePath,
    runsPath,
    swarmKey,
    tokenEndpoint: TOKEN_ENDPOINT,
    resource,
    appId,
    appSecret,
  };

  await stopProxy(proxies.swarm);
  proxies.swarm = null;
  const swarmDownRun = await runWorkerScenario({
    ...workerEnv,
    label: 'worker-swarm-down',
    model: 'deepseek-v4-flash',
    deliveryId: delivery.id,
  });
  const deliveryAfterSwarmDown = await deliveryForTask(sql, taskId);
  check(
    'F16',
    'swarm',
    'Worker with Swarm down fails visibly as SWARM_UNAVAILABLE and leaves the Task undone',
    swarmDownRun.exit === 1 &&
      String(swarmDownRun.failed?.reason ?? '').includes('swarm_unavailable') &&
      deliveryAfterSwarmDown?.status === 'failed',
    {
      exit: swarmDownRun.exit,
      reason: swarmDownRun.failed?.reason,
      delivery_status: deliveryAfterSwarmDown?.status,
    },
    'bun apps/worker/src/main.ts --once (proxy down)',
    'retry delivery',
  );

  proxies.swarm = await startProxy(SWARM_PROXY_PORT, 18084, false);
  const retryOne = await retryDelivery(token, delivery.id, deliveryAfterSwarmDown!.attempt, deliveryAfterSwarmDown!.claim_id ?? '');
  check(
    'F17',
    'swarm',
    'a failed delivery can be retried through the HTTP management path',
    retryOne.status === 200,
    { status: retryOne.status },
    `POST /api/network/deliveries/${delivery.id}/retry`,
    'requeued',
  );

  const modelRun = await runWorkerScenario({
    ...workerEnv,
    label: 'worker-model-rejected',
    model: `m5-13-invalid-model-${RUN_ID}`,
    deliveryId: delivery.id,
  });
  const deliveryAfterModel = await deliveryForTask(sql, taskId);
  const modelFailureReason = String(modelRun.failed?.reason ?? '');
  const modelFailureVisible =
    modelFailureReason.startsWith('worker_swarm_') ||
    modelFailureReason === 'worker_turn_failed' ||
    modelFailureReason === 'worker_session_failed';
  check(
    'F18',
    'model',
    'an invalid model fails the delivery explicitly instead of completing it silently',
    modelRun.exit === 1 &&
      modelRun.completed === null &&
      deliveryAfterModel?.status === 'failed' &&
      modelFailureVisible,
    {
      exit: modelRun.exit,
      reason: modelRun.failed?.reason,
      code: modelRun.failed?.error_code,
      delivery_status: deliveryAfterModel?.status,
    },
    'bun apps/worker/src/main.ts --once (invalid model)',
    'retry with a valid model',
  );

  const retryTwo = await retryDelivery(token, delivery.id, deliveryAfterModel!.attempt, deliveryAfterModel!.claim_id ?? '');
  check(
    'F19',
    'model',
    'the second retry is accepted after a model failure',
    retryTwo.status === 200,
    { status: retryTwo.status },
    `POST /api/network/deliveries/${delivery.id}/retry`,
    'requeued',
  );

  const recoveryRun = await runWorkerScenario({
    ...workerEnv,
    label: 'worker-recovered',
    model: 'deepseek-v4-flash',
    deliveryId: delivery.id,
  });
  const taskRow = (await sql`
    select status, result_file_ref_id from tasks where id = ${taskId}
  `) as unknown as { status: string; result_file_ref_id: string | null }[];
  const finalDelivery = await deliveryForTask(sql, taskId);
  const deliveryCount = (await sql`
    select count(*)::int as count from deliveries where origin_id = ${taskId} and origin_kind = 'task_assignment'
  `) as unknown as { count: number }[];
  check(
    'F20',
    'model',
    'valid-model recovery completes the same Task/Delivery without duplicate dispatch',
    recoveryRun.exit === 0 &&
      recoveryRun.completed !== null &&
      taskRow[0]?.status === 'done' &&
      taskRow[0]?.result_file_ref_id !== null &&
      finalDelivery?.status === 'completed' &&
      deliveryCount[0]?.count === 1,
    {
      exit: recoveryRun.exit,
      task_status: taskRow[0]?.status,
      result_file_ref_id: taskRow[0]?.result_file_ref_id,
      delivery_status: finalDelivery?.status,
      delivery_count: deliveryCount[0]?.count,
      session_ready: recoveryRun.sessionReady !== null,
    },
    'bun apps/worker/src/main.ts --once (valid model)',
    'recovered',
  );

  // --- Event stream disconnect and replay ---------------------------------
  const eventStatePath = join(OUT, 'event-state.json');
  const network = new NetworkClient({
    baseUrl: APP,
    token,
    deviceName: `m5-13-event-${RUN_ID}`,
    state: new FileStateStore(eventStatePath),
  });
  const pairing = await network.createPairingCode(`m5-13-event-${RUN_ID}`);
  const confirmed = await network.confirmPairingCode(pairing.code);
  const eventState = new FileStateStore(eventStatePath);
  await eventState.save({
    ...emptyState(),
    deviceId: confirmed.device.id,
    bindingId: confirmed.binding.id,
  });
  const connection = await network.openConnection();
  const snapshot = await network.fetchStream(
    { kind: 'room', roomId: ROOM_ID },
    { cursor: null, persistCursor: false, limit: 50 },
  );
  const streamUrl = `${APP}/api/network/streams/room/${ROOM_ID}/events?deviceId=${encodeURIComponent(confirmed.device.id)}&connectionId=${encodeURIComponent(connection.id)}&cursor=${encodeURIComponent(snapshot.nextCursor)}&waitMs=2000&limit=50`;
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), 150);
  await fetch(streamUrl, {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  }).catch(() => undefined);
  clearTimeout(abortTimer);

  const eventMessageId = `event-${RUN_ID}`;
  const sentWhileDisconnected = await tool(mcp, 'network_send', {
    room_id: ROOM_ID,
    client_message_id: eventMessageId,
    body: 'M5-13 event replay probe',
  });
  const replayResponse = await fetch(streamUrl, {
    headers: { authorization: `Bearer ${token}` },
  });
  const replayText = await replayResponse.text();
  let replayBody: StreamPage | null = null;
  try {
    replayBody = JSON.parse(replayText) as StreamPage;
  } catch {
    const data = replayText
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0)
      .at(-1);
    if (data !== undefined) {
      try {
        replayBody = JSON.parse(data) as StreamPage;
      } catch {
        replayBody = null;
      }
    }
  }
  const replayEvents = Array.isArray(replayBody?.events) ? replayBody.events : [];
  const replayed = replayEvents.filter(
    (event) => event.type === 'room.message.created' && event.payload.messageId === sentWhileDisconnected.payload?.message_id,
  );
  check(
    'F21',
    'events',
    'aborting a long poll and reconnecting from the same cursor delivers the new event exactly once',
    sentWhileDisconnected.ok && replayResponse.status === 200 && replayed.length === 1,
    {
      send_ok: sentWhileDisconnected.ok,
      status: replayResponse.status,
      content_type: replayResponse.headers.get('content-type'),
      events: replayEvents.length,
      matched_events: replayed.length,
      message_id: sentWhileDisconnected.payload?.message_id,
      body_prefix: replayText.slice(0, 300),
    },
    'abort long poll; network_send; reconnect with the same cursor',
  );

  const invalidCursorResponse = await fetch(
    `${APP}/api/network/streams/room/${ROOM_ID}/events?deviceId=${encodeURIComponent(confirmed.device.id)}&connectionId=${encodeURIComponent(connection.id)}&cursor=not-a-valid-cursor&limit=1`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  const invalidBody = (await invalidCursorResponse.json()) as { error?: { code?: string } };
  const fresh = await network.fetchStream(
    { kind: 'room', roomId: ROOM_ID },
    { cursor: null, persistCursor: false, limit: 50 },
  );
  check(
    'F22',
    'events',
    'an invalid cursor returns RESET_REQUIRED and a fresh snapshot still works',
    invalidCursorResponse.status === 409 &&
      invalidBody.error?.code === 'RESET_REQUIRED' &&
      fresh.resetRequired === false,
    { status: invalidCursorResponse.status, code: invalidBody.error?.code, fresh_reset: fresh.resetRequired },
    'GET stream with cursor=not-a-valid-cursor; fresh snapshot',
    'recovered',
  );

  await network.closeConnection();
  await mcp.close();
  await sql.end({ timeout: 4 });
  await stopProxy(proxies.acd);
  await stopProxy(proxies.swarm);

  const failed = checks.filter((entry) => !entry.ok);
  const report = {
    task: 'M5-13 fault matrix',
    status: failed.length === 0 ? 'PASS' : 'FAIL',
    generated_at: new Date().toISOString(),
    run_id: RUN_ID,
    app: APP,
    fixture: {
      postgres_container: PG_CONTAINER,
      foreground_app: 'wbnext-m513-app',
      proxies: { acd: ACD_PROXY_PORT, swarm: SWARM_PROXY_PORT },
      main_services_untouched: true,
    },
    checks,
    counts: { passed: checks.length - failed.length, failed: failed.length, total: checks.length },
    commands,
    limitations: [
      'ACD/Swarm disconnects use TCP proxies in front of the real services; the real containers stay up for all other users.',
      'Model failure is a provider rejection of an invalid model name, not a network partition of the provider endpoint.',
      'DB outage stops only the one-off wbnext-m513-pg container; the main PostgreSQL/Logto and old 8792 service are untouched.',
    ],
  };
  await writeFile(join(OUT, 'fault-matrix.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(OUT, 'fault-commands.txt'), `${report.commands.join('\n')}\n`);
  console.log(`fault matrix: ${report.counts.passed}/${report.counts.total}, status ${report.status}`);
  if (failed.length > 0) {
    for (const entry of failed) console.log(`FAILED ${entry.id}: ${entry.assertion}`);
    process.exit(1);
  }
  process.exit(0);
}

try {
  await main();
} catch (error) {
  await stopProxy(proxies.acd);
  await stopProxy(proxies.swarm);
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
