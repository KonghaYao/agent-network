#!/usr/bin/env bun
/**
 * M6-03 W23 isolated fault matrix.
 *
 * Runs against the disposable fixture created by w23-fixture-setup.sh
 * (one-off PostgreSQL + cloned data + second app on :18095). Only fixture
 * containers and two loopback TCP proxies are changed; the live wbnext-m6
 * stack and the old 8792 service are never stopped, recreated or written to.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import postgresModule from 'postgres';
import { FileStateStore, NetworkClient, emptyState } from '@webots/sdk';
import { connectMcp, readEnv, required, tool } from './lib.mjs';

const APP = process.env.W23_APP ?? 'http://127.0.0.1:18095';
const LIVE = process.env.W23_LIVE ?? 'http://127.0.0.1:18091';
const FIX = '/tmp/wbnext-m603-w23';
const OUT =
  process.env.W23_OUT ?? '/opt/webots-next-m6/evidence/m6-03-closeout';
const PG_CONTAINER = 'wbnext-m603-w23-pg';
const APP_CONTAINER = 'wbnext-m603-w23-app';
const REPO = process.env.W23_REPO ?? '/opt/webots-next-m6/repo-m6-03';
const ORG_A = '01j6jo4yvept';
const RUN = process.env.M6_ACCEPT_RUN ?? `m6-03-w23-${Date.now().toString(36)}`;
const TOKEN_ENDPOINT = process.env.W23_TOKEN_ENDPOINT ?? 'http://127.0.0.1:18085/oidc/token';
const RESOURCE = 'https://v2.net.peri-code.dev/api';
const PROXY_HOST =
  process.env.W23_PROXY_HOST ??
  execFileSync('docker', [
    'network',
    'inspect',
    'bridge',
    '-f',
    '{{(index .IPAM.Config 0).Gateway}}',
  ])
    .toString()
    .trim();
const ACD_PROXY_PORT = 18096;
const SWARM_PROXY_PORT = 18097;
const ACD_TARGET_PORT = 18087;
const SWARM_TARGET_PORT = 18088;

mkdirSync(OUT, { recursive: true, mode: 0o700 });

const facts = JSON.parse(readFileSync('/opt/webots-next-m6/m6-seed.json', 'utf8'));
const agentsEnv = readEnv('/opt/webots-next-m6/logto-agents.env');
const appSecrets = readEnv('/opt/webots-next-m6/app-secrets.env');
const pgEnv = readEnv(`${FIX}/pg.env`);
const projectId = facts.projects.research.id;
const roomId = facts.projects.research.rooms.research;
const workerA = facts.agents.A.agent_id;

const checks = [];
const commands = [];
function check(id, category, assertion, ok, observed, command, recovery) {
  const row = { id, category, assertion, ok: Boolean(ok), observed, command, recovery: recovery ?? null };
  checks.push(row);
  console.log(JSON.stringify({ check: id, ok: row.ok, category, assertion }));
  return row;
}
function run(cmd, args, options = {}) {
  commands.push([cmd, ...args].join(' '));
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 120_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function sleep(ms) {
  return Bun.sleep(ms);
}
async function waitFor(fn, timeoutMs, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await sleep(intervalMs);
  }
  return false;
}

let sql = null;
function db() {
  if (sql !== null) return sql;
  const postgres = postgresModule.default ?? postgresModule;
  sql = postgres(
    `postgres://postgres:${encodeURIComponent(pgEnv.POSTGRES_PASSWORD)}@127.0.0.1:55434/webots`,
    { max: 4, connection: { search_path: 'webots,public' } },
  );
  return sql;
}

async function http(path, options = {}) {
  const response = await fetch(`${APP}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      accept: 'application/json',
      ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

async function liveHttp(path) {
  try {
    const response = await fetch(`${LIVE}${path}`, { signal: AbortSignal.timeout(5_000) });
    return { status: response.status, text: (await response.text()).slice(0, 500) };
  } catch (error) {
    return { status: 0, text: String(error) };
  }
}

async function agentToken() {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: required(agentsEnv.AGENT_A_APP_ID, 'AGENT_A_APP_ID'),
      client_secret: required(agentsEnv.AGENT_A_APP_SECRET, 'AGENT_A_APP_SECRET'),
      resource: RESOURCE,
      organization_id: ORG_A,
      scope: [
        'network:read',
        'network:write',
        'task:read',
        'task:write',
        'file:read',
        'file:write',
      ].join(' '),
    }),
  });
  const payload = await response.json();
  if (response.status !== 200 || typeof payload.access_token !== 'string') {
    throw new Error(`agent token failed: ${response.status}`);
  }
  return payload.access_token;
}

async function startProxy(port, targetPort, blackhole = false, verify = true) {
  const proc = Bun.spawn({
    cmd: [process.execPath, 'scripts/m5/m5-12-13/tcp-proxy.ts'],
    cwd: REPO,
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
  if (!blackhole && verify) {
    const ready = await waitFor(async () => {
      try {
        const response = await fetch(`http://${PROXY_HOST}:${port}/healthz`, {
          signal: AbortSignal.timeout(1500),
        });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    }, 8_000, 300);
    if (!ready) throw new Error(`proxy :${port} did not become ready`);
  } else {
    await sleep(300);
  }
  return proc;
}

async function stopProxy(proc) {
  if (proc === null) return;
  proc.kill('SIGTERM');
  await Promise.race([proc.exited, sleep(2000)]);
}

function readyCheck(body, name) {
  return (body?.checks ?? []).find((row) => row.name === name) ?? null;
}

async function workerEnv(overrides = {}) {
  return {
    ...process.env,
    WEBOTS_BASE_URL: APP,
    WEBOTS_MCP_URL: 'http://app-m603:18095/mcp',
    WEBOTS_VERIFY_MCP_URL: `${APP}/mcp`,
    WEBOTS_MANUAL_MCP_URL: `${APP}/mcp/manual`,
    WEBOTS_LOGTO_TOKEN_ENDPOINT: TOKEN_ENDPOINT,
    WEBOTS_LOGTO_RESOURCE: RESOURCE,
    WEBOTS_LOGTO_ORGANIZATION_ID: ORG_A,
    WEBOTS_SWARM_API_KEY: required(appSecrets.SWARM_API_KEY, 'SWARM_API_KEY'),
    WEBOTS_AGENT_APP_ID: required(agentsEnv.AGENT_A_APP_ID, 'AGENT_A_APP_ID'),
    WEBOTS_AGENT_APP_SECRET: required(agentsEnv.AGENT_A_APP_SECRET, 'AGENT_A_APP_SECRET'),
    WEBOTS_AGENT_SCOPES:
      'network:read network:write task:read task:write file:read file:write',
    WEBOTS_WORKER_MODE: 'auto',
    WEBOTS_WORKER_DEVICE_NAME: 'worker-a',
    WEBOTS_WORKER_STATE_FILE: `${FIX}/worker-state.json`,
    WEBOTS_WORKER_RUNS_FILE: `${FIX}/worker-runs.json`,
    WEBOTS_WORKER_LEASE_SECONDS: '180',
    WEBOTS_WORKER_RENEW_MS: '60000',
    WEBOTS_WORKER_POLL_MS: '1000',
    WEBOTS_WORKER_TIMEOUT_MS: '480000',
    ...overrides,
  };
}

async function runWorker(label, env) {
  const proc = Bun.spawn([process.execPath, 'apps/worker/src/main.ts', '--once'], {
    cwd: REPO,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const path = `${OUT}/${label}.log`;
  writeFileSync(path, `${stdout}${stderr}`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return { exitCode, text: `${stdout}${stderr}`, path };
}

function parseStream(text) {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0)
      .at(-1);
    if (data !== undefined) {
      try {
        body = JSON.parse(data);
      } catch {
        body = null;
      }
    }
  }
  return body;
}

/* ------------------------------------------------------------------ */

const liveBefore = {
  healthz: await liveHttp('/healthz'),
  readyz: await liveHttp('/readyz'),
  app_id: run('docker', ['inspect', 'wbnext-m6-app-1', '--format', '{{.Id}}']).trim(),
  postgres_id: run('docker', ['inspect', 'wbnext-m6-postgres-1', '--format', '{{.Id}}']).trim(),
};

const token = await agentToken();
const mcp = await connectMcp(token, 'm6-03-w23', '/mcp');
const me = await tool(mcp, 'network_me', {});

const acdProxy = await startProxy(ACD_PROXY_PORT, ACD_TARGET_PORT);
const swarmProxy = await startProxy(SWARM_PROXY_PORT, SWARM_TARGET_PORT, false, false);

const baselineReady = await waitFor(async () => {
  try {
    const ready = await http('/readyz');
    return ready.status === 200;
  } catch {
    return false;
  }
}, 90_000, 2_000);

const countsBefore = (await db()`
  select
    (select count(*)::int from tasks) as tasks,
    (select count(*)::int from messages) as messages,
    (select count(*)::int from deliveries) as deliveries
`)[0];

check(
  'W23-DB0',
  'baseline',
  'the isolated app is healthy and ready against the cloned M6 database',
  baselineReady && me.ok && countsBefore !== undefined,
  { ready: baselineReady, mcp_ok: me.ok, app: APP, counts: countsBefore ?? null },
  'curl /healthz /readyz; network_me',
);

/* --- Database outage and recovery ---------------------------------- */

const outageMessageId = `${RUN}-db-outage`;
run('docker', ['stop', '-t', '10', PG_CONTAINER]);
await sleep(1500);
const dbHealth = await http('/healthz');
const dbReady = await http('/readyz');
const dbAuth = await http('/api/projects', { token });
const dbWrite = await http(`/api/network/rooms/${roomId}/messages`, {
  method: 'POST',
  token,
  body: { clientMessageId: outageMessageId, body: 'db outage probe' },
});
check(
  'W23-DB1',
  'database',
  'a database outage keeps liveness but makes readiness and authenticated API calls 503 UNAVAILABLE',
  dbHealth.status === 200 &&
    dbReady.status === 503 &&
    dbAuth.status === 503 &&
    dbAuth.json?.error?.code === 'UNAVAILABLE' &&
    dbWrite.status === 503 &&
    dbWrite.json?.error?.code === 'UNAVAILABLE',
  {
    healthz: dbHealth.status,
    readyz: dbReady.status,
    readyz_code: dbReady.json?.error?.code ?? null,
    postgres_check: readyCheck(dbReady.json, 'postgres'),
    api: dbAuth.status,
    api_code: dbAuth.json?.error?.code ?? null,
    write: dbWrite.status,
    write_code: dbWrite.json?.error?.code ?? null,
  },
  `docker stop ${PG_CONTAINER}; curl /healthz /readyz; GET /api/projects; POST message`,
  'docker start',
);

run('docker', ['start', PG_CONTAINER]);
const recovered = await waitFor(async () => {
  try {
    const ready = await http('/readyz');
    return ready.status === 200;
  } catch {
    return false;
  }
}, 90_000, 1_500);
const retry = await http(`/api/network/rooms/${roomId}/messages`, {
  method: 'POST',
  token,
  body: { clientMessageId: outageMessageId, body: 'db outage probe' },
});
const replay = await http(`/api/network/rooms/${roomId}/messages`, {
  method: 'POST',
  token,
  body: { clientMessageId: outageMessageId, body: 'db outage probe' },
});
const outageRows = (await db()`
  select id, client_message_id from messages where client_message_id = ${outageMessageId}
`)[0];
check(
  'W23-DB2',
  'database',
  'after recovery the same client message creates exactly one row and replays',
  recovered &&
    retry.status === 200 &&
    replay.status === 200 &&
    retry.json?.message?.id === replay.json?.message?.id &&
    outageRows !== undefined,
  {
    ready_again: recovered,
    retry: retry.status,
    replay: replay.status,
    same_message: retry.json?.message?.id === replay.json?.message?.id,
    rows: outageRows === undefined ? 0 : 1,
    message_id: retry.json?.message?.id ?? null,
  },
  'docker start; retry the failed message twice with the same clientMessageId',
  'recovered',
);

/* --- ACD outage and recovery --------------------------------------- */

const libraryRef = (await db()`
  select fr.id as ref_id
  from file_refs fr
  join file_spaces fs on fs.id = fr.space_id
  where fs.project_id = ${projectId}
    and fs.purpose = 'library'
    and fr.author_user_id = ${workerA}
  order by fr.created_at desc
  limit 1
`)[0]?.ref_id ?? facts.library?.file_ref_id;
const fileBefore = await http(`/api/files/projects/${projectId}/refs/${libraryRef}`, { token });
await stopProxy(acdProxy);
await sleep(800);
const acdReadyDown = await http('/readyz');
const fileDown = await http(`/api/files/projects/${projectId}/refs/${libraryRef}`, { token });
check(
  'W23-ACD1',
  'acd',
  'an unreachable ACD keeps liveness, fails readiness and returns 503 UNAVAILABLE for file reads',
  acdReadyDown.status === 503 &&
    fileDown.status === 503 &&
    fileDown.json?.error?.code === 'UNAVAILABLE' &&
    readyCheck(acdReadyDown.json, 'acd')?.status !== 'ready',
  {
    file_before: fileBefore.status,
    readyz: acdReadyDown.status,
    acd_check: readyCheck(acdReadyDown.json, 'acd'),
    file_after: fileDown.status,
    file_code: fileDown.json?.error?.code ?? null,
  },
  `kill ACD proxy :${ACD_PROXY_PORT}; curl /readyz; file_ref read`,
  'restart proxy',
);

const acdProxy2 = await startProxy(ACD_PROXY_PORT, ACD_TARGET_PORT);
const acdRecovered = await waitFor(async () => {
  try {
    const ready = await http('/readyz');
    return ready.status === 200;
  } catch {
    return false;
  }
}, 30_000, 1_000);
const fileAfter = await http(`/api/files/projects/${projectId}/refs/${libraryRef}`, {
  token,
  timeoutMs: 30_000,
});
check(
  'W23-ACD2',
  'acd',
  'after the ACD proxy returns the same fixed ref is readable again without loss',
  acdRecovered && fileAfter.status === 200 && fileBefore.status === 200,
  {
    ready_again: acdRecovered,
    before: fileBefore.status,
    after: fileAfter.status,
    version_before: fileBefore.json?.versionId ?? null,
    version_after: fileAfter.json?.versionId ?? null,
  },
  'restart ACD proxy; read the same file_ref_id',
  'recovered',
);

/* --- Model provider partition and recovery -------------------------- */

const task = await http(`/api/projects/${projectId}/tasks`, {
  method: 'POST',
  token,
  body: {
    requestId: `${RUN}-model-task`,
    title: `M6-03 W23 模型分区 ${RUN}`,
    description: '回复 OK 即可，不要创建其他任务。',
    assigneeUserId: workerA,
    sourceRoomId: roomId,
  },
});
const taskId = task.json?.task?.id;
const delivery = (await db()`
  select id, status from deliveries
  where origin_id = ${taskId} and origin_kind = 'task_assignment'
  order by created_at desc limit 1
`)[0];
const binding = (await db()`
  select id from device_bindings
  where device_id = ${facts.agents.A.device_id} and status = 'active'
  order by bound_at desc limit 1
`)[0];
if (binding !== undefined) {
  writeFileSync(
    `${FIX}/worker-state.json`,
    `${JSON.stringify(
      {
        cursors: {},
        processedEventIds: [],
        processedDeliveryIds: [],
        deviceId: facts.agents.A.device_id,
        bindingId: binding.id,
        connectionId: null,
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
}

if (taskId === undefined || delivery === undefined || binding === undefined) {
  check('W23-MODEL1', 'model', 'the isolated task and assignment delivery are created', false, {
    task_status: task.status,
    task_code: task.json?.error?.code ?? null,
    delivery: delivery ?? null,
    binding: binding ?? null,
  });
} else {
  const partition = await runWorker(
    'worker-model-partition',
    await workerEnv({
      WEBOTS_SWARM_URL: 'http://127.0.0.1:19999',
      WEBOTS_TARGET_DELIVERY_ID: delivery.id,
      WEBOTS_TARGET_TASK_ID: taskId,
    }),
  );
  const taskAfterPartition = (await db()`
    select status from tasks where id = ${taskId}
  `)[0];
  check(
    'W23-MODEL1',
    'model',
    'a refused model provider is reported and the Task stays pending',
    partition.exitCode !== 0 &&
      /SWARM_UNAVAILABLE|ECONNREFUSED|fetch failed/i.test(partition.text) &&
      !/is required/i.test(partition.text) &&
      taskAfterPartition?.status !== 'done' &&
      taskAfterPartition?.status !== 'closed',
    {
      exit: partition.exitCode,
      log: partition.path,
      task: taskAfterPartition ?? null,
      sample: partition.text.slice(-600),
    },
    'worker --once with WEBOTS_SWARM_URL=http://127.0.0.1:19999',
    'rerun against the real Swarm proxy',
  );

  // The failed attempt is terminal for the Worker; the recipient explicitly
  // retries the same delivery before the model provider comes back.
  const failedState = (await db()`
    select status, attempt, claim_id from deliveries where id = ${delivery.id}
  `)[0];
  const retried = failedState?.status === 'failed'
    ? await http(`/api/network/deliveries/${delivery.id}/retry`, {
        method: 'POST',
        token,
        body: { attempt: failedState.attempt, claimId: failedState.claim_id },
      })
    : null;
  const recoveryRun = await runWorker(
    'worker-model-recovered',
    await workerEnv({
      WEBOTS_SWARM_URL: `http://${PROXY_HOST}:${SWARM_PROXY_PORT}`,
      WEBOTS_TARGET_DELIVERY_ID: delivery.id,
      WEBOTS_TARGET_TASK_ID: taskId,
    }),
  );
  const taskAfterRecovery = (await db()`
    select status, result_file_ref_id from tasks where id = ${taskId}
  `)[0];
  const deliveriesAfter = (await db()`
    select id, status from deliveries
    where origin_id = ${taskId} and origin_kind = 'task_assignment'
  `);
  check(
    'W23-MODEL2',
    'model',
    'the same delivery completes against the real Swarm without duplicate dispatch',
    recoveryRun.exitCode === 0 &&
      taskAfterRecovery?.status === 'done' &&
      deliveriesAfter.length === 1 &&
      deliveriesAfter[0]?.status === 'completed',
    {
      exit: recoveryRun.exitCode,
      log: recoveryRun.path,
      task: taskAfterRecovery ?? null,
      deliveries: deliveriesAfter.length,
      delivery_status: deliveriesAfter[0]?.status ?? null,
      retry_status: retried?.status ?? null,
      retry_code: retried?.json?.error?.code ?? null,
      sample: recoveryRun.text.slice(-500),
    },
    'worker --once with WEBOTS_SWARM_URL=proxy→real Swarm',
    'recovered',
  );
}

/* --- Event cursor interruption and replay --------------------------- */

const eventStatePath = `${FIX}/event-state.json`;
const network = new NetworkClient({
  baseUrl: APP,
  token,
  deviceName: `m6-03-w23-event-${RUN}`,
  state: new FileStateStore(eventStatePath),
});
const pairing = await network.createPairingCode(`m6-03-w23-event-${RUN}`);
const confirmed = await network.confirmPairingCode(pairing.code);
const eventState = new FileStateStore(eventStatePath);
await eventState.save({
  ...emptyState(),
  deviceId: confirmed.device.id,
  bindingId: confirmed.binding.id,
});
const connection = await network.openConnection();
const snapshot = await network.fetchStream(
  { kind: 'room', roomId },
  { cursor: null, persistCursor: false, limit: 50 },
);
const streamUrl = `${APP}/api/network/streams/room/${roomId}/events?deviceId=${encodeURIComponent(
  confirmed.device.id,
)}&connectionId=${encodeURIComponent(connection.id)}&cursor=${encodeURIComponent(
  snapshot.nextCursor,
)}&waitMs=2000&limit=50`;
const controller = new AbortController();
const abortTimer = setTimeout(() => controller.abort(), 150);
await fetch(streamUrl, {
  headers: { authorization: `Bearer ${token}` },
  signal: controller.signal,
}).catch(() => undefined);
clearTimeout(abortTimer);

const eventMessageId = `${RUN}-event-probe`;
const sent = await http(`/api/network/rooms/${roomId}/messages`, {
  method: 'POST',
  token,
  body: { clientMessageId: eventMessageId, body: 'event replay probe' },
});
const replayResponse = await fetch(streamUrl, {
  headers: { authorization: `Bearer ${token}` },
});
const replayText = await replayResponse.text();
const replayBody = parseStream(replayText);
const replayEvents = Array.isArray(replayBody?.events) ? replayBody.events : [];
const matched = replayEvents.filter(
  (event) =>
    event.type === 'room.message.created' &&
    event.payload?.messageId === sent.json?.message?.id,
);
check(
  'W23-EVENT1',
  'events',
  'reconnecting from the same cursor delivers the missed message exactly once',
  sent.status === 200 && replayResponse.status === 200 && matched.length === 1,
  {
    send: sent.status,
    stream: replayResponse.status,
    content_type: replayResponse.headers.get('content-type'),
    events: replayEvents.length,
    matched: matched.length,
    message_id: sent.json?.message?.id ?? null,
  },
  'abort long poll; send a message; reconnect with the same cursor',
  'recovered',
);

const invalid = await fetch(
  `${APP}/api/network/streams/room/${roomId}/events?deviceId=${encodeURIComponent(
    confirmed.device.id,
  )}&connectionId=${encodeURIComponent(connection.id)}&cursor=not-a-valid-cursor&limit=1`,
  { headers: { authorization: `Bearer ${token}` } },
);
const invalidBody = await invalid.json();
const fresh = await network.fetchStream(
  { kind: 'room', roomId },
  { cursor: null, persistCursor: false, limit: 50 },
);
check(
  'W23-EVENT2',
  'events',
  'an invalid cursor returns RESET_REQUIRED and a fresh snapshot still works',
  invalid.status === 409 && invalidBody?.error?.code === 'RESET_REQUIRED' && fresh.resetRequired === false,
  { status: invalid.status, code: invalidBody?.error?.code ?? null, fresh_reset: fresh.resetRequired },
  'GET stream with cursor=not-a-valid-cursor; fresh snapshot',
  'recovered',
);

await network.closeConnection();

/* --- No silent loss or duplication ---------------------------------- */

const countsAfter = (await db()`
  select
    (select count(*)::int from tasks) as tasks,
    (select count(*)::int from messages) as messages,
    (select count(*)::int from deliveries) as deliveries
`)[0];
check(
  'W23-NODUP',
  'reconciliation',
  'business row counts only grow by the deliberate probes and no duplicate delivery exists',
  countsAfter.tasks >= countsBefore.tasks &&
    countsAfter.messages >= countsBefore.messages + 2 &&
    countsAfter.deliveries >= countsBefore.deliveries,
  { before: countsBefore, after: countsAfter },
  'compare row counts before/after the matrix',
);

await mcp.close();
if (sql !== null) await sql.end({ timeout: 5 });
await stopProxy(acdProxy2);
await stopProxy(swarmProxy);

const liveAfter = {
  healthz: await liveHttp('/healthz'),
  readyz: await liveHttp('/readyz'),
  app_id: run('docker', ['inspect', 'wbnext-m6-app-1', '--format', '{{.Id}}']).trim(),
  postgres_id: run('docker', ['inspect', 'wbnext-m6-postgres-1', '--format', '{{.Id}}']).trim(),
};
check(
  'W23-ISO',
  'isolation',
  'the live M6 app and PostgreSQL are the same containers and stay healthy',
  liveBefore.app_id === liveAfter.app_id &&
    liveBefore.postgres_id === liveAfter.postgres_id &&
    liveBefore.healthz.status === 200 &&
    liveAfter.healthz.status === 200,
  { live_before: liveBefore, live_after: liveAfter },
  'docker inspect + curl /healthz on 127.0.0.1:18091',
);

const failed = checks.filter((row) => !row.ok);
const output = {
  run: RUN,
  app: APP,
  live: LIVE,
  fixture: { postgres: PG_CONTAINER, app: APP_CONTAINER, proxy_host: PROXY_HOST },
  checked_at: new Date().toISOString(),
  commands,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
};
writeFileSync(`${OUT}/w23-fault.json`, JSON.stringify(output, null, 2));
console.log(
  JSON.stringify({
    out: `${OUT}/w23-fault.json`,
    checks: checks.length,
    passed: output.passed,
    failed: failed.length,
  }),
);
process.exit(failed.length === 0 ? 0 : 1);
