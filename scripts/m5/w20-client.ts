#!/usr/bin/env bun
/**
 * M5-12 real client matrix.
 *
 * Uses real Logto M2M tokens (Agent A/B), a real read-only scope token and a
 * real Coordinator capability token minted for an active binding. Every
 * combination is exercised through the official MCP TypeScript client against
 * the real `/mcp` or `/mcp/manual` endpoint; one additional combination uses
 * raw JSON-RPC to prove the catalog is independent of the SDK.
 *
 * Secrets are read from 0600 runtime files and are never printed or written to
 * evidence. Tool names, counts and request IDs are safe to record.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import postgres from 'postgres';

const RUNTIME_DIR = process.env.RUNTIME_DIR ?? '/opt/webots-next-runtime';
const APP_BASE = process.env.APP_BASE ?? 'http://127.0.0.1:18090';
const OUT_PATH =
  process.env.OUT_PATH ??
  join(import.meta.dir, '../../evidence/m5/m5-12-13/client-matrix.json');
const ORG_ID = process.env.MCP_ORGANIZATION_ID ?? 'mbprd6p0bkvy';
const SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
] as const;
const READ_SCOPES = ['network:read', 'task:read', 'file:read'] as const;
const DEFAULT_READ = [
  'network_me',
  'network_rooms',
  'network_search',
  'network_read',
  'network_inbox',
  'task_list',
  'task_read',
  'file_list',
  'file_search',
  'file_read',
  'file_history',
] as const;
const DEFAULT_WRITE = [
  'network_send',
  'task_create',
  'task_update',
  'todo_update',
  'file_write',
  'file_move',
] as const;
const MANUAL = ['delivery_claim', 'delivery_renew', 'delivery_finish'] as const;
const DEFAULT_TOOLS = [...DEFAULT_READ, ...DEFAULT_WRITE];
const MANUAL_TOOLS = [...DEFAULT_TOOLS, ...MANUAL];
const TOKEN_ENDPOINT =
  process.env.LOGTO_TOKEN_ENDPOINT ?? 'http://127.0.0.1:18081/oidc/token';
const REQUIRED_REMOVED = [
  'network_memory_put',
  'network_memory_list',
  'network_agent_memory_get',
  'network_agent_memory_list',
  'network_focus_enable',
  'network_focus_status',
  'network_focus_archive',
  'network_agent_create',
  'network_client_guide',
  'network_message_send',
  'call',
] as const;

type Json = Record<string, unknown>;

interface Token {
  readonly value: string;
  readonly scopes: readonly string[];
}

interface Combo {
  readonly id: string;
  readonly client: string;
  readonly principal: string;
  readonly tokenProfile: string;
  readonly endpoint: string;
  readonly toolCount: number;
  readonly matchesExpected: boolean;
  readonly tools: readonly string[];
  readonly notes: string;
}

interface Negative {
  readonly name: string;
  readonly outcome: string;
  readonly code: string | null;
  readonly message?: string | null;
  readonly sideEffectFree: boolean | null;
}

const combos: Combo[] = [];
const negatives: Negative[] = [];
const issues: string[] = [];
const startedAt = new Date().toISOString();

function readEnvFile(content: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) values[match[1]!] = match[2]!.replace(/^['"]|['"]$/g, '');
  }
  return values;
}

async function envFile(name: string): Promise<Record<string, string>> {
  const path = join(RUNTIME_DIR, name);
  try {
    return readEnvFile(await readFile(path, 'utf8'));
  } catch {
    throw new Error(`${path} is not readable`);
  }
}

function required<T>(value: T | undefined | null, name: string): T {
  if (value === undefined || value === null || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

function sanitize(value: string, tokens: readonly string[]): string {
  let output = value;
  for (const token of tokens) {
    if (token.length > 8) output = output.split(token).join('[redacted-token]');
  }
  return output.slice(0, 500);
}

async function tokenFor(
  id: string,
  secret: string,
  scopes: readonly string[],
  resource: string,
): Promise<Token> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: id,
      client_secret: secret,
      resource,
      organization_id: ORG_ID,
      scope: scopes.join(' '),
    }),
  });
  const body = (await response.json()) as { access_token?: unknown; scope?: unknown };
  if (!response.ok || typeof body.access_token !== 'string') {
    throw new Error(`token endpoint returned ${response.status}`);
  }
  const claims = decodeJwt(body.access_token);
  const claimScope = typeof claims.scope === 'string' ? claims.scope.split(' ') : scopes;
  return { value: body.access_token, scopes: claimScope };
}

function decodeJwt(token: string): Json {
  const parts = token.split('.');
  if (parts.length < 2) return {};
  try {
    return JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Json;
  } catch {
    return {};
  }
}

/**
 * The runtime env uses the Compose-internal `postgres:5432` hostname. This
 * script runs on the host, so resolve the container IP without printing the
 * connection string.
 */
function resolveDatabaseUrl(url: string): string {
  if (!url.includes('@postgres:5432/')) return url;
  const process = Bun.spawnSync([
    'docker',
    'inspect',
    'wbnext-m1-postgres-1',
    '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
  ]);
  const ip = process.stdout.toString().trim().split(/\s+/)[0];
  if (ip === undefined || ip === '') throw new Error('postgres container IP is unavailable');
  return url.replace('@postgres:5432/', `@${ip}:5432/`);
}

async function connect(
  endpoint: string,
  token: string,
  name: string,
): Promise<Client> {
  const client = new Client(
    { name, version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${APP_BASE}${endpoint}`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function listTools(client: Client): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const listed = await client.listTools(cursor === undefined ? {} : { cursor });
    names.push(...listed.tools.map((tool) => tool.name));
    cursor = listed.nextCursor;
    if (cursor === undefined || cursor === '') break;
  }
  return names;
}

async function toolResult(
  client: Client,
  name: string,
  args: Json,
): Promise<{
  ok: boolean;
  code: string | null;
  message: string | null;
  payload: Json | null;
}> {
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.find((item) => item.type === 'text');
    const raw = text?.type === 'text' ? text.text : '';
    let payload: Json | null = null;
    try {
      payload = JSON.parse(raw) as Json;
    } catch {
      payload = null;
    }
    const error = payload?.error;
    let code: string | null = null;
    let message: string | null = null;
    if (typeof error === 'object' && error !== null) {
      const record = error as Json;
      if (typeof record.code === 'string') code = record.code;
      if (typeof record.message === 'string') message = record.message;
    }
    return { ok: result.isError !== true, code, message, payload };
  } catch (error) {
    const record = error as { code?: unknown; message?: unknown };
    return {
      ok: false,
      code:
        typeof record.code === 'string'
          ? record.code
          : typeof record.code === 'number'
            ? String(record.code)
            : null,
      message: typeof record.message === 'string' ? record.message : String(error),
      payload: null,
    };
  }
}

async function rawRequest(
  token: string,
  method: string,
  params: Json,
  mcpMethod: string,
  mcpName?: string,
): Promise<{ status: number; json: Json | null; text: string }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': mcpMethod,
    authorization: `Bearer ${token}`,
  };
  if (mcpName !== undefined) headers['mcp-name'] = mcpName;
  const response = await fetch(`${APP_BASE}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method,
      params: {
        ...params,
        _meta: {
          'io.protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': {
            name: 'm5-12-raw-client',
            version: '0.1.0',
          },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  const text = await response.text();
  let json: Json | null = null;
  try {
    json = JSON.parse(text) as Json;
  } catch {
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0)
      .at(-1);
    if (data !== undefined) {
      try {
        json = JSON.parse(data) as Json;
      } catch {
        json = null;
      }
    }
  }
  return { status: response.status, json, text };
}

function errorCode(json: Json | null): string | null {
  const error = json?.error;
  if (typeof error === 'object' && error !== null) {
    const code = (error as Json).code;
    if (typeof code === 'string') return code;
    if (typeof code === 'number') return String(code);
  }
  return null;
}

async function oneCombo(options: {
  id: string;
  client: string;
  principal: string;
  tokenProfile: string;
  endpoint: string;
  token: Token;
  expected: number | null;
  note?: string;
  verifyRepresentative?: boolean;
}): Promise<Client> {
  const client = await connect(options.endpoint, options.token.value, options.id);
  const tools = await listTools(client);
  const expectedOk =
    options.expected === null || tools.length === options.expected;
  let note = options.note ?? '';
  const me = await toolResult(client, 'network_me', {});
  if (me.ok && me.payload !== null) {
    note = `${note}${note === '' ? '' : '; '}kind=${String(me.payload.kind)}`;
    if (options.verifyRepresentative === true) {
      const representative = me.payload.representative;
      const ok = typeof representative === 'object' && representative !== null;
      note = `${note}; representative=${ok ? 'present' : 'missing'}`;
      if (!ok) issues.push(`${options.id}: representative missing from network_me`);
    }
  } else {
    issues.push(`${options.id}: network_me failed (${me.code ?? me.message ?? 'unknown'})`);
  }
  combos.push({
    id: options.id,
    client: options.client,
    principal: options.principal,
    tokenProfile: options.tokenProfile,
    endpoint: options.endpoint,
    toolCount: tools.length,
    matchesExpected: expectedOk,
    tools,
    notes: note,
  });
  if (!expectedOk) {
    issues.push(
      `${options.id}: expected ${options.expected ?? '17/11'} tools, got ${tools.length}`,
    );
  }
  return client;
}

async function seedCounts(sql: postgres.Sql): Promise<Json> {
  const rows = (await sql`
    select
      (select count(*) from webots.users) as users,
      (select count(*) from webots.rooms) as rooms,
      (select count(*) from webots.messages) as messages,
      (select count(*) from webots.tasks) as tasks,
      (select count(*) from webots.file_refs) as file_refs,
      (select count(*) from webots.deliveries) as deliveries,
      (select count(*) from webots.web_sessions) as sessions
  `) as unknown as Json[];
  return rows[0] ?? {};
}

function countsEqual(left: Json, right: Json): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function main(): Promise<void> {
  const networkEnv = await envFile('network-test.env');
  const appSecrets = await envFile('app-secrets.env');
  const migrateEnv = await envFile('runtime-migrate.env');
  const agentAId = required(networkEnv.TEST_LOGTO_AGENT_A_ID, 'TEST_LOGTO_AGENT_A_ID');
  const agentASecret = required(
    networkEnv.TEST_LOGTO_AGENT_A_SECRET,
    'TEST_LOGTO_AGENT_A_SECRET',
  );
  const agentBId = required(networkEnv.TEST_LOGTO_AGENT_B_ID, 'TEST_LOGTO_AGENT_B_ID');
  const agentBSecret = required(
    networkEnv.TEST_LOGTO_AGENT_B_SECRET,
    'TEST_LOGTO_AGENT_B_SECRET',
  );
  const resource = required(networkEnv.TEST_LOGTO_RESOURCE, 'TEST_LOGTO_RESOURCE');
  const secret = required(appSecrets.COORDINATOR_TOKEN_SECRET, 'COORDINATOR_TOKEN_SECRET');
  const databaseUrl = resolveDatabaseUrl(
    process.env.MATRIX_DATABASE_URL ?? required(migrateEnv.DATABASE_URL, 'DATABASE_URL'),
  );

  const agentAFull = await tokenFor(agentAId, agentASecret, SCOPES, resource);
  const agentBFull = await tokenFor(agentBId, agentBSecret, SCOPES, resource);
  const agentARead = await tokenFor(agentAId, agentASecret, READ_SCOPES, resource);
  const agentBRead = await tokenFor(agentBId, agentBSecret, READ_SCOPES, resource);
  const allTokens = [
    agentAFull.value,
    agentBFull.value,
    agentARead.value,
    agentBRead.value,
  ];
  const clients: Client[] = [];

  const sql = postgres(databaseUrl, {
    max: 2,
    connection: { search_path: 'webots,public', application_name: 'm5-12-client-matrix' },
  });
  const countsBefore = await seedCounts(sql);

  const clientA = await oneCombo({
    id: 'agent-a-default',
    client: 'official-mcp-sdk',
    principal: 'Agent A',
    tokenProfile: 'full',
    endpoint: '/mcp',
    token: agentAFull,
    expected: DEFAULT_TOOLS.length,
  });
  clients.push(clientA);
  clients.push(
    await oneCombo({
      id: 'agent-b-default',
      client: 'official-mcp-sdk',
      principal: 'Agent B',
      tokenProfile: 'full',
      endpoint: '/mcp',
      token: agentBFull,
      expected: DEFAULT_TOOLS.length,
    }),
  );
  clients.push(
    await oneCombo({
      id: 'agent-a-manual',
      client: 'official-mcp-sdk',
      principal: 'Agent A',
      tokenProfile: 'full',
      endpoint: '/mcp/manual',
      token: agentAFull,
      expected: MANUAL_TOOLS.length,
    }),
  );
  clients.push(
    await oneCombo({
      id: 'agent-b-manual',
      client: 'official-mcp-sdk',
      principal: 'Agent B',
      tokenProfile: 'full',
      endpoint: '/mcp/manual',
      token: agentBFull,
      expected: MANUAL_TOOLS.length,
    }),
  );
  clients.push(
    await oneCombo({
      id: 'agent-a-readonly-default',
      client: 'official-mcp-sdk',
      principal: 'Agent A (read-only scopes)',
      tokenProfile: 'read-only',
      endpoint: '/mcp',
      token: agentARead,
      expected: DEFAULT_READ.length,
    }),
  );
  clients.push(
    await oneCombo({
      id: 'agent-b-readonly-manual',
      client: 'official-mcp-sdk',
      principal: 'Agent B (read-only scopes)',
      tokenProfile: 'read-only',
      endpoint: '/mcp/manual',
      token: agentBRead,
      expected: DEFAULT_READ.length,
    }),
  );

  // Raw JSON-RPC proves the 17-tool default catalog does not depend on the SDK.
  const rawList = await rawRequest(agentAFull.value, 'tools/list', {}, 'tools/list');
  const rawTools =
    Array.isArray((rawList.json?.result as Json | undefined)?.tools)
      ? (((rawList.json?.result as Json).tools as Json[]).map((tool) => String(tool.name)))
      : [];
  combos.push({
    id: 'agent-a-default-raw-http',
    client: 'raw-json-rpc',
    principal: 'Agent A',
    tokenProfile: 'full',
    endpoint: '/mcp',
    toolCount: rawTools.length,
    matchesExpected: rawTools.length === DEFAULT_TOOLS.length,
    tools: rawTools,
    notes: `http=${rawList.status}`,
  });
  if (rawTools.length !== DEFAULT_TOOLS.length) {
    issues.push(`raw tools/list expected ${DEFAULT_TOOLS.length}, got ${rawTools.length}`);
  }

  // Real Coordinator binding: mint a wbc1 token with the same HMAC contract and
  // let the server verify it against the binding row. No token is recorded.
  const bindingRows = await sql<
    {
      id: string;
      coordinator_user_id: string;
      project_id: string;
      requesting_user_id: string;
      organization_id: string;
    }[]
  >`
    select id, coordinator_user_id, project_id, requesting_user_id, organization_id
    from coordinator_bindings
    where status = 'active'
    order by created_at desc
    limit 1
  `;
  const binding = bindingRows[0];
  if (binding === undefined) {
    issues.push('coordinator: no active binding to mint a representative token');
  } else {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      v: 1,
      b: binding.id,
      c: binding.coordinator_user_id,
      p: binding.project_id,
      r: binding.requesting_user_id,
      o: binding.organization_id,
      iat: now,
      exp: now + 300,
    };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const key = createHmac('sha256', Buffer.from(secret, 'utf8'))
      .update('coordinator-token')
      .digest();
    const signature = createHmac('sha256', key)
      .update(`wbc1.${payload}`)
      .digest('base64url');
    const coordinatorToken = `wbc1.${payload}.${signature}`;
    allTokens.push(coordinatorToken);
    const coordinatorClient = await oneCombo({
      id: 'coordinator-representative',
      client: 'official-mcp-sdk',
      principal: 'Coordinator binding (representative)',
      tokenProfile: 'wbc1 capability',
      endpoint: '/mcp/coordinator',
      token: { value: coordinatorToken, scopes: [] },
      expected: null,
      note: 'viewer bindings may see 11; writer bindings 17',
      verifyRepresentative: true,
    });
    clients.push(coordinatorClient);
    const coordinator = combos.at(-1);
    if (coordinator !== undefined && coordinator.toolCount !== 17 && coordinator.toolCount !== 11) {
      issues.push(
        `coordinator-representative: expected 17 or 11 tools, got ${coordinator.toolCount}`,
      );
    }
  }

  // Negative calls: removed tools, old names, generic dispatcher, manual leak.
  const negativeTargets = [...REQUIRED_REMOVED, 'delivery_claim'];
  for (const name of negativeTargets) {
    const result = await toolResult(clientA, name, {});
    const blocked = !result.ok;
    negatives.push({
      name,
      outcome: blocked ? 'blocked' : 'unexpected-success',
      code: result.code,
      message: result.message,
      sideEffectFree: null,
    });
    if (!blocked) issues.push(`negative ${name} unexpectedly succeeded`);
  }
  const readClient = await connect('/mcp', agentARead.value, 'readonly-write-attempt');
  clients.push(readClient);
  const readWrite = await toolResult(readClient, 'network_send', {
    room_id: '00000000-0000-4000-8000-000000000000',
    body: 'must-not-send',
  });
  negatives.push({
    name: 'readonly network_send',
    outcome: readWrite.ok ? 'unexpected-success' : 'blocked',
    code: readWrite.code,
    message: readWrite.message,
    sideEffectFree: null,
  });
  if (readWrite.ok) issues.push('read-only token could call network_send');

  // Legacy initialize must be rejected. This is an HTTP-level check.
  const legacy = await rawRequest(
    agentAFull.value,
    'initialize',
    {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'legacy-client', version: '0.1.0' },
    },
    'initialize',
  );
  negatives.push({
    name: 'legacy initialize (2025-06-18)',
    outcome:
      legacy.status >= 400 || legacy.json?.error != null
        ? legacy.status >= 400
          ? `http-${legacy.status}`
          : 'json-rpc-error'
        : 'unexpected-success',
    code: errorCode(legacy.json),
    message:
      typeof legacy.json?.error === 'object' && legacy.json.error !== null
        ? String((legacy.json.error as Json).message ?? '')
        : null,
    sideEffectFree: null,
  });
  if (legacy.status < 400 && legacy.json?.error == null) {
    issues.push('legacy initialize was accepted');
  }

  const countsAfter = await seedCounts(sql);
  const sideEffectFree = countsEqual(countsBefore, countsAfter);
  for (const negative of negatives) {
    (negative as { sideEffectFree: boolean | null }).sideEffectFree = sideEffectFree;
  }
  if (!sideEffectFree) issues.push('negative calls changed business row counts');

  await Promise.allSettled(clients.map((client) => client.close()));
  await sql.end({ timeout: 4 });

  const matrix = {
    generated_at: startedAt,
    app: APP_BASE,
    protocol: '2026-07-28',
    token_source: 'real Logto M2M + real Coordinator binding',
    expected: {
      default: DEFAULT_TOOLS.length,
      manual: MANUAL_TOOLS.length,
      read_only: DEFAULT_READ.length,
    },
    combos,
    negatives,
    diffs: {
      manual_vs_default: MANUAL,
      read_only_vs_default: DEFAULT_WRITE,
      row_counts_before: countsBefore,
      row_counts_after: countsAfter,
      negative_side_effect_free: sideEffectFree,
    },
    issues,
    status: issues.length === 0 ? 'PASS' : 'FAIL',
  };
  await Bun.write(OUT_PATH, `${JSON.stringify(matrix, null, 2)}\n`);
  console.log(`client matrix: ${combos.length} combos, ${negatives.length} negatives`);
  console.log(`status: ${matrix.status}${issues.length > 0 ? ` (${issues.length} issues)` : ''}`);
  if (issues.length > 0) {
    for (const issue of issues) console.log(`ISSUE ${sanitize(issue, allTokens)}`);
    process.exitCode = 1;
  }
}

await main();
