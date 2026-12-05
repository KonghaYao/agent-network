#!/usr/bin/env bun
/**
 * W26 restart/keep-serving checks. Run `before`, recreate only the app
 * container, then run `after`; no volume is removed and no old service is
 * touched.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import postgresModule from 'postgres';
import { AGENT_SCOPES, APP_HTTP, ORG_A, RUNTIME, agentToken, bffApi, connectMcp, loginHuman, readEnv, required, tool } from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? 'm6-05-restart';
const MODE = process.env.M6_RESTART_MODE ?? 'before';
const OUT = `${RUNTIME}/evidence/${RUN}`;
mkdirSync(OUT, { recursive: true, mode: 0o700 });
const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const appSecrets = readEnv(`${RUNTIME}/app-secrets.env`);
const env = readEnv(`${RUNTIME}/.env`);
const projectId = facts.projects.research.id;
const roomId = facts.projects.research.rooms.research;
const results = [];
function check(id, name, ok, detail = {}) { const row = { id, name, ok: Boolean(ok), detail }; results.push(row); console.log(JSON.stringify({ check: id, name, ok: row.ok, detail })); }
function loginById(id) {
  const fact = logtoFacts.humans[id];
  return loginHuman({ username: fact.username, password: required(humansEnv[`M6_HUMAN_${id.toUpperCase()}_PASSWORD`], `${id} password`), organizationId: fact.organization_id });
}
let sql = null;
function db() {
  if (sql !== null) return sql;
  const ip = execFileSync('docker', ['inspect', 'wbnext-m6-postgres-1', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}']).toString().trim().split(/\s+/)[0];
  const postgres = postgresModule.default ?? postgresModule;
  sql = postgres(`postgres://webots_app:${encodeURIComponent(env.WEBOTS_DB_PASSWORD)}@${ip}:5432/webots`, { max: 4, connection: { search_path: 'webots,public' } });
  return sql;
}
async function counts() {
  const rows = await db()`
    select
      (select count(*) from projects) as projects,
      (select count(*) from tasks) as tasks,
      (select count(*) from messages) as messages,
      (select count(*) from deliveries) as deliveries,
      (select count(*) from file_refs) as file_refs,
      (select count(*) from agent_managements where revoked_at is null) as active_managements
  `;
  return rows[0];
}
async function fixedRef() {
  const row = (await db()`
    select t.id as task_id, t.title, t.result_file_ref_id, t.result_summary
    from tasks t
    where t.result_file_ref_id is not null and t.project_id = ${projectId}
    order by t.updated_at desc limit 1
  `)[0];
  return row ?? null;
}
async function workerEnv(deliveryId, taskId) {
  return {
    ...process.env,
    WEBOTS_BASE_URL: APP_HTTP,
    WEBOTS_SWARM_URL: 'http://127.0.0.1:18088',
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
    WEBOTS_WORKER_TIMEOUT_MS: '900000',
    WEBOTS_TARGET_DELIVERY_ID: deliveryId,
    WEBOTS_TARGET_TASK_ID: taskId,
  };
}

if (MODE === 'before') {
  const jia = await loginById('m6_jia');
  const snapshot = { at: new Date().toISOString(), counts: await counts(), fixed: await fixedRef(), roomHead: (await db()`select head_seq from rooms where id = ${roomId}`)[0] };
  writeFileSync(`${OUT}/before.json`, JSON.stringify(snapshot, null, 2));
  check('W26', 'data snapshot captured before app recreation', snapshot.counts.projects > 0 && snapshot.counts.messages > 0, snapshot);
  if (sql !== null) await sql.end({ timeout: 5 });
} else {
  const jia = await loginById('m6_jia');
  check('W26', 'a fresh Logto login works after app recreation', jia.me.user.id === stateUserId(), { user: jia.me.user.id });
  const before = JSON.parse(readFileSync(`${OUT}/before.json`, 'utf8'));
  const after = { at: new Date().toISOString(), counts: await counts(), fixed: await fixedRef(), roomHead: (await db()`select head_seq from rooms where id = ${roomId}`)[0] };
  check('W26', 'projects, tasks, messages, deliveries and files survive app recreation', Object.entries(before.counts).every(([key, value]) => Number(after.counts[key]) >= Number(value)), { before: before.counts, after: after.counts });
  const sameRef = (await db()`select id, result_file_ref_id, title from tasks where id = ${before.fixed.task_id}`)[0];
  check('W26', 'the exact pre-restart fixed delivery ref survives', sameRef?.result_file_ref_id === before.fixed.result_file_ref_id, { before: before.fixed, after: sameRef });
  if (after.fixed?.result_file_ref_id) {
    const ref = await bffApi(jia.session, 'GET', `/api/files/projects/${projectId}/refs/${after.fixed.result_file_ref_id}`);
    check('W26', 'fixed delivery content is readable through the new session', ref.status === 200 && typeof ref.json?.contentText === 'string', { status: ref.status, bytes: ref.json?.contentText?.length ?? null });
  }
  const token = await agentToken({ appId: agentsEnv.AGENT_A_APP_ID, appSecret: agentsEnv.AGENT_A_APP_SECRET, organizationId: ORG_A, scopes: AGENT_SCOPES });
  const client = await connectMcp(token.token, 'm6-05-restart-search');
  const search = await tool(client, 'network_search', { query: 'M6-05', scopes: ['messages'], limit: 20 });
  await client.close();
  check('W26', 'old synthetic messages are searchable after restart', search.ok && (search.payload?.messages ?? []).length > 0, { hits: (search.payload?.messages ?? []).length, code: search.code });

  // New request after restart, using the production Worker entry point.
  const task = await bffApi(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-new-request-${Date.now()}`,
    title: `M6-05 重启后新请求 ${RUN}`,
    assigneeUserId: facts.agents.A.agent_id,
    sourceRoomId: roomId,
  });
  const taskId = task.json?.task?.id;
  const delivery = typeof taskId === 'string'
    ? (await db()`select id from deliveries where origin_id = ${taskId} order by created_at desc limit 1`)[0]?.id
    : undefined;
  let worker = null;
  if (typeof taskId === 'string' && typeof delivery === 'string') {
    const logPath = `${OUT}/worker-after-restart.log`;
    const proc = Bun.spawn([process.execPath, 'apps/worker/src/main.ts', '--once'], { cwd: '/opt/webots-next-m6/repo', env: await workerEnv(delivery, taskId), stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    writeFileSync(logPath, `${stdout}${stderr}`, { mode: 0o600 }); chmodSync(logPath, 0o600);
    const taskAfter = (await db()`select status, result_file_ref_id from tasks where id = ${taskId}`)[0];
    worker = { exitCode, logPath, taskAfter };
    check('W26', 'a new real Worker request completes after restart', exitCode === 0 && taskAfter?.status === 'done', worker);
  } else {
    check('W26', 'a new real Worker request completes after restart', false, { taskStatus: task.status, taskBody: task.json, delivery });
  }
  writeFileSync(`${OUT}/after.json`, JSON.stringify({ ...after, worker }, null, 2));
  if (sql !== null) await sql.end({ timeout: 5 });
}
const passed = results.filter((row) => row.ok).length;
writeFileSync(`${OUT}/${MODE}.result.json`, JSON.stringify({ mode: MODE, at: new Date().toISOString(), results }, null, 2));
console.log(JSON.stringify({ out: `${OUT}/${MODE}.result.json`, checks: results.length, passed }));
if (passed !== results.length) process.exitCode = 1;

function stateUserId() {
  return facts.humans.jia.local_id;
}
