#!/usr/bin/env bun
/**
 * M4-02g real-stack acceptance.
 *
 * Runs on the target host. It seeds one human web session, creates two project
 * groups, assigns Tasks to Agent A/B, and runs real Worker processes with the
 * real deepseek-v4-flash Swarm provider:
 *   - A: automatic inbox/device claim, production 60s renewal.
 *   - B: interrupted after claim/input, then taken over by a second process.
 *   - A manual: claimed by this script through `/mcp/manual`, then one Worker
 *     session reuses that claim and finishes through the same manual tools.
 *
 * Tokens and secrets stay in 0600 runtime env files and child process env; they
 * are never printed or written to evidence.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import postgres from 'postgres';
import {
  asRecord,
  connectMcp,
  findLogArray,
  findLogValue,
  listToolNames,
  readEnv,
  required,
  startWorker,
  tokenFor,
  tool,
  waitForExit,
  waitForLog,
  type Json,
} from './runtime.ts';

const APP_BASE = process.env.APP_BASE ?? 'http://127.0.0.1:18090';
const SWARM_BASE = process.env.SWARM_BASE ?? 'http://127.0.0.1:18084';
const RUNTIME_DIR = process.env.RUNTIME_DIR ?? '/opt/webots-next-runtime';
const REPO_DIR = process.env.REPO_DIR ?? process.cwd();
const ORG_ID = 'mbprd6p0bkvy';
const SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
] as const;
const MODEL = 'deepseek-v4-flash';
const WORKER_TIMEOUT_MS = 10 * 60 * 1000;

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: unknown;
}

const checks: Check[] = [];
const evidence: Json = {};
const runId = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(2, 14);
const nonce = `m4-02g-${runId}`;
const workDir = `/tmp/${nonce}`;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
}

const networkEnv = readEnv(`${RUNTIME_DIR}/network-test.env`);
const swarmEnv = readEnv(`${RUNTIME_DIR}/swarm/swarm.env`);
const migrateEnv = readEnv(`${RUNTIME_DIR}/runtime-migrate.env`);
const webUserEnv = readEnv(`${RUNTIME_DIR}/logto-web-user.env`);

const agentAId = required(networkEnv.TEST_LOGTO_AGENT_A_ID, 'TEST_LOGTO_AGENT_A_ID');
const agentASecret = required(networkEnv.TEST_LOGTO_AGENT_A_SECRET, 'TEST_LOGTO_AGENT_A_SECRET');
const agentBId = required(networkEnv.TEST_LOGTO_AGENT_B_ID, 'TEST_LOGTO_AGENT_B_ID');
const agentBSecret = required(networkEnv.TEST_LOGTO_AGENT_B_SECRET, 'TEST_LOGTO_AGENT_B_SECRET');
const tokenEndpoint =
  process.env.LOGTO_TOKEN_ENDPOINT ?? 'http://127.0.0.1:18081/oidc/token';
const resource = required(networkEnv.TEST_LOGTO_RESOURCE, 'TEST_LOGTO_RESOURCE');
const swarmKey = required(swarmEnv.SWARM_API_KEY, 'SWARM_API_KEY');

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

const sql = postgres(dockerPostgresUrl(required(migrateEnv.DATABASE_URL, 'DATABASE_URL')), {
  max: 4,
  connection: { search_path: 'webots,public', application_name: 'm4-02g-acceptance' },
});

let sessionCookie = '';
let csrfToken = '';

interface ApiResponse {
  readonly status: number;
  readonly body: Json;
}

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
  return { status: response.status, body: (asRecord(parsed) ?? {}) as Json };
}

function workerEnv(
  agentId: string,
  agentSecret: string,
  values: {
    readonly device: string;
    readonly state: string;
    readonly runs: string;
    readonly lease: number;
    readonly renew: number;
    readonly targetDelivery?: string;
    readonly targetTask?: string;
    readonly mode?: 'auto' | 'manual';
    readonly delivery?: string;
    readonly claimFile?: string;
  },
): Record<string, string> {
  return {
    WEBOTS_BASE_URL: APP_BASE,
    WEBOTS_SWARM_URL: SWARM_BASE,
    WEBOTS_SWARM_API_KEY: swarmKey,
    WEBOTS_MODEL: MODEL,
    WEBOTS_MCP_URL: 'http://app:18090/mcp',
    WEBOTS_VERIFY_MCP_URL: `${APP_BASE}/mcp`,
    WEBOTS_MANUAL_MCP_URL: `${APP_BASE}/mcp/manual`,
    WEBOTS_LOGTO_TOKEN_ENDPOINT: tokenEndpoint,
    WEBOTS_LOGTO_RESOURCE: resource,
    WEBOTS_LOGTO_ORGANIZATION_ID: ORG_ID,
    WEBOTS_AGENT_APP_ID: agentId,
    WEBOTS_AGENT_APP_SECRET: agentSecret,
    WEBOTS_AGENT_SCOPES: SCOPES.join(' '),
    WEBOTS_WORKER_MODE: values.mode ?? 'auto',
    WEBOTS_WORKER_DEVICE_NAME: values.device,
    WEBOTS_WORKER_STATE_FILE: join(workDir, values.state),
    WEBOTS_WORKER_RUNS_FILE: join(workDir, values.runs),
    WEBOTS_WORKER_LEASE_SECONDS: String(values.lease),
    WEBOTS_WORKER_RENEW_MS: String(values.renew),
    WEBOTS_WORKER_POLL_MS: '1000',
    WEBOTS_WORKER_TIMEOUT_MS: String(WORKER_TIMEOUT_MS),
    ...(values.targetDelivery === undefined
      ? {}
      : { WEBOTS_TARGET_DELIVERY_ID: values.targetDelivery }),
    ...(values.targetTask === undefined ? {} : { WEBOTS_TARGET_TASK_ID: values.targetTask }),
    ...(values.delivery === undefined ? {} : { WEBOTS_DELIVERY_ID: values.delivery }),
    ...(values.claimFile === undefined ? {} : { WEBOTS_MANUAL_CLAIM_FILE: values.claimFile }),
  };
}

interface DeliveryRow {
  readonly id: string;
  readonly recipient_user_id: string;
  readonly origin_id: string;
  readonly status: string;
  readonly attempt: number;
  readonly claim_id: string | null;
  readonly lease_expires_at: Date | null;
}

/**
 * Test-run cleanup only: earlier failed M4-02g attempts may leave pending
 * task_assignment deliveries in the same real A/B inbox. They must not be
 * claimed by this run's Workers.
 */
async function cancelPreviousAcceptanceDeliveries(): Promise<void> {
  const pending = (await sql`
    update deliveries d
    set status = 'cancelled', cancelled_at = clock_timestamp(),
        updated_at = clock_timestamp(), last_error = 'superseded_acceptance_run'
    from tasks t
    where d.origin_kind = 'task_assignment'
      and d.origin_id = t.id
      and d.status = 'pending'
      and t.title like 'm4-02g-%'
    returning d.recipient_user_id
  `) as { recipient_user_id: string }[];
  const counts = new Map<string, number>();
  for (const row of pending) {
    counts.set(row.recipient_user_id, (counts.get(row.recipient_user_id) ?? 0) + 1);
  }
  for (const [userId, count] of counts) {
    await sql`
      update inbox_state
      set pending_count = greatest(0, pending_count - ${count})
      where user_id = ${userId}
    `;
  }
  await sql`
    update deliveries d
    set status = 'cancelled', cancelled_at = clock_timestamp(),
        updated_at = clock_timestamp(), last_error = 'superseded_acceptance_run'
    from tasks t
    where d.origin_kind = 'task_assignment'
      and d.origin_id = t.id
      and d.status = 'claimed'
      and t.title like 'm4-02g-%'
  `;
  await sql`
    update delivery_attempts a
    set outcome = 'cancelled', finished_at = clock_timestamp(),
        report = 'superseded_acceptance_run'
    from deliveries d, tasks t
    where a.delivery_id = d.id
      and d.origin_kind = 'task_assignment'
      and d.origin_id = t.id
      and d.status = 'cancelled'
      and t.title like 'm4-02g-%'
      and a.outcome is null
  `;
}

async function deliveryFor(taskId: string): Promise<DeliveryRow> {
  const rows = (await sql`
    select id, recipient_user_id, origin_id, status, attempt, claim_id, lease_expires_at
    from deliveries
    where origin_kind = 'task_assignment' and origin_id = ${taskId}
    order by created_at, id
  `) as DeliveryRow[];
  if (rows.length !== 1) {
    throw new Error(`expected one task_assignment delivery for ${taskId}, got ${rows.length}`);
  }
  return rows[0] as DeliveryRow;
}

async function waitForDelivery(
  deliveryId: string,
  predicate: (row: DeliveryRow) => boolean,
  timeoutMs: number,
): Promise<DeliveryRow> {
  const deadline = Date.now() + timeoutMs;
  let last: DeliveryRow | null = null;
  while (Date.now() < deadline) {
    const rows = (await sql`
      select id, recipient_user_id, origin_id, status, attempt, claim_id, lease_expires_at
      from deliveries where id = ${deliveryId}
    `) as DeliveryRow[];
    last = rows[0] ?? null;
    if (last !== null && predicate(last)) return last;
    await Bun.sleep(500);
  }
  throw new Error(`delivery ${deliveryId} did not reach the expected state`);
}

async function verifyTask(
  taskId: string,
  workerId: string,
  expectedAssignee: string,
  expectedDeliveryAttempt: number,
): Promise<Json> {
  const taskRows = (await sql`
    select id, status, assignee_user_id, result_summary, result_file_ref_id, assignment_revision
    from tasks where id = ${taskId}
  `) as Json[];
  const task = taskRows[0];
  const delivery = await deliveryFor(taskId);
  const attempts = (await sql`
    select attempt, outcome, claim_id
    from delivery_attempts where delivery_id = ${delivery.id}
    order by attempt
  `) as Json[];
  const fileRefId = typeof task?.result_file_ref_id === 'string' ? task.result_file_ref_id : null;
  const path = `/Deliverables/${taskId}-${workerId}.md`;
  const refs = (await sql`
    select id, path, name, version_seq, author_user_id
    from file_refs
    where path = ${path}
    order by created_at, id
  `) as Json[];
  const fileRef = refs.find((ref) => ref.id === fileRefId) ?? refs[0];
  const todos = (await sql`
    select id, title, status from todos where task_id = ${taskId} order by created_at
  `) as Json[];
  const receipt = (await sql`
    select id, sender_user_id, body, room_id
    from messages
    where sender_user_id = ${workerId}
      and body like ${`%${delivery.id}%`}
    order by created_at desc
    limit 1
  `) as Json[];
  const taskEvents = (await sql`
    select type, actor_user_id from events
    where entity_type = 'task' and entity_id = ${taskId}
    order by created_at
  `) as Json[];
  const messageEvents = receipt[0] === undefined
    ? []
    : ((await sql`
        select type, actor_user_id from events
        where entity_type = 'message' and entity_id = ${receipt[0].id}
      `) as Json[]);

  const ok =
    task?.status === 'done' &&
    task.assignee_user_id === expectedAssignee &&
    typeof task.result_summary === 'string' &&
    task.result_summary.includes(delivery.id) &&
    fileRefId !== null &&
    fileRef !== undefined &&
    fileRef.author_user_id === workerId &&
    Number(fileRef.version_seq) === 1 &&
    refs.length === 1 &&
    todos.some((todo) => todo.status === 'done') &&
    delivery.status === 'completed' &&
    delivery.attempt === expectedDeliveryAttempt &&
    attempts.some((attempt) => attempt.outcome === 'completed') &&
    receipt[0]?.sender_user_id === workerId &&
    taskEvents.some((event) => event.actor_user_id === workerId) &&
    messageEvents.some((event) => event.actor_user_id === workerId);

  return {
    ok,
    task_id: taskId,
    task_status: task.status,
    assignee_user_id: task.assignee_user_id,
    result_summary: task.result_summary,
    result_file_ref_id: task.result_file_ref_id,
    delivery_id: delivery.id,
    delivery_status: delivery.status,
    delivery_attempt: delivery.attempt,
    attempt_outcomes: attempts.map((attempt) => attempt.outcome),
    file_path: fileRef?.path ?? path,
    file_ref_count: refs.length,
    file_ref_id: fileRefId,
    file_author_user_id: fileRef?.author_user_id ?? null,
    file_version_seq: fileRef?.version_seq ?? null,
    done_todos: todos.filter((todo) => todo.status === 'done').length,
    receipt_message_id: receipt[0]?.id ?? null,
    receipt_sender_user_id: receipt[0]?.sender_user_id ?? null,
    task_event_actors: [...new Set(taskEvents.map((event) => event.actor_user_id))],
    message_event_actors: [...new Set(messageEvents.map((event) => event.actor_user_id))],
  };
}

async function main(): Promise<void> {
  await mkdir(workDir, { recursive: true, mode: 0o700 });

  const humanRows = (await sql`
    select u.id
    from identity_bindings b
    join users u on u.id = b.user_id
    where b.subject = ${required(webUserEnv.LOGTO_WEB_USER_ID, 'LOGTO_WEB_USER_ID')}
      and b.binding_type = 'oidc_user'
      and b.revoked_at is null
    limit 1
  `) as { id: string }[];
  const humanId = humanRows[0]?.id;
  if (humanId === undefined) throw new Error('demo human user is not provisioned');

  const agentRows = (await sql`
    select u.id, b.subject
    from identity_bindings b
    join users u on u.id = b.user_id
    where b.binding_type = 'm2m_app'
      and b.revoked_at is null
      and b.subject in (${agentAId}, ${agentBId})
  `) as { id: string; subject: string }[];
  const agentA = agentRows.find((row) => row.subject === agentAId)?.id;
  const agentB = agentRows.find((row) => row.subject === agentBId)?.id;
  if (agentA === undefined || agentB === undefined) throw new Error('Agent A/B are not provisioned');

  const inserted = (await sql`
    insert into web_sessions (
      user_id, active_organization_id, refresh_token_enc, scopes, expires_at
    ) values (
      ${humanId}, ${ORG_ID}, decode('', 'hex'), ${[...SCOPES]},
      now() + interval '6 hours'
    )
    returning id
  `) as { id: string }[];
  const sessionId = inserted[0]?.id;
  if (sessionId === undefined) throw new Error('web session insert failed');
  csrfToken = crypto.randomUUID().replaceAll('-', '');
  sessionCookie = `webots_session=${sessionId}; webots_csrf=${csrfToken}`;

  await cancelPreviousAcceptanceDeliveries();

  const projectResponse = await api('POST', '/api/projects', {
    requestId: `${nonce}-project`,
    name: `${nonce} Project`,
    memberUserIds: [agentA, agentB],
    createGroup: {
      title: `${nonce} 调研群`,
      memberUserIds: [agentA],
    },
  });
  const projectDetail = asRecord(projectResponse.body.project);
  const project = asRecord(projectDetail?.project);
  const projectId = String(project?.id ?? '');
  const projectRooms = Array.isArray(projectDetail?.rooms) ? projectDetail.rooms : [];
  const roomA = String(asRecord(projectRooms[0])?.roomId ?? '');
  check(
    'project with Agent A/B and 调研群 created',
    projectResponse.status === 201 && projectId.length > 0 && roomA.length > 0,
    { status: projectResponse.status, project_id: projectId, room_a: roomA },
  );

  const groupBResponse = await api('POST', '/api/network/rooms/group', {
    title: `${nonce} 评审群`,
    memberUserIds: [agentB],
  });
  const roomB = String(asRecord(groupBResponse.body.room)?.id ?? '');
  check('评审群 created with Agent B only', groupBResponse.status === 200 && roomB.length > 0, {
    status: groupBResponse.status,
    room_b: roomB,
  });
  // The current product API can link only one room at project creation (or a
  // single linkRoomId). Link the second real group through the same
  // project_rooms table so both groups are valid Task source rooms.
  await sql`
    insert into project_rooms (project_id, room_id, linked_by)
    values (${projectId}, ${roomB}, ${humanId})
    on conflict (project_id, room_id) do nothing
  `;
  const linkedB = (await sql`
    select 1 from project_rooms where project_id = ${projectId} and room_id = ${roomB}
  `) as Json[];
  check('评审群 is a linked project room', linkedB.length === 1, { room_b: roomB });

  const messageAResponse = await api('POST', `/api/network/rooms/${roomA}/messages`, {
    clientMessageId: `${nonce}-message-a`,
    body: `${nonce} 调研群任务：请按任务要求提交 Deliverables Markdown。`,
  });
  const messageA = String(asRecord(messageAResponse.body.message)?.id ?? '');
  const messageBResponse = await api('POST', `/api/network/rooms/${roomB}/messages`, {
    clientMessageId: `${nonce}-message-b`,
    body: `${nonce} 评审群任务：请按任务要求提交 Deliverables Markdown。`,
  });
  const messageB = String(asRecord(messageBResponse.body.message)?.id ?? '');
  check('group source messages created', messageA.length > 0 && messageB.length > 0, {
    message_a: messageA,
    message_b: messageB,
  });

  async function createTask(
    suffix: string,
    assignee: string,
    roomId: string,
    messageId: string,
  ): Promise<string> {
    const response = await api('POST', `/api/projects/${projectId}/tasks`, {
      requestId: `${nonce}-${suffix}`,
      title: `${nonce} Task ${suffix}`,
      description:
        `Real Worker task ${suffix}. Read this Board task, update the Worker Todo, write one Deliverables markdown file and send a receipt to the source group.`,
      assigneeUserId: assignee,
      sourceRoomId: roomId,
      sourceMessageId: messageId,
      todos: [{ title: '检查交付' }],
    });
    const taskId = String(asRecord(response.body.task)?.id ?? '');
    check(`Task ${suffix} created for its Agent`, response.status === 201 && taskId.length > 0, {
      status: response.status,
      task_id: taskId,
      error: response.body.error,
    });
    return taskId;
  }

  const taskA = await createTask('auto-a', agentA, roomA, messageA);
  const taskB = await createTask('takeover-b', agentB, roomB, messageB);
  const taskManual = await createTask('manual-a', agentA, roomA, messageA);
  const deliveryA = await deliveryFor(taskA);
  const deliveryB = await deliveryFor(taskB);
  const deliveryManual = await deliveryFor(taskManual);
  check(
    'each Task has exactly one pending task_assignment delivery',
    [deliveryA, deliveryB, deliveryManual].every(
      (delivery) => delivery.status === 'pending' && delivery.attempt === 0,
    ),
    {
      delivery_a: deliveryA.id,
      delivery_b: deliveryB.id,
      delivery_manual: deliveryManual.id,
    },
  );
  evidence.project_id = projectId;
  evidence.rooms = { research: roomA, review: roomB };
  evidence.tasks = { auto_a: taskA, takeover_b: taskB, manual_a: taskManual };
  evidence.deliveries = {
    auto_a: deliveryA.id,
    takeover_b: deliveryB.id,
    manual_a: deliveryManual.id,
  };

  const tokenA = await tokenFor({
    id: agentAId,
    secret: agentASecret,
    endpoint: tokenEndpoint,
    resource,
    organizationId: ORG_ID,
    scopes: SCOPES,
  });
  const tokenB = await tokenFor({
    id: agentBId,
    secret: agentBSecret,
    endpoint: tokenEndpoint,
    resource,
    organizationId: ORG_ID,
    scopes: SCOPES,
  });
  const defaultA = await connectMcp(`${APP_BASE}/mcp`, tokenA, 'm4-02g-default-a');
  const defaultB = await connectMcp(`${APP_BASE}/mcp`, tokenB, 'm4-02g-default-b');
  const manualA = await connectMcp(`${APP_BASE}/mcp/manual`, tokenA, 'm4-02g-manual-a');
  const manualB = await connectMcp(`${APP_BASE}/mcp/manual`, tokenB, 'm4-02g-manual-b');
  const toolsDefaultA = await listToolNames(defaultA);
  const toolsDefaultB = await listToolNames(defaultB);
  const toolsManualA = await listToolNames(manualA);
  const toolsManualB = await listToolNames(manualB);
  const added = toolsManualA.filter((name) => !toolsDefaultA.includes(name)).sort();
  check(
    'default /mcp is 17 and /mcp/manual is 20 with exactly 3 added tools',
    toolsDefaultA.length === 17 &&
      toolsDefaultB.length === 17 &&
      toolsManualA.length === 20 &&
      toolsManualB.length === 20 &&
      added.join(',') === 'delivery_claim,delivery_finish,delivery_renew',
    {
      default_a: toolsDefaultA.length,
      default_b: toolsDefaultB.length,
      manual_a: toolsManualA.length,
      manual_b: toolsManualB.length,
      added,
    },
  );
  evidence.tools = {
    default_count: toolsDefaultA.length,
    manual_count: toolsManualA.length,
    added,
    default_names: toolsDefaultA,
    manual_names: toolsManualA,
  };

  const foreignClaim = await tool(manualB, 'delivery_claim', {
    delivery_id: deliveryManual.id,
    lease_seconds: 120,
  });
  check(
    'another recipient cannot claim or read the delivery',
    !foreignClaim.ok && foreignClaim.code === 'NOT_FOUND' && foreignClaim.payload.delivery === undefined,
    { code: foreignClaim.code, leaked_delivery: foreignClaim.payload.delivery !== undefined },
  );

  const manualClaim = await tool(manualA, 'delivery_claim', {
    delivery_id: deliveryManual.id,
    lease_seconds: 120,
  });
  const claimed = asRecord(manualClaim.payload.delivery);
  check(
    'script claims the manual delivery through /mcp/manual',
    manualClaim.ok &&
      claimed?.recipient_user_id === agentA &&
      claimed?.attempt === 1 &&
      typeof claimed?.claim_id === 'string',
    {
      ok: manualClaim.ok,
      attempt: claimed?.attempt,
      recipient_ok: claimed?.recipient_user_id === agentA,
    },
  );
  const manualClaimPath = join(workDir, 'manual-claim.json');
  await writeFile(manualClaimPath, `${JSON.stringify(manualClaim.payload, null, 2)}\n`, {
    mode: 0o600,
  });

  const secondClaim = await tool(manualA, 'delivery_claim', {
    delivery_id: deliveryManual.id,
    lease_seconds: 120,
  });
  check(
    'a concurrent second claim returns CLAIM_CONFLICT',
    !secondClaim.ok && secondClaim.code === 'CLAIM_CONFLICT',
    { code: secondClaim.code },
  );

  const workerA = await startWorker({
    label: 'worker-a',
    dir: workDir,
    repoDir: REPO_DIR,
    env: workerEnv(agentAId, agentASecret, {
      device: `${nonce}-worker-a`,
      state: 'worker-a-sdk.json',
      runs: 'worker-a-runs.json',
      lease: 180,
      renew: 60_000,
      targetDelivery: deliveryA.id,
      targetTask: taskA,
    }),
    args: ['--once'],
  });
  const workerB1 = await startWorker({
    label: 'worker-b1',
    dir: workDir,
    repoDir: REPO_DIR,
    env: workerEnv(agentBId, agentBSecret, {
      device: `${nonce}-worker-b1`,
      state: 'worker-b1-sdk.json',
      runs: 'worker-b-runs.json',
      lease: 30,
      renew: 10_000,
      targetDelivery: deliveryB.id,
      targetTask: taskB,
    }),
    args: ['--once'],
  });
  const manualWorker = await startWorker({
    label: 'worker-a-manual',
    dir: workDir,
    repoDir: REPO_DIR,
    env: workerEnv(agentAId, agentASecret, {
      device: `${nonce}-worker-a-manual`,
      state: 'worker-a-manual-sdk.json',
      runs: 'worker-a-manual-runs.json',
      lease: 120,
      renew: 1_000,
      mode: 'manual',
      delivery: deliveryManual.id,
      claimFile: manualClaimPath,
    }),
    args: ['--manual', '--delivery', deliveryManual.id],
  });

  const bClaim = await waitForLog(workerB1, 'worker_delivery_claimed', 120_000);
  check('Worker B claimed delivery on its own device connection', bClaim !== null, {
    delivery_id: bClaim?.delivery_id,
    claim_id: bClaim?.claim_id,
  });
  const bInput = await waitForLog(workerB1, 'worker_input_accepted', 120_000);
  check('Worker B created a real Swarm session and accepted its input', bInput !== null, {
    logical_id: bInput?.logical_id,
    input_id: bInput?.input_id,
  });
  workerB1.proc.kill(9);
  const bFirstExit = await waitForExit(workerB1, 10_000);
  check('Worker B was interrupted after claim/input', bFirstExit !== null, {
    exit_code: bFirstExit,
  });
  const bAfterKill = await deliveryFor(taskB);
  const oldAttempt = bAfterKill.attempt;
  const oldClaimId = bAfterKill.claim_id;
  check('interrupted Worker B left attempt 1 claimed until lease expiry', oldAttempt === 1 && oldClaimId !== null, {
    attempt: oldAttempt,
    claim_id_present: oldClaimId !== null,
  });

  const aExit = await waitForExit(workerA, WORKER_TIMEOUT_MS);
  check('Worker A completed while Worker B was down', aExit === 0, { exit_code: aExit });
  const manualExit = await waitForExit(manualWorker, WORKER_TIMEOUT_MS);
  check('manual Worker session completed through /mcp/manual', manualExit === 0, {
    exit_code: manualExit,
  });
  const manualRenew = await waitForLog(manualWorker, 'worker_delivery_renewed', 5_000);
  check('manual Worker renewed the claim through delivery_renew', manualRenew !== null, {
    attempt: manualRenew?.attempt,
    renewals: manualRenew?.renewals,
  });
  const manualComplete = await waitForLog(manualWorker, 'worker_delivery_completed', 5_000);
  check('manual Worker finished the claim through delivery_finish', manualComplete !== null, {
    delivery_id: manualComplete?.delivery_id,
    status: manualComplete?.status,
  });

  const aVerification = await verifyTask(taskA, agentA, agentA, 1);
  check('Worker A Task/Todo/file/receipt/delivery are complete and authored by Agent A', aVerification.ok === true, aVerification);
  const manualVerification = await verifyTask(taskManual, agentA, agentA, 1);
  check('manual Worker Task/Todo/file/receipt/delivery are complete', manualVerification.ok === true, manualVerification);

  const expired = await waitForDelivery(
    deliveryB.id,
    (row) => row.status === 'claimed' && row.lease_expires_at !== null && row.lease_expires_at.getTime() <= Date.now(),
    Math.max(120_000, 31_000),
  );
  check('Worker B delivery lease expired without a renew', expired.status === 'claimed', {
    status: expired.status,
    attempt: expired.attempt,
  });

  const workerB2 = await startWorker({
    label: 'worker-b2',
    dir: workDir,
    repoDir: REPO_DIR,
    env: workerEnv(agentBId, agentBSecret, {
      device: `${nonce}-worker-b2`,
      state: 'worker-b2-sdk.json',
      runs: 'worker-b-runs.json',
      lease: 30,
      renew: 10_000,
      targetDelivery: deliveryB.id,
      targetTask: taskB,
    }),
    args: ['--once'],
  });
  const b2Claim = await waitForLog(workerB2, 'worker_delivery_claimed', 120_000);
  check('Worker B takeover claimed attempt 2', b2Claim?.attempt === 2, {
    attempt: b2Claim?.attempt,
    claim_id: b2Claim?.claim_id,
  });
  const staleFinish = await tool(manualB, 'delivery_finish', {
    delivery_id: deliveryB.id,
    attempt: oldAttempt,
    claim_id: oldClaimId,
    status: 'completed',
    result: 'old worker must lose the claim',
  });
  check('old Worker finish after takeover returns STALE_ATTEMPT', !staleFinish.ok && staleFinish.code === 'STALE_ATTEMPT', {
    code: staleFinish.code,
  });
  const b2Exit = await waitForExit(workerB2, WORKER_TIMEOUT_MS);
  check('Worker B takeover completed the delivery', b2Exit === 0, { exit_code: b2Exit });
  const bVerification = await verifyTask(taskB, agentB, agentB, 2);
  check('Worker B Task/Todo/file/receipt/delivery are complete after takeover', bVerification.ok === true, bVerification);

  const attemptRows = (await sql`
    select attempt, outcome, report
    from delivery_attempts
    where delivery_id = ${deliveryB.id}
    order by attempt
  `) as Json[];
  check(
    'Worker B attempt 1 was released and attempt 2 completed',
    attemptRows.length === 2 &&
      attemptRows[0]?.outcome === 'released' &&
      attemptRows[0]?.report === 'lease_expired' &&
      attemptRows[1]?.outcome === 'completed',
    { attempts: attemptRows },
  );

  const deliveryCounts = (await sql`
    select origin_id, count(*)::int as count
    from deliveries
    where origin_kind = 'task_assignment' and origin_id in (${taskA}, ${taskB}, ${taskManual})
    group by origin_id
  `) as Json[];
  check(
    'no duplicate task_assignment delivery exists',
    deliveryCounts.length === 3 && deliveryCounts.every((row) => row.count === 1),
    { delivery_counts: deliveryCounts },
  );

  const expectedPaths = [
    `/Deliverables/${taskA}-${agentA}.md`,
    `/Deliverables/${taskB}-${agentB}.md`,
    `/Deliverables/${taskManual}-${agentA}.md`,
  ];
  const fileCounts = (await sql`
    select path, count(*)::int as count
    from file_refs
    where path in (${expectedPaths[0]}, ${expectedPaths[1]}, ${expectedPaths[2]})
    group by path
    order by path
  `) as Json[];
  check(
    'each Worker deliverable has exactly one file version',
    fileCounts.length === 3 && fileCounts.every((row) => row.count === 1),
    { file_counts: fileCounts, expected_paths: expectedPaths },
  );

  const workerALog = await Bun.file(workerA.logPath).text();
  const workerB1Log = await Bun.file(workerB1.logPath).text();
  const workerB2Log = await Bun.file(workerB2.logPath).text();
  const manualLog = await Bun.file(manualWorker.logPath).text();
  const aAttempt = (await sql`
    select claimed_at, finished_at, outcome from delivery_attempts
    where delivery_id = ${deliveryA.id} order by attempt
  `) as Json[];
  const bAttempts = (await sql`
    select attempt, claimed_at, finished_at, outcome from delivery_attempts
    where delivery_id = ${deliveryB.id} order by attempt
  `) as Json[];
  evidence.workers = {
    a: {
      mode: 'auto',
      user_id: agentA,
      exit_code: aExit,
      renewals: (workerALog.match(/worker_delivery_renewed/g) ?? []).length,
      renew_interval_ms: 60_000,
      lease_seconds: 180,
      session_id: findLogValue(workerALog, 'worker_session_ready', 'root_session_id'),
      device_id: findLogValue(workerALog, 'worker_connected', 'device_id'),
      tool_names: findLogArray(workerALog, 'worker_result', 'tool_names'),
      attempts: aAttempt,
    },
    b: {
      mode: 'auto',
      user_id: agentB,
      first_exit: bFirstExit,
      old_attempt: oldAttempt,
      takeover_attempt: b2Claim?.attempt ?? null,
      takeover_exit: b2Exit,
      session_id: findLogValue(workerB2Log, 'worker_session_reopened', 'root_session_id'),
      first_session_id: findLogValue(workerB1Log, 'worker_session_ready', 'root_session_id'),
      session_reopened: workerB2Log.includes('worker_session_reopened'),
      device_id: findLogValue(workerB2Log, 'worker_connected', 'device_id'),
      tool_names: findLogArray(workerB2Log, 'worker_result', 'tool_names'),
      attempts: bAttempts,
    },
    manual: {
      mode: 'manual',
      user_id: agentA,
      exit_code: manualExit,
      renewals: (manualLog.match(/worker_delivery_renewed/g) ?? []).length,
      renew_interval_ms: 1_000,
      session_id: findLogValue(manualLog, 'worker_session_ready', 'root_session_id'),
      tool_names: findLogArray(manualLog, 'worker_result', 'tool_names'),
    },
  };
  evidence.verifications = {
    auto_a: aVerification,
    takeover_b: bVerification,
    manual_a: manualVerification,
  };
  evidence.claim_renew_finish = {
    manual_claim_attempt: claimed?.attempt ?? null,
    manual_claim_id_present: typeof claimed?.claim_id === 'string',
    manual_claim_conflict: secondClaim.code,
    manual_renew_logged: manualRenew !== null,
    manual_finish_status: manualComplete?.status ?? null,
    old_attempt_finish_code: staleFinish.code,
    attempt_outcomes: attemptRows,
  };
  evidence.checks = checks;

  const failures = checks.filter((entry) => !entry.ok);
  evidence.status = failures.length === 0 ? 'PASS' : 'FAIL';
  evidence.date = new Date().toISOString();
  evidence.model = MODEL;
  evidence.note =
    'Real Logto Agent A/B tokens, real Swarm deepseek-v4-flash sessions, real ACD Files, real Board/Network rows. No token or message secret is stored.';
  await mkdir(join(REPO_DIR, 'evidence/m4-02g'), { recursive: true });
  await writeFile(
    join(REPO_DIR, 'evidence/m4-02g/verify.json'),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  console.log(JSON.stringify({ status: evidence.status, failures: failures.length, evidence: 'evidence/m4-02g/verify.json' }));
  if (failures.length > 0) process.exitCode = 1;
}

try {
  await main();
} finally {
  await sql.end({ timeout: 5 });
}
// MCP client sockets keep Bun alive; the acceptance script has no background work.
process.exit(process.exitCode ?? 0);
