#!/usr/bin/env bun
/**
 * M5-03 real-stack acceptance.
 *
 * Requires the wbnext-m1 runtime directory and a human owner id. It creates
 * temporary Logto M2M applications and a temporary Agent, exercises claim,
 * rotation, revoke, expiry, disable/restore and the SDK device path, then
 * removes the temporary rows/apps. Secrets, tokens and claim codes are never
 * printed.
 *
 * Run on the target host:
 *   APP_URL=http://127.0.0.1:18090 \
 *   LOGTO_ORGANIZATION_ID=mbprd6p0bkvy \
 *   LOGTO_API_RESOURCE=https://v2.net.peri-code.dev/api \
 *   M503_OWNER_USER_ID=<demo owner uuid> \
 *   M503_RUNTIME=/opt/webots-next-runtime \
 *   bun --env-file /opt/webots-next-runtime/logto-m2m.env scripts/m5-03/acceptance.ts
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { MemoryStateStore, NetworkClient } from '@webots/sdk';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const APP_URL = (process.env.APP_URL ?? 'http://127.0.0.1:18090').replace(/\/$/, '');
const RUNTIME = process.env.M503_RUNTIME ?? '/opt/webots-next-runtime';
const TOKEN_ENDPOINT = required('LOGTO_M2M_TOKEN_ENDPOINT');
const API_BASE = required('LOGTO_M2M_API_BASE').replace(/\/$/, '');
const M2M_APP_ID = required('LOGTO_M2M_APP_ID');
const M2M_APP_SECRET = required('LOGTO_M2M_APP_SECRET');
const M2M_RESOURCE = required('LOGTO_M2M_RESOURCE');
const M2M_SCOPE = required('LOGTO_M2M_SCOPE');
const ORG = required('LOGTO_ORGANIZATION_ID');
const RESOURCE = required('LOGTO_API_RESOURCE');
const OWNER = required('M503_OWNER_USER_ID');
const SCOPES =
  process.env.M503_SCOPES ??
  'network:read network:write task:read task:write file:read file:write';
const EVIDENCE_PATH =
  process.env.M503_EVIDENCE ?? `${import.meta.dir}/../../evidence/m5/m5-03/result.json`;
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);

const results: Array<{ step: string; status: string; detail?: Record<string, unknown> }> = [];
const createdAppIds: string[] = [];
const createdAgentIds: string[] = [];
let sessionId: string | null = null;

try {
  const session = await seedOwnerSession();
  const management = await managementClient();
  const agentRoleId = await findAgentRole(management);

  // --- A: raw HTTP claim, rotation, old device, code lifecycle -------------
  const agentA = await createAgent(session, `M5-03 Claim Agent A ${RUN_ID}`);
  const app1 = await createTempApp(management, `M5-03 Claim App 1 ${RUN_ID}`, agentRoleId);
  const token1 = await appToken(app1);
  const code1 = await issueCode(session, agentA, 'm503-a-claim-1');
  const claim1 = await confirmClaim(code1.code, token1, 'm503-worker-a');
  record('raw_confirm', 'PASS', {
    agent_id: claim1.agent.id,
    device_id: claim1.device.id,
    connection_id: claim1.connection.id,
    subject_is_m2m: true,
  });

  const replay = await rawConfirmClaim(code1.code, token1, 'm503-worker-a-replay');
  assertStatus('single_use', replay.status, 409);
  record('single_use', 'PASS', { status: replay.status });

  const wrong = await rawConfirmClaim(
    'wbc_000000000000000000000000000000000',
    token1,
    'm503-wrong-code',
  );
  assertStatus('wrong_code', wrong.status, 401);
  record('wrong_code', 'PASS', { status: wrong.status });

  const missingBearer = await fetch(`${APP_URL}/api/agent-claims/confirm`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: code1.code, deviceName: 'm503-no-token' }),
  });
  assertStatus('missing_bearer', missingBearer.status, 401);
  record('missing_bearer', 'PASS', { status: missingBearer.status });

  const me1 = await mcpNetworkMe(token1);
  assertEqual('network_me_after_first_claim', me1.user_id, agentA);
  record('network_me_after_first_claim', 'PASS', {
    user_id: me1.user_id,
    kind: me1.kind,
  });

  const app2 = await createTempApp(management, `M5-03 Claim App 2 ${RUN_ID}`, agentRoleId);
  const token2 = await appToken(app2);
  const code2 = await issueCode(session, agentA, 'm503-a-claim-2');
  const claim2 = await confirmClaim(code2.code, token2, 'm503-worker-a2');
  assertNotEqual('rotation_creates_new_device', claim2.device.id, claim1.device.id);
  record('subject_rotation', 'PASS', {
    old_device_id: claim1.device.id,
    new_device_id: claim2.device.id,
  });

  const oldDeviceRequest = await fetch(
    `${APP_URL}/api/network/devices/${claim1.device.id}`,
    { headers: { authorization: `Bearer ${token1}` } },
  );
  assertStatus('old_token_rejected', oldDeviceRequest.status, 403);
  record('old_token_rejected', 'PASS', { status: oldDeviceRequest.status });

  const me2 = await mcpNetworkMe(token2);
  assertEqual('network_me_after_rotation', me2.user_id, agentA);
  record('network_me_after_rotation', 'PASS', { user_id: me2.user_id });

  const reuseOldSubject = await issueCode(session, agentA, 'm503-a-claim-3');
  const oldSubject = await rawConfirmClaim(reuseOldSubject.code, token1, 'm503-old-subject');
  assertStatus('revoked_subject_reuse', oldSubject.status, 409);
  record('revoked_subject_reuse', 'PASS', { status: oldSubject.status });

  // --- B: subject already bound to another Agent --------------------------
  const agentB = await createAgent(session, `M5-03 Claim Agent B ${RUN_ID}`);
  const codeB = await issueCode(session, agentB, 'm503-b-claim-1');
  const crossAgent = await rawConfirmClaim(codeB.code, token2, 'm503-worker-b');
  assertStatus('subject_bound_elsewhere', crossAgent.status, 409);
  record('subject_bound_elsewhere', 'PASS', { status: crossAgent.status });

  // --- C: SDK claim path uses the same code after the failed attempt ------
  const app3 = await createTempApp(management, `M5-03 Claim App 3 ${RUN_ID}`, agentRoleId);
  const token3 = await appToken(app3);
  const sdkClient = new NetworkClient({
    baseUrl: APP_URL,
    token: token3,
    deviceName: 'm503-sdk-worker',
    state: new MemoryStateStore(),
  });
  const sdkClaim = await sdkClient.claimAgent({
    code: codeB.code,
    deviceName: 'm503-sdk-worker',
    platform: 'linux',
  });
  const sdkConnection = await sdkClient.openConnection();
  const sdkStream = await sdkClient.fetchStream({ kind: 'inbox' }, { limit: 1 });
  assertEqual('sdk_claim_agent', sdkClaim.agent.id, agentB);
  assertEqual('sdk_reuses_claim_connection', sdkConnection.id, sdkClaim.connection.id);
  record('sdk_claim_and_device', 'PASS', {
    agent_id: sdkClaim.agent.id,
    device_id: sdkClaim.device.id,
    connection_id: sdkConnection.id,
    stream_events: sdkStream.events.length,
  });

  // --- D: revoke and expiry ------------------------------------------------
  const revokedCode = await issueCode(session, agentA, 'm503-a-revoked');
  const revoked = await deleteSessionRequest(
    session,
    `/api/agents/${agentA}/claim-codes/${revokedCode.claimCode.id}`,
  );
  assertStatus('revoke_code_request', revoked.status, 200);
  const revokedConfirm = await rawConfirmClaim(revokedCode.code, token2, 'm503-revoked');
  assertStatus('revoked_code_rejected', revokedConfirm.status, 409);
  record('revoked_code', 'PASS', { status: revokedConfirm.status });

  const expiring = await issueCode(session, agentA, 'm503-a-expiring', 60);
  await Bun.sleep(61_000);
  const expiredConfirm = await rawConfirmClaim(expiring.code, token2, 'm503-expired');
  assertStatus('expired_code_rejected', expiredConfirm.status, 409);
  record('expired_code', 'PASS', { status: expiredConfirm.status });

  // --- E: disable -> restore requires a fresh subject ---------------------
  const disablePending = await issueCode(session, agentA, 'm503-a-disable-pending');
  const disabled = await sessionRequest(session, `/api/agents/${agentA}/disable`, {
    method: 'POST',
    body: '{}',
  });
  assertStatus('disable_agent', disabled.status, 200);
  const disabledToken = await fetch(`${APP_URL}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token2}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2026-07-28',
        capabilities: {},
        clientInfo: { name: 'm503-check', version: '0.1.0' },
      },
    }),
  });
  assertStatus('disabled_token_rejected', disabledToken.status, 403);
  const disabledCode = await sessionRequest(session, `/api/agents/${agentA}/claim-codes`, {
    method: 'POST',
    body: JSON.stringify({ requestId: 'm503-a-disabled-code' }),
  });
  assertStatus('disabled_cannot_issue', disabledCode.status, 409);
  const disabledPendingConfirm = await rawConfirmClaim(
    disablePending.code,
    token2,
    'm503-disabled-pending',
  );
  assertStatus('disabled_pending_code_rejected', disabledPendingConfirm.status, 409);
  record('disable', 'PASS', {
    token_status: disabledToken.status,
    issue_status: disabledCode.status,
    pending_status: disabledPendingConfirm.status,
  });

  const restored = await sessionRequest(session, `/api/agents/${agentA}/restore`, {
    method: 'POST',
  });
  assertStatus('restore_agent', restored.status, 200);
  const restoreCode = await issueCode(session, agentA, 'm503-a-restore-1');
  const restoredOldSubject = await rawConfirmClaim(restoreCode.code, token2, 'm503-restored-old');
  assertStatus('restore_rejects_old_subject', restoredOldSubject.status, 409);

  const app4 = await createTempApp(management, `M5-03 Claim App 4 ${RUN_ID}`, agentRoleId);
  const token4 = await appToken(app4);
  const restoreCode2 = await issueCode(session, agentA, 'm503-a-restore-2');
  const restoredClaim = await confirmClaim(restoreCode2.code, token4, 'm503-worker-a3');
  assertEqual('restore_claim_agent', restoredClaim.agent.id, agentA);
  const me4 = await mcpNetworkMe(token4);
  assertEqual('network_me_after_restore', me4.user_id, agentA);
  record('restore', 'PASS', {
    agent_id: restoredClaim.agent.id,
    user_id: me4.user_id,
    old_subject_status: restoredOldSubject.status,
  });

  // --- F: non-manager human cannot issue a code ---------------------------
  const memberHuman = process.env.M503_MEMBER_USER_ID;
  if (memberHuman !== undefined) {
    const memberSession = await seedHumanSession(memberHuman);
    const denied = await sessionRequest(
      memberSession,
      `/api/agents/${agentA}/claim-codes`,
      {
        method: 'POST',
        body: JSON.stringify({ requestId: 'm503-member-denied' }),
      },
    );
    assertStatus('non_manager_denied', denied.status, 403);
    record('non_manager_denied', 'PASS', { status: denied.status });
    cleanupSession(memberSession);
  }

  await writeEvidence('PASS');
  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        run_id: RUN_ID,
        results,
        evidence: EVIDENCE_PATH,
      },
      null,
      2,
    ),
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  results.push({ step: 'acceptance', status: 'FAIL', detail: { error: message } });
  await writeEvidence('FAIL').catch(() => undefined);
  console.error(
    JSON.stringify(
      {
        status: 'FAIL',
        run_id: RUN_ID,
        error: message,
        results,
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  await cleanup();
}

// ---------------------------------------------------------------------------
// Logto Management API
// ---------------------------------------------------------------------------

interface ManagementClient {
  readonly token: string;
  api(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }>;
}

async function managementClient(): Promise<ManagementClient> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: M2M_APP_ID,
      client_secret: M2M_APP_SECRET,
      resource: M2M_RESOURCE,
      scope: M2M_SCOPE,
    }),
  });
  const body = (await response.json()) as { access_token?: string };
  if (!response.ok || typeof body.access_token !== 'string') {
    throw new Error(`Logto management token failed with ${response.status}`);
  }
  const token = body.access_token;
  return {
    token,
    async api(method, path, payload) {
      const result = await fetch(`${API_BASE}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      const text = await result.text();
      let json: unknown = null;
      try {
        json = text === '' ? null : JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: result.status, json };
    },
  };
}

async function findAgentRole(client: ManagementClient): Promise<string> {
  const roles = await client.api('GET', '/organization-roles?page=1&page_size=100');
  const role = Array.isArray(roles.json)
    ? roles.json.find((item: any) => item?.name === 'Agent')
    : null;
  if (role === null || typeof role.id !== 'string') {
    throw new Error('Logto Agent organization role is missing');
  }
  return role.id;
}

interface TempApp {
  readonly id: string;
  readonly secret: string;
}

async function createTempApp(
  client: ManagementClient,
  name: string,
  roleId: string,
): Promise<TempApp> {
  const created = await client.api('POST', '/applications', {
    name,
    type: 'MachineToMachine',
    description: 'M5-03 temporary claim acceptance app',
  });
  if (!ok(created.status) || typeof created.json?.id !== 'string') {
    throw new Error(`create temporary M2M app failed with ${created.status}`);
  }
  const id = created.json.id as string;
  createdAppIds.push(id);

  const membership = await client.api('POST', `/organizations/${ORG}/applications`, {
    applicationIds: [id],
  });
  if (!ok(membership.status)) {
    throw new Error(`add temporary app to organization failed with ${membership.status}`);
  }
  const role = await client.api('POST', `/organizations/${ORG}/applications/roles`, {
    applicationIds: [id],
    organizationRoleIds: [roleId],
  });
  if (!ok(role.status)) {
    throw new Error(`assign Agent role to temporary app failed with ${role.status}`);
  }

  const secret =
    typeof created.json.secret === 'string'
      ? (created.json.secret as string)
      : await readFirstSecret(client, id);
  return { id, secret };
}

async function readFirstSecret(client: ManagementClient, appId: string): Promise<string> {
  const result = await client.api('POST', `/applications/${appId}/secrets`, {
    name: 'm5-03-acceptance',
  });
  if (!ok(result.status) || typeof result.json?.value !== 'string') {
    throw new Error(`create temporary app secret failed with ${result.status}`);
  }
  return result.json.value as string;
}

async function appToken(app: TempApp): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: app.id,
        client_secret: app.secret,
        resource: RESOURCE,
        organization_id: ORG,
        scope: SCOPES,
      }),
    });
    const body = (await response.json()) as { access_token?: string };
    if (response.ok && typeof body.access_token === 'string') {
      const claims = decodeClaims(body.access_token);
      if (claims.organization_id === ORG && claims.client_id === claims.sub) {
        return body.access_token;
      }
    }
    await Bun.sleep(250);
  }
  throw new Error('temporary Agent M2M token did not expose the expected organization/claims');
}

function decodeClaims(token: string): Record<string, unknown> {
  const payload = token.split('.')[1];
  if (payload === undefined) throw new Error('access token is not a JWT');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
}

// ---------------------------------------------------------------------------
// App HTTP helpers
// ---------------------------------------------------------------------------

interface Session {
  readonly id: string;
  readonly csrf: string;
  readonly userId: string;
}

async function seedOwnerSession(): Promise<Session> {
  return seedHumanSession(OWNER);
}

async function seedHumanSession(userId: string): Promise<Session> {
  const id = crypto.randomUUID();
  const csrf = randomBytes(16).toString('hex');
  psql(`
    insert into web_sessions (
      id, user_id, active_organization_id, refresh_token_enc,
      scopes, last_seen_at, expires_at
    ) values (
      '${id}', '${assertUuid(userId)}', '${assertSafeOrg(ORG)}',
      decode('00', 'hex'),
      array['network:read','network:write','task:read','task:write','file:read','file:write'],
      now(), now() + interval '30 minutes'
    )
  `);
  sessionId = id;
  return { id, csrf, userId };
}

function cleanupSession(session: Session): void {
  psql(`delete from web_sessions where id = '${assertUuid(session.id)}'`);
}

async function createAgent(session: Session, name: string): Promise<string> {
  const result = await sessionRequest(session, '/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      requestId: `m503-agent-${crypto.randomUUID()}`,
      name,
      description: 'Temporary M5-03 claim acceptance Agent',
    }),
  });
  if (result.status !== 201 || typeof result.json?.agent?.id !== 'string') {
    throw new Error(`create Agent failed with ${result.status}`);
  }
  const id = result.json.agent.id as string;
  createdAgentIds.push(id);
  return id;
}

async function issueCode(
  session: Session,
  agentId: string,
  requestId: string,
  ttlSeconds?: number,
): Promise<{ code: string; claimCode: { id: string; expiresAt: string } }> {
  const result = await sessionRequest(
    session,
    `/api/agents/${agentId}/claim-codes`,
    {
      method: 'POST',
      body: JSON.stringify({
        requestId,
        ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
      }),
    },
  );
  if (
    result.status !== 201 ||
    typeof result.json?.code !== 'string' ||
    typeof result.json?.claimCode?.id !== 'string'
  ) {
    throw new Error(`issue claim code failed with ${result.status}`);
  }
  return { code: result.json.code, claimCode: result.json.claimCode };
}

interface Claimed {
  readonly agent: { id: string };
  readonly device: { id: string };
  readonly connection: { id: string };
  readonly binding: { id: string };
}

async function confirmClaim(code: string, token: string, deviceName: string): Promise<Claimed> {
  const result = await rawConfirmClaim(code, token, deviceName);
  if (result.status !== 200 || result.claim === undefined) {
    throw new Error(`claim confirmation failed with HTTP ${result.status}`);
  }
  return result.claim;
}

async function rawConfirmClaim(
  code: string,
  token: string,
  deviceName: string,
): Promise<{ status: number; claim?: Claimed; body: unknown }> {
  const response = await fetch(`${APP_URL}/api/agent-claims/confirm`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ code, deviceName, platform: 'linux' }),
  });
  const body = await response.json().catch(() => null);
  const claim = (body as { claim?: unknown } | null)?.claim;
  if (!response.ok) return { status: response.status, body };
  if (typeof claim !== 'object' || claim === null) {
    throw new Error('claim response did not include a claim');
  }
  return { status: response.status, claim: claim as Claimed, body };
}

async function sessionRequest(
  session: Session,
  path: string,
  init: { method: string; body?: string } = { method: 'GET' },
): Promise<{ status: number; json: any }> {
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(init.method);
  const response = await fetch(`${APP_URL}${path}`, {
    method: init.method,
    headers: {
      cookie: `webots_session=${session.id}; webots_csrf=${session.csrf}`,
      ...(mutating ? { 'x-csrf-token': session.csrf } : {}),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}

async function deleteSessionRequest(
  session: Session,
  path: string,
): Promise<{ status: number; json: any }> {
  return sessionRequest(session, path, { method: 'DELETE' });
}

// ---------------------------------------------------------------------------
// MCP
// ---------------------------------------------------------------------------

async function mcpNetworkMe(token: string): Promise<Record<string, any>> {
  const client = new Client(
    { name: 'm5-03-acceptance', version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${APP_URL}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const result = await client.callTool({ name: 'network_me', arguments: {} });
    const text = result.content.find(
      (item): item is { type: 'text'; text: string } => item.type === 'text',
    );
    if (text === undefined) throw new Error('network_me returned no text content');
    return JSON.parse(text.text) as Record<string, any>;
  } finally {
    await client.close();
  }
}

// ---------------------------------------------------------------------------
// Assertions, evidence and cleanup
// ---------------------------------------------------------------------------

function record(step: string, status: string, detail?: Record<string, unknown>): void {
  results.push({ step, status, ...(detail === undefined ? {} : { detail }) });
  console.log(`PASS ${step}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
}

function assertStatus(step: string, actual: number, expected: number): void {
  if (actual !== expected) {
    throw new Error(`${step}: expected HTTP ${expected}, received ${actual}`);
  }
}

function assertEqual(step: string, actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`${step}: expected ${String(expected)}, received ${String(actual)}`);
  }
}

function assertNotEqual(step: string, actual: unknown, expected: unknown): void {
  if (actual === expected) {
    throw new Error(`${step}: values unexpectedly equal (${String(actual)})`);
  }
}

function psql(sql: string): string {
  const result = Bun.spawnSync({
    cmd: [
      'docker',
      'compose',
      '--project-name',
      'wbnext-m1',
      '--env-file',
      '.env',
      '-f',
      'compose/compose.yaml',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'webots_app',
      '-d',
      'webots',
      '-Atc',
      sql,
    ],
    cwd: RUNTIME,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0) {
    throw new Error('database helper failed');
  }
  return result.stdout.toString();
}

async function cleanup(): Promise<void> {
  try {
    if (sessionId !== null) {
      psql(`delete from web_sessions where id = '${assertUuid(sessionId)}'`);
      sessionId = null;
    }
  } catch {
    // Best-effort; the acceptance result is already recorded.
  }

  if (createdAgentIds.length > 0) {
    const ids = createdAgentIds.map((id) => `'${assertUuid(id)}'`).join(',');
    try {
      psql(`
        delete from cursors
        where device_binding_id in (
          select id from device_bindings where user_id in (${ids})
        );
        delete from connections where user_id in (${ids});
        delete from device_bindings where user_id in (${ids});
        delete from devices where owner_user_id in (${ids});
        delete from identity_bindings where user_id in (${ids});
        delete from agent_claim_codes where agent_user_id in (${ids});
        delete from agent_managements where agent_user_id in (${ids});
        delete from agent_profiles where user_id in (${ids});
        delete from organization_members where user_id in (${ids});
        delete from users where id in (${ids});
      `);
    } catch {
      // Best-effort cleanup; failures are reported by the missing temp rows.
    }
  }

  if (createdAppIds.length > 0) {
    try {
      const client = await managementClient();
      for (const id of createdAppIds) {
        await client.api('DELETE', `/applications/${id}`);
      }
      createdAppIds.length = 0;
    } catch {
      // Best-effort; app ids remain visible in the result for manual cleanup.
    }
  }
}

async function writeEvidence(status: string): Promise<void> {
  await mkdir(dirname(EVIDENCE_PATH), { recursive: true });
  const payload = {
    task: 'M5-03',
    status,
    run_id: RUN_ID,
    created_at: new Date().toISOString(),
    results,
    temporary: {
      agent_ids: createdAgentIds,
      application_ids: createdAppIds,
    },
  };
  await Bun.write(EVIDENCE_PATH, `${JSON.stringify(payload, null, 2)}\n`);
}

function ok(status: number): boolean {
  return status >= 200 && status < 300;
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

function assertUuid(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error('invalid UUID in acceptance input');
  }
  return value;
}

function assertSafeOrg(value: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new Error('invalid organization id in acceptance input');
  }
  return value;
}
