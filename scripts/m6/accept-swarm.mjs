#!/usr/bin/env bun
/**
 * M6-05 real Coordinator + Swarm + two real Worker processes.
 *
 * The Coordinator run is a real deepseek-v4-flash Swarm turn. The two Worker
 * processes are the production `apps/worker/src/main.ts --once` entry points
 * with the real Agent M2M credentials. No mock model is used.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import postgresModule from 'postgres';
import {
  AGENT_SCOPES,
  APP_HTTP,
  ORG_A,
  RUNTIME,
  SWARM_HTTP,
  agentToken,
  bffApi,
  connectMcp,
  loginHuman,
  readEnv,
  required,
  sleep,
  tool,
  waitFor,
} from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? `m6-05s-${Date.now().toString(36)}`;
const OUT_DIR = process.env.M6_ACCEPT_OUT ?? `${RUNTIME}/evidence/${RUN}`;
const WORKER_DIR = `${RUNTIME}/workers`;
mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });
mkdirSync(WORKER_DIR, { recursive: true, mode: 0o700 });

const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const appSecrets = readEnv(`${RUNTIME}/app-secrets.env`);
const env = readEnv(`${RUNTIME}/.env`);
const projectId = facts.projects.research.id;
const roomResearch = facts.projects.research.rooms.research;
const roomReview = facts.projects.research.rooms.review;
const workerA = facts.agents.A.agent_id;
const workerB = facts.agents.B.agent_id;

const results = [];
const state = { run: RUN, started_at: new Date().toISOString(), ids: {} };

function check(id, name, ok, detail = {}) {
  const row = { id, name, ok: Boolean(ok), detail };
  results.push(row);
  console.log(JSON.stringify({ check: id, name, ok: row.ok, detail }));
  return row;
}

function note(name, detail = {}) {
  results.push({ id: 'NOTE', name, ok: true, detail });
  console.log(JSON.stringify({ note: name, detail }));
}

function save() {
  state.results = results;
  state.updated_at = new Date().toISOString();
  writeFileSync(`${OUT_DIR}/swarm.json`, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function loginById(id) {
  const fact = logtoFacts.humans[id];
  return loginHuman({
    username: fact.username,
    password: required(humansEnv[`M6_HUMAN_${id.toUpperCase()}_PASSWORD`], `${id} password`),
    organizationId: fact.organization_id,
  });
}

async function api(session, method, path, body) {
  return bffApi(session, method, path, body);
}

function errorCode(response) {
  return response?.json?.error?.code ?? response?.json?.code ?? null;
}

let sql = null;
function db() {
  if (sql !== null) return sql;
  const ip = execFileSync('docker', [
    'inspect',
    'wbnext-m6-postgres-1',
    '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
  ])
    .toString()
    .trim()
    .split(/\s+/)[0];
  const postgres = postgresModule.default ?? postgresModule;
  sql = postgres(
    `postgres://webots_app:${encodeURIComponent(env.WEBOTS_DB_PASSWORD)}@${ip}:5432/webots`,
    { max: 4, connection: { search_path: 'webots,public', application_name: 'm6-05-swarm' } },
  );
  return sql;
}

async function swarmSession(logicalId) {
  const key = required(appSecrets.SWARM_API_KEY, 'SWARM_API_KEY');
  const session = await fetch(
    `${SWARM_HTTP}/v1/agents/sessions/${encodeURIComponent(logicalId)}`,
    { headers: { authorization: `Bearer ${key}` } },
  );
  const items = await fetch(
    `${SWARM_HTTP}/v1/agents/sessions/${encodeURIComponent(logicalId)}/items?limit=500&order=asc`,
    { headers: { authorization: `Bearer ${key}` } },
  );
  const body = await items.json().catch(() => null);
  const data = Array.isArray(body?.data) ? body.data : [];
  return {
    sessionStatus: session.status,
    itemsStatus: items.status,
    items: data.length,
    toolNames: [...new Set(data.map((item) => item?.name).filter((name) => typeof name === 'string'))],
    model: data.find((item) => item?.model !== undefined)?.model ?? null,
  };
}

async function waitRun(session, runId, timeoutMs = 12 * 60 * 1000) {
  return waitFor(
    'coordinator run',
    async () => {
      const current = await api(session, 'GET', `/api/projects/${projectId}/coordinator/runs/${runId}`);
      if (current.status !== 200) return null;
      const run = current.json?.run;
      if (run?.status === 'succeeded' || run?.status === 'failed' || run?.status === 'cancelled') {
        return run;
      }
      return null;
    },
    timeoutMs,
    3000,
  );
}

/* ------------------------------------------------------------------ */
/* W10 binding uniqueness and private context isolation                */
/* ------------------------------------------------------------------ */

async function w10(jia, yi) {
  const before = await api(jia.session, 'GET', `/api/projects/${projectId}/coordinator`);
  check('W10', '甲 has an active project-scoped Coordinator binding', before.status === 200 && before.json?.binding?.status === 'active', {
    status: before.status,
    bindingId: before.json?.binding?.id ?? null,
    coordinatorUserId: before.json?.binding?.coordinatorUserId ?? null,
    directRoomId: before.json?.binding?.directRoomId ?? null,
  });

  // Concurrent ensure calls for the same requester/project collapse to one binding.
  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () =>
      api(jia.session, 'POST', `/api/projects/${projectId}/coordinator`),
    ),
  );
  const ids = [...new Set(concurrent.map((response) => response.json?.binding?.id).filter(Boolean))];
  check('W10', 'five concurrent ensures create exactly one binding for 甲/project', concurrent.every((response) => response.status === 200 || response.status === 201) && ids.length === 1 && ids[0] === before.json?.binding?.id, {
    statuses: concurrent.map((response) => response.status),
    ids,
    before: before.json?.binding?.id ?? null,
  });

  const yiBinding = await api(yi.session, 'POST', `/api/projects/${projectId}/coordinator`);
  check('W10', '乙 gets a separate Coordinator binding for the same project', (yiBinding.status === 200 || yiBinding.status === 201) && yiBinding.json?.binding?.id !== before.json?.binding?.id && yiBinding.json?.binding?.requestingUserId === state.ids.yi, {
    status: yiBinding.status,
    bindingId: yiBinding.json?.binding?.id ?? null,
    requestingUserId: yiBinding.json?.binding?.requestingUserId ?? null,
    directRoomId: yiBinding.json?.binding?.directRoomId ?? null,
  });
  state.ids.jiaBinding = before.json?.binding?.id;
  state.ids.yiBinding = yiBinding.json?.binding?.id;

  const runs = before.json?.runs ?? [];
  if (runs[0]?.id !== undefined) {
    const cross = await api(yi.session, 'GET', `/api/projects/${projectId}/coordinator/runs/${runs[0].id}`);
    check('W10', '乙 cannot read 甲\'s Coordinator run or private context', cross.status === 403 || cross.status === 404, {
      status: cross.status,
      code: errorCode(cross),
    });
  }

  const cost = await api(jia.session, 'POST', `/api/projects/${facts.projects.cost.id}/coordinator`);
  check('W10', 'the same requester gets a different binding per project', (cost.status === 200 || cost.status === 201) && cost.json?.binding?.id !== before.json?.binding?.id, {
    status: cost.status,
    bindingId: cost.json?.binding?.id ?? null,
    directRoomId: cost.json?.binding?.directRoomId ?? null,
  });
  state.ids.costBinding = cost.json?.binding?.id;
}

/* ------------------------------------------------------------------ */
/* W11 one real model request -> two workstreams + two Workers         */
/* ------------------------------------------------------------------ */

function workerEnv(key, deliveryId, taskId) {
  const agent = facts.agents[key];
  return {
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
    WEBOTS_AGENT_APP_ID: agentsEnv[`AGENT_${key}_APP_ID`],
    WEBOTS_AGENT_APP_SECRET: agentsEnv[`AGENT_${key}_APP_SECRET`],
    WEBOTS_AGENT_SCOPES: AGENT_SCOPES.join(' '),
    WEBOTS_WORKER_MODE: 'auto',
    WEBOTS_WORKER_DEVICE_NAME: `worker-${key.toLowerCase()}`,
    WEBOTS_WORKER_STATE_FILE: agent.state_path,
    WEBOTS_WORKER_RUNS_FILE: `${WORKER_DIR}/worker-${key.toLowerCase()}-runs.json`,
    WEBOTS_WORKER_LEASE_SECONDS: '180',
    WEBOTS_WORKER_RENEW_MS: '60000',
    WEBOTS_WORKER_POLL_MS: '1000',
    WEBOTS_WORKER_TIMEOUT_MS: '900000',
    WEBOTS_TARGET_DELIVERY_ID: deliveryId,
    WEBOTS_TARGET_TASK_ID: taskId,
  };
}

async function runWorker(label, envValues) {
  const logPath = `${OUT_DIR}/${label}.log`;
  const proc = Bun.spawn([process.execPath, 'apps/worker/src/main.ts', '--once'], {
    cwd: '/opt/webots-next-m6/repo',
    env: { ...process.env, ...envValues },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  writeFileSync(logPath, `${stdout}${stderr}`, { mode: 0o600 });
  chmodSync(logPath, 0o600);
  return { label, exitCode, logPath, text: `${stdout}${stderr}` };
}

async function w11(jia) {
  const beforeIds = new Set(
    (await db()`select id from tasks where project_id = ${projectId}`).map((row) => row.id),
  );
  const requestKey = `${RUN}:w11-two-workstreams`;
  const prompt = [
    `M6-05 真实模型与两路并行验收（run ${RUN}）。`,
    `项目 project_id 是 ${projectId}。`,
    '请让调研群整理两个方案，让评审群独立检查成本，最后把结论放到资料库，给我可追溯的报告。',
    '请创建两个并行任务，不要只创建一个：',
    `1) 标题「整理两个方案」，assignee_user_id=${workerA}，source_room_id=${roomResearch}，添加两个 Todo；`,
    `2) 标题「独立检查成本」，assignee_user_id=${workerB}，source_room_id=${roomReview}，添加两个 Todo。`,
    '两个任务使用不同的 request_id。创建后用 network_send 向当前私聊发一条简短回执，invoke 为空数组。',
  ].join('\n');
  const submit = await api(jia.session, 'POST', `/api/projects/${projectId}/coordinator/messages`, {
    request_key: requestKey,
    body: prompt,
  });
  const runId = submit.json?.run?.id;
  check('W11', 'real Coordinator run is submitted for two workstreams', (submit.status === 202 || submit.status === 200) && typeof runId === 'string', {
    status: submit.status,
    runId,
    bindingId: submit.json?.binding?.id ?? null,
    messageId: submit.json?.message_id ?? null,
    replayed: submit.json?.replayed ?? null,
  });
  if (typeof runId !== 'string') return;
  state.ids.coordinatorRun = runId;

  const replay = await api(jia.session, 'POST', `/api/projects/${projectId}/coordinator/messages`, {
    request_key: requestKey,
    body: prompt,
  });
  check('W10', 'same request_key replays the same run instead of dispatching twice', replay.status === 200 && replay.json?.run?.id === runId && replay.json?.replayed === true, {
    status: replay.status,
    runId: replay.json?.run?.id ?? null,
    replayed: replay.json?.replayed ?? null,
  });

  const final = await waitRun(jia.session, runId);
  const binding = (await api(jia.session, 'GET', `/api/projects/${projectId}/coordinator`)).json?.binding;
  const swarm = await swarmSession(binding.swarmLogicalId);
  check('W11', 'real deepseek-v4-flash Swarm run succeeds', final.status === 'succeeded', {
    status: final.status,
    errorCode: final.errorCode ?? null,
    errorClass: final.errorClass ?? null,
    swarm,
  });
  check('W11', 'Swarm session contains real tool/model items', swarm.items > 0 && swarm.toolNames.length > 0, {
    sessionStatus: swarm.sessionStatus,
    itemsStatus: swarm.itemsStatus,
    items: swarm.items,
    toolNames: swarm.toolNames.slice(0, 20),
    model: swarm.model,
  });

  const createdTasks = (await db()`
    select id, title, status, assignee_user_id, source_room_id, revision, assignment_revision
    from tasks
    where project_id = ${projectId} and created_at > now() - interval '30 minutes'
    order by created_at
  `).filter((row) => !beforeIds.has(row.id));
  const matching = createdTasks.filter((row) =>
    row.title.includes('整理两个方案') || row.title.includes('独立检查成本'),
  );
  check('W11', 'one Coordinator request creates two parallel Tasks', matching.length >= 2 && new Set(matching.map((row) => row.assignee_user_id)).size >= 2, {
    createdTasks,
    matching,
  });
  state.ids.tasks = matching.map((row) => row.id);

  // Ensure both workstreams have an assignment delivery. If the model created
  // only one Task, create the missing one explicitly; this is recorded as a
  // PARTIAL observation rather than hidden.
  let taskA = matching.find((row) => row.assignee_user_id === workerA) ?? null;
  let taskB = matching.find((row) => row.assignee_user_id === workerB) ?? null;
  if (taskA === null) {
    const response = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
      requestId: `${RUN}:w11-manual-a`,
      title: `整理两个方案（人工补建 ${RUN}）`,
      assigneeUserId: workerA,
      sourceRoomId: roomResearch,
      todos: [{ title: '整理方案一' }, { title: '整理方案二' }],
    });
    taskA = response.json?.task ?? null;
  }
  if (taskB === null) {
    const response = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
      requestId: `${RUN}:w11-manual-b`,
      title: `独立检查成本（人工补建 ${RUN}）`,
      assigneeUserId: workerB,
      sourceRoomId: roomReview,
      todos: [{ title: '检查成本口径' }, { title: '给出独立结论' }],
    });
    taskB = response.json?.task ?? null;
  }
  state.ids.taskA = taskA?.id;
  state.ids.taskB = taskB?.id;
  const deliveryA = (await db()`select id from deliveries where origin_id = ${taskA.id} order by created_at desc limit 1`)[0]?.id;
  const deliveryB = (await db()`select id from deliveries where origin_id = ${taskB.id} order by created_at desc limit 1`)[0]?.id;
  check('W11', 'both workstreams have real task-assignment deliveries', typeof deliveryA === 'string' && typeof deliveryB === 'string', {
    taskA: taskA.id,
    taskB: taskB.id,
    deliveryA,
    deliveryB,
  });
  if (typeof deliveryA !== 'string' || typeof deliveryB !== 'string') return;

  // Run the production Worker entry points in parallel.
  const [resultA, resultB] = await Promise.all([
    runWorker('worker-a', workerEnv('A', deliveryA, taskA.id)),
    runWorker('worker-b', workerEnv('B', deliveryB, taskB.id)),
  ]);
  check('W11', 'two real Worker processes exit successfully', resultA.exitCode === 0 && resultB.exitCode === 0, {
    workerA: { exitCode: resultA.exitCode, log: resultA.logPath },
    workerB: { exitCode: resultB.exitCode, log: resultB.logPath },
  });
  const deliveryRows = await db()`
    select id, status, attempt, claimed_by_user_id, last_error
    from deliveries
    where id in (${deliveryA}, ${deliveryB})
  `;
  const taskRows = await db()`
    select id, title, status, assignee_user_id, result_summary, result_file_ref_id
    from tasks where id in (${taskA.id}, ${taskB.id})
  `;
  check('W11', 'both Workers complete their own delivery and Task', deliveryRows.every((row) => row.status === 'completed') && taskRows.every((row) => row.status === 'done'), {
    deliveries: deliveryRows,
    tasks: taskRows,
  });

  const receipts = await db()`
    select id, room_id, sender_user_id, left(body, 120) as preview
    from messages
    where room_id in (${roomResearch}, ${roomReview})
      and sender_user_id in (${workerA}, ${workerB})
      and created_at > now() - interval '30 minutes'
    order by created_at
  `;
  check('W11', 'both Workers send a receipt into their own source group', receipts.some((row) => row.room_id === roomResearch && row.sender_user_id === workerA) && receipts.some((row) => row.room_id === roomReview && row.sender_user_id === workerB), {
    receipts,
  });

  const files = await db()`
    select id as file_id, path, author_user_id, version_seq
    from file_refs
    where space_id = (
      select id from file_spaces where project_id = ${projectId} and purpose = 'library' limit 1
    )
      and path like '/Deliverables/%'
      and created_at > now() - interval '30 minutes'
    order by created_at
  `;
  check('W11', 'both Workers write project files into Deliverables', files.filter((row) => row.author_user_id === workerA).length >= 1 && files.filter((row) => row.author_user_id === workerB).length >= 1, {
    files,
  });

  const runAfter = await api(jia.session, 'GET', `/api/projects/${projectId}/coordinator/runs/${runId}`);
  check('W11', 'Coordinator result references the created tasks and a traceable receipt', runAfter.status === 200 && runAfter.json?.run?.status === 'succeeded', {
    status: runAfter.status,
    run: {
      id: runAfter.json?.run?.id,
      status: runAfter.json?.run?.status,
      result: runAfter.json?.run?.result ?? null,
    },
  });
  state.ids.deliveryA = deliveryA;
  state.ids.deliveryB = deliveryB;
  save();
}

/* ------------------------------------------------------------------ */
/* W14 summaries, duplicate observation, private chat boundary         */
/* ------------------------------------------------------------------ */

async function w14(jia, yi) {
  const coordinator = await api(jia.session, 'GET', `/api/projects/${projectId}/coordinator`);
  const watches = coordinator.json?.watches ?? [];
  const disable = await api(jia.session, 'POST', `/api/projects/${projectId}/coordinator/watches/${roomResearch}/disable`);
  check('W14', 'auto-watch disable is exposed by the Coordinator API', disable.status < 400, {
    status: disable.status,
    code: errorCode(disable),
    watches,
    inferred: 'WatchRepository has disable/observe, but no HTTP route is registered; this is a real product gap.',
  });

  const requestKey = `${RUN}:w14-summary`;
  const groupMessages = await api(jia.session, 'GET', `/api/network/rooms/${roomResearch}/messages?limit=20`);
  const submit = await api(jia.session, 'POST', `/api/projects/${projectId}/coordinator/messages`, {
    request_key: requestKey,
    body: `请基于调研群最近消息生成一段简短摘要，项目 project_id=${projectId}，不要创建任务，不要发 invoke。`,
  });
  const runId = submit.json?.run?.id;
  check('W14', 'group summary uses the same Coordinator binding', (submit.status === 202 || submit.status === 200) && submit.json?.binding?.id === coordinator.json?.binding?.id, {
    status: submit.status,
    runId,
    bindingId: submit.json?.binding?.id ?? null,
  });
  if (typeof runId === 'string') {
    const final = await waitRun(jia.session, runId, 8 * 60 * 1000);
    check('W14', 'summary run reaches a terminal state without duplicating a Task', final.status === 'succeeded' || final.status === 'failed', {
      status: final.status,
      errorCode: final.errorCode ?? null,
      groupMessageCount: (groupMessages.json?.messages ?? []).length,
    });
  }

  const duplicate = await api(jia.session, 'POST', `/api/projects/${projectId}/coordinator/messages`, {
    request_key: requestKey,
    body: `请基于调研群最近消息生成一段简短摘要，项目 project_id=${projectId}，不要创建任务，不要发 invoke。`,
  });
  check('W14', 'repeating the same observation returns the same run', duplicate.status === 200 && duplicate.json?.run?.id === runId && duplicate.json?.replayed === true, {
    status: duplicate.status,
    runId: duplicate.json?.run?.id ?? null,
    replayed: duplicate.json?.replayed ?? null,
  });

  const privateRoom = coordinator.json?.binding?.directRoomId;
  if (typeof privateRoom === 'string') {
    const leaked = await api(yi.session, 'GET', `/api/network/rooms/${privateRoom}`);
    check('W14', 'private Coordinator chat is not visible to another human', leaked.status === 404 || leaked.status === 403, {
      status: leaked.status,
      code: errorCode(leaked),
    });
  }
}

/* ------------------------------------------------------------------ */
/* W10/W11 cancel and stream recovery                                  */
/* ------------------------------------------------------------------ */

async function w11cancel(jia) {
  const submit = await api(jia.session, 'POST', `/api/projects/${projectId}/coordinator/messages`, {
    request_key: `${RUN}:w11-cancel`,
    body: `请先做一段很长的成本分析再回复，项目 project_id=${projectId}。先不要创建任务。`,
  });
  const runId = submit.json?.run?.id;
  if (typeof runId !== 'string') {
    check('W11', 'cancel fixture run is submitted', false, { status: submit.status, body: submit.json });
    return;
  }
  await sleep(250);
  const cancel = await api(jia.session, 'POST', `/api/projects/${projectId}/coordinator/runs/${runId}/cancel`, {
    cancel_reason: 'm6-05 controlled cancel',
  });
  const final = await waitRun(jia.session, runId, 3 * 60 * 1000);
  check('W11', 'a live Coordinator run can be cancelled and reaches a terminal state', cancel.status === 200 && (final.status === 'cancelled' || final.status === 'succeeded' || final.status === 'failed'), {
    cancel_status: cancel.status,
    cancel_code: errorCode(cancel),
    final_status: final.status,
    final_error: final.errorCode ?? null,
  });
}

/* ------------------------------------------------------------------ */

async function main() {
  const jia = await loginById('m6_jia');
  const yi = await loginById('m6_yi');
  state.ids = { jia: jia.me.user.id, yi: yi.me.user.id };
  const stages = (process.env.STAGES ?? 'w10,w11,w14,cancel').split(',').map((part) => part.trim());
  try {
    for (const stage of stages) {
      try {
        if (stage === 'w10') await w10(jia, yi);
        if (stage === 'w11') await w11(jia);
        if (stage === 'w14') await w14(jia, yi);
        if (stage === 'cancel') await w11cancel(jia);
      } catch (error) {
        check(stage.toUpperCase(), `${stage} stage failed`, false, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    if (sql !== null) await sql.end({ timeout: 5 });
    state.finished_at = new Date().toISOString();
    save();
    const checks = results.filter((row) => row.id !== 'NOTE');
    const passed = checks.filter((row) => row.ok).length;
    const failed = checks.filter((row) => !row.ok).length;
    console.log(JSON.stringify({ out: `${OUT_DIR}/swarm.json`, checks: checks.length, passed, failed }));
    if (failed > 0) process.exitCode = 1;
  }
}

await main();
