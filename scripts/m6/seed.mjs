#!/usr/bin/env bun
/**
 * M6-02 real-API seed on the fresh wbnext-m6 stack.
 *
 * Stage `setup`:
 *   - real BFF+Logto login for 甲/乙/viewer/丙
 *   - two local Agents, two M2M device claims
 *   - project 新产品调研 (调研群/评审群) + 内部成本
 *   - two parallel Board tasks with todos, viewer read-only checks
 *   - real ACD Library file via Agent A MCP
 *   - real deepseek-v4-flash Coordinator binding/run
 *   - MCP 17/20/11 catalog check
 *
 * Stage `workers` runs Worker A/B against the two Task assignment deliveries,
 * then a second Agent-A connection context (worker-a2).
 *
 * Secrets are read from 0600 runtime files and never written to evidence.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { NetworkClient, FileStateStore } from '@webots/sdk';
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
  listTools,
  loginHuman,
  readEnv,
  required,
  tool,
  waitFor,
} from './lib.mjs';

const STAGE = process.env.M6_SEED_STAGE ?? 'all';
const REPO = '/opt/webots-next-m6/repo';
const WORKER_DIR = `${RUNTIME}/workers`;
const FACTS_PATH = `${RUNTIME}/m6-seed.json`;
const RUN_ID = process.env.M6_SEED_RUN ?? 'm6-02';

const facts = existsSync(FACTS_PATH)
  ? JSON.parse(readFileSync(FACTS_PATH, 'utf8'))
  : { run_id: RUN_ID, generated_at: new Date().toISOString() };

function saveFacts() {
  writeFileSync(FACTS_PATH, `${JSON.stringify(facts, null, 2)}\n`, { mode: 0o600 });
  chmodSync(FACTS_PATH, 0o600);
}

function log(event, detail = {}) {
  console.log(JSON.stringify({ event, ...detail }));
}

function check(name, ok, detail = {}) {
  if (!ok) throw new Error(`CHECK FAILED: ${name} ${JSON.stringify(detail)}`);
  log(`PASS ${name}`, detail);
}

const env = readEnv(`${RUNTIME}/.env`);
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const appSecrets = readEnv(`${RUNTIME}/app-secrets.env`);
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));

function loginById(id) {
  const fact = logtoFacts.humans[id];
  const password = required(
    humansEnv[`M6_HUMAN_${id.toUpperCase()}_PASSWORD`],
    `${id} password`,
  );
  return loginHuman({
    username: fact.username,
    password,
    organizationId: fact.organization_id,
  });
}

function dbClient() {
  const ip = execFileSync('docker', [
    'inspect',
    'wbnext-m6-postgres-1',
    '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
  ])
    .toString()
    .trim()
    .split(/\s+/)[0];
  if (ip === undefined) throw new Error('postgres container IP missing');
  const postgres = postgresModule.default ?? postgresModule;
  return postgres(
    `postgres://webots_app:${encodeURIComponent(env.WEBOTS_DB_PASSWORD)}@${ip}:5432/webots`,
    { max: 4, connection: { search_path: 'webots,public', application_name: 'm6-02-seed' } },
  );
}

async function findByName(session, listPath, name, key = 'displayName') {
  const response = await bffApi(session, 'GET', listPath);
  if (response.status !== 200) throw new Error(`${listPath} failed: ${response.status}`);
  const list = response.json?.agents ?? response.json?.projects ?? [];
  return list.find((item) => item[key] === name) ?? null;
}

async function ensureAgent(jia, name, requestId) {
  const existing = await findByName(jia, '/api/agents?scope=all', name);
  if (existing !== null) {
    log('agent_reused', { name, agent_id: existing.id });
    return existing;
  }
  const response = await bffApi(jia, 'POST', '/api/agents', {
    requestId,
    name,
    description: 'M6-02 real Worker Agent',
    runtimeKind: 'coordinator_swarm',
  });
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(`create agent ${name} failed: ${response.status} ${response.text.slice(0, 300)}`);
  }
  const agent = response.json?.agent;
  if (typeof agent?.id !== 'string') throw new Error(`agent id missing for ${name}`);
  log('agent_created', { name, agent_id: agent.id });
  return agent;
}

async function ensureProject(jia, input) {
  const existing = await findByName(jia, '/api/projects', input.name, 'name');
  if (existing !== null) {
    const detail = await bffApi(jia, 'GET', `/api/projects/${existing.id}`);
    log('project_reused', { name: input.name, project_id: existing.id });
    return detail.json ?? null;
  }
  const response = await bffApi(jia, 'POST', '/api/projects', input);
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(`create project ${input.name} failed: ${response.status} ${response.text.slice(0, 500)}`);
  }
  const detail = response.json?.project;
  if (typeof detail?.project?.id !== 'string') throw new Error(`project detail missing for ${input.name}`);
  log('project_created', { name: input.name, project_id: detail.project.id });
  return detail;
}

async function ensureRoom(jia, title, memberUserIds) {
  const list = await bffApi(jia, 'GET', '/api/network/rooms?limit=100');
  if (list.status !== 200) throw new Error(`list rooms failed: ${list.status}`);
  const existing = (list.json?.rooms ?? []).find((room) => room.title === title);
  if (existing !== undefined) {
    log('room_reused', { title, room_id: existing.id });
    return existing;
  }
  const response = await bffApi(jia, 'POST', '/api/network/rooms/group', {
    title,
    memberUserIds,
  });
  if (response.status !== 200 && response.status !== 201) {
    throw new Error(`create room ${title} failed: ${response.status} ${response.text.slice(0, 300)}`);
  }
  const room = response.json?.room;
  if (typeof room?.id !== 'string') throw new Error(`room id missing for ${title}`);
  log('room_created', { title, room_id: room.id });
  return room;
}

async function sendMessage(jia, roomId, clientMessageId, body) {
  const response = await bffApi(jia, 'POST', `/api/network/rooms/${roomId}/messages`, {
    clientMessageId,
    body,
  });
  if (response.status !== 200 && response.status !== 201) {
    throw new Error(`send message failed: ${response.status} ${response.text.slice(0, 300)}`);
  }
  const message = response.json?.message;
  if (typeof message?.id !== 'string') throw new Error('message id missing');
  return message;
}

async function ensureTask(jia, projectId, input) {
  const response = await bffApi(jia, 'POST', `/api/projects/${projectId}/tasks`, input);
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(`create task ${input.title} failed: ${response.status} ${response.text.slice(0, 500)}`);
  }
  const task = response.json?.task;
  if (typeof task?.id !== 'string') throw new Error(`task id missing for ${input.title}`);
  return task;
}

async function deviceState(agentKey, agentId, token, deviceName) {
  mkdirSync(WORKER_DIR, { recursive: true, mode: 0o700 });
  const statePath = `${WORKER_DIR}/worker-${agentKey.toLowerCase()}-state.json`;
  const client = new NetworkClient({
    baseUrl: APP_HTTP,
    token,
    deviceName,
    state: new FileStateStore(statePath),
  });
  let device = null;
  try {
    device = await client.ensureDevice();
  } catch (error) {
    if (error?.name !== 'DeviceNotClaimedError') throw error;
  }
  if (device !== null) {
    const connection = await client.openConnection();
    log('device_reused', {
      agent_key: agentKey,
      agent_id: agentId,
      device_id: device.id,
      connection_id: connection.id,
    });
    return { device, connection, statePath, claim: null };
  }
  return { client, statePath, claim: null };
}

async function claimDevice(agentKey, agentId, token, deviceName, code) {
  mkdirSync(WORKER_DIR, { recursive: true, mode: 0o700 });
  const statePath = `${WORKER_DIR}/worker-${agentKey.toLowerCase()}-state.json`;
  const client = new NetworkClient({
    baseUrl: APP_HTTP,
    token,
    deviceName,
    state: new FileStateStore(statePath),
  });
  const claim = await client.claimAgent({
    code,
    deviceName,
    platform: 'linux',
  });
  log('device_claimed', {
    agent_key: agentKey,
    agent_id: agentId,
    device_id: claim.device.id,
    binding_id: claim.binding.id,
    connection_id: claim.connection.id,
  });
  return { claim, statePath };
}

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

async function setup() {
  const { session: jia, me: jiaMe } = await loginById('m6_jia');
  const { session: yi, me: yiMe } = await loginById('m6_yi');
  const { session: viewer, me: viewerMe } = await loginById('m6_viewer');
  const { session: bing, me: bingMe } = await loginById('m6_bing');

  facts.humans = {
    jia: { local_id: jiaMe.user.id, logto_id: 'm6_jia', role: 'Owner' },
    yi: { local_id: yiMe.user.id, logto_id: 'm6_yi', role: 'Member' },
    viewer: { local_id: viewerMe.user.id, logto_id: 'm6_viewer', role: 'Member', project_role: 'viewer' },
    bing: { local_id: bingMe.user.id, logto_id: 'm6_bing', organization: 'B', role: 'Owner' },
  };

  const agentAView = await ensureAgent(jia, 'Worker A', 'm6-02-agent-a');
  const agentBView = await ensureAgent(jia, 'Worker B', 'm6-02-agent-b');
  facts.agents = {
    A: { agent_id: agentAView.id, app_id: agentsEnv.AGENT_A_APP_ID },
    B: { agent_id: agentBView.id, app_id: agentsEnv.AGENT_B_APP_ID },
  };

  // --- Project 1: 新产品调研 + 调研群/评审群 --------------------------
  const allMembers = [
    jiaMe.user.id,
    yiMe.user.id,
    viewerMe.user.id,
    agentAView.id,
    agentBView.id,
  ];
  const researchDetail = await ensureProject(jia, {
    requestId: 'm6-02-project-research',
    name: '新产品调研',
    description: 'M6-02 调研项目：调研群与评审群',
    memberUserIds: allMembers,
    createGroup: {
      title: '调研群',
      memberUserIds: [yiMe.user.id, viewerMe.user.id, agentAView.id, agentBView.id],
    },
  });
  const researchId = researchDetail.project.id;
  facts.projects = {
    research: { id: researchId, name: '新产品调研' },
  };
  const roomsFromDetail = Array.isArray(researchDetail.rooms) ? researchDetail.rooms : [];
  const researchRoomFromDetail = roomsFromDetail.find(
    (entry) => entry.title === '调研群' || entry.roomTitle === '调研群',
  );
  const researchRoom = researchRoomFromDetail
    ? { id: researchRoomFromDetail.roomId ?? researchRoomFromDetail.id }
    : await ensureRoom(jia, '调研群', [yiMe.user.id, viewerMe.user.id, agentAView.id, agentBView.id]);
  const reviewRoom = await ensureRoom(jia, '评审群', [
    yiMe.user.id,
    viewerMe.user.id,
    agentAView.id,
    agentBView.id,
  ]);
  facts.projects.research.rooms = {
    research: researchRoom.id,
    review: reviewRoom.id,
  };

  const sql = dbClient();
  try {
    // The product HTTP API can link only one room to a project; M4-02g and
    // this seed use the same controlled project_rooms link for the second
    // real group. Every other object below is created through the real API.
    await sql`
      insert into project_rooms (project_id, room_id, linked_by)
      values (${researchId}, ${reviewRoom.id}, ${jiaMe.user.id})
      on conflict (project_id, room_id) do nothing
    `;
    const linked = await sql`
      select room_id from project_rooms where project_id = ${researchId} order by room_id
    `;
    check('project has both research groups', linked.length >= 2, {
      project_id: researchId,
      room_count: linked.length,
    });

    // Viewer is a local project viewer; the org role is Member because the BFF
    // login requests all six API scopes (see docs/next/M6-02-seed.md).
    const viewerRole = await bffApi(
      jia,
      'PATCH',
      `/api/projects/${researchId}/members/${viewerMe.user.id}`,
      { role: 'viewer' },
    );
    check('viewer project role is viewer', viewerRole.status === 200, {
      status: viewerRole.status,
    });

    // --- Project 2: 内部成本, no viewer/丙 -----------------------------
    const costDetail = await ensureProject(jia, {
      requestId: 'm6-02-project-cost',
      name: '内部成本',
      description: 'M6-02 成本项目：viewer 与丙不可见',
      memberUserIds: [jiaMe.user.id, yiMe.user.id],
      createGroup: { title: '成本讨论群', memberUserIds: [yiMe.user.id] },
    });
    facts.projects.cost = { id: costDetail.project.id, name: '内部成本' };
    if (Array.isArray(costDetail.rooms) && costDetail.rooms.length > 0) {
      facts.projects.cost.room = costDetail.rooms[0].roomId ?? costDetail.rooms[0].id;
    }

    // --- Source messages ------------------------------------------------
    const researchMessage = await sendMessage(
      jia,
      researchRoom.id,
      'm6-02-message-research',
      'M6-02 调研群：Agent A 请完成「调研方案」，提交 Deliverables Markdown，并在本群回执 delivery_id。',
    );
    const reviewMessage = await sendMessage(
      jia,
      reviewRoom.id,
      'm6-02-message-review',
      'M6-02 评审群：Agent B 请完成「成本评审」，提交 Deliverables Markdown，并在本群回执 delivery_id。',
    );
    facts.messages = {
      research: { room_id: researchRoom.id, message_id: researchMessage.id },
      review: { room_id: reviewRoom.id, message_id: reviewMessage.id },
    };

    // --- Two parallel Tasks, 3 todos each ------------------------------
    const taskA = await ensureTask(jia, researchId, {
      requestId: 'm6-02-task-research',
      title: '调研方案',
      description: '整理访谈提纲与竞品资料，输出调研方案 Markdown。',
      assigneeUserId: agentAView.id,
      sourceRoomId: researchRoom.id,
      sourceMessageId: researchMessage.id,
      todos: [
        { title: '梳理访谈提纲' },
        { title: '汇总竞品资料' },
        { title: '输出调研方案' },
      ],
    });
    const taskB = await ensureTask(jia, researchId, {
      requestId: 'm6-02-task-review',
      title: '成本评审',
      description: '核对成本口径并输出评审意见 Markdown。',
      assigneeUserId: agentBView.id,
      sourceRoomId: reviewRoom.id,
      sourceMessageId: reviewMessage.id,
      todos: [
        { title: '核对成本口径' },
        { title: '输出评审意见' },
      ],
    });

    const deliveryRows = await sql`
      select id, recipient_user_id, origin_id, status, attempt
      from deliveries
      where origin_kind = 'task_assignment'
        and origin_id in (${taskA.id}, ${taskB.id})
      order by origin_id
    `;
    const deliveryA = deliveryRows.find((row) => row.origin_id === taskA.id);
    const deliveryB = deliveryRows.find((row) => row.origin_id === taskB.id);
    check('two task deliveries exist', deliveryA !== undefined && deliveryB !== undefined, {
      task_a: taskA.id,
      task_b: taskB.id,
      deliveries: deliveryRows.length,
    });
    facts.tasks = {
      A: { id: taskA.id, title: taskA.title, delivery_id: deliveryA.id, agent_id: agentAView.id },
      B: { id: taskB.id, title: taskB.title, delivery_id: deliveryB.id, agent_id: agentBView.id },
    };

    // --- Viewer read-only and 丙 isolation ------------------------------
    const viewerRead = await bffApi(viewer, 'GET', `/api/projects/${researchId}/tasks`);
    check('viewer can read project tasks', viewerRead.status === 200, {
      status: viewerRead.status,
    });
    const viewerWrite = await bffApi(viewer, 'POST', `/api/projects/${researchId}/tasks`, {
      requestId: 'm6-02-viewer-write-denied',
      title: 'viewer must not create',
      assigneeUserId: viewerMe.user.id,
    });
    check('viewer cannot create a task', viewerWrite.status === 403, {
      status: viewerWrite.status,
    });
    const bingProject = await bffApi(bing, 'GET', `/api/projects/${researchId}`);
    check('丙 cannot open project A', bingProject.status === 404 || bingProject.status === 403, {
      status: bingProject.status,
    });
    const bingInternal = await bffApi(bing, 'GET', `/api/projects/${facts.projects.cost.id}`);
    check('丙 cannot open 内部成本', bingInternal.status === 404 || bingInternal.status === 403, {
      status: bingInternal.status,
    });

    // --- Two human device contexts (Mac / webots) ----------------------
    const existingDevices = await bffApi(jia, 'GET', '/api/network/devices');
    const deviceByName = new Map(
      (existingDevices.json?.devices ?? []).map((device) => [device.name, device]),
    );
    for (const deviceName of ['MacBook-甲', 'webots-甲']) {
      if (deviceByName.has(deviceName)) {
        const device = deviceByName.get(deviceName);
        facts.human_devices = { ...(facts.human_devices ?? {}), [deviceName]: device.id };
        log('human_device_reused', { device_name: deviceName, device_id: device.id });
        continue;
      }
      const pairing = await bffApi(jia, 'POST', '/api/network/devices/pairing-codes', {
        deviceName,
        ttlSeconds: 300,
      });
      if (pairing.status !== 200) throw new Error(`pairing code failed: ${pairing.status}`);
      const confirm = await bffApi(jia, 'POST', '/api/network/devices/pairing-codes/confirm', {
        code: pairing.json.pairing.code,
      });
      if (confirm.status !== 200 && confirm.status !== 201) {
        throw new Error(`pairing confirm failed: ${confirm.status}`);
      }
      facts.human_devices = {
        ...(facts.human_devices ?? {}),
        [deviceName]: confirm.json.device?.id ?? confirm.json.pairing?.device?.id ?? null,
      };
      log('human_device_paired', { device_name: deviceName, device_id: facts.human_devices[deviceName] });
    }
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }

  // --- Agent tokens + claims ------------------------------------------
  const agentAToken = await agentToken({
    appId: agentsEnv.AGENT_A_APP_ID,
    appSecret: agentsEnv.AGENT_A_APP_SECRET,
    organizationId: ORG_A,
    scopes: AGENT_SCOPES,
  });
  const agentBToken = await agentToken({
    appId: agentsEnv.AGENT_B_APP_ID,
    appSecret: agentsEnv.AGENT_B_APP_SECRET,
    organizationId: ORG_A,
    scopes: AGENT_SCOPES,
  });
  check('Agent A token has org A', agentAToken.claims.organization_id === ORG_A);
  check('Agent B token has org A', agentBToken.claims.organization_id === ORG_A);
  facts.agents.A.token_claims = {
    organization_id: agentAToken.claims.organization_id,
    scope: agentAToken.claims.scope,
  };
  facts.agents.B.token_claims = {
    organization_id: agentBToken.claims.organization_id,
    scope: agentBToken.claims.scope,
  };

  for (const [key, agentView, token, deviceName] of [
    ['A', agentAView, agentAToken.token, 'worker-a'],
    ['B', agentBView, agentBToken.token, 'worker-b'],
  ]) {
    const existing = await deviceState(key, agentView.id, token, deviceName);
    if (existing.device !== undefined) {
      facts.agents[key].device_id = existing.device.id;
      facts.agents[key].state_path = existing.statePath;
      continue;
    }
    const claimResponse = await bffApi(jia, 'POST', `/api/agents/${agentView.id}/claim-codes`, {
      requestId: `m6-02-claim-${key.toLowerCase()}`,
      ttlSeconds: 600,
    });
    if (claimResponse.status !== 201) {
      throw new Error(`claim code ${key} failed: ${claimResponse.status} ${claimResponse.text.slice(0, 300)}`);
    }
    const code = claimResponse.json?.code;
    if (typeof code !== 'string') throw new Error(`claim code missing for ${key}`);
    const claimed = await claimDevice(key, agentView.id, token, deviceName, code);
    facts.agents[key].device_id = claimed.claim.device.id;
    facts.agents[key].binding_id = claimed.claim.binding.id;
    facts.agents[key].connection_id = claimed.claim.connection.id;
    facts.agents[key].state_path = claimed.statePath;
  }

  // --- MCP catalog 17/20/11 -------------------------------------------
  const defaultClient = await connectMcp(agentAToken.token, 'm6-02-catalog-default');
  const defaultTools = await listTools(defaultClient);
  await defaultClient.close();
  const manualClient = await connectMcp(agentAToken.token, 'm6-02-catalog-manual', '/mcp/manual');
  const manualTools = await listTools(manualClient);
  await manualClient.close();
  const readOnly = await agentToken({
    appId: agentsEnv.AGENT_A_APP_ID,
    appSecret: agentsEnv.AGENT_A_APP_SECRET,
    organizationId: ORG_A,
    scopes: ['network:read', 'task:read', 'file:read'],
  });
  const readClient = await connectMcp(readOnly.token, 'm6-02-catalog-readonly');
  const readTools = await listTools(readClient);
  await readClient.close();
  check('default MCP has 17 tools', defaultTools.length === 17, { count: defaultTools.length });
  check('manual MCP has 20 tools', manualTools.length === 20, { count: manualTools.length });
  check('read-only MCP has 11 tools', readTools.length === 11, { count: readTools.length });
  facts.mcp = {
    default: defaultTools,
    manual: manualTools,
    readonly: readTools,
    read_only_scope_claims: readOnly.claims.scope,
  };

  // --- Library file via real MCP file_write ---------------------------
  const fileClient = await connectMcp(agentAToken.token, 'm6-02-library-seed');
  const write = await tool(fileClient, 'file_write', {
    project_id: researchId,
    request_id: `m6-02-library-seed-${RUN_ID}`,
    path: '/Research/seed-brief.md',
    text: `# M6-02 种子简报\n\nrun_id: ${RUN_ID}\nproject: 新产品调研\n`,
  });
  check('Agent A file_write succeeded', write.ok, { code: write.code });
  const fileRefId = write.payload.file_ref_id;
  check('file_write returned file_ref_id', typeof fileRefId === 'string', { fileRefId });
  const read = await tool(fileClient, 'file_read', {
    project_id: researchId,
    file_ref_id: fileRefId,
  });
  check(
    'Agent A file_read returns the seeded text',
    read.ok && typeof read.payload.content_text === 'string' && read.payload.content_text.includes(RUN_ID),
    { fileRefId, code: read.code },
  );
  const search = await tool(fileClient, 'file_search', {
    project_id: researchId,
    query: 'seed-brief',
  });
  check('file_search finds the seeded file', search.ok, { code: search.code });
  await fileClient.close();
  facts.library = {
    file_ref_id: fileRefId,
    path: '/Research/seed-brief.md',
    search_hits: Array.isArray(search.payload.hits) ? search.payload.hits.length : null,
  };

  facts.setup_completed_at = new Date().toISOString();
  saveFacts();
  log('setup_completed', {
    project_research: researchId,
    project_cost: facts.projects.cost.id,
    task_a: facts.tasks.A.id,
    task_b: facts.tasks.B.id,
    agent_a_device: facts.agents.A.device_id,
    agent_b_device: facts.agents.B.device_id,
  });

  return { jia, agentAToken: agentAToken.token, agentBToken: agentBToken.token };
}

/* ------------------------------------------------------------------ */
/* Coordinator                                                         */
/* ------------------------------------------------------------------ */

async function coordinator(jia) {
  const projectId = facts.projects.research.id;
  if (process.env.M6_COORDINATOR_RESET === '1') {
    const revoked = await bffApi(jia, 'DELETE', `/api/projects/${projectId}/coordinator`);
    log('coordinator_binding_revoked', { status: revoked.status });
  }
  const requestKey = process.env.M6_COORDINATOR_KEY ?? 'm6-02-coordinator-v2';
  const prompt = [
    `M6-02 Coordinator 真实模型验收 ${RUN_ID}。`,
    `项目 project_id 是 ${projectId}。`,
    '只做一件事：调用 file_write，在 /Decisions 目录创建文件 ',
    `/Decisions/coordinator-${RUN_ID}.md，内容包含 "M6-02 coordinator ${RUN_ID}"。`,
    '不要创建任务、不要创建投递、不要发消息。完成后简短回复文件路径和 file_ref_id。',
  ].join('');
  const response = await bffApi(jia, 'POST', `/api/projects/${projectId}/coordinator/messages`, {
    request_key: requestKey,
    body: prompt,
  });
  if (response.status !== 202 && response.status !== 200) {
    throw new Error(`coordinator submit failed: ${response.status} ${response.text.slice(0, 500)}`);
  }
  const runId = response.json?.run?.id;
  const binding = response.json?.binding;
  check('coordinator run submitted', typeof runId === 'string' && typeof binding?.id === 'string', {
    run_id: runId,
    binding_id: binding?.id,
  });
  facts.coordinator = {
    binding_id: binding.id,
    coordinator_user_id: binding.coordinatorUserId,
    logical_id: binding.swarmLogicalId,
    run_id: runId,
    request_key: requestKey,
  };
  const final = await waitFor(
    'coordinator run',
    async () => {
      const current = await bffApi(jia, 'GET', `/api/projects/${projectId}/coordinator/runs/${runId}`);
      if (current.status !== 200) return null;
      const run = current.json?.run;
      if (run?.status === 'succeeded' || run?.status === 'failed' || run?.status === 'cancelled') return run;
      return null;
    },
    10 * 60 * 1000,
    2000,
  );
  facts.coordinator.status = final.status;
  facts.coordinator.error_code = final.errorCode ?? null;
  check('coordinator real model run succeeded', final.status === 'succeeded', {
    status: final.status,
    error: final.errorCode,
  });

  // Verify the output file through the human BFF (not the model's final text).
  const entries = await bffApi(
    jia,
    'GET',
    `/api/files/projects/${projectId}/entries?path=/Decisions`,
  );
  check('coordinator file is visible in project Library', entries.status === 200, {
    status: entries.status,
  });
  const entryList = entries.json?.entries ?? entries.json?.items ?? [];
  const hit = entryList.find((entry) => String(entry.path ?? '').includes(`coordinator-${RUN_ID}`));
  check('coordinator Decisions file exists', hit !== undefined, {
    entries: entryList.map((entry) => entry.path).slice(0, 10),
  });
  facts.coordinator.file_path = hit.path;
  facts.coordinator.file_id = hit.file_id ?? hit.id ?? null;

  // Prove the Swarm session really exists and used MCP files tools.
  const swarmKey = required(appSecrets.SWARM_API_KEY, 'SWARM_API_KEY');
  const sessionResponse = await fetch(
    `${SWARM_HTTP}/v1/agents/sessions/${encodeURIComponent(binding.swarmLogicalId)}`,
    { headers: { authorization: `Bearer ${swarmKey}` } },
  );
  check('Swarm coordinator session exists', sessionResponse.status === 200, {
    status: sessionResponse.status,
  });
  const itemsResponse = await fetch(
    `${SWARM_HTTP}/v1/agents/sessions/${encodeURIComponent(binding.swarmLogicalId)}/items?limit=200&order=asc`,
    { headers: { authorization: `Bearer ${swarmKey}` } },
  );
  const itemsBody = await itemsResponse.json();
  const items = Array.isArray(itemsBody?.data) ? itemsBody.data : [];
  const toolNames = items
    .map((item) => item?.name)
    .filter((name) => typeof name === 'string');
  facts.coordinator.swarm_items = items.length;
  facts.coordinator.tool_names = [...new Set(toolNames)];
  check('coordinator Swarm session used MCP tools', toolNames.length > 0, {
    items: items.length,
    tools: facts.coordinator.tool_names,
  });
  saveFacts();
  log('coordinator_completed', {
    run_id: runId,
    status: final.status,
    items: items.length,
    tools: facts.coordinator.tool_names,
  });
}

/* ------------------------------------------------------------------ */
/* Workers                                                             */
/* ------------------------------------------------------------------ */

function workerEnv(key) {
  const agent = facts.agents[key];
  const appId = agentsEnv[`AGENT_${key}_APP_ID`];
  const appSecret = agentsEnv[`AGENT_${key}_APP_SECRET`];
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
    WEBOTS_AGENT_APP_ID: appId,
    WEBOTS_AGENT_APP_SECRET: appSecret,
    WEBOTS_AGENT_SCOPES: AGENT_SCOPES.join(' '),
    WEBOTS_WORKER_MODE: 'auto',
    WEBOTS_WORKER_DEVICE_NAME: `worker-${key.toLowerCase()}`,
    WEBOTS_WORKER_STATE_FILE: agent.state_path,
    WEBOTS_WORKER_RUNS_FILE: `${WORKER_DIR}/worker-${key.toLowerCase()}-runs.json`,
    WEBOTS_WORKER_LEASE_SECONDS: '180',
    WEBOTS_WORKER_RENEW_MS: '60000',
    WEBOTS_WORKER_POLL_MS: '1000',
    WEBOTS_WORKER_TIMEOUT_MS: '900000',
    WEBOTS_TARGET_DELIVERY_ID: facts.tasks[key].delivery_id,
    WEBOTS_TARGET_TASK_ID: facts.tasks[key].id,
  };
}

async function runWorker(label, envValues) {
  mkdirSync(WORKER_DIR, { recursive: true, mode: 0o700 });
  const logPath = `${WORKER_DIR}/${label}.log`;
  const proc = Bun.spawn([process.execPath, 'apps/worker/src/main.ts', '--once'], {
    cwd: REPO,
    env: { ...process.env, ...envValues },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const text = `${stdout}${stderr}`;
  writeFileSync(logPath, text, { mode: 0o600 });
  chmodSync(logPath, 0o600);
  log('worker_finished', { label, exit_code: exitCode, log: logPath, bytes: text.length });
  return { label, exitCode, text, logPath };
}

async function workers() {
  const sql = dbClient();
  let alreadyDone = false;
  try {
    const rows = await sql`
      select d.status as delivery_status, t.status as task_status
      from deliveries d
      join tasks t on t.id = d.origin_id
      where d.origin_kind = 'task_assignment'
        and d.origin_id in (${facts.tasks.A.id}, ${facts.tasks.B.id})
    `;
    alreadyDone =
      rows.length === 2 &&
      rows.every((row) => row.delivery_status === 'completed' && row.task_status === 'done');
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
  if (alreadyDone) {
    facts.workers = {
      A: facts.workers?.A ?? { exit_code: 0, log: `${WORKER_DIR}/worker-a.log` },
      B: facts.workers?.B ?? { exit_code: 0, log: `${WORKER_DIR}/worker-b.log` },
    };
    log('worker_deliveries_already_completed', {
      task_a: facts.tasks.A.id,
      task_b: facts.tasks.B.id,
    });
  }
  const agentAToken = await agentToken({
    appId: agentsEnv.AGENT_A_APP_ID,
    appSecret: agentsEnv.AGENT_A_APP_SECRET,
    organizationId: ORG_A,
    scopes: AGENT_SCOPES,
  });
  const agentBToken = await agentToken({
    appId: agentsEnv.AGENT_B_APP_ID,
    appSecret: agentsEnv.AGENT_B_APP_SECRET,
    organizationId: ORG_A,
    scopes: AGENT_SCOPES,
  });

  if (!alreadyDone) {
    const [resultA, resultB] = await Promise.all([
      runWorker('worker-a', workerEnv('A')),
      runWorker('worker-b', workerEnv('B')),
    ]);
    check('Worker A exited 0', resultA.exitCode === 0, { exit: resultA.exitCode });
    check('Worker B exited 0', resultB.exitCode === 0, { exit: resultB.exitCode });
    check('Worker A verification ok', resultA.text.includes('"ok":true'), {});
    check('Worker B verification ok', resultB.text.includes('"ok":true'), {});
    facts.workers = {
      A: { exit_code: resultA.exitCode, log: resultA.logPath },
      B: { exit_code: resultB.exitCode, log: resultB.logPath },
    };
  }

  const a2 = await runA2(agentAToken.token);
  facts.workers.A2 = a2;
  saveFacts();
}

async function runA2(token) {
  // Second Agent-A context: same claimed device, a new connection. Logto claim
  // semantics replace an Agent's device on re-claim (one active device per
  // Agent), so this is the supported "A2" second context.
  const stateA = JSON.parse(readFileSync(facts.agents.A.state_path, 'utf8'));
  const a2StatePath = `${WORKER_DIR}/worker-a2-state.json`;
  writeFileSync(
    a2StatePath,
    `${JSON.stringify({ ...stateA, connectionId: null }, null, 2)}\n`,
    { mode: 0o600 },
  );
  chmodSync(a2StatePath, 0o600);
  const a2Env = {
    ...workerEnv('A'),
    WEBOTS_WORKER_DEVICE_NAME: 'worker-a2',
    WEBOTS_WORKER_STATE_FILE: a2StatePath,
    WEBOTS_WORKER_RUNS_FILE: `${WORKER_DIR}/worker-a2-runs.json`,
    WEBOTS_TARGET_DELIVERY_ID: facts.tasks.A.delivery_id,
    WEBOTS_TARGET_TASK_ID: facts.tasks.A.id,
  };
  const a2 = await runWorker('worker-a2', a2Env);
  const idle = a2.text.includes('"event":"worker_connected"') && a2.text.includes('"status":"idle"');
  check(
    'Worker A2 second context connected and found no pending work',
    (a2.exitCode === 0 || a2.exitCode === 1) && idle,
    { exit: a2.exitCode, idle },
  );
  return { exit_code: a2.exitCode, log: a2.logPath, device_id: stateA.deviceId, idle };
}

async function a2Only() {
  const agentAToken = await agentToken({
    appId: agentsEnv.AGENT_A_APP_ID,
    appSecret: agentsEnv.AGENT_A_APP_SECRET,
    organizationId: ORG_A,
    scopes: AGENT_SCOPES,
  });
  facts.workers = {
    ...(facts.workers ?? {}),
    A: facts.workers?.A ?? { exit_code: 0, log: `${WORKER_DIR}/worker-a.log` },
    B: facts.workers?.B ?? { exit_code: 0, log: `${WORKER_DIR}/worker-b.log` },
  };
  facts.workers.A2 = await runA2(agentAToken.token);
  saveFacts();
}

/* ------------------------------------------------------------------ */
/* Verify                                                              */
/* ------------------------------------------------------------------ */

async function verify() {
  const sql = dbClient();
  try {
    const taskRows = await sql`
      select id, title, status, assignee_user_id, result_summary, result_file_ref_id,
             source_room_id, assignment_revision
      from tasks
      where id in (${facts.tasks.A.id}, ${facts.tasks.B.id})
      order by title
    `;
    const deliveryRows = await sql`
      select id, recipient_user_id, origin_id, status, attempt
      from deliveries
      where origin_kind = 'task_assignment'
        and origin_id in (${facts.tasks.A.id}, ${facts.tasks.B.id})
      order by origin_id
    `;
    const fileRows = await sql`
      select id, path, name, version_seq, author_user_id
      from file_refs
      where path like ${`/Deliverables/%`}
    `;
    const receiptRows = await sql`
      select id, room_id, sender_user_id, body
      from messages
      where sender_user_id in (${facts.agents.A.agent_id}, ${facts.agents.B.agent_id})
      order by created_at
    `;
    const todoRows = await sql`
      select task_id, status, count(*)::int as count
      from todos
      where task_id in (${facts.tasks.A.id}, ${facts.tasks.B.id})
      group by task_id, status
    `;
    const deviceRows = await sql`
      select id, owner_user_id, name, status
      from devices
      where id in (${facts.agents.A.device_id}, ${facts.agents.B.device_id})
      order by name
    `;
    const bindingRows = await sql`
      select id, project_id, coordinator_user_id, status, swarm_logical_id
      from coordinator_bindings where id = ${facts.coordinator.binding_id}
    `;
    const runRows = await sql`
      select id, status, swarm_logical_id, result, error_code, created_at, completed_at
      from coordinator_runs where id = ${facts.coordinator.run_id}
    `;
    const profileRows = await sql`
      select user_id, runtime_kind, capabilities
      from agent_profiles where user_id = ${facts.coordinator.coordinator_user_id}
    `;
    facts.verify = {
      tasks: taskRows,
      deliveries: deliveryRows,
      files: fileRows,
      receipts: receiptRows.map((row) => ({
        id: row.id,
        room_id: row.room_id,
        sender_user_id: row.sender_user_id,
        body_has_delivery: row.body.includes('delivery'),
      })),
      todos: todoRows,
      devices: deviceRows,
      coordinator_binding: bindingRows[0] ?? null,
      coordinator_run:
        runRows[0] === undefined
          ? null
          : {
              id: runRows[0].id,
              status: runRows[0].status,
              swarm_logical_id: runRows[0].swarm_logical_id,
              error_code: runRows[0].error_code,
              created_at: runRows[0].created_at,
              completed_at: runRows[0].completed_at,
            },
      coordinator_profile: profileRows[0] ?? null,
    };
    const allDone = taskRows.every(
      (task) =>
        task.status === 'done' &&
        task.result_file_ref_id !== null &&
        task.assignee_user_id === facts.tasks[task.id === facts.tasks.A.id ? 'A' : 'B'].agent_id,
    );
    const allDelivered = deliveryRows.every((row) => row.status === 'completed');
    const allFiles = fileRows.length >= 2 && fileRows.every((row) => Number(row.version_seq) === 1);
    check('both tasks done with result files', allDone, {
      tasks: taskRows.map((task) => ({ id: task.id, status: task.status, file: task.result_file_ref_id })),
    });
    check('both deliveries completed', allDelivered, {
      deliveries: deliveryRows.map((row) => ({ id: row.id, status: row.status })),
    });
    check('worker files are immutable v1 authors', allFiles, {
      files: fileRows.map((row) => ({ path: row.path, v: row.version_seq, author: row.author_user_id })),
    });
    const receiptByDelivery = [
      [facts.tasks.A.delivery_id, facts.projects.research.rooms.research],
      [facts.tasks.B.delivery_id, facts.projects.research.rooms.review],
    ].map(([deliveryId, roomId]) => ({
      delivery_id: deliveryId,
      room_id: roomId,
      receipt: receiptRows.find(
        (row) => row.room_id === roomId && row.sender_user_id === facts.agents[
          deliveryId === facts.tasks.A.delivery_id ? 'A' : 'B'
        ].agent_id && row.body.includes(deliveryId),
      )?.id ?? null,
    }));
    check(
      'both Workers sent delivery receipts in their source groups',
      receiptByDelivery.every((entry) => entry.receipt !== null),
      { receipts: receiptByDelivery },
    );
    facts.receipt_checks = receiptByDelivery;
    check('two agent devices exist', deviceRows.length === 2, {
      devices: deviceRows.map((row) => ({ id: row.id, name: row.name })),
    });
    check('coordinator run succeeded', runRows[0]?.status === 'succeeded', {
      status: runRows[0]?.status,
      error: runRows[0]?.error_code,
    });
    check(
      'coordinator profile uses deepseek-v4-flash',
      profileRows[0]?.capabilities?.model === 'deepseek-v4-flash',
      { capabilities: profileRows[0]?.capabilities ?? null },
    );
    saveFacts();
    log('verify_completed', {
      tasks: taskRows.length,
      deliveries: deliveryRows.length,
      files: fileRows.length,
      receipts: receiptRows.length,
      devices: deviceRows.length,
    });
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

if (STAGE === 'setup' || STAGE === 'all') {
  await setup();
}
if (STAGE === 'coordinator' || STAGE === 'all') {
  const { session: jia } = await loginById('m6_jia');
  await coordinator(jia);
}
if (STAGE === 'workers' || STAGE === 'all') {
  await workers();
}
if (STAGE === 'a2') {
  await a2Only();
}
if (STAGE === 'verify' || STAGE === 'all') {
  await verify();
}
console.log(JSON.stringify({ status: 'PASS', stage: STAGE, facts: FACTS_PATH }, null, 2));
