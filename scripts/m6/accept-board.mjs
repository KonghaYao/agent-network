#!/usr/bin/env bun
/**
 * M6-05 acceptance: Agent lifecycle, Board, three views, ACD Library,
 * room attachments, multi-person documents, permissions and MCP catalog.
 * All checks run against the live wbnext-m6 stack and never abort on failure.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import postgresModule from 'postgres';
import {
  AGENT_SCOPES,
  APP_HTTP,
  ORG_A,
  RUNTIME,
  agentToken,
  bffApi,
  connectMcp,
  cookieHeader,
  csrfFrom,
  listTools,
  loginHuman,
  readEnv,
  required,
  tool,
} from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? `m6-05b-${Date.now().toString(36)}`;
const OUT_DIR = process.env.M6_ACCEPT_OUT ?? `${RUNTIME}/evidence/${RUN}`;
mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });

const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const env = readEnv(`${RUNTIME}/.env`);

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

async function attempt(id, name, fn) {
  try {
    return await fn();
  } catch (error) {
    check(id, name, false, { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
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
    { max: 4, connection: { search_path: 'webots,public', application_name: 'm6-05-board' } },
  );
  return sql;
}

async function mcpClient(key = 'A', path = '/mcp', scopes = AGENT_SCOPES) {
  const token = await agentToken({
    appId: agentsEnv[`AGENT_${key}_APP_ID`],
    appSecret: agentsEnv[`AGENT_${key}_APP_SECRET`],
    organizationId: ORG_A,
    scopes,
  });
  const client = await connectMcp(token.token, `m6-05b-${key}-${path.replaceAll('/', '-')}`, path);
  return { client, token };
}

async function upload(session, roomId, fileName, text, requestId) {
  const form = new FormData();
  form.append('file', new File([text], fileName, { type: 'text/markdown' }));
  form.append('request_id', requestId);
  const response = await fetch(`${APP_HTTP}/api/network/rooms/${roomId}/attachments`, {
    method: 'POST',
    headers: {
      cookie: cookieHeader(session),
      'x-csrf-token': csrfFrom(session),
      accept: 'application/json',
    },
    body: form,
  });
  const raw = await response.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    json = null;
  }
  return { status: response.status, json, text: raw };
}

async function ensure() {
  if (state.sessions !== undefined) return state;
  const jia = await loginById('m6_jia');
  const yi = await loginById('m6_yi');
  const viewer = await loginById('m6_viewer');
  const bing = await loginById('m6_bing');
  state.sessions = { jia, yi, viewer, bing };
  state.ids.humans = {
    jia: jia.me.user.id,
    yi: yi.me.user.id,
    viewer: viewer.me.user.id,
    bing: bing.me.user.id,
  };
  return state;
}

/* ------------------------------------------------------------------ */
/* W04 unified user / agent management lifecycle                       */
/* ------------------------------------------------------------------ */

async function w04() {
  const { jia, yi } = (await ensure()).sessions;
  const base = `/api/agents`;

  const agents = await api(jia.session, 'GET', `${base}?scope=all`);
  check('W04', 'owner can list organization agents', agents.status === 200 && (agents.json?.agents ?? []).length >= 2, {
    status: agents.status,
    count: (agents.json?.agents ?? []).length,
  });

  const created = await api(jia.session, 'POST', base, {
    requestId: `${RUN}-w04-agent`,
    name: `M6-05 临时 Agent ${RUN}`,
    description: 'synthetic lifecycle agent',
    runtimeKind: 'coordinator_swarm',
  });
  const agentId = created.json?.agent?.id;
  state.ids.tempAgent = agentId;
  check('W04', 'owner creates a managed Agent with a local user row', (created.status === 201 || created.status === 200) && typeof agentId === 'string' && created.json?.agent?.kind === 'agent', {
    status: created.status,
    agentId,
    owner: created.json?.agent?.owner?.userId ?? null,
  });
  if (typeof agentId !== 'string') return;

  const claim = await api(jia.session, 'POST', `${base}/${agentId}/claim-codes`, {
    requestId: `${RUN}-w04-claim`,
    ttlSeconds: 600,
  });
  const claimCode = claim.json?.claimCode ?? claim.json?.claim_code ?? claim.json?.code;
  check('W04', 'owner can issue a one-time Agent claim code', claim.status === 201 && typeof claim.json?.code === 'string', {
    status: claim.status,
    claimCodeId: claim.json?.claimCode?.id ?? null,
    codeLength: typeof claim.json?.code === 'string' ? claim.json.code.length : 0,
  });
  const listedCodes = await api(jia.session, 'GET', `${base}/${agentId}/claim-codes`);
  check('W04', 'claim codes are listed with lifecycle metadata', listedCodes.status === 200, {
    status: listedCodes.status,
    count: (listedCodes.json?.claimCodes ?? listedCodes.json?.claim_codes ?? []).length,
  });

  const delegate = await api(jia.session, 'POST', `${base}/${agentId}/managers`, {
    requestId: `${RUN}-w04-manager`,
    managerUserId: state.ids.humans.yi,
  });
  const managerDevices = await api(yi.session, 'GET', `${base}/${agentId}/devices`);
  check('W04', 'owner delegates a manager, who can inspect the Agent device inventory', (delegate.status === 201 || delegate.status === 200) && managerDevices.status === 200, {
    delegate_status: delegate.status,
    manager_devices_status: managerDevices.status,
  });
  const removeManager = await api(jia.session, 'DELETE', `${base}/${agentId}/managers/${state.ids.humans.yi}`);
  check('W04', 'manager delegation can be removed', removeManager.status === 200, {
    status: removeManager.status,
    code: errorCode(removeManager),
  });

  // Pause prevents new assignment delivery at the shared network layer. Use
  // Worker A (an existing project member and claimed device) so the test hits
  // AGENT_UNAVAILABLE rather than TARGET_INVALID (not a project member).
  const workerAId = facts.agents.A.agent_id;
  const pause = await api(jia.session, 'POST', `${base}/${workerAId}/pause`, { reason: 'm6-05 acceptance pause' });
  const taskWhilePaused = await api(jia.session, 'POST', `/api/projects/${facts.projects.research.id}/tasks`, {
    requestId: `${RUN}-w04-paused-task`,
    title: `M6-05 暂停 Agent 任务 ${RUN}`,
    assigneeUserId: workerAId,
  });
  check('W04', 'paused Agent cannot receive a new task assignment', pause.status === 200 && taskWhilePaused.status >= 400 && errorCode(taskWhilePaused) === 'AGENT_UNAVAILABLE', {
    pause_status: pause.status,
    task_status: taskWhilePaused.status,
    code: errorCode(taskWhilePaused),
  });
  const resume = await api(jia.session, 'POST', `${base}/${workerAId}/resume`);
  check('W04', 'Agent can resume from pause', resume.status === 200 && (resume.json?.agent?.status === 'active' || resume.json?.status === 'active'), {
    status: resume.status,
    body: resume.json,
  });

  const taskWhileActive = await api(jia.session, 'POST', `/api/projects/${facts.projects.research.id}/tasks`, {
    requestId: `${RUN}-w04-active-task`,
    title: `M6-05 恢复后任务 ${RUN}`,
    assigneeUserId: workerAId,
  });
  check('W04', 'resumed Agent receives a new assignment delivery', (taskWhileActive.status === 201 || taskWhileActive.status === 200) && typeof taskWhileActive.json?.task?.id === 'string', {
    status: taskWhileActive.status,
    taskId: taskWhileActive.json?.task?.id ?? null,
  });
  const resumedTaskId = taskWhileActive.json?.task?.id;
  if (typeof resumedTaskId === 'string') {
    const delivery = (await db()`select id from deliveries where origin_id = ${resumedTaskId} and status = 'pending' limit 1`)[0];
    if (delivery !== undefined) {
      const cleanup = await mcpClient('A', '/mcp/manual');
      const claimed = await tool(cleanup.client, 'delivery_claim', { delivery_id: delivery.id, lease_seconds: 60 });
      const attempt = claimed.payload?.delivery?.attempt ?? claimed.payload?.attempt;
      const claimId = claimed.payload?.delivery?.claim_id ?? claimed.payload?.claim_id;
      if (claimed.ok) {
        await tool(cleanup.client, 'delivery_finish', {
          delivery_id: delivery.id,
          attempt,
          claim_id: claimId,
          status: 'failed',
          result: 'm6-05 pause/resume cleanup',
        });
      }
      await cleanup.client.close();
    }
  }

  // Transfer request to 乙, accept, verify owner history and audit.
  const transfer = await api(jia.session, 'POST', `${base}/${agentId}/transfer-requests`, {
    requestId: `${RUN}-w04-transfer`,
    toOwnerUserId: state.ids.humans.yi,
  });
  const transferId = transfer.json?.transfer?.id ?? transfer.json?.request?.id;
  check('W04', 'owner creates a transfer request for an Agent', (transfer.status === 201 || transfer.status === 200) && typeof transferId === 'string', {
    status: transfer.status,
    transferId,
    code: errorCode(transfer),
  });
  if (typeof transferId === 'string') {
    const accept = await api(yi.session, 'POST', `${base}/${agentId}/transfer-requests/${transferId}/accept`, {
      requestId: `${RUN}-w04-accept`,
    });
    const after = await api(yi.session, 'GET', `${base}/${agentId}`);
    check('W04', 'recipient accepts transfer and becomes sole owner', accept.status === 200 && after.json?.agent?.owner?.userId === state.ids.humans.yi, {
      accept_status: accept.status,
      owner: after.json?.agent?.owner?.userId ?? null,
      myRole: after.json?.agent?.myRole ?? null,
    });
  }

  const disable = await api(yi.session, 'POST', `${base}/${agentId}/disable`, { reason: 'm6-05 suspend for maintenance' });
  const disabledMe = await api(yi.session, 'GET', `${base}/${agentId}`);
  const restore = await api(yi.session, 'POST', `${base}/${agentId}/restore`);
  const restoredMe = await api(yi.session, 'GET', `${base}/${agentId}`);
  check('W04', 'Agent disable and restore are auditable and require a fresh claim', disable.status === 200 && disabledMe.json?.agent?.status === 'disabled' && restore.status === 200 && restoredMe.json?.agent?.status === 'active' && (restore.json?.requiresClaim === true || restore.json?.requires_claim === true), {
    disable_status: disable.status,
    disabled_status: disabledMe.json?.agent?.status ?? null,
    restore_status: restore.status,
    restored_status: restoredMe.json?.agent?.status ?? null,
    requiresClaim: restore.json?.requiresClaim ?? restore.json?.requires_claim ?? null,
  });

  const audit = await api(yi.session, 'GET', `${base}/${agentId}/audit?limit=50`);
  const actions = (audit.json?.audit ?? []).map((row) => row.action ?? row.type);
  check('W04', 'Agent audit records management lifecycle actions', audit.status === 200 && actions.length >= 4, {
    status: audit.status,
    actions: actions.slice(-10),
  });

  const archive = await api(yi.session, 'POST', `${base}/${agentId}/archive`, { reason: 'm6-05 acceptance complete' });
  const archivedMe = await api(yi.session, 'GET', `${base}/${agentId}`);
  const mutateArchived = await api(yi.session, 'POST', `${base}/${agentId}/pause`, { reason: 'must fail' });
  check('W04', 'archive is terminal and rejects further mutation', archive.status === 200 && archivedMe.json?.agent?.status === 'archived' && mutateArchived.status >= 400, {
    archive_status: archive.status,
    status: archivedMe.json?.agent?.status ?? null,
    mutate_status: mutateArchived.status,
    code: errorCode(mutateArchived),
  });

  // Management does not imply private-chat membership.
  const coordinator = await api(jia.session, 'GET', `/api/projects/${facts.projects.research.id}/coordinator`);
  const privateRoom = coordinator.json?.binding?.directRoomId;
  if (typeof privateRoom === 'string') {
    const leaked = await api(yi.session, 'GET', `/api/network/rooms/${privateRoom}`);
    check('W04', 'Agent management does not grant access to the Coordinator private chat', leaked.status === 404 || leaked.status === 403, {
      status: leaked.status,
      code: errorCode(leaked),
    });
  }
}

/* ------------------------------------------------------------------ */
/* W12 Board main data                                                 */
/* ------------------------------------------------------------------ */

async function patchTask(session, taskId, body) {
  return api(session, 'PATCH', `/api/tasks/${taskId}`, body);
}

async function w12() {
  const { jia } = (await ensure()).sessions;
  const projectId = facts.projects.research.id;
  const created = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w12-task`,
    title: `M6-05 Board 主数据 ${RUN}`,
    description: '两层结构、五状态、依赖、改派、冲突',
    sourceRoomId: facts.projects.research.rooms.research,
    todos: [
      { title: '整理访谈提纲', assigneeUserId: state.ids.humans.yi },
      { title: '汇总竞品资料' },
    ],
  });
  const task = created.json?.task;
  const taskId = task?.id;
  check('W12', 'Task is created with two Todos and a source room', (created.status === 201 || created.status === 200) && typeof taskId === 'string' && (task.todoCount === 2 || task.todos?.length === 2), {
    status: created.status,
    taskId,
    todoCount: task?.todoCount ?? task?.todos?.length ?? null,
    statusValue: task?.status ?? null,
    sourceRoomId: task?.sourceRoomId ?? null,
  });
  if (typeof taskId !== 'string') return;
  let revision = task.revision;

  const states = [];
  for (const [status, extra] of [
    ['running', {}],
    ['blocked', { blockedReason: '等待外部数据' }],
    ['running', { blockedReason: null }],
  ]) {
    const response = await patchTask(jia.session, taskId, { revision, status, ...extra });
    states.push({ requested: status, http: response.status, actual: response.json?.task?.status ?? null, code: errorCode(response) });
    if (response.status === 200) revision = response.json.task.revision;
  }
  // A Task can only enter done after its one-level Todos are done.
  const detailBeforeDone = await api(jia.session, 'GET', `/api/tasks/${taskId}`);
  for (const todo of detailBeforeDone.json?.task?.todos ?? []) {
    const doneTodo = await api(jia.session, 'PATCH', `/api/tasks/${taskId}/todos/${todo.id}`, {
      revision: todo.revision,
      status: 'done',
    });
    if (doneTodo.status !== 200) states.push({ requested: 'todo-done', http: doneTodo.status, code: errorCode(doneTodo) });
  }
  for (const [status, extra] of [
    ['done', { resultSummary: 'M6-05 Board 完成' }],
    ['pending', {}],
    ['closed', { closedReason: 'M6-05 验收关闭' }],
  ]) {
    const response = await patchTask(jia.session, taskId, { revision, status, ...extra });
    states.push({ requested: status, http: response.status, actual: response.json?.task?.status ?? null, code: errorCode(response) });
    if (response.status === 200) revision = response.json.task.revision;
  }
  check('W12', 'Task supports five statuses including block, done, reopen and close', states.every((row) => row.http === 200) && states[0].actual === 'running' && states[1].actual === 'blocked' && states[3].actual === 'done' && states[5].actual === 'closed', { states });

  const stale = await patchTask(jia.session, taskId, { revision: String(Number(revision) - 1), title: 'stale update' });
  check('W12', 'stale Task revision is rejected with STALE_REVISION', stale.status === 409 && (errorCode(stale) === 'STALE_REVISION' || errorCode(stale) === 'CONFLICT'), {
    status: stale.status,
    code: errorCode(stale),
  });

  // Dependency cycle between two disposable tasks.
  const depA = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w12-dep-a`,
    title: `M6-05 依赖 A ${RUN}`,
  });
  const depB = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w12-dep-b`,
    title: `M6-05 依赖 B ${RUN}`,
  });
  const aId = depA.json?.task?.id;
  const bId = depB.json?.task?.id;
  const addDep = await api(jia.session, 'POST', `/api/tasks/${aId}/dependencies`, { dependsOnTaskId: bId });
  const cycle = await api(jia.session, 'POST', `/api/tasks/${bId}/dependencies`, { dependsOnTaskId: aId });
  check('W12', 'Task dependency is added and a cycle is rejected', addDep.status === 201 && cycle.status >= 400, {
    add_status: addDep.status,
    cycle_status: cycle.status,
    cycle_code: errorCode(cycle),
  });
  const removeDep = await api(jia.session, 'DELETE', `/api/tasks/${aId}/dependencies/${bId}`);
  check('W12', 'Task dependency can be removed', removeDep.status === 200, { status: removeDep.status });

  // Reassignment increments assignment revision and cancels old delivery.
  const assign = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w12-assign`,
    title: `M6-05 改派 ${RUN}`,
    assigneeUserId: facts.agents.A.agent_id,
  });
  const assignId = assign.json?.task?.id;
  const oldDelivery = (await db()`select id, status from deliveries where origin_id = ${assignId} limit 1`)[0];
  const reassign = await patchTask(jia.session, assignId, {
    revision: assign.json.task.revision,
    assigneeUserId: facts.agents.B.agent_id,
    expectedAssignmentRevision: assign.json.task.assignmentRevision,
  });
  const deliveries = await db()`select id, status from deliveries where origin_id = ${assignId} order by created_at`;
  check('W12', 'reassignment bumps assignment generation, cancels old delivery and creates new one', reassign.status === 200 && reassign.json.task.assignmentRevision !== assign.json.task.assignmentRevision && deliveries.length === 2 && deliveries.some((row) => row.status === 'cancelled') && deliveries.some((row) => row.status === 'pending'), {
    status: reassign.status,
    oldAssignmentRevision: assign.json.task.assignmentRevision,
    newAssignmentRevision: reassign.json?.task?.assignmentRevision ?? null,
    deliveries,
    oldDelivery,
  });

  const activity = await api(jia.session, 'GET', `/api/projects/${projectId}/activity?taskId=${assignId}&limit=50`);
  check('W12', 'Activity records the Board lifecycle and reassignment', activity.status === 200 && (activity.json?.activity ?? []).length > 0, {
    status: activity.status,
    count: (activity.json?.activity ?? []).length,
    actions: (activity.json?.activity ?? []).map((row) => row.action).slice(0, 10),
  });

  // Todo update conflict.
  const todoTask = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w12-todo-conflict`,
    title: `M6-05 Todo 冲突 ${RUN}`,
    todos: [{ title: '可编辑 Todo' }],
  });
  const todo = todoTask.json?.task?.todos?.[0];
  const todoId = todo?.id ?? todo?.todoId;
  if (typeof todoId === 'string') {
    const first = await api(jia.session, 'PATCH', `/api/tasks/${todoTask.json.task.id}/todos/${todoId}`, {
      revision: todo.revision,
      status: 'running',
    });
    const second = await api(jia.session, 'PATCH', `/api/tasks/${todoTask.json.task.id}/todos/${todoId}`, {
      revision: todo.revision,
      title: 'stale todo',
    });
    check('W12', 'Todo update uses a revision and rejects a stale write', first.status === 200 && second.status === 409, {
      first_status: first.status,
      second_status: second.status,
      second_code: errorCode(second),
    });
  }
}

/* ------------------------------------------------------------------ */
/* W13 three views / personal hide / delivery vs task                  */
/* ------------------------------------------------------------------ */

async function w13() {
  const { jia, yi } = (await ensure()).sessions;
  const projectId = facts.projects.research.id;
  const roomId = facts.projects.research.rooms.research;
  const created = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w13-task`,
    title: `M6-05 三视图 ${RUN}`,
    assigneeUserId: state.ids.humans.yi,
    sourceRoomId: roomId,
    todos: [{ title: '乙的人工 Todo', assigneeUserId: state.ids.humans.yi }],
  });
  const taskId = created.json?.task?.id;
  const revision = created.json?.task?.revision;
  check('W13', 'a Task assigned to 乙 is created in the project Board', (created.status === 201 || created.status === 200) && typeof taskId === 'string', {
    status: created.status,
    taskId,
  });
  if (typeof taskId !== 'string') return;

  const myTasks = await api(yi.session, 'GET', '/api/tasks/my?filter=assigned&limit=100');
  const myRow = (myTasks.json?.tasks ?? []).find((row) => row.id === taskId);
  const board = await api(jia.session, 'GET', `/api/projects/${projectId}/tasks?roomId=${roomId}&limit=100`);
  const boardRow = (board.json?.tasks ?? []).find((row) => row.id === taskId);
  const detail = await api(yi.session, 'GET', `/api/tasks/${taskId}`);
  check('W13', 'My Tasks, room-filtered Board and Task detail return the same Task version', myTasks.status === 200 && board.status === 200 && detail.status === 200 && myRow !== undefined && boardRow !== undefined && detail.json?.task?.revision === revision, {
    my_status: myTasks.status,
    board_status: board.status,
    detail_status: detail.status,
    my_revision: myRow?.revision ?? null,
    board_revision: boardRow?.revision ?? null,
    detail_revision: detail.json?.task?.revision ?? null,
  });

  const hidePost = await api(jia.session, 'POST', `/api/tasks/${taskId}/hide`);
  const hidePatch = await api(jia.session, 'PATCH', `/api/tasks/${taskId}`, {
    revision,
    hidden: true,
  });
  const afterHide = await api(jia.session, 'GET', `/api/tasks/${taskId}`);
  const hidePersisted = Object.hasOwn(afterHide.json?.task ?? {}, 'hidden') || Object.hasOwn(afterHide.json?.task ?? {}, 'personalHidden');
  check('W13', 'personal per-user hide is exposed and persisted', hidePost.status < 400 || (hidePatch.status === 200 && hidePersisted), {
    post_status: hidePost.status,
    post_code: errorCode(hidePost),
    patch_status: hidePatch.status,
    patch_code: errorCode(hidePatch),
    persisted: hidePersisted,
    inferred: 'No personal-hide column/route exists; source visibility and room filter are different features.',
  });

  // Delivery completion must not close the Task. The recipient is 乙, so the
  // human BFF delivery endpoints are the correct identity for this check.
  const delivery = (await db()`select id from deliveries where origin_id = ${taskId} and status = 'pending' limit 1`)[0];
  if (delivery !== undefined) {
    const claim = await api(yi.session, 'POST', `/api/network/deliveries/${delivery.id}/claim`, { leaseSeconds: 60 });
    const attempt = claim.json?.delivery?.attempt;
    const claimId = claim.json?.delivery?.claimId ?? claim.json?.delivery?.claim_id;
    const finish = await api(yi.session, 'POST', `/api/network/deliveries/${delivery.id}/finish`, {
      attempt,
      claimId,
      report: 'completion of delivery only',
    });
    const taskAfter = await api(jia.session, 'GET', `/api/tasks/${taskId}`);
    check('W13', 'Delivery completion does not silently mark the Task done/closed', finish.status === 200 && taskAfter.json?.task?.status !== 'done' && taskAfter.json?.task?.status !== 'closed', {
      claim_status: claim.status,
      finish_status: finish.status,
      delivery_status: finish.json?.delivery?.status ?? null,
      task_status: taskAfter.json?.task?.status ?? null,
    });
  } else {
    check('W13', 'a pending assignment delivery exists for the completion check', false, { taskId });
  }
}

/* ------------------------------------------------------------------ */
/* W15 ACD real integration                                            */
/* ------------------------------------------------------------------ */

function fileEntry(body) {
  return body?.entry ?? body?.file ?? body;
}

async function w15() {
  const { jia } = (await ensure()).sessions;
  const projectId = facts.projects.research.id;
  const spaces = await api(jia.session, 'GET', '/api/files/spaces');
  const library = (spaces.json?.spaces ?? []).filter((space) => space.projectId === projectId && space.purpose === 'library');
  check('W15', 'project has exactly one ready long-lived ACD library space', spaces.status === 200 && library.length === 1 && library[0].status === 'ready', {
    status: spaces.status,
    count: library.length,
    space: library[0] === undefined ? null : { id: library[0].id, status: library[0].status, template: library[0].template },
  });

  const retry = await api(jia.session, 'POST', `/api/files/projects/${projectId}/library/retry`);
  check('W15', 'library provisioning retry is idempotent on a ready space', retry.status === 200, {
    status: retry.status,
    code: errorCode(retry),
  });

  const marker = `M6-05-中文检索标记-${RUN}`;
  const path = `/Research/M6-05-中文文件-${RUN}.md`;
  const write = await api(jia.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w15-write`,
    path,
    text: `# M6-05 中文文件\n\n${marker}\n`,
  });
  const entry = fileEntry(write.json);
  const fileId = entry?.fileId ?? write.json?.fileId;
  const versionId = entry?.versionId ?? write.json?.versionId;
  check('W15', 'Chinese file name and content are accepted into the template tree', (write.status === 201 || write.status === 200) && typeof fileId === 'string' && typeof versionId === 'string', {
    status: write.status,
    fileId,
    versionId,
    path: entry?.path ?? null,
    code: errorCode(write),
  });

  const search = await api(jia.session, 'GET', `/api/files/projects/${projectId}/search?q=${encodeURIComponent(marker)}`);
  const hits = search.json?.hits ?? search.json?.results ?? [];
  check('W15', 'file search matches Chinese content inside the project library', search.status === 200 && hits.some((hit) => hit.fileId === fileId || hit.file_id === fileId), {
    status: search.status,
    hits: hits.length,
  });

  const tree = await api(jia.session, 'GET', `/api/files/projects/${projectId}/entries?path=${encodeURIComponent('/Research')}`);
  check('W15', 'directory tree lists the Chinese file', tree.status === 200 && (tree.json?.entries ?? []).some((row) => row.name.includes(`M6-05-中文文件-${RUN}`)), {
    status: tree.status,
    entries: (tree.json?.entries ?? []).map((row) => row.name),
  });

  const read = await api(jia.session, 'GET', `/api/files/projects/${projectId}/files/${fileId}`);
  check('W15', 'file read returns inline Chinese content for small text', read.status === 200 && typeof read.json?.contentText === 'string' && read.json.contentText.includes(marker), {
    status: read.status,
    contentLength: read.json?.contentText?.length ?? null,
    encoding: read.json?.encoding ?? null,
  });

  // Binary versions return a short-lived download ticket; verify the original bytes.
  const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x7f, 0x4d, 0x36]);
  const binaryWrite = await api(jia.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w15-binary`,
    path: `/Deliverables/M6-05-binary-${RUN}.bin`,
    data_base64: binary.toString('base64'),
  });
  const binaryEntry = fileEntry(binaryWrite.json);
  const binaryFileId = binaryEntry?.fileId ?? binaryWrite.json?.fileId;
  const binaryRead = await api(jia.session, 'GET', `/api/files/projects/${projectId}/files/${binaryFileId}`);
  check('W15', 'binary file read returns a download ticket', binaryRead.status === 200 && typeof binaryRead.json?.download?.url === 'string', {
    binary_status: binaryWrite.status,
    read_status: binaryRead.status,
    encoding: binaryRead.json?.encoding ?? null,
    hasDownload: typeof binaryRead.json?.download?.url === 'string',
  });
  if (typeof binaryRead.json?.download?.url === 'string') {
    const url = new URL(binaryRead.json.download.url, APP_HTTP);
    const bytes = execFileSync('curl', ['-sS', '--fail', `${APP_HTTP}${url.pathname}${url.search}`], {
      maxBuffer: 4 * 1024 * 1024,
    });
    const expectedHash = createHash('sha256').update(binary).digest('hex');
    const actualHash = createHash('sha256').update(bytes).digest('hex');
    check('W15', 'original binary download returns the exact bytes', bytes.length === binary.length && actualHash === expectedHash, {
      bytes: bytes.length,
      expected: binary.length,
      hashMatches: actualHash === expectedHash,
    });
  }

  const reject = await api(jia.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w15-outside-template`,
    path: `/Outside/M6-05-${RUN}.md`,
    text: 'must be rejected',
  });
  check('W15', 'writing outside the fixed template is rejected', reject.status >= 400, {
    status: reject.status,
    code: errorCode(reject),
  });

  state.ids.library = { projectId, fileId, versionId, path, marker, entry };
}

/* ------------------------------------------------------------------ */
/* W16 room attachment vs Library, fixed delivery, share revoke        */
/* ------------------------------------------------------------------ */

async function w16() {
  const { jia } = (await ensure()).sessions;
  const projectId = facts.projects.research.id;
  const roomId = facts.projects.research.rooms.research;
  const agent = await mcpClient('A');
  const marker = `M6-05-ROOM-ONLY-${RUN}`;
  const uploadResult = await upload(
    jia.session,
    roomId,
    `M6-05-聊天附件-${RUN}.md`,
    `# 聊天附件\n\n${marker}\n`,
    `${RUN}-w16-attachment`,
  );
  const attachment = uploadResult.json?.attachment;
  check('W16', 'room attachment is uploaded into its own room workspace', uploadResult.status === 201 && typeof attachment?.fileId === 'string' && typeof attachment?.versionId === 'string', {
    status: uploadResult.status,
    fileId: attachment?.fileId ?? null,
    versionId: attachment?.versionId ?? null,
  });
  if (typeof attachment?.fileId !== 'string') return;

  const message = await api(jia.session, 'POST', `/api/network/rooms/${roomId}/messages`, {
    clientMessageId: `${RUN}-w16-message`,
    body: 'M6-05 聊天附件消息',
    attachments: [{ fileId: attachment.fileId, versionId: attachment.versionId }],
  });
  const fileRefId = message.json?.message?.attachments?.[0]?.fileRefId;
  check('W16', 'message references the immutable attachment version', (message.status === 200 || message.status === 201) && typeof fileRefId === 'string', {
    status: message.status,
    fileRefId: fileRefId ?? null,
  });

  const beforeCopy = await tool(agent.client, 'file_search', {
    project_id: projectId,
    query: marker,
  });
  check('W16', 'room attachment is not automatically copied into the Library', beforeCopy.ok && (beforeCopy.payload?.hits ?? []).length === 0, {
    hits: (beforeCopy.payload?.hits ?? []).length,
    code: beforeCopy.code,
  });

  const copyPath = `/Research/来自聊天-${RUN}.md`;
  const copy = await api(jia.session, 'POST', `/api/files/projects/${projectId}/room-refs`, {
    room_id: roomId,
    file_ref_id: fileRefId,
    request_id: `${RUN}-w16-copy`,
    path: copyPath,
  });
  const copyEntry = fileEntry(copy.json);
  const copiedFileId = copyEntry?.fileId ?? copy.json?.fileId;
  const copiedRefId = copy.json?.fileRefId ?? copyEntry?.fileRefId;
  const copiedVersionId = copyEntry?.versionId ?? copy.json?.versionId;
  check('W16', 'selected attachment is copied into the project Library as a new file', (copy.status === 201 || copy.status === 200) && typeof copiedFileId === 'string' && typeof copiedRefId === 'string', {
    status: copy.status,
    fileId: copiedFileId ?? null,
    fileRefId: copiedRefId ?? null,
    code: errorCode(copy),
  });

  // Fixed delivery: attach the ref to a Task, then update the source file.
  const task = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w16-task`,
    title: `M6-05 固定交付 ${RUN}`,
    assigneeUserId: facts.agents.A.agent_id,
  });
  const taskId = task.json?.task?.id;
  if (typeof taskId === 'string' && typeof copiedRefId === 'string' && typeof copiedFileId === 'string' && typeof copiedVersionId === 'string') {
    const update = await tool(agent.client, 'task_update', {
      task_id: taskId,
      revision: task.json.task.revision,
      status: 'done',
      result_summary: 'fixed delivery ref',
      result_file_ref_id: copiedRefId,
    });
    check('W16', 'Task accepts a fixed result file ref', update.ok, { code: update.code });
    const edit = await api(jia.session, 'POST', `/api/files/projects/${projectId}/writes`, {
      request_id: `${RUN}-w16-edit`,
      file_id: copiedFileId,
      base_version: copiedVersionId,
      text: `# 更新后的源文件\n\n${marker}-UPDATED\n`,
    });
    const fixed = await api(jia.session, 'GET', `/api/files/projects/${projectId}/refs/${copiedRefId}`);
    const taskAfter = await api(jia.session, 'GET', `/api/tasks/${taskId}`);
    check('W16', 'fixed delivery keeps the accepted version after the source file changes', edit.status === 200 && fixed.status === 200 && typeof fixed.json?.contentText === 'string' && fixed.json.contentText.includes(marker) && !fixed.json.contentText.includes('UPDATED') && taskAfter.json?.task?.resultFileRefId === copiedRefId, {
      edit_status: edit.status,
      fixed_status: fixed.status,
      fixed_version: fixed.json?.versionId ?? null,
      task_ref: taskAfter.json?.task?.resultFileRefId ?? null,
      task_status: taskAfter.json?.task?.status ?? null,
    });

    const share = await api(jia.session, 'POST', `/api/files/projects/${projectId}/files/${copiedFileId}/shares`, {
      version_id: copiedVersionId,
    });
    const shareId = share.json?.shareId;
    const shareUrl = share.json?.url;
    check('W16', 'file version can be shared through a revocable link', share.status === 201 && typeof shareId === 'string' && typeof shareUrl === 'string', {
      status: share.status,
      shareId,
      hasUrl: typeof shareUrl === 'string',
    });
    if (typeof shareId === 'string' && typeof shareUrl === 'string') {
      const url = new URL(shareUrl, APP_HTTP);
      const before = await fetch(`${APP_HTTP}${url.pathname}${url.search}`, { redirect: 'manual' });
      const revoke = await api(jia.session, 'DELETE', `/api/files/shares/${shareId}`);
      const after = await fetch(`${APP_HTTP}${url.pathname}${url.search}`, { redirect: 'manual' });
      check('W16', 'revoking a share invalidates its download ticket', before.status === 200 && revoke.status === 200 && after.status === 404, {
        before: before.status,
        revoke: revoke.status,
        after: after.status,
      });
    }
  }
  await agent.client.close();
}

/* ------------------------------------------------------------------ */
/* W17 multi-person document                                           */
/* ------------------------------------------------------------------ */

function writeBody(body) {
  const entry = fileEntry(body);
  return {
    fileId: entry?.fileId ?? body?.fileId ?? null,
    versionId: entry?.versionId ?? body?.versionId ?? null,
    versionSeq: entry?.versionSeq ?? body?.versionSeq ?? null,
    hash: entry?.hash ?? body?.hash ?? null,
    refId: body?.fileRefId ?? entry?.fileRefId ?? null,
    path: entry?.path ?? null,
  };
}

async function w17() {
  const { jia, yi, viewer } = (await ensure()).sessions;
  const projectId = facts.projects.research.id;
  const path = `/Deliverables/M6-05-多人文档-${RUN}.md`;
  const writer = await mcpClient('A');

  const v1 = await api(jia.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w17-v1`,
    path,
    text: '# 多人文档\n\nv1 由甲创建\n',
  });
  const w1 = writeBody(v1.json);
  check('W17', '甲 creates version 1', (v1.status === 201 || v1.status === 200) && typeof w1.fileId === 'string' && typeof w1.versionId === 'string', { status: v1.status, ...w1 });

  const read1 = await api(yi.session, 'GET', `/api/files/projects/${projectId}/files/${w1.fileId}`);
  const v2 = await api(jia.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w17-v2`,
    file_id: w1.fileId,
    base_version: w1.versionId,
    text: '# 多人文档\n\nv2 由甲继续编辑\n',
  });
  const w2 = writeBody(v2.json);
  check('W17', '乙 reads v1 and 甲 appends v2 on the head version', read1.status === 200 && v2.status === 200 && w2.versionId !== w1.versionId, {
    read_status: read1.status,
    write_status: v2.status,
    v1: w1.versionId,
    v2: w2.versionId,
  });

  const conflict = await api(yi.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w17-conflict`,
    file_id: w1.fileId,
    base_version: w1.versionId,
    text: '# 多人文档\n\n乙基于 v1 的冲突编辑\n',
  });
  const read2 = await api(yi.session, 'GET', `/api/files/projects/${projectId}/files/${w1.fileId}`);
  const v3 = await api(yi.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w17-v3`,
    file_id: w1.fileId,
    base_version: w2.versionId,
    text: '# 多人文档\n\nv3 由乙重新读取后合并\n',
  });
  const w3 = writeBody(v3.json);
  check('W17', 'stale human edit returns STALE_REVISION; re-read then merge succeeds', conflict.status === 409 && errorCode(conflict) === 'STALE_REVISION' && read2.status === 200 && v3.status === 200, {
    conflict_status: conflict.status,
    conflict_code: errorCode(conflict),
    reread_status: read2.status,
    merged_status: v3.status,
    v3: w3.versionId,
  });

  const agentWrite = await tool(writer.client, 'file_write', {
    project_id: projectId,
    request_id: `${RUN}-w17-agent-v4`,
    file_id: w1.fileId,
    base_version: w3.versionId,
    text: '# 多人文档\n\nv4 由 Worker A 追加\n',
  });
  check('W17', 'Agent A shares the same document version chain', agentWrite.ok && typeof agentWrite.payload?.file_ref_id === 'string', {
    code: agentWrite.code,
    versionId: agentWrite.payload?.version_id ?? null,
  });
  await writer.client.close();

  const history = await api(jia.session, 'GET', `/api/files/projects/${projectId}/files/${w1.fileId}/versions?limit=20`);
  const versions = history.json?.versions ?? [];
  const authors = new Set(versions.map((row) => row.authorName));
  check('W17', 'history records humans and Agent with authors and stable hashes', history.status === 200 && versions.length >= 4 && authors.size >= 2, {
    status: history.status,
    count: versions.length,
    authors: [...authors],
    hashes: versions.map((row) => row.hash).slice(0, 5),
  });

  const oldVersion = await api(jia.session, 'GET', `/api/files/projects/${projectId}/files/${w1.fileId}?version_id=${w1.versionId}`);
  const oldHistory = versions.find((row) => row.versionId === w1.versionId);
  check('W17', 'old version content hash matches the history record', oldVersion.status === 200 && typeof oldVersion.json?.contentText === 'string' && oldVersion.json.contentText.includes('v1 由甲创建') && oldVersion.json.hash === oldHistory?.hash, {
    status: oldVersion.status,
    oldHash: oldVersion.json?.hash ?? null,
    historyHash: oldHistory?.hash ?? null,
  });

  const viewerWrite = await api(viewer.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w17-viewer`,
    path: `/Deliverables/viewer-${RUN}.md`,
    text: 'viewer must not write',
  });
  check('W17', 'project viewer cannot write a document', viewerWrite.status === 403, {
    status: viewerWrite.status,
    code: errorCode(viewerWrite),
  });

  state.ids.collab = { projectId, fileId: w1.fileId, path, versions: versions.length };
}

/* ------------------------------------------------------------------ */
/* W18 full-chain permissions and revocation timing                    */
/* ------------------------------------------------------------------ */

async function w18() {
  const { jia, yi, viewer, bing } = (await ensure()).sessions;
  const projectId = facts.projects.research.id;

  const bingProject = await api(bing.session, 'GET', `/api/projects/${projectId}`);
  const bingTasks = await api(bing.session, 'GET', `/api/projects/${projectId}/tasks`);
  const bingFiles = await api(bing.session, 'GET', `/api/files/projects/${projectId}/entries`);
  check('W18', 'organization B user cannot open, list tasks or list files of project A', [bingProject, bingTasks, bingFiles].every((response) => response.status === 404 || response.status === 403), {
    project: bingProject.status,
    tasks: bingTasks.status,
    files: bingFiles.status,
  });

  const viewerTaskWrite = await api(viewer.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w18-viewer-task`,
    title: 'viewer must not create',
  });
  const viewerFileWrite = await api(viewer.session, 'POST', `/api/files/projects/${projectId}/writes`, {
    request_id: `${RUN}-w18-viewer-file`,
    path: `/Research/viewer-${RUN}.md`,
    text: 'viewer must not write',
  });
  check('W18', 'local project viewer is read-only for tasks and files', viewerTaskWrite.status === 403 && viewerFileWrite.status === 403, {
    task: viewerTaskWrite.status,
    file: viewerFileWrite.status,
  });

  const noStore = await api(jia.session, 'GET', '/api/me');
  const projectsResponse = await api(jia.session, 'GET', '/api/projects');
  check('W18', 'authenticated JSON APIs are marked no-store', noStore.headers['cache-control'] === 'no-store' && projectsResponse.headers['cache-control'] === 'no-store', {
    me: noStore.headers['cache-control'] ?? null,
    projects: projectsResponse.headers['cache-control'] ?? null,
  });

  // Measure role revocation to effective denial.
  const temp = await api(jia.session, 'POST', '/api/projects', {
    requestId: `${RUN}-w18-project`,
    name: `M6-05 撤权验收 ${RUN}`,
  });
  const tempId = temp.json?.project?.project?.id ?? temp.json?.project?.id;
  if (typeof tempId === 'string') {
    const invite = await api(jia.session, 'POST', `/api/projects/${tempId}/invitations`, {
      inviteeUserId: state.ids.humans.viewer,
      role: 'member',
    });
    const inviteId = invite.json?.invitation?.id;
    if (typeof inviteId === 'string') {
      await api(viewer.session, 'POST', `/api/projects/${tempId}/invitations/${inviteId}/accept`);
    }
    const before = await api(viewer.session, 'GET', `/api/projects/${tempId}`);
    const start = performance.now();
    const remove = await api(jia.session, 'DELETE', `/api/projects/${tempId}/members/${state.ids.humans.viewer}`);
    const after = await api(viewer.session, 'GET', `/api/projects/${tempId}`);
    const elapsed = Math.round(performance.now() - start);
    check('W18', 'removing a project member takes effect on the next request', before.status === 200 && remove.status === 200 && after.status === 404, {
      before: before.status,
      remove: remove.status,
      after: after.status,
      elapsed_ms: elapsed,
    });
  }

  // Role change to viewer is effective for writes.
  const role = await api(jia.session, 'PATCH', `/api/projects/${facts.projects.research.id}/members/${state.ids.humans.yi}`, {
    role: 'viewer',
  });
  const yiWriteAfter = await api(yi.session, 'POST', `/api/projects/${facts.projects.research.id}/tasks`, {
    requestId: `${RUN}-w18-yi-viewer`,
    title: 'role change must block write',
  });
  const roleBack = await api(jia.session, 'PATCH', `/api/projects/${facts.projects.research.id}/members/${state.ids.humans.yi}`, {
    role: 'member',
  });
  check('W18', 'demoting a member to viewer blocks the next write and can be restored', role.status === 200 && yiWriteAfter.status === 403 && roleBack.status === 200, {
    role_status: role.status,
    write_status: yiWriteAfter.status,
    restore_status: roleBack.status,
  });

  // Static shell does not disclose project/room data.
  const shell = await jia.session.request('GET', `/projects/${projectId}/board`, { headers: { accept: 'text/html' } });
  check('W18', 'project shell is static and does not embed project data', shell.status === 200 && !shell.text.includes('新产品调研'), {
    status: shell.status,
    bytes: shell.text.length,
  });
}

/* ------------------------------------------------------------------ */
/* W19 MCP catalog and removed tools                                   */
/* ------------------------------------------------------------------ */

async function w19() {
  const full = await mcpClient('A', '/mcp');
  const manual = await mcpClient('A', '/mcp/manual');
  const read = await mcpClient('A', '/mcp', ['network:read', 'task:read', 'file:read']);
  const fullTools = await listTools(full.client);
  const manualTools = await listTools(manual.client);
  const readTools = await listTools(read.client);
  const expectedDefault = facts.mcp?.default ?? [];
  const expectedManual = facts.mcp?.manual ?? [];
  const expectedRead = facts.mcp?.readonly ?? [];
  check('W19', 'default /mcp exposes exactly 17 tools', fullTools.length === 17 && expectedDefault.every((name) => fullTools.includes(name)), { count: fullTools.length, tools: fullTools });
  check('W19', 'manual /mcp/manual adds exactly the three delivery tools', manualTools.length === 20 && ['delivery_claim', 'delivery_renew', 'delivery_finish'].every((name) => manualTools.includes(name) && !fullTools.includes(name)), {
    count: manualTools.length,
    added: manualTools.filter((name) => !fullTools.includes(name)),
  });
  check('W19', 'read-only scope exposes 11 tools and no write tool', readTools.length === 11 && !readTools.some((name) => ['network_send', 'task_create', 'task_update', 'todo_update', 'file_write', 'file_move'].includes(name)), {
    count: readTools.length,
    tools: readTools,
  });

  const removed = ['network_memory_put', 'network_memory_list', 'network_agent_memory_get', 'network_focus_enable', 'network_focus_archive', 'network_client_guide', 'call'];
  const stillListed = removed.filter((name) => fullTools.includes(name) || manualTools.includes(name));
  const negative = [];
  for (const name of removed) {
    try {
      const result = await full.client.callTool({ name, arguments: {} });
      negative.push({ name, status: 'unexpected-success', isError: result.isError ?? false });
    } catch (error) {
      negative.push({ name, status: 'rejected', message: String(error.message ?? error).slice(0, 120) });
    }
  }
  check('W19', 'Memory, Focus, legacy secretary and generic call tools are absent and rejected', stillListed.length === 0 && negative.every((row) => row.status === 'rejected'), {
    stillListed,
    negative,
  });

  const mapPath = `${RUNTIME}/repo/docs/next/mcp-map.csv`;
  const map = readFileSync(mapPath);
  const rows = map.toString('utf8').replace(/^\uFEFF/, '').trim().split('\n').slice(1);
  const hash = createHash('sha256').update(map).digest('hex');
  const categories = {};
  for (const line of rows) {
    const columns = line.split(',');
    const category = columns[1];
    categories[category] = (categories[category] ?? 0) + 1;
  }
  check('W19', '143 legacy MCP tools are accounted for in the disposition map', rows.length === 143 && hash === 'be6bc26c38782f8f0f73d175bea8dcdee9d7dbc7066f0ecf0bf24d86f6ea2bbf', {
    rows: rows.length,
    sha256: hash,
    categories,
  });

  await full.client.close();
  await manual.client.close();
  await read.client.close();
}

/* ------------------------------------------------------------------ */

async function main() {
  await ensure();
  const stages = (process.env.STAGES ?? 'w04,w12,w13,w15,w16,w17,w18,w19').split(',').map((part) => part.trim());
  try {
    for (const stage of stages) {
      if (stage === 'w04') await attempt('W04', 'stage failed', w04);
      if (stage === 'w12') await attempt('W12', 'stage failed', w12);
      if (stage === 'w13') await attempt('W13', 'stage failed', w13);
      if (stage === 'w15') await attempt('W15', 'stage failed', w15);
      if (stage === 'w16') await attempt('W16', 'stage failed', w16);
      if (stage === 'w17') await attempt('W17', 'stage failed', w17);
      if (stage === 'w18') await attempt('W18', 'stage failed', w18);
      if (stage === 'w19') await attempt('W19', 'stage failed', w19);
    }
  } finally {
    if (sql !== null) await sql.end({ timeout: 5 });
    state.finished_at = new Date().toISOString();
    state.results = results;
    writeFileSync(`${OUT_DIR}/board.json`, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    const passed = results.filter((row) => row.id !== 'NOTE' && row.ok).length;
    const failed = results.filter((row) => row.id !== 'NOTE' && !row.ok).length;
    console.log(JSON.stringify({ out: `${OUT_DIR}/board.json`, checks: passed + failed, passed, failed }));
    if (failed > 0) process.exitCode = 1;
  }
}

await main();
