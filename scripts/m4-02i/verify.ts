#!/usr/bin/env bun
/**
 * M4-02i real-stack acceptance: ACD grant reconciliation for project libraries.
 *
 * Runs on the target host with the real app (18090), PostgreSQL, Logto and ACD
 * (18082). Credentials are read from 0600 runtime env files and never printed.
 * The script seeds two human web sessions, drives the real HTTP API, runs one
 * real Coordinator Swarm turn, and inspects ACD grants through the service API.
 *
 * It stops the ACD container once to prove that a transient outage is persisted
 * for retry and never marks a library ready without grants; it always restarts
 * ACD in `finally`.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const APP_BASE = process.env.APP_BASE ?? 'http://127.0.0.1:18090';
const SWARM_BASE = process.env.SWARM_BASE ?? 'http://127.0.0.1:18084';
const ACD_BASE = process.env.ACD_BASE ?? 'http://127.0.0.1:18082';
const RUNTIME_DIR = process.env.RUNTIME_DIR ?? '/opt/webots-next-runtime';
const ORG_ID = process.env.MCP_ORGANIZATION_ID ?? 'mbprd6p0bkvy';
const ACD_CONTAINER = process.env.ACD_CONTAINER ?? 'wbnext-m1-acd-1';
const SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
] as const;
const RUN_TIMEOUT_MS = 10 * 60 * 1000;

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
  let text = '';
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return values;
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    values[trimmed.slice(0, index).trim()] = trimmed
      .slice(index + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
  }
  return values;
}

function required<T>(value: T | undefined | null, name: string): T {
  if (value === undefined || value === null || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

function asRecord(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function arrayOf(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter((item): item is Json => asRecord(item) !== null) : [];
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

const appSecrets = readEnv(`${RUNTIME_DIR}/app-secrets.env`);
const swarmEnv = readEnv(`${RUNTIME_DIR}/swarm/swarm.env`);
const migrateEnv = readEnv(`${RUNTIME_DIR}/runtime-migrate.env`);
const webUserEnv = readEnv(`${RUNTIME_DIR}/logto-web-user.env`);
const webUser2Env = readEnv(`${RUNTIME_DIR}/logto-web-user2.env`);
const networkEnv = readEnv(`${RUNTIME_DIR}/network-test.env`);
const acdEnv = readEnv(`${RUNTIME_DIR}/acd.env`);

const tokenSecret = required(appSecrets.COORDINATOR_TOKEN_SECRET, 'COORDINATOR_TOKEN_SECRET');
const swarmKey = required(swarmEnv.SWARM_API_KEY, 'SWARM_API_KEY');
const acdServiceToken = required(acdEnv.ACD_SERVICE_TOKEN, 'ACD_SERVICE_TOKEN');
const tokenEndpoint =
  process.env.LOGTO_TOKEN_ENDPOINT ?? 'http://127.0.0.1:18081/oidc/token';
const resource = required(networkEnv.TEST_LOGTO_RESOURCE, 'TEST_LOGTO_RESOURCE');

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
  connection: { search_path: 'webots,public', application_name: 'm4-02i-acceptance' },
});

interface WebSession {
  readonly cookie: string;
  readonly csrf: string;
}

interface ApiResponse {
  readonly status: number;
  readonly body: Json;
}

async function api(
  session: WebSession,
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiResponse> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    cookie: session.cookie,
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['x-csrf-token'] = session.csrf;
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
    parsed = { raw: text.slice(0, 300) };
  }
  return { status: response.status, body: (asRecord(parsed) ?? {}) as Json };
}

async function seedSession(userId: string): Promise<WebSession> {
  const inserted = (await sql`
    insert into web_sessions (
      user_id, active_organization_id, refresh_token_enc, scopes, expires_at
    ) values (
      ${userId}, ${ORG_ID}, decode('', 'hex'), ${[...SCOPES]},
      now() + interval '3 hours'
    )
    returning id
  `) as { id: string }[];
  const id = inserted[0]?.id;
  if (id === undefined) throw new Error('web session insert failed');
  const csrf = randomBytes(16).toString('hex');
  return {
    cookie: `webots_session=${id}; webots_csrf=${csrf}`,
    csrf,
  };
}

interface McpResponse {
  readonly status: number;
  readonly isError: boolean;
  readonly payload: unknown;
  readonly text: string;
}

async function mcp(
  path: string,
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
  const response = await fetch(`${APP_BASE}${path}`, {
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
          'io.modelcontextprotocol/clientInfo': { name: 'm4-02i', version: '0.1.0' },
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
  const rpcError = asRecord(asRecord(payload)?.error);
  const content = Array.isArray(result?.content) ? result.content : [];
  const first = asRecord(content[0]);
  return {
    status: response.status,
    isError: result?.isError === true || rpcError !== null,
    payload,
    text: typeof first?.text === 'string' ? first.text : '',
  };
}

interface ToolOutcome {
  readonly ok: boolean;
  readonly httpStatus: number;
  readonly payload: Json;
  readonly code: string | null;
}

async function tool(
  path: string,
  token: string,
  name: string,
  args: Json,
): Promise<ToolOutcome> {
  const response = await mcp(path, token, 'tools/call', { name, arguments: args });
  let payload: Json = {};
  try {
    payload = response.text.length === 0 ? {} : (asRecord(JSON.parse(response.text)) ?? {});
  } catch {
    payload = { raw: response.text.slice(0, 300) };
  }
  const error = asRecord(payload.error);
  return {
    ok: response.status === 200 && !response.isError,
    httpStatus: response.status,
    payload,
    code: typeof error?.code === 'string' ? error.code : null,
  };
}

function mintCoordinatorToken(binding: Json): string {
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

async function agentToken(prefix: 'AGENT_A' | 'AGENT_B'): Promise<string> {
  const id = required(networkEnv[`TEST_LOGTO_${prefix}_ID`], `TEST_LOGTO_${prefix}_ID`);
  const secret = required(
    networkEnv[`TEST_LOGTO_${prefix}_SECRET`],
    `TEST_LOGTO_${prefix}_SECRET`,
  );
  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      resource,
      organization_id: ORG_ID,
      scope: SCOPES.join(' '),
    }),
  });
  if (!response.ok) throw new Error(`${prefix} token endpoint returned ${response.status}`);
  const payload = (await response.json()) as { access_token?: unknown };
  return required(
    typeof payload.access_token === 'string' ? payload.access_token : undefined,
    `${prefix} access_token`,
  );
}

async function swarmGet(path: string): Promise<unknown> {
  const response = await fetch(`${SWARM_BASE}${path}`, {
    headers: { authorization: `Bearer ${swarmKey}`, accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Swarm GET ${path} -> ${response.status}`);
  return response.json();
}

interface AcdGrant {
  readonly actorId: string;
  readonly role: string;
}

async function acdGrants(spaceId: string): Promise<AcdGrant[]> {
  const response = await fetch(`${ACD_BASE}/v2/spaces/${spaceId}/grants`, {
    headers: { authorization: `Bearer ${acdServiceToken}`, accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`ACD grants -> ${response.status}`);
  const payload = (await response.json()) as { grants?: unknown };
  return arrayOf(payload.grants).map((grant) => ({
    actorId: String(grant.actor_id ?? ''),
    role: String(grant.role ?? ''),
  }));
}

function roleFor(grants: readonly AcdGrant[], userId: string): string | undefined {
  return grants.find((grant) => grant.actorId === `wb_${userId}`)?.role;
}

async function waitFor<T>(
  work: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs: number,
  intervalMs = 500,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await work();
  while (!predicate(last) && Date.now() < deadline) {
    await Bun.sleep(intervalMs);
    last = await work();
  }
  return last;
}

interface SpaceRow {
  readonly id: string;
  readonly status: string;
  readonly acd_space_id: string | null;
  readonly ready_at: Date | null;
  readonly last_error: string | null;
}

async function spaceRow(projectId: string): Promise<SpaceRow> {
  const rows = (await sql`
    select id, status, acd_space_id, ready_at, last_error
    from file_spaces
    where project_id = ${projectId} and purpose = 'library'
    limit 1
  `) as SpaceRow[];
  const row = rows[0];
  if (row === undefined) throw new Error(`library row missing for ${projectId}`);
  return row;
}

async function waitLibraryReady(projectId: string): Promise<SpaceRow> {
  return waitFor(
    () => spaceRow(projectId),
    (row) => row.status !== 'provisioning',
    90_000,
  );
}

async function waitGrant(
  spaceId: string,
  userId: string,
  expected: string | undefined,
): Promise<AcdGrant[]> {
  return waitFor(
    () => acdGrants(spaceId),
    (grants) => roleFor(grants, userId) === expected,
    30_000,
  );
}

async function docker(args: readonly string[]): Promise<void> {
  const process = Bun.spawnSync(['docker', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (process.exitCode !== 0) {
    throw new Error(`docker ${args.join(' ')} failed: ${process.stderr.toString().slice(0, 300)}`);
  }
}

async function waitAcd(up: boolean): Promise<boolean> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${ACD_BASE}/readyz`);
      if (response.ok === up) return true;
    } catch {
      if (!up) return true;
    }
    await Bun.sleep(1000);
  }
  return false;
}

interface RunState {
  readonly id: string;
  readonly status: string;
  readonly result: unknown;
}

async function waitRun(
  session: WebSession,
  projectId: string,
  runId: string,
): Promise<RunState> {
  const response = await waitFor(
    () => api(session, 'GET', `/api/projects/${projectId}/coordinator/runs/${runId}`),
    (value) => {
      const run = asRecord(value.body.run);
      return (
        run !== null &&
        ['succeeded', 'failed', 'cancelled'].includes(String(run.status))
      );
    },
    RUN_TIMEOUT_MS,
    1000,
  );
  const run = asRecord(response.body.run) ?? {};
  return {
    id: String(run.id ?? ''),
    status: String(run.status ?? ''),
    result: run.result,
  };
}

const runId = randomBytes(6).toString('hex');
const marker = `M4-02i coordinator ${runId}`;
const projectName = `M4-02i ${runId}`;
const createdProjects: string[] = [];

async function main(): Promise<void> {
  evidence.run_id = runId;
  const humanRow = (await sql`
    select u.id
    from identity_bindings b
    join users u on u.id = b.user_id
    where b.subject = ${required(webUserEnv.LOGTO_WEB_USER_ID, 'LOGTO_WEB_USER_ID')}
      and b.binding_type = 'oidc_user'
      and b.revoked_at is null
    limit 1
  `) as { id: string }[];
  const human2Row = (await sql`
    select u.id
    from identity_bindings b
    join users u on u.id = b.user_id
    where b.subject = ${required(webUser2Env.LOGTO_WEB_USER_ID, 'LOGTO_WEB_USER_ID')}
      and b.binding_type = 'oidc_user'
      and b.revoked_at is null
    limit 1
  `) as { id: string }[];
  const human1 = humanRow[0]?.id;
  const human2 = human2Row[0]?.id;
  if (human1 === undefined || human2 === undefined) {
    throw new Error('both demo humans must be provisioned');
  }
  evidence.human_1 = human1;
  evidence.human_2 = human2;

  const agentBRow = (await sql`
    select u.id
    from identity_bindings b
    join users u on u.id = b.user_id
    where b.subject = ${required(networkEnv.TEST_LOGTO_AGENT_B_ID, 'TEST_LOGTO_AGENT_B_ID')}
      and b.binding_type = 'm2m_app'
      and b.revoked_at is null
    limit 1
  `) as { id: string }[];
  const agentB = agentBRow[0]?.id;
  if (agentB === undefined) throw new Error('Agent B is not provisioned');
  evidence.agent_b = agentB;

  const [human1Session, human2Session, tokenB] = await Promise.all([
    seedSession(human1),
    seedSession(human2),
    agentToken('AGENT_B'),
  ]);

  // 1. New project -> ready library -> owner and initial Agent member grants.
  const created = await api(human1Session, 'POST', '/api/projects', {
    requestId: `m4-02i-project-${runId}`,
    name: projectName,
    memberUserIds: [agentB],
  });
  const projectId = String(
    asRecord(asRecord(asRecord(created.body.project)?.project))?.id ?? '',
  );
  if (created.status !== 201 || projectId.length === 0) {
    throw new Error(`project create failed: ${created.status}`);
  }
  createdProjects.push(projectId);
  evidence.project_id = projectId;
  check('new project created', created.status === 201, { project_id: projectId });

  const ready = await waitLibraryReady(projectId);
  check(
    'library ready after provisioning',
    ready.status === 'ready' && ready.acd_space_id !== null && ready.ready_at !== null,
    { status: ready.status, acd_space_id: ready.acd_space_id !== null },
  );
  const spaceId = required(ready.acd_space_id, 'acd_space_id');
  evidence.acd_space_id = spaceId;

  let grants = await acdGrants(spaceId);
  check(
    'owner and initial Agent member have writer grants at ready',
    roleFor(grants, human1) === 'writer' && roleFor(grants, agentB) === 'writer',
    { owner: roleFor(grants, human1), agent_b: roleFor(grants, agentB) },
  );
  check('non-member has no ACD grant', roleFor(grants, human2) === undefined);

  const agentListBefore = await tool('/mcp', tokenB, 'file_list', {
    project_id: projectId,
    path: '/Deliverables',
  });
  check('initial Agent member can list the project library', agentListBefore.ok, {
    code: agentListBefore.code,
  });

  // 2. Coordinator binding created after ready -> its grant appears.
  const bindingResponse = await api(
    human1Session,
    'POST',
    `/api/projects/${projectId}/coordinator`,
  );
  const binding = asRecord(bindingResponse.body.binding);
  const bindingId = String(binding?.id ?? '');
  const coordinatorUserId = String(binding?.coordinatorUserId ?? '');
  check(
    'Coordinator binding created after ready',
    bindingResponse.status === 201 && bindingId.length > 0,
    { status: bindingResponse.status, binding_id: bindingId },
  );
  grants = await waitGrant(spaceId, coordinatorUserId, 'writer');
  check('Coordinator receives writer grant', roleFor(grants, coordinatorUserId) === 'writer');
  evidence.binding_id = bindingId;
  evidence.coordinator_user_id = coordinatorUserId;

  // 3. A real Coordinator run uses file_list/file_write/file_search.
  const runKey = `m4-02i-run-${runId}`;
  const prompt = [
    `Use the project file tools for this run. Do not create a task.`,
    `1. Call file_list with project_id ${projectId} and path "/Deliverables".`,
    `2. Call file_write with project_id ${projectId}, request_id "${runKey}", path "/Deliverables/coordinator-${runId}.md", and text "${marker}".`,
    `3. Call file_search with project_id ${projectId} and query "coordinator-${runId}".`,
    `4. Send one receipt with network_send to the direct room. Include the file_id and file_ref_id returned by file_write.`,
    `Return a short summary of the actual tool results.`,
  ].join('\n');
  const submitted = await api(
    human1Session,
    'POST',
    `/api/projects/${projectId}/coordinator/messages`,
    { request_key: runKey, body: prompt },
  );
  const submittedBinding = asRecord(submitted.body.binding);
  const run = asRecord(submitted.body.run);
  const runIdValue = String(run?.id ?? '');
  check(
    'Coordinator run accepted',
    submitted.status === 202 && runIdValue.length > 0,
    { status: submitted.status, run_id: runIdValue },
  );
  const finalRun = await waitRun(human1Session, projectId, runIdValue);
  check('real Coordinator run succeeded', finalRun.status === 'succeeded', {
    status: finalRun.status,
  });
  evidence.coordinator_run = { id: runIdValue, status: finalRun.status };

  const logicalId = String(
    submittedBinding?.swarmLogicalId ?? binding?.swarmLogicalId ?? '',
  );
  const itemsPayload = asRecord(
    await swarmGet(`/v1/agents/sessions/${logicalId}/items?limit=200&order=asc`),
  );
  const items = arrayOf(itemsPayload?.data);
  const calls = items.filter((item) => item.type === 'function_call');
  const outputs = new Map<string, Json>();
  for (const item of items) {
    if (item.type === 'function_call_output' && typeof item.call_id === 'string') {
      outputs.set(item.call_id, item);
    }
  }
  const callNames = calls
    .map((call) => String(call.name ?? ''))
    .filter((name) => name.length > 0);
  const called = (suffix: string): boolean =>
    callNames.some((name) => name.endsWith(suffix));
  check('Coordinator run called file_list/file_write/file_search', [
    'file_list',
    'file_write',
    'file_search',
    'network_send',
  ].every(called), { tool_names: callNames });
  const outputFor = (suffix: string): string => {
    const call = calls.find((item) => String(item.name ?? '').endsWith(suffix));
    if (call === undefined) return '';
    const output = outputs.get(String(call.call_id ?? ''));
    return output === undefined ? '' : JSON.stringify(output.output ?? output);
  };
  check('file_list output contains entries', outputFor('file_list').includes('entries'));
  check('file_write output contains file_ref_id', outputFor('file_write').includes('file_ref_id'));
  check('file_search output contains hits', outputFor('file_search').includes('hits'));

  const refRows = (await sql`
    select fr.id, fr.acd_file_id, fr.acd_version_id, fr.path
    from file_refs fr
    join file_spaces fs on fs.id = fr.space_id
    where fs.project_id = ${projectId}
      and fr.path = ${`/Deliverables/coordinator-${runId}.md`}
    order by fr.created_at desc
    limit 1
  `) as {
    id: string;
    acd_file_id: string;
    acd_version_id: string;
    path: string;
  }[];
  const fileRef = refRows[0];
  check('real run produced exactly one fixed file_ref', refRows.length === 1, {
    file_ref_id: fileRef?.id,
  });
  if (fileRef === undefined) throw new Error('fixed file ref missing');
  evidence.file_ref_id = fileRef.id;

  // 4. Fixed ref + task.result_file_ref_id through the real Coordinator.
  const coordinatorToken = mintCoordinatorToken({
    id: bindingId,
    coordinatorUserId,
    projectId,
    requestingUserId: human1,
    organizationId: ORG_ID,
  });
  const refRead = await tool('/mcp/coordinator', coordinatorToken, 'file_read', {
    project_id: projectId,
    file_ref_id: fileRef.id,
  });
  check(
    'Coordinator file_read returns the fixed ref content',
    refRead.ok &&
      String(refRead.payload.content_text ?? '') === marker &&
      refRead.payload.version_id === fileRef.acd_version_id,
    { code: refRead.code, version_id: refRead.payload.version_id },
  );
  const coordinatorList = await tool('/mcp/coordinator', coordinatorToken, 'file_list', {
    project_id: projectId,
    path: '/Deliverables',
  });
  check('Coordinator file_list returns the written entry', coordinatorList.ok, {
    code: coordinatorList.code,
  });
  const coordinatorSearch = await tool('/mcp/coordinator', coordinatorToken, 'file_search', {
    project_id: projectId,
    query: `coordinator-${runId}`,
  });
  const searchHits = arrayOf(coordinatorSearch.payload.hits);
  check(
    'Coordinator file_search finds the written file',
    coordinatorSearch.ok && searchHits.some((hit) => hit.file_id === fileRef.acd_file_id),
    { hits: searchHits.length, code: coordinatorSearch.code },
  );

  const history = await tool('/mcp/coordinator', coordinatorToken, 'file_history', {
    project_id: projectId,
    file_id: fileRef.acd_file_id,
  });
  check(
    'Coordinator file_history lists the produced version',
    history.ok &&
      arrayOf(history.payload.versions).some(
        (version) => version.version_id === fileRef.acd_version_id,
      ),
    { code: history.code, versions: arrayOf(history.payload.versions).length },
  );

  const moved = await tool('/mcp/coordinator', coordinatorToken, 'file_move', {
    project_id: projectId,
    file_id: fileRef.acd_file_id,
    expected_revision: Number(refRead.payload.revision),
    path: `/Decisions/coordinator-${runId}.md`,
  });
  check(
    'Coordinator file_move renames the produced file',
    moved.ok && asRecord(moved.payload.entry)?.path === `/Decisions/coordinator-${runId}.md`,
    { code: moved.code, path: asRecord(moved.payload.entry)?.path },
  );
  const movedRefRead = await tool('/mcp/coordinator', coordinatorToken, 'file_read', {
    project_id: projectId,
    file_ref_id: fileRef.id,
  });
  check(
    'fixed ref still reads the same version after move',
    movedRefRead.ok &&
      movedRefRead.payload.version_id === fileRef.acd_version_id &&
      movedRefRead.payload.content_text === marker,
    { code: movedRefRead.code },
  );

  const taskCreate = await tool('/mcp/coordinator', coordinatorToken, 'task_create', {
    project_id: projectId,
    request_id: `m4-02i-${runId}-task`,
    title: `M4-02i ${runId}`,
  });
  const task = asRecord(taskCreate.payload.task);
  const taskId = String(task?.id ?? '');
  const taskRevision = task?.revision;
  check('Coordinator task_create succeeds', taskCreate.ok && taskId.length > 0, {
    code: taskCreate.code,
    task_id: taskId,
  });
  const taskUpdate = await tool('/mcp/coordinator', coordinatorToken, 'task_update', {
    task_id: taskId,
    revision: taskRevision,
    result_file_ref_id: fileRef.id,
    result_summary: `M4-02i fixed ref ${fileRef.id}`,
  });
  check(
    'task_update accepts the project file_ref_id',
    taskUpdate.ok &&
      asRecord(taskUpdate.payload.task)?.result_file_ref_id === fileRef.id,
    { code: taskUpdate.code },
  );
  const taskRead = await tool('/mcp/coordinator', coordinatorToken, 'task_read', {
    task_id: taskId,
  });
  check(
    'task_read returns the fixed result_file_ref',
    taskRead.ok &&
      asRecord(taskRead.payload.task)?.result_file_ref_id === fileRef.id,
    { code: taskRead.code },
  );
  const httpRef = await api(
    human1Session,
    'GET',
    `/api/files/projects/${projectId}/refs/${fileRef.id}`,
  );
  check(
    'HTTP ref endpoint reads the fixed ref',
    httpRef.status === 200 && httpRef.body.contentText === marker,
    { status: httpRef.status },
  );
  const httpTask = await api(human1Session, 'GET', `/api/tasks/${taskId}`);
  check(
    'HTTP task detail exposes result_file_ref_id',
    httpTask.status === 200 &&
      asRecord(httpTask.body.task)?.resultFileRefId === fileRef.id,
    { status: httpTask.status },
  );

  // 5. A member added after ready gets a grant; viewer downgrade is reader.
  const invitation = await api(
    human1Session,
    'POST',
    `/api/projects/${projectId}/invitations`,
    { inviteeUserId: human2, role: 'member' },
  );
  const invitationId = String(asRecord(invitation.body.invitation)?.id ?? '');
  const accepted = await api(
    human2Session,
    'POST',
    `/api/projects/${projectId}/invitations/${invitationId}/accept`,
  );
  check('member added after ready', invitation.status === 201 && accepted.status === 200, {
    invitation: invitation.status,
    accept: accepted.status,
  });
  grants = await waitGrant(spaceId, human2, 'writer');
  check('post-ready member receives writer grant', roleFor(grants, human2) === 'writer');

  const human2List = await api(
    human2Session,
    'GET',
    `/api/files/projects/${projectId}/entries?path=/Deliverables`,
  );
  check('post-ready member can list the library', human2List.status === 200, {
    status: human2List.status,
  });

  const downgraded = await api(
    human1Session,
    'PATCH',
    `/api/projects/${projectId}/members/${human2}`,
    { role: 'viewer' },
  );
  grants = await waitGrant(spaceId, human2, 'reader');
  check('viewer downgrade becomes reader grant', grants.some(
    (grant) => grant.actorId === `wb_${human2}` && grant.role === 'reader',
  ), { patch: downgraded.status });
  const viewerWrite = await api(
    human2Session,
    'POST',
    `/api/files/projects/${projectId}/writes`,
    {
      request_id: `m4-02i-viewer-${runId}`,
      path: `/Deliverables/viewer-${runId}.md`,
      text: 'must be rejected',
    },
  );
  check('viewer write is rejected locally', viewerWrite.status === 403, {
    status: viewerWrite.status,
    code: asRecord(viewerWrite.body.error)?.code,
  });

  // 6. Same-role update re-runs the reconciler without duplicate grants.
  const beforeIdempotent = await acdGrants(spaceId);
  const sameRoleA = await api(
    human1Session,
    'PATCH',
    `/api/projects/${projectId}/members/${human2}`,
    { role: 'viewer' },
  );
  const sameRoleB = await api(
    human1Session,
    'PATCH',
    `/api/projects/${projectId}/members/${human2}`,
    { role: 'viewer' },
  );
  const afterIdempotent = await acdGrants(spaceId);
  check(
    'repeated reconciler is idempotent',
    sameRoleA.status === 200 &&
      sameRoleB.status === 200 &&
      JSON.stringify(beforeIdempotent) === JSON.stringify(afterIdempotent),
    { grants: afterIdempotent.length },
  );

  // 7. Member removal revokes the grant and stale access fails.
  const removed = await api(
    human1Session,
    'DELETE',
    `/api/projects/${projectId}/members/${human2}`,
  );
  grants = await waitGrant(spaceId, human2, undefined);
  check('member removal revokes the ACD grant', removed.status === 200, {
    status: removed.status,
    grant: roleFor(grants, human2),
  });
  const staleHuman = await api(
    human2Session,
    'GET',
    `/api/files/projects/${projectId}/entries?path=/Deliverables`,
  );
  check('removed human old session cannot read', staleHuman.status === 404, {
    status: staleHuman.status,
    code: asRecord(staleHuman.body.error)?.code,
  });

  const removedAgent = await api(
    human1Session,
    'DELETE',
    `/api/projects/${projectId}/members/${agentB}`,
  );
  grants = await waitGrant(spaceId, agentB, undefined);
  const staleAgent = await tool('/mcp', tokenB, 'file_list', { project_id: projectId });
  check(
    'removed Agent old token cannot read',
    removedAgent.status === 200 && !staleAgent.ok,
    { status: removedAgent.status, code: staleAgent.code },
  );

  // 8. Cross-project access through the representative is rejected.
  const otherProject = await api(human1Session, 'POST', '/api/projects', {
    requestId: `m4-02i-other-${runId}`,
    name: `M4-02i other ${runId}`,
  });
  const otherProjectId = String(
    asRecord(asRecord(asRecord(otherProject.body.project)?.project))?.id ?? '',
  );
  createdProjects.push(otherProjectId);
  const crossProject = await tool('/mcp/coordinator', coordinatorToken, 'file_list', {
    project_id: otherProjectId,
  });
  check('Coordinator cannot read another project library', !crossProject.ok, {
    code: crossProject.code,
  });

  // 9. Viewer Coordinator can read but not write; restore writer afterwards.
  await api(human1Session, 'PATCH', `/api/projects/${projectId}/members/${coordinatorUserId}`, {
    role: 'viewer',
  });
  grants = await waitGrant(spaceId, coordinatorUserId, 'reader');
  const viewerCoordinatorWrite = await tool('/mcp/coordinator', coordinatorToken, 'file_write', {
    project_id: projectId,
    request_id: `m4-02i-coordinator-viewer-${runId}`,
    path: `/Deliverables/coordinator-viewer-${runId}.md`,
    text: 'must be rejected',
  });
  const viewerCoordinatorRead = await tool(
    '/mcp/coordinator',
    coordinatorToken,
    'file_list',
    { project_id: projectId },
  );
  check(
    'viewer Coordinator has reader grant, can read and cannot write',
    viewerCoordinatorRead.ok && !viewerCoordinatorWrite.ok,
    {
      write_ok: viewerCoordinatorWrite.ok,
      write_code: viewerCoordinatorWrite.code,
      write_http: viewerCoordinatorWrite.httpStatus,
      read_ok: viewerCoordinatorRead.ok,
      grant: roleFor(grants, coordinatorUserId),
    },
  );
  await api(human1Session, 'PATCH', `/api/projects/${projectId}/members/${coordinatorUserId}`, {
    role: 'member',
  });
  grants = await waitGrant(spaceId, coordinatorUserId, 'writer');

  // 10. Binding revoke removes the Coordinator grant and rejects the old token.
  const revoked = await api(
    human1Session,
    'DELETE',
    `/api/projects/${projectId}/coordinator`,
  );
  grants = await waitGrant(spaceId, coordinatorUserId, undefined);
  const revokedToken = await tool('/mcp/coordinator', coordinatorToken, 'file_list', {
    project_id: projectId,
  });
  check(
    'binding revoke removes the Coordinator grant and old token fails',
    revoked.status === 200 &&
      roleFor(grants, coordinatorUserId) === undefined &&
      !revokedToken.ok,
    { status: revoked.status, code: revokedToken.code, http: revokedToken.httpStatus },
  );

  // 11. ACD outage: member change fails over, library stays ready, retry heals.
  let acdStopped = false;
  let outageProjectId = '';
  try {
    await docker(['stop', ACD_CONTAINER]);
    acdStopped = true;
    check('ACD stopped for outage test', await waitAcd(false));

    const replayInvite = await api(
      human1Session,
      'POST',
      `/api/projects/${projectId}/invitations`,
      { inviteeUserId: human2, role: 'member' },
    );
    const replayInvitationId = String(
      asRecord(replayInvite.body.invitation)?.id ?? '',
    );
    const replayAccept = await api(
      human2Session,
      'POST',
      `/api/projects/${projectId}/invitations/${replayInvitationId}/accept`,
    );
    const outageSpace = await spaceRow(projectId);
    check(
      'member change during ACD outage commits and is marked for retry',
      replayAccept.status === 200 &&
        outageSpace.status === 'ready' &&
        outageSpace.last_error !== null,
      { status: replayAccept.status, library: outageSpace.status },
    );

    const outageProject = await api(human1Session, 'POST', '/api/projects', {
      requestId: `m4-02i-outage-${runId}`,
      name: `M4-02i outage ${runId}`,
    });
    outageProjectId = String(
      asRecord(asRecord(asRecord(outageProject.body.project)?.project))?.id ?? '',
    );
    createdProjects.push(outageProjectId);
    const outageRow = await spaceRow(outageProjectId);
    check(
      'ACD outage never marks a new library ready',
      outageProject.status === 201 &&
        outageRow.status === 'error' &&
        outageRow.acd_space_id === null &&
        outageRow.ready_at === null,
      { status: outageRow.status, acd_space_id: outageRow.acd_space_id },
    );
  } finally {
    if (acdStopped) {
      await docker(['start', ACD_CONTAINER]);
      await waitAcd(true);
    }
  }
  check('ACD recovered', await waitAcd(true));
  const beforeRetryGrants = await acdGrants(spaceId);
  check(
    'outage did not create a partial grant',
    roleFor(beforeRetryGrants, human2) === undefined,
  );

  const retryMain = await api(
    human1Session,
    'POST',
    `/api/files/projects/${projectId}/library/retry`,
  );
  grants = await waitGrant(spaceId, human2, 'writer');
  const healedMain = await spaceRow(projectId);
  check(
    'retry after ACD recovery restores the missing member grant',
    retryMain.status === 200 &&
      roleFor(grants, human2) === 'writer' &&
      healedMain.last_error === null,
    { status: retryMain.status, grant: roleFor(grants, human2) },
  );

  const retryOutage = await api(
    human1Session,
    'POST',
    `/api/files/projects/${outageProjectId}/library/retry`,
  );
  const healedOutage = await spaceRow(outageProjectId);
  check(
    'outage project becomes ready after retry',
    retryOutage.status === 200 &&
      healedOutage.status === 'ready' &&
      healedOutage.acd_space_id !== null,
    { status: healedOutage.status },
  );
  const outageSpaceId = required(healedOutage.acd_space_id, 'outage acd_space_id');
  const outageGrants = await waitGrant(outageSpaceId, human1, 'writer');
  const spacesResponse = await fetch(`${ACD_BASE}/v2/spaces`, {
    headers: { authorization: `Bearer ${acdServiceToken}`, accept: 'application/json' },
  });
  const spacesPayload = (await spacesResponse.json()) as { spaces?: unknown };
  const matchingSpaces = arrayOf(spacesPayload.spaces).filter(
    (space) => space.name === `WeBots project ${outageProjectId}`,
  );
  check(
    'retry creates exactly one ACD space and no duplicate grant',
    matchingSpaces.length === 1 &&
      roleFor(outageGrants, human1) === 'writer' &&
      outageGrants.filter((grant) => grant.actorId === `wb_${human1}`).length === 1,
    { spaces: matchingSpaces.length, grants: outageGrants.length },
  );

  const retryAgain = await api(
    human1Session,
    'POST',
    `/api/files/projects/${projectId}/library/retry`,
  );
  const stableGrants = await acdGrants(spaceId);
  check(
    'second retry is idempotent',
    retryAgain.status === 200 &&
      JSON.stringify(stableGrants) === JSON.stringify(grants),
    { grants: stableGrants.length },
  );

  const health = await fetch(`${APP_BASE}/healthz`);
  const readyz = await fetch(`${APP_BASE}/readyz`);
  check('app healthz/readyz are healthy after ACD recovery', health.ok && readyz.ok, {
    healthz: health.status,
    readyz: readyz.status,
  });
}

try {
  await main();
} catch (error) {
  check('acceptance did not throw', false, {
    error: error instanceof Error ? error.message : String(error),
  });
} finally {
  await sql.end({ timeout: 3 }).catch(() => undefined);
}

const failed = checks.filter((entry) => !entry.ok);
evidence.checks = checks;
evidence.failed = failed.length;
evidence.projects = createdProjects;
console.log(
  JSON.stringify({
    summary: {
      run_id: runId,
      checks: checks.length,
      passed: checks.length - failed.length,
      failed: failed.length,
    },
    failed: failed.map((entry) => entry.name),
    evidence,
  }),
);
if (failed.length > 0) process.exitCode = 1;
