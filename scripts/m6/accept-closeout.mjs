#!/usr/bin/env bun
/**
 * M6-03 closeout acceptance for W13, W14 and W16 against the live wbnext-m6
 * stack. Every check hits the real BFF, Logto, PostgreSQL, ACD and Swarm; the
 * script never edits product state through SQL and never touches the old stack.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import postgresModule from 'postgres';
import { createUserTokenSigner } from '@webots/acd';
import {
  APP_HTTP,
  ORG_A,
  RUNTIME,
  bffApi,
  connectMcp,
  cookieHeader,
  csrfFrom,
  loginHuman,
  readEnv,
  required,
  tool,
} from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? `m6-03-closeout-${Date.now().toString(36)}`;
const OUT = process.env.M6_ACCEPT_OUT ?? `${RUNTIME}/evidence/m6-03-closeout`;
mkdirSync(OUT, { recursive: true, mode: 0o700 });

const SECTIONS = new Set(
  (process.env.M6_CLOSEOUT_SECTIONS ?? 'w13,w14,w16')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0),
);

const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const acdEnv = readEnv(`${RUNTIME}/acd.env`);
const env = readEnv(`${RUNTIME}/.env`);

const ACD_HTTP = 'http://127.0.0.1:18087';
const projectId = facts.projects.research.id;
const researchRoom = facts.projects.research.rooms.research;
const results = [];
const ids = {};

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

function errorCode(response) {
  return response?.json?.error?.code ?? response?.json?.code ?? null;
}

function loginById(id) {
  const fact = logtoFacts.humans[id];
  return loginHuman({
    username: fact.username,
    password: required(
      humansEnv[`M6_HUMAN_${id.toUpperCase()}_PASSWORD`],
      `${id} password`,
    ),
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
  ])
    .toString()
    .trim()
    .split(/\s+/)[0];
  const postgres = postgresModule.default ?? postgresModule;
  sql = postgres(
    `postgres://webots_app:${encodeURIComponent(env.WEBOTS_DB_PASSWORD)}@${ip}:5432/webots`,
    { max: 4, connection: { search_path: 'webots,public' } },
  );
  return sql;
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

async function roomAttachment(session, roomId, fileRefId) {
  return fetch(`${APP_HTTP}/api/network/rooms/${roomId}/attachments/${fileRefId}/content`, {
    headers: { cookie: cookieHeader(session), accept: 'application/json' },
  });
}

async function withAgentA(fn) {
  const { token, claims } = await agentA();
  const client = await connectMcp(token, 'm6-03-closeout', '/mcp');
  try {
    return await fn(client, claims);
  } finally {
    await client.close();
  }
}

async function agentA() {
  const response = await fetch('http://127.0.0.1:18085/oidc/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: required(agentsEnv.AGENT_A_APP_ID, 'agent app id'),
      client_secret: required(agentsEnv.AGENT_A_APP_SECRET, 'agent app secret'),
      resource: 'https://v2.net.peri-code.dev/api',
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
    throw new Error(`agent A token failed: ${response.status}`);
  }
  return {
    token: payload.access_token,
    claims: JSON.parse(
      Buffer.from(payload.access_token.split('.')[1], 'base64url').toString('utf8'),
    ),
  };
}

function sleep(ms) {
  return Bun.sleep(ms);
}

async function poll(fn, timeoutMs, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(intervalMs);
  }
  return null;
}

const sessions = {};

/* ------------------------------------------------------------------ */
/* W13 three views, personal hide, delivery vs task                    */
/* ------------------------------------------------------------------ */

async function w13() {
  const jia = sessions.jia;
  const yi = sessions.yi;
  const bing = sessions.bing;
  const yiId = yi.me.user.id;

  const created = await bffApi(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w13-task`,
    title: `M6-03 三视图与个人隐藏 ${RUN}`,
    assigneeUserId: yiId,
    sourceRoomId: researchRoom,
    todos: [{ title: '乙的待办', assigneeUserId: yiId }],
  });
  const taskId = created.json?.task?.id;
  const revision = created.json?.task?.revision;
  const updatedAt = created.json?.task?.updatedAt;
  check('W13', 'a shared Task is created once for both project members', created.status === 201 && typeof taskId === 'string', {
    status: created.status,
    taskId,
    revision,
  });
  if (typeof taskId !== 'string') return;
  ids.w13_task_id = taskId;

  const boardBefore = await bffApi(jia.session, 'GET', `/api/projects/${projectId}/tasks?roomId=${researchRoom}&limit=200`);
  const mineBefore = await bffApi(yi.session, 'GET', '/api/tasks/my?filter=assigned&limit=200');
  const detailBefore = await bffApi(yi.session, 'GET', `/api/tasks/${taskId}`);
  const visibleEverywhere =
    (boardBefore.json?.tasks ?? []).some((row) => row.id === taskId) &&
    (mineBefore.json?.tasks ?? []).some((row) => row.id === taskId) &&
    detailBefore.json?.task?.id === taskId;
  check('W13', 'My Tasks, room-filtered Board and Task detail share one Task', visibleEverywhere && detailBefore.json?.task?.revision === revision, {
    board: (boardBefore.json?.tasks ?? []).length,
    mine: (mineBefore.json?.tasks ?? []).length,
    revision: detailBefore.json?.task?.revision ?? null,
  });

  const activityBefore = await bffApi(jia.session, 'GET', `/api/projects/${projectId}/activity?taskId=${taskId}&limit=100`);
  const hidden = await bffApi(yi.session, 'POST', `/api/tasks/${taskId}/hide`);
  const hiddenDetail = await bffApi(yi.session, 'GET', `/api/tasks/${taskId}`);
  check('W13', 'the current user can hide a Task and its detail reports personalHidden', hidden.status === 200 && hiddenDetail.json?.task?.personalHidden === true, {
    status: hidden.status,
    personalHidden: hiddenDetail.json?.task?.personalHidden ?? null,
    revision: hiddenDetail.json?.task?.revision ?? null,
  });

  const mineAfter = await bffApi(yi.session, 'GET', '/api/tasks/my?filter=assigned&limit=200');
  const boardAfterRoom = await bffApi(yi.session, 'GET', `/api/projects/${projectId}/tasks?roomId=${researchRoom}&limit=200`);
  const boardAfterOther = await bffApi(jia.session, 'GET', `/api/projects/${projectId}/tasks?roomId=${researchRoom}&limit=200`);
  const yiHidden =
    !(mineAfter.json?.tasks ?? []).some((row) => row.id === taskId) &&
    !(boardAfterRoom.json?.tasks ?? []).some((row) => row.id === taskId);
  const jiaVisible = (boardAfterOther.json?.tasks ?? []).some((row) => row.id === taskId);
  check('W13', 'hide filters only the hiding user across My Tasks and Board', yiHidden && jiaVisible, {
    yi_mine: (mineAfter.json?.tasks ?? []).length,
    yi_board: (boardAfterRoom.json?.tasks ?? []).length,
    jia_board_has_task: jiaVisible,
  });

  const jiaDetail = await bffApi(jia.session, 'GET', `/api/tasks/${taskId}`);
  const activityAfterHide = await bffApi(jia.session, 'GET', `/api/projects/${projectId}/activity?taskId=${taskId}&limit=100`);
  const sharedUnchanged =
    jiaDetail.json?.task?.personalHidden === false &&
    jiaDetail.json?.task?.revision === revision &&
    jiaDetail.json?.task?.updatedAt === updatedAt &&
    (activityAfterHide.json?.activity ?? []).length ===
      (activityBefore.json?.activity ?? []).length;
  check('W13', 'hide changes neither the shared Task, revision, Activity nor other members', sharedUnchanged, {
    other_personal_hidden: jiaDetail.json?.task?.personalHidden ?? null,
    revision: jiaDetail.json?.task?.revision ?? null,
    updated_at_same: jiaDetail.json?.task?.updatedAt === updatedAt,
    activity_before: (activityBefore.json?.activity ?? []).length,
    activity_after: (activityAfterHide.json?.activity ?? []).length,
  });

  const hideAgain = await bffApi(yi.session, 'POST', `/api/tasks/${taskId}/hide`);
  const personalRows = (await db()`
    select count(*)::int as total from task_personal_hides
    where task_id = ${taskId} and user_id = ${yiId}
  `)[0];
  check('W13', 'hiding the same Task twice is idempotent', hideAgain.status === 200 && personalRows?.total === 1, {
    status: hideAgain.status,
    rows: personalRows?.total ?? null,
  });

  const delivery = (await db()`
    select id, status from deliveries
    where origin_id = ${taskId} and origin_kind = 'task_assignment'
    order by created_at desc limit 1
  `)[0];
  if (delivery === undefined) {
    check('W13', 'a pending assignment delivery exists for the completion check', false, { taskId });
  } else {
    const claim = await bffApi(yi.session, 'POST', `/api/network/deliveries/${delivery.id}/claim`, { leaseSeconds: 60 });
    const attempt = claim.json?.delivery?.attempt;
    const claimId = claim.json?.delivery?.claimId ?? claim.json?.delivery?.claim_id;
    const finish = await bffApi(yi.session, 'POST', `/api/network/deliveries/${delivery.id}/finish`, {
      attempt,
      claimId,
      report: 'delivery completed without closing the task',
    });
    const taskAfter = await bffApi(jia.session, 'GET', `/api/tasks/${taskId}`);
    const deliveryAfter = (await db()`
      select status from deliveries where id = ${delivery.id}
    `)[0];
    check('W13', 'completing the Delivery does not silently close the Task', finish.status === 200 && taskAfter.json?.task?.status !== 'done' && taskAfter.json?.task?.status !== 'closed', {
      claim_status: claim.status,
      finish_status: finish.status,
      delivery_status: deliveryAfter?.status ?? null,
      task_status: taskAfter.json?.task?.status ?? null,
    });
  }

  const unhidden = await bffApi(yi.session, 'DELETE', `/api/tasks/${taskId}/hide`);
  const mineRestored = await bffApi(yi.session, 'GET', '/api/tasks/my?filter=assigned&limit=200');
  check('W13', 'the same user can unhide and the row returns to every view', unhidden.status === 200 && unhidden.json?.task?.personalHidden === false && (mineRestored.json?.tasks ?? []).some((row) => row.id === taskId), {
    status: unhidden.status,
    personalHidden: unhidden.json?.task?.personalHidden ?? null,
    restored: (mineRestored.json?.tasks ?? []).some((row) => row.id === taskId),
  });

  const outsider = await bffApi(bing.session, 'POST', `/api/tasks/${taskId}/hide`);
  check('W13', 'a user outside the project cannot hide the Task', outsider.status === 404, {
    status: outsider.status,
    code: errorCode(outsider),
  });

  const patchHide = await bffApi(yi.session, 'PATCH', `/api/tasks/${taskId}`, {
    revision,
    hidden: true,
  });
  const patchDetail = await bffApi(yi.session, 'GET', `/api/tasks/${taskId}`);
  const patchUnhide = await bffApi(yi.session, 'PATCH', `/api/tasks/${taskId}`, {
    hidden: false,
  });
  check('W13', 'PATCH hidden is a personal toggle and does not require a shared revision', patchHide.status === 200 && patchDetail.json?.task?.personalHidden === true && patchUnhide.status === 200 && patchUnhide.json?.task?.personalHidden === false, {
    hide_status: patchHide.status,
    hidden_flag: patchDetail.json?.task?.personalHidden ?? null,
    unhide_status: patchUnhide.status,
  });
}

/* ------------------------------------------------------------------ */
/* W14 watch enable/disable and automatic runs                         */
/* ------------------------------------------------------------------ */

async function coordinatorSnapshot(session) {
  return bffApi(session, 'GET', `/api/projects/${projectId}/coordinator`);
}

async function w14() {
  const jia = sessions.jia;
  const yi = sessions.yi;
  const viewer = sessions.viewer;
  const snapshot = await coordinatorSnapshot(jia.session);
  const binding = snapshot.json?.binding;
  if (binding === undefined || binding === null) {
    check('W14', 'the project has an active Coordinator binding', false, {
      status: snapshot.status,
    });
    return;
  }
  ids.w14_binding_id = binding.id;
  ids.w14_coordinator_user_id = binding.coordinatorUserId;

  const member = await bffApi(jia.session, 'POST', `/api/network/rooms/${researchRoom}/members`, {
    userId: binding.coordinatorUserId,
  });
  if (![200, 201, 409].includes(member.status)) {
    note('Coordinator room membership add returned a non-success status', {
      status: member.status,
      code: errorCode(member),
    });
  }

  const enable = await bffApi(jia.session, 'POST', `/api/projects/${projectId}/coordinator/watches/${researchRoom}/enable`, {
    mode: 'mentions',
  });
  check('W14', 'the binding requester can enable a project group watch', enable.status === 200 && enable.json?.watch?.enabled === true && enable.json?.watch?.roomId === researchRoom, {
    status: enable.status,
    code: errorCode(enable),
    watch: enable.json?.watch ?? null,
  });
  if (enable.status !== 200) return;
  ids.w14_watch_seq = enable.json.watch.lastEventSeq;

  const before = await coordinatorSnapshot(jia.session);
  const runsBefore = (before.json?.runs ?? []).length;
  const knownRunIds = new Set((before.json?.runs ?? []).map((run) => run.id));

  const mentioned = await bffApi(yi.session, 'POST', `/api/network/rooms/${researchRoom}/messages`, {
    clientMessageId: `${RUN}-w14-mention`,
    body: `@${binding.coordinatorUserId.slice(0, 8)} 这是 M6-03 观察触发探针，请只回复一行确认，不要创建任务。`,
    targets: [{ userId: binding.coordinatorUserId, mention: true }],
  });
  const watchRun = await poll(
    async () => {
      const current = await coordinatorSnapshot(jia.session);
      const runs = current.json?.runs ?? [];
      return (
        runs.find(
          (run) =>
            !knownRunIds.has(run.id) &&
            run.requestKey?.startsWith(`watch:${researchRoom}:`),
        ) ?? null
      );
    },
    60_000,
    2_000,
  );
  const watchRows = watchRun === null
    ? []
    : (await db()`
        select id, request_key, status from coordinator_runs
        where id = ${watchRun.id}
      `);
  check('W14', 'a new mention in a watched project group creates exactly one run', mentioned.status < 400 && watchRun !== null && watchRows.length === 1, {
    message_status: mentioned.status,
    runs_before: runsBefore,
    run: watchRun === null ? null : { id: watchRun.id, requestKey: watchRun.requestKey, status: watchRun.status },
    db_rows: watchRows.length,
  });
  ids.w14_watch_run_id = watchRun?.id ?? null;

  if (watchRun !== null && !['succeeded', 'failed', 'cancelled'].includes(watchRun.status)) {
    const cancel = await bffApi(jia.session, 'POST', `/api/projects/${projectId}/coordinator/runs/${watchRun.id}/cancel`, {
      cancel_reason: 'm6-03 closeout probe',
    });
    note('watch probe run cancelled after the trigger was observed', {
      status: cancel.status,
      code: errorCode(cancel),
    });
    await poll(async () => {
      const current = await coordinatorSnapshot(jia.session);
      const run = (current.json?.runs ?? []).find((row) => row.id === watchRun.id);
      return run !== undefined && ['succeeded', 'failed', 'cancelled'].includes(run.status);
    }, 30_000, 1_500);
  }

  const duplicateKey = (await db()`
    select count(*)::int as total from coordinator_runs
    where binding_id = ${binding.id} and request_key = ${watchRun?.requestKey ?? ''}
  `)[0];
  const tasksUnderWatch = (await db()`
    select count(*)::int as total from tasks
    where project_id = ${projectId} and title like ${`%${RUN}%`}
  `)[0];
  check('W14', 'repeated observation of one event range does not duplicate the run or Task', watchRun !== null && duplicateKey?.total === 1 && (tasksUnderWatch?.total ?? 0) <= 1, {
    request_key: watchRun?.requestKey ?? null,
    runs_with_key: duplicateKey?.total ?? 0,
    tasks_with_run_marker: tasksUnderWatch?.total ?? 0,
  });

  const disable = await bffApi(jia.session, 'POST', `/api/projects/${projectId}/coordinator/watches/${researchRoom}/disable`);
  check('W14', 'the requester can disable the watch', disable.status === 200 && disable.json?.watch?.enabled === false, {
    status: disable.status,
    watch: disable.json?.watch ?? null,
  });

  const runsAfterDisable = (await coordinatorSnapshot(jia.session)).json?.runs?.length ?? 0;
  const secondMention = await bffApi(yi.session, 'POST', `/api/network/rooms/${researchRoom}/messages`, {
    clientMessageId: `${RUN}-w14-mention-disabled`,
    body: 'M6-03 停用观察后的消息，不应触发运行。',
    targets: [{ userId: binding.coordinatorUserId, mention: true }],
  });
  await sleep(15_000);
  const runsAfterWait = (await coordinatorSnapshot(jia.session)).json?.runs?.length ?? 0;
  check('W14', 'after disable a new message does not create a run', secondMention.status < 400 && runsAfterWait === runsAfterDisable, {
    message_status: secondMention.status,
    runs_after_disable: runsAfterDisable,
    runs_after_wait: runsAfterWait,
  });

  const direct = await bffApi(jia.session, 'PUT', `/api/projects/${projectId}/coordinator/watches/${binding.directRoomId}`, {
    enabled: true,
    mode: 'mentions',
  });
  check('W14', 'the private Coordinator chat can never be watched', direct.status === 403, {
    status: direct.status,
    code: errorCode(direct),
  });

  const otherMember = await bffApi(yi.session, 'PUT', `/api/projects/${projectId}/coordinator/watches/${researchRoom}`, {
    enabled: true,
    mode: 'mentions',
  });
  const readOnlyViewer = await bffApi(viewer.session, 'PUT', `/api/projects/${projectId}/coordinator/watches/${researchRoom}`, {
    enabled: true,
    mode: 'mentions',
  });
  const denied = (status) => status === 403 || status === 404;
  check('W14', 'non-requesters and read-only members cannot change another binding watch', denied(otherMember.status) && denied(readOnlyViewer.status), {
    member_status: otherMember.status,
    member_code: errorCode(otherMember),
    member_message: otherMember.json?.error?.message ?? null,
    viewer_status: readOnlyViewer.status,
    viewer_code: errorCode(readOnlyViewer),
    viewer_message: readOnlyViewer.json?.error?.message ?? null,
  });

  const reenable = await bffApi(jia.session, 'PUT', `/api/projects/${projectId}/coordinator/watches/${researchRoom}`, {
    enabled: true,
    mode: 'mentions',
  });
  check('W14', 're-enabling a watch resumes from the current head', reenable.status === 200 && reenable.json?.watch?.enabled === true && BigInt(reenable.json.watch.lastEventSeq) >= BigInt(ids.w14_watch_seq), {
    status: reenable.status,
    earlier: ids.w14_watch_seq,
    current: reenable.json?.watch?.lastEventSeq ?? null,
  });
  await bffApi(jia.session, 'POST', `/api/projects/${projectId}/coordinator/watches/${researchRoom}/disable`);
}

/* ------------------------------------------------------------------ */
/* W16 source expiry with a fixed Library delivery                     */
/* ------------------------------------------------------------------ */

async function acd(path, method = 'GET', body = undefined) {
  const response = await fetch(`http://127.0.0.1:18087${path}`, {
    method,
    headers: {
      authorization: `Bearer ${required(acdEnv.ACD_SERVICE_TOKEN, 'ACD service token')}`,
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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

async function w16() {
  const jia = sessions.jia;
  const yi = sessions.yi;
  const yiId = yi.me.user.id;
  const marker = `M6-03-SOURCE-EXPIRY-${RUN}`;

  const room = await bffApi(jia.session, 'POST', '/api/network/rooms/group', {
    title: `M6-03 源过期夹具 ${RUN}`,
    memberUserIds: [yiId],
  });
  const roomId = room.json?.room?.id ?? room.json?.id;
  check('W16', 'an isolated fixture room is created for the source-expiry scenario', (room.status === 201 || room.status === 200) && typeof roomId === 'string', {
    status: room.status,
    roomId: roomId ?? null,
  });
  if (typeof roomId !== 'string') return;
  ids.w16_room_id = roomId;

  const uploaded = await upload(
    jia.session,
    roomId,
    `m6-03-source-expiry-${RUN}.md`,
    `# Source expiry fixture\n\n${marker}\n`,
    `${RUN}-w16-source`,
  );
  const attachment = uploaded.json?.attachment;
  check('W16', 'the fixture attachment lives in the disposable room workspace', uploaded.status === 201 && typeof attachment?.fileId === 'string' && typeof attachment?.versionId === 'string', {
    status: uploaded.status,
    fileId: attachment?.fileId ?? null,
    versionId: attachment?.versionId ?? null,
  });
  if (typeof attachment?.fileId !== 'string' || typeof attachment?.versionId !== 'string') {
    return;
  }

  const message = await bffApi(jia.session, 'POST', `/api/network/rooms/${roomId}/messages`, {
    clientMessageId: `${RUN}-w16-message`,
    body: 'M6-03 源过期夹具消息',
    attachments: [
      { fileId: attachment.fileId, versionId: attachment.versionId },
    ],
  });
  const sourceFileRef = message.json?.message?.attachments?.[0]?.fileRefId;
  check('W16', 'the message pins the immutable attachment version', message.status === 200 && typeof sourceFileRef === 'string', {
    status: message.status,
    attachments: (message.json?.message?.attachments ?? []).length,
    fileRefId: sourceFileRef ?? null,
  });
  if (typeof sourceFileRef !== 'string') return;
  ids.w16_source_file_ref = sourceFileRef;

  const sourceBefore = await roomAttachment(yi.session, roomId, sourceFileRef);
  const sourceText = await sourceBefore.text();
  check('W16', 'the second room member can read the source attachment before expiry', sourceBefore.status === 200 && sourceText.includes(marker), {
    status: sourceBefore.status,
    bytes: sourceText.length,
  });

  const copy = await bffApi(jia.session, 'POST', `/api/files/projects/${projectId}/room-refs`, {
    room_id: roomId,
    file_ref_id: sourceFileRef,
    request_id: `${RUN}-w16-copy`,
    path: `/Research/M6-03-source-expiry-${RUN}.md`,
  });
  const copyEntry = copy.json?.entry ?? copy.json?.file ?? copy.json;
  const libraryFileId = copyEntry?.fileId ?? copy.json?.fileId;
  const libraryRefId = copy.json?.fileRefId ?? copyEntry?.fileRefId;
  const libraryVersionId = copyEntry?.versionId ?? copy.json?.versionId;
  check('W16', 'the fixed source version is copied into the project Library', (copy.status === 201 || copy.status === 200) && typeof libraryFileId === 'string' && typeof libraryRefId === 'string' && typeof libraryVersionId === 'string', {
    status: copy.status,
    fileId: libraryFileId ?? null,
    fileRefId: libraryRefId ?? null,
    versionId: libraryVersionId ?? null,
    code: errorCode(copy),
  });
  if (typeof libraryFileId !== 'string' || typeof libraryRefId !== 'string' || typeof libraryVersionId !== 'string') return;
  ids.w16_library_file_id = libraryFileId;
  ids.w16_library_ref_id = libraryRefId;

  const libraryBefore = await bffApi(yi.session, 'GET', `/api/files/projects/${projectId}/refs/${libraryRefId}`);
  check('W16', 'the second member can read the fixed Library ref', libraryBefore.status === 200 && typeof libraryBefore.json?.contentText === 'string' && libraryBefore.json.contentText.includes(marker), {
    status: libraryBefore.status,
    versionId: libraryBefore.json?.versionId ?? null,
  });

  const task = await bffApi(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w16-task`,
    title: `M6-03 固定交付 ${RUN}`,
    assigneeUserId: facts.agents.A.agent_id,
  });
  const taskId = task.json?.task?.id;
  const taskRevision = task.json?.task?.revision;
  if (typeof taskId !== 'string') {
    check('W16', 'a Task can point at the fixed Library ref', false, { status: task.status });
    return;
  }
  ids.w16_task_id = taskId;
  const fixed = await withAgentA(async (client) =>
    tool(client, 'task_update', {
      task_id: taskId,
      revision: taskRevision,
      status: 'done',
      result_summary: 'fixed library delivery',
      result_file_ref_id: libraryRefId,
    }),
  );
  const taskAfter = await bffApi(jia.session, 'GET', `/api/tasks/${taskId}`);
  check('W16', 'the Task records the fixed Library ref as its delivery', fixed.ok && taskAfter.json?.task?.resultFileRefId === libraryRefId, {
    tool_ok: fixed.ok,
    code: fixed.code,
    task_ref: taskAfter.json?.task?.resultFileRefId ?? null,
    task_status: taskAfter.json?.task?.status ?? null,
  });

  const space = (await db()`
    select acd_space_id from file_spaces where room_id = ${roomId} and purpose = 'room'
  `)[0];
  const sourceSpaceId = space?.acd_space_id ?? null;
  const grantsBefore = sourceSpaceId === null ? null : await acd(`/v2/spaces/${sourceSpaceId}/grants`);
  const beforeActors = (grantsBefore?.json?.grants ?? []).map((grant) => grant.actor_id ?? grant.actorId);

  const removed = await bffApi(jia.session, 'DELETE', `/api/network/rooms/${roomId}/members/${yiId}`);
  const revoked = await poll(async () => {
    const response = await roomAttachment(yi.session, roomId, sourceFileRef);
    return response.status === 404 ? response : null;
  }, 30_000, 1_500);
  check('W16', 'after the source room grant is revoked the source attachment is 404', removed.status === 200 && revoked !== null, {
    remove_status: removed.status,
    source_status: revoked?.status ?? null,
    source_ref: sourceFileRef,
  });

  const libraryAfter = await bffApi(yi.session, 'GET', `/api/files/projects/${projectId}/refs/${libraryRefId}`);
  check('W16', 'the fixed Library ref stays readable after the source becomes unreadable', libraryAfter.status === 200 && typeof libraryAfter.json?.contentText === 'string' && libraryAfter.json.contentText.includes(marker), {
    status: libraryAfter.status,
    versionId: libraryAfter.json?.versionId ?? null,
    bytes: typeof libraryAfter.json?.contentText === 'string' ? libraryAfter.json.contentText.length : 0,
  });

  const grantsAfter = sourceSpaceId === null ? null : await acd(`/v2/spaces/${sourceSpaceId}/grants`);
  const afterActors = (grantsAfter?.json?.grants ?? []).map((grant) => grant.actor_id ?? grant.actorId);
  check('W16', 'ACD itself no longer lists the removed member grant on the source space', grantsBefore !== null && grantsAfter !== null && !afterActors.includes(`wb_${yiId}`), {
    space_id: sourceSpaceId,
    actors_before: beforeActors,
    actors_after: afterActors,
    removed_actor: `wb_${yiId}`,
  });

  // Direct ACD proof: the removed member's own token can no longer read the
  // expired source version, while the copied Library version stays readable.
  const signer = createUserTokenSigner({
    privateKeyPem: readFileSync(required(env.ACD_SIGNING_KEY_FILE, 'ACD signing key'), 'utf8'),
    issuer: required(acdEnv.ACD_TRUSTED_ISSUER, 'ACD issuer'),
    audience: required(acdEnv.ACD_TRUSTED_AUDIENCE, 'ACD audience'),
    ttlSeconds: 60,
  });
  const librarySpace = (await db()`
    select acd_space_id from file_spaces
    where project_id = ${projectId} and purpose = 'library'
  `)[0];
  const librarySpaceId = librarySpace?.acd_space_id ?? null;
  if (sourceSpaceId !== null && librarySpaceId !== null) {
    const yiToken = signer(yiId);
    const sourceAcd = await fetch(
      `${ACD_HTTP}/v2/spaces/${sourceSpaceId}/versions/${attachment.versionId}/content`,
      { headers: { authorization: `Bearer ${yiToken}` } },
    );
    const libraryAcd = await fetch(
      `${ACD_HTTP}/v2/spaces/${librarySpaceId}/versions/${libraryVersionId}/content`,
      { headers: { authorization: `Bearer ${yiToken}` } },
    );
    check('W16', 'ACD denies the expired source version but still serves the fixed Library version', sourceAcd.status === 404 && libraryAcd.status === 200, {
      source_status: sourceAcd.status,
      library_status: libraryAcd.status,
      source_space: sourceSpaceId,
      library_space: librarySpaceId,
      source_version: attachment.versionId,
      library_version: libraryVersionId,
    });
  } else {
    check('W16', 'ACD spaces are resolvable for the direct source/Library read', false, {
      source_space: sourceSpaceId,
      library_space: librarySpaceId,
    });
  }

  const share = await bffApi(jia.session, 'POST', `/api/files/projects/${projectId}/files/${libraryFileId}/shares`, {
    version_id: libraryVersionId,
  });
  const shareId = share.json?.shareId;
  const shareUrl = share.json?.url;
  if (typeof shareId !== 'string' || typeof shareUrl !== 'string') {
    check('W16', 'the fixed Library version can be shared through a revocable link', false, {
      status: share.status,
      code: errorCode(share),
    });
    return;
  }
  const sharePath = new URL(shareUrl, APP_HTTP);
  const downloadBefore = await fetch(`${APP_HTTP}${sharePath.pathname}${sharePath.search}`, {
    redirect: 'manual',
  });
  const revoke = await bffApi(jia.session, 'DELETE', `/api/files/shares/${shareId}`);
  const downloadAfter = await fetch(`${APP_HTTP}${sharePath.pathname}${sharePath.search}`, {
    redirect: 'manual',
  });
  check('W16', 'revoking the share makes the fixed version download 404', downloadBefore.status === 200 && revoke.status === 200 && downloadAfter.status === 404, {
    before: downloadBefore.status,
    revoke: revoke.status,
    after: downloadAfter.status,
    share_id: shareId,
  });
}

/* ------------------------------------------------------------------ */

const startedAt = new Date().toISOString();
try {
  sessions.jia = await loginById('m6_jia');
  sessions.yi = await loginById('m6_yi');
  sessions.viewer = await loginById('m6_viewer');
  sessions.bing = await loginById('m6_bing');
  if (SECTIONS.has('w13')) await w13();
  if (SECTIONS.has('w14')) await w14();
  if (SECTIONS.has('w16')) await w16();
} catch (error) {
  check('RUN', 'closeout script completed without an unexpected exception', false, {
    error: error instanceof Error ? error.message : String(error),
  });
}

if (sql !== null) await sql.end({ timeout: 5 });
const failed = results.filter((row) => row.id !== 'NOTE' && !row.ok);
const output = {
  run: RUN,
  sections: [...SECTIONS],
  started_at: startedAt,
  finished_at: new Date().toISOString(),
  app: APP_HTTP,
  project_id: projectId,
  ids,
  results,
  failed: failed.length,
};
writeFileSync(`${OUT}/closeout.json`, JSON.stringify(output, null, 2));
console.log(
  JSON.stringify({
    out: `${OUT}/closeout.json`,
    checks: results.filter((row) => row.id !== 'NOTE').length,
    failed: failed.length,
    ids,
  }),
);
process.exit(failed.length === 0 ? 0 : 1);
