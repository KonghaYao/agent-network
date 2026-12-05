#!/usr/bin/env bun
/** W23 controlled Worker/model-provider partition. Does not touch the live app. */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import postgresModule from 'postgres';
import { AGENT_SCOPES, APP_HTTP, ORG_A, RUNTIME, SWARM_HTTP, bffApi, loginHuman, readEnv, required } from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? `m6-05-fault-${Date.now().toString(36)}`;
const OUT = `${RUNTIME}/evidence/${RUN}`;
mkdirSync(OUT, { recursive: true, mode: 0o700 });
const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const appSecrets = readEnv(`${RUNTIME}/app-secrets.env`);
const env = readEnv(`${RUNTIME}/.env`);
const projectId = facts.projects.research.id;
const workerA = facts.agents.A.agent_id;
const results = [];
function check(id, name, ok, detail = {}) { const row = { id, name, ok: Boolean(ok), detail }; results.push(row); console.log(JSON.stringify({ check: id, name, ok: row.ok, detail })); }

const jiaFact = logtoFacts.humans.m6_jia;
const jia = await loginHuman({ username: jiaFact.username, password: required(humansEnv.M6_HUMAN_M6_JIA_PASSWORD, 'jia password'), organizationId: jiaFact.organization_id });
let sql = null;
function db() {
  if (sql !== null) return sql;
  const ip = execFileSync('docker', ['inspect', 'wbnext-m6-postgres-1', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}']).toString().trim().split(/\s+/)[0];
  const postgres = postgresModule.default ?? postgresModule;
  sql = postgres(`postgres://webots_app:${encodeURIComponent(env.WEBOTS_DB_PASSWORD)}@${ip}:5432/webots`, { max: 4, connection: { search_path: 'webots,public' } });
  return sql;
}
function workerEnv(extra = {}) {
  return {
    ...process.env,
    WEBOTS_BASE_URL: APP_HTTP,
    WEBOTS_SWARM_URL: SWARM_HTTP,
    WEBOTS_SWARM_API_KEY: required(appSecrets.SWARM_API_KEY, 'SWARM_API_KEY'),
    WEBOTS_MODEL: 'deepseek-v4-flash',
    WEBOTS_MCP_URL: 'http://app:18090/mcp',
    WEBOTS_VERIFY_MCP_URL: `${APP_HTTP}/mcp`,
    WEBOTS_MANUAL_MCP_URL: `${APP_HTTP}/mcp/manual`,
    WEBOTS_LOGTO_TOKEN_ENDPOINT: 'http://127.0.0.1:18085/oidc/token',
    WEBOTS_LOGTO_RESOURCE: 'https://v2.net.peri-code.dev/api',
    WEBOTS_LOGTO_ORGANIZATION_ID: ORG_A,
    WEBOTS_AGENT_APP_ID: agentsEnv.AGENT_A_APP_ID,
    WEBOTS_AGENT_APP_SECRET: agentsEnv.AGENT_A_APP_SECRET,
    WEBOTS_AGENT_SCOPES: AGENT_SCOPES.join(' '),
    WEBOTS_WORKER_MODE: 'auto',
    WEBOTS_WORKER_DEVICE_NAME: 'worker-a',
    WEBOTS_WORKER_STATE_FILE: facts.agents.A.state_path,
    WEBOTS_WORKER_RUNS_FILE: `${RUNTIME}/workers/worker-a-runs.json`,
    WEBOTS_WORKER_LEASE_SECONDS: '180',
    WEBOTS_WORKER_RENEW_MS: '60000',
    WEBOTS_WORKER_POLL_MS: '1000',
    WEBOTS_WORKER_TIMEOUT_MS: '60000',
    ...extra,
  };
}
async function runWorker(label, envValues) {
  const logPath = `${OUT}/${label}.log`;
  const proc = Bun.spawn([process.execPath, 'apps/worker/src/main.ts', '--once'], { cwd: '/opt/webots-next-m6/repo', env: envValues, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const text = `${stdout}${stderr}`;
  writeFileSync(logPath, text, { mode: 0o600 }); chmodSync(logPath, 0o600);
  return { label, exitCode, logPath, text };
}
async function createTask(title, requestId, sourceRoomId = null) {
  const response = await bffApi(jia.session, 'POST', `/api/projects/${projectId}/tasks`, { requestId, title, assigneeUserId: workerA, ...(sourceRoomId === null ? {} : { sourceRoomId }) });
  const id = response.json?.task?.id;
  const delivery = (await db()`select id, status from deliveries where origin_id = ${id} order by created_at desc limit 1`)[0];
  return { id, delivery };
}

const badTask = await createTask(`M6-05 模型分区故障 ${RUN}`, `${RUN}-fault`);
const bad = await runWorker('worker-model-partition', workerEnv({ WEBOTS_SWARM_URL: 'http://127.0.0.1:19999', WEBOTS_TARGET_DELIVERY_ID: badTask.delivery?.id, WEBOTS_TARGET_TASK_ID: badTask.id }));
check('W23', 'model provider connection refusal is reported, not silently treated as success', bad.exitCode !== 0 && /worker_failed|ECONNREFUSED|fetch failed|UNAVAILABLE|swarm/i.test(bad.text), {
  exitCode: bad.exitCode,
  log: bad.logPath,
  sample: bad.text.slice(-800),
});
const badTaskAfter = (await db()`select status from tasks where id = ${badTask.id}`)[0];
check('W23', 'failed model session does not mark the Task done', badTaskAfter?.status !== 'done' && badTaskAfter?.status !== 'closed', { task: badTaskAfter });

const goodTask = await createTask(`M6-05 模型恢复 ${RUN}`, `${RUN}-recover`, facts.projects.research.rooms.research);
const good = await runWorker('worker-model-recovered', workerEnv({ WEBOTS_TARGET_DELIVERY_ID: goodTask.delivery?.id, WEBOTS_TARGET_TASK_ID: goodTask.id }));
const goodTaskAfter = (await db()`select status from tasks where id = ${goodTask.id}`)[0];
check('W23', 'the same Worker recovers against the real Swarm after the partition is removed', good.exitCode === 0 && goodTaskAfter?.status === 'done', {
  exitCode: good.exitCode,
  log: good.logPath,
  task: goodTaskAfter,
  sample: good.text.slice(-500),
});
check('W23', 'database and ACD outage matrices were executed in the M5-13 isolated fixture; not repeated against the live M6 stack', false, {
  evidence: 'evidence/m5/m5-12-13/result.json (22/22), evidence/m5/m5-12-13/README.md',
  reason: 'No isolated M6 fixture was created; stopping the live Postgres/ACD would violate the acceptance rule.',
});
if (sql !== null) await sql.end({ timeout: 5 });
const passed = results.filter((row) => row.ok).length;
const failed = results.length - passed;
writeFileSync(`${OUT}/fault.json`, JSON.stringify({ run: RUN, checked_at: new Date().toISOString(), results }, null, 2));
console.log(JSON.stringify({ out: `${OUT}/fault.json`, checks: results.length, passed, failed }));
