/**
 * M3-03a live acceptance: real Logto tokens, real app HTTP/MCP, real ACD.
 *
 * Run inside the `wbnext-m1_backend` Docker network. Credentials come from env
 * files and are never printed. Modes:
 *   normal          full file-tool acceptance
 *   outage-create   create one project while ACD is down
 *   outage-retry    retry PROJECT_ID after ACD recovers
 */

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const ORIGIN = process.env.APP_INTERNAL_ORIGIN ?? 'http://app:18090';
const TOKEN_ENDPOINT =
  process.env.LOGTO_TOKEN_ENDPOINT ?? 'http://logto:3001/oidc/token';
const RESOURCE =
  process.env.LOGTO_API_RESOURCE ?? 'https://v2.net.peri-code.dev/api';
const ORGANIZATION_ID = process.env.MCP_ORGANIZATION_ID ?? 'mbprd6p0bkvy';
const SCOPES =
  'network:read network:write task:read task:write file:read file:write';
const ACD_URL = process.env.ACD_INTERNAL_URL ?? 'http://acd:8090';

const mode = process.env.PHASE ?? 'normal';
const runId = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const created: string[] = [];

type Json = Record<string, unknown>;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') throw new Error(`${name} is required`);
  return value;
}

async function tokenFor(prefix: string): Promise<string> {
  const id = requireEnv(`${prefix}_APP_ID`);
  const secret = requireEnv(`${prefix}_APP_SECRET`);
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    resource: RESOURCE,
    organization_id: ORGANIZATION_ID,
    scope: SCOPES,
  });
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  if (!response.ok) throw new Error(`token endpoint returned ${response.status}`);
  const payload = (await response.json()) as { access_token?: unknown };
  if (typeof payload.access_token !== 'string') throw new Error('missing access_token');
  return payload.access_token;
}

async function http(
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Json> {
  const response = await fetch(`${ORIGIN}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text === '' ? null : JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) {
    const code =
      typeof body === 'object' && body !== null && 'error' in body
        ? (body as { error: { code?: string } }).error.code
        : undefined;
    throw new Error(`${init.method ?? 'GET'} ${path} -> ${response.status} ${code ?? ''}`);
  }
  return (body ?? {}) as Json;
}

async function acd(
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  const response = await fetch(`${ACD_URL}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (!response.ok) throw new Error(`ACD ${path} -> ${response.status}`);
  const text = await response.text();
  return text === '' ? null : JSON.parse(text);
}

interface ToolClient {
  readonly userId: string;
  readonly client: Client;
}

async function connect(name: string, token: string): Promise<ToolClient> {
  const client = new Client(
    { name: `m3-03a-${name}`, version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  const me = await call(client, 'network_me', {});
  return { userId: String(me.user_id), client };
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Json> {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.find(
    (item: { type: string }) => item.type === 'text',
  ) as { type: 'text'; text: string } | undefined;
  if (text === undefined) throw new Error(`${name} returned no text`);
  const payload = JSON.parse(text.text) as Json;
  if (result.isError === true) {
    const error = payload.error as { code?: string; message?: string } | undefined;
    throw new ToolFailure(name, error?.code ?? 'UNKNOWN', error?.message ?? '');
  }
  return payload;
}

class ToolFailure extends Error {
  readonly code: string;
  constructor(tool: string, code: string, message: string) {
    super(`${tool} -> ${code}: ${message}`);
    this.code = code;
  }
}

async function expectToolError(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  code: string,
): Promise<void> {
  try {
    await call(client, name, args);
  } catch (error) {
    if (error instanceof ToolFailure && error.code === code) return;
    throw error;
  }
  throw new Error(`${name} should fail with ${code}`);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function log(step: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ step, ...fields }));
}

async function main(): Promise<void> {
  const [tokenA, tokenB] = await Promise.all([tokenFor('AGENT_1'), tokenFor('AGENT_2')]);
  const a = await connect('agent-a', tokenA);
  const b = await connect('agent-b', tokenB);
  try {
    if (mode === 'outage-create') {
      await outageCreate(tokenA);
      return;
    }
    if (mode === 'outage-retry') {
      await outageRetry(tokenA);
      return;
    }
    await normal(a, b, tokenA);
  } finally {
    await a.client.close().catch(() => undefined);
    await b.client.close().catch(() => undefined);
  }
}

async function normal(a: ToolClient, b: ToolClient, tokenA: string): Promise<void> {
  const listed = await a.client.listTools();
  const names = listed.tools.map((tool: { name: string }) => tool.name).sort();
  const expected = [
    'file_history',
    'file_list',
    'file_move',
    'file_read',
    'file_search',
    'file_write',
    'network_inbox',
    'network_me',
    'network_read',
    'network_rooms',
    'network_search',
    'network_send',
  ];
  assert(
    expected.every((name) => names.includes(name)),
    `tools/list missing entries: ${expected.filter((name) => !names.includes(name)).join(',')}`,
  );
  log('tools_list', { count: names.length, tools: names });

  const projectName = `M3-03a ${runId}`;
  const createBody = {
    name: projectName,
    memberUserIds: [b.userId],
    requestId: `m303a-project-${runId}`,
  };
  const createdProject = await http(tokenA, '/api/projects', {
    method: 'POST',
    body: createBody,
  });
  const projectId = String(
    (createdProject.project as { project: { id: string } }).project.id,
  );
  created.push(projectId);
  log('project_created', { project_id: projectId, replayed: createdProject.replayed });

  const spaces = await http(tokenA, '/api/files/spaces');
  const library = (spaces.spaces as Json[]).find(
    (space) => space.projectId === projectId,
  );
  assert(library !== undefined, 'library missing');
  assert(library.status === 'ready', `library status ${String(library.status)}`);
  log('library_ready', { space_id: library.id, template: library.template });

  const replay = await http(tokenA, '/api/projects', {
    method: 'POST',
    body: createBody,
  });
  assert(replay.replayed === true, 'project replay was not reported');
  const spacesAfterReplay = await http(tokenA, '/api/files/spaces');
  const sameProjectSpaces = (spacesAfterReplay.spaces as Json[]).filter(
    (space) => space.projectId === projectId,
  );
  assert(sameProjectSpaces.length === 1, 'duplicate library after replay');
  log('project_replay', { replayed: true, libraries: sameProjectSpaces.length });

  const roots = await call(a.client, 'file_list', { project_id: projectId });
  const rootPaths = (roots.entries as Json[]).map((entry) => entry.path).sort();
  assert(
    JSON.stringify(rootPaths) ===
      JSON.stringify(['/Decisions', '/Deliverables', '/Research']),
    `unexpected template: ${rootPaths.join(',')}`,
  );
  log('template_entries', { paths: rootPaths });

  const v1 = await call(a.client, 'file_write', {
    project_id: projectId,
    request_id: `m303a-alpha-v1-${runId}`,
    path: '/Research/alpha.md',
    data_base64: encode('v1 中文计划\n第一版'),
    metadata: { stage: 'v1', priority: 1, pinned: true },
  });
  const alphaFileId = String((v1.entry as Json).file_id);
  const alphaV1 = String((v1.entry as Json).version_id);
  const alphaRevision = Number((v1.entry as Json).revision);
  assert((v1.entry as Json).author_user_id === a.userId, 'v1 author mismatch');
  log('write_v1', {
    file_id: alphaFileId,
    version_id: alphaV1,
    author: (v1.entry as Json).author_user_id,
  });

  const v2 = await call(b.client, 'file_write', {
    project_id: projectId,
    request_id: `m303a-alpha-v2-${runId}`,
    file_id: alphaFileId,
    base_version: alphaV1,
    data_base64: encode('v2 by agent B'),
  });
  const alphaV2 = String((v2.entry as Json).version_id);
  const alphaRevision2 = Number((v2.entry as Json).revision);
  assert((v2.entry as Json).author_user_id === b.userId, 'v2 author mismatch');
  assert(alphaV2 !== alphaV1, 'v2 did not create a new version');
  log('write_v2', {
    version_id: alphaV2,
    author: (v2.entry as Json).author_user_id,
    revision: alphaRevision2,
  });

  await expectToolError(
    a.client,
    'file_write',
    {
      project_id: projectId,
      request_id: `m303a-alpha-conflict-${runId}`,
      file_id: alphaFileId,
      base_version: alphaV1,
      data_base64: encode('stale write'),
    },
    'STALE_REVISION',
  );
  log('base_version_conflict', { code: 'STALE_REVISION', current: alphaV2 });

  const current = await call(a.client, 'file_read', {
    project_id: projectId,
    file_id: alphaFileId,
  });
  assert(current.content_text === 'v2 by agent B', 'current read mismatch');
  const pinned = await call(a.client, 'file_read', {
    project_id: projectId,
    file_id: alphaFileId,
    version_id: alphaV1,
  });
  assert(pinned.content_text === 'v1 中文计划\n第一版', 'pinned v1 read mismatch');
  assert(pinned.version_id === alphaV1, 'pinned version id mismatch');
  log('read_pinned', {
    current: current.version_id,
    pinned: pinned.version_id,
    author_current: current.author_user_id,
    author_pinned: pinned.author_user_id,
  });

  const history = await call(a.client, 'file_history', {
    project_id: projectId,
    file_id: alphaFileId,
  });
  const versions = history.versions as Json[];
  assert(versions.length === 2, `history length ${versions.length}`);
  assert(versions[0]?.version_id === alphaV2, 'history newest mismatch');
  assert(versions[0]?.author_user_id === b.userId, 'history v2 author mismatch');
  assert(versions[1]?.author_user_id === a.userId, 'history v1 author mismatch');
  const pageOne = await call(a.client, 'file_history', {
    project_id: projectId,
    file_id: alphaFileId,
    limit: 1,
  });
  assert(typeof pageOne.next_cursor === 'string', 'history pagination missing');
  log('history', { versions: versions.map((version) => version.version_id) });

  const researchReport = await call(a.client, 'file_write', {
    project_id: projectId,
    request_id: `m303a-report-research-${runId}`,
    path: '/Research/report.md',
    data_base64: encode('research report'),
  });
  const decisionsReport = await call(a.client, 'file_write', {
    project_id: projectId,
    request_id: `m303a-report-decisions-${runId}`,
    path: '/Decisions/report.md',
    data_base64: encode('decisions report'),
  });
  assert(
    (researchReport.entry as Json).file_id !== (decisionsReport.entry as Json).file_id,
    'same-name files in different folders collapsed',
  );
  log('same_name_files', {
    research: (researchReport.entry as Json).file_id,
    decisions: (decisionsReport.entry as Json).file_id,
  });

  const chinese = await call(a.client, 'file_write', {
    project_id: projectId,
    request_id: `m303a-chinese-${runId}`,
    path: '/Deliverables/中文计划.md',
    data_base64: encode('季度计划：中文检索验收\n交付清单'),
  });
  const chineseFileId = String((chinese.entry as Json).file_id);
  const byBody = await call(a.client, 'file_search', {
    project_id: projectId,
    query: '计划',
  });
  assert(
    (byBody.hits as Json[]).some((hit) => hit.file_id === chineseFileId),
    'Chinese body search missed the file',
  );
  const byName = await call(a.client, 'file_search', {
    project_id: projectId,
    query: '中文计划',
    path_prefix: '/Deliverables',
  });
  assert(
    (byName.hits as Json[]).some((hit) => hit.file_id === chineseFileId),
    'Chinese name search missed the file',
  );
  log('chinese_search', { hits: (byBody.hits as Json[]).length });
  const byMetadata = await call(a.client, 'file_search', {
    project_id: projectId,
    metadata: { priority: 1, pinned: true },
  });
  assert(
    (byMetadata.hits as Json[]).some((hit) => hit.file_id === alphaFileId),
    'metadata search missed the file',
  );
  log('metadata_search', { hits: (byMetadata.hits as Json[]).length });

  const moved = await call(a.client, 'file_move', {
    project_id: projectId,
    file_id: alphaFileId,
    expected_revision: alphaRevision2,
    path: '/Research/alpha-final.md',
  });
  assert((moved.entry as Json).path === '/Research/alpha-final.md', 'move path mismatch');
  const afterMove = await call(a.client, 'file_read', {
    project_id: projectId,
    file_id: alphaFileId,
  });
  assert(afterMove.path === '/Research/alpha-final.md', 'read path after move mismatch');
  log('move', { path: moved.entry.path });

  const replayWrite = await call(a.client, 'file_write', {
    project_id: projectId,
    request_id: `m303a-alpha-v1-${runId}`,
    path: '/Research/alpha.md',
    data_base64: encode('v1 中文计划\n第一版'),
    metadata: { stage: 'v1', priority: 1, pinned: true },
  });
  assert((replayWrite.entry as Json).version_id === alphaV1, 'write replay changed version');
  await expectToolError(
    a.client,
    'file_write',
    {
      project_id: projectId,
      request_id: `m303a-alpha-v1-${runId}`,
      path: '/Research/alpha.md',
      data_base64: encode('different input'),
      metadata: { stage: 'v1', priority: 1, pinned: true },
    },
    'CONFLICT',
  );
  log('write_replay', { version_id: alphaV1, conflict: 'CONFLICT' });

  const large = 'x'.repeat(300 * 1024);
  const largeWrite = await call(a.client, 'file_write', {
    project_id: projectId,
    request_id: `m303a-large-${runId}`,
    path: '/Deliverables/large.txt',
    data_base64: encode(large),
  });
  const largeFileId = String((largeWrite.entry as Json).file_id);
  const ticket = await call(a.client, 'file_read', {
    project_id: projectId,
    file_id: largeFileId,
  });
  assert(ticket.encoding === 'ticket', 'large file was not ticketed');
  const download = ticket.download as Json;
  const downloadUrl = `${ORIGIN}${String(download.url)}`;
  const firstDownload = await fetch(downloadUrl);
  assert(firstDownload.status === 200, `download returned ${firstDownload.status}`);
  const bytes = await firstDownload.arrayBuffer();
  assert(bytes.byteLength === large.length, 'download size mismatch');
  await http(tokenA, `/api/files/shares/${String(download.share_id)}`, {
    method: 'DELETE',
  });
  const revokedDownload = await fetch(downloadUrl);
  assert(revokedDownload.status === 404, `revoked download returned ${revokedDownload.status}`);
  log('download_ticket', {
    share_id: download.share_id,
    bytes: bytes.byteLength,
    revoked_status: revokedDownload.status,
  });

  const second = await http(tokenA, '/api/projects', {
    method: 'POST',
    body: {
      name: `M3-03a second ${runId}`,
      requestId: `m303a-project-second-${runId}`,
    },
  });
  const secondProjectId = String(
    (second.project as { project: { id: string } }).project.id,
  );
  created.push(secondProjectId);
  await expectToolError(
    b.client,
    'file_list',
    { project_id: secondProjectId },
    'NOT_FOUND',
  );
  await expectToolError(
    b.client,
    'file_read',
    { project_id: secondProjectId, file_id: alphaFileId },
    'NOT_FOUND',
  );
  log('cross_project_denied', { project_id: secondProjectId });

  const copied = await call(a.client, 'file_write', {
    project_id: secondProjectId,
    request_id: `m303a-copy-${runId}`,
    path: '/Deliverables/copied.md',
    source: {
      project_id: projectId,
      file_id: alphaFileId,
      version_id: alphaV2,
    },
  });
  const copiedFileId = String((copied.entry as Json).file_id);
  assert(copiedFileId !== alphaFileId, 'cross-space copy reused the file id');
  assert((copied.entry as Json).author_user_id === a.userId, 'copy author mismatch');
  const copiedRead = await call(a.client, 'file_read', {
    project_id: secondProjectId,
    file_id: copiedFileId,
  });
  assert(copiedRead.content_text === 'v2 by agent B', 'copied content mismatch');
  log('cross_space_copy', {
    file_id: copiedFileId,
    source: alphaV2,
    file_ref_id: copied.file_ref_id,
  });

  await expectToolError(
    a.client,
    'file_write',
    {
      project_id: projectId,
      request_id: `m303a-root-${runId}`,
      path: '/root.md',
      data_base64: encode('outside template'),
    },
    'FORBIDDEN',
  );
  log('template_forbidden', { path: '/root.md', code: 'FORBIDDEN' });

  const serviceToken = requireEnv('ACD_SERVICE_TOKEN');
  const acdSpaces = (await acd(serviceToken, '/v2/spaces')) as { spaces: Json[] };
  const acdSpace = acdSpaces.spaces.find(
    (space) => space.name === `WeBots project ${projectId}`,
  );
  assert(acdSpace !== undefined, 'ACD space not found for grant test');
  const acdSpaceId = String(acdSpace.id);
  await acd(serviceToken, `/v2/spaces/${acdSpaceId}/grants/wb_${b.userId}`, {
    method: 'DELETE',
  });
  await expectToolError(
    b.client,
    'file_read',
    { project_id: projectId, file_id: alphaFileId },
    'NOT_FOUND',
  );
  log('grant_revoked', { user_id: b.userId, read: 'NOT_FOUND' });
  await acd(serviceToken, `/v2/spaces/${acdSpaceId}/grants/wb_${b.userId}`, {
    method: 'PUT',
    body: { role: 'writer' },
  });
  const restored = await call(b.client, 'file_read', {
    project_id: projectId,
    file_id: alphaFileId,
  });
  assert(restored.version_id === alphaV2, 'grant restore did not restore read');
  log('grant_restored', { user_id: b.userId });

  const httpWrite = await http(tokenA, `/api/files/projects/${projectId}/writes`, {
    method: 'POST',
    body: {
      request_id: `m303a-http-${runId}`,
      path: '/Research/http.md',
      data_base64: encode('http route file'),
    },
  });
  const httpEntry = httpWrite.entry as Json;
  const httpFileId = String(httpEntry.fileId);
  const httpRead = await http(
    tokenA,
    `/api/files/projects/${projectId}/files/${httpFileId}`,
  );
  assert(httpRead.contentText === 'http route file', 'HTTP read mismatch');
  const httpList = await http(
    tokenA,
    `/api/files/projects/${projectId}/entries?path=%2FResearch`,
  );
  assert(
    (httpList.entries as Json[]).some((entry) => entry.fileId === httpFileId),
    'HTTP list missed the file',
  );
  const httpSearch = await http(
    tokenA,
    `/api/files/projects/${projectId}/search?q=http`,
  );
  assert(
    (httpSearch.hits as Json[]).some((hit) => hit.fileId === httpFileId),
    'HTTP search missed the file',
  );
  const httpHistory = await http(
    tokenA,
    `/api/files/projects/${projectId}/files/${httpFileId}/versions`,
  );
  assert((httpHistory.versions as Json[]).length === 1, 'HTTP history mismatch');
  const httpMove = await http(
    tokenA,
    `/api/files/projects/${projectId}/files/${httpFileId}`,
    {
      method: 'PATCH',
      body: {
        expected_revision: Number(httpEntry.revision),
        path: '/Research/http-final.md',
      },
    },
  );
  assert(
    (httpMove.entry as Json).path === '/Research/http-final.md',
    'HTTP move mismatch',
  );
  log('http_file_routes', {
    file_id: httpFileId,
    read: httpRead.encoding,
    search_hits: (httpSearch.hits as Json[]).length,
    moved: (httpMove.entry as Json).path,
  });

  log('acceptance_pass', {
    project_id: projectId,
    second_project_id: secondProjectId,
    tools: names.length,
    template: rootPaths.length,
    versions: versions.length,
    chinese_file_id: chineseFileId,
    report_files: [
      (researchReport.entry as Json).file_id,
      (decisionsReport.entry as Json).file_id,
    ],
    large_file_id: largeFileId,
    alpha_revision: alphaRevision,
  });
}

async function outageCreate(tokenA: string): Promise<void> {
  const projectName = `M3-03a outage ${runId}`;
  const createdProject = await http(tokenA, '/api/projects', {
    method: 'POST',
    body: {
      name: projectName,
      requestId: `m303a-outage-${runId}`,
    },
  });
  const projectId = String(
    (createdProject.project as { project: { id: string } }).project.id,
  );
  const spaces = await http(tokenA, '/api/files/spaces');
  const library = (spaces.spaces as Json[]).find(
    (space) => space.projectId === projectId,
  );
  assert(library !== undefined, 'library row missing');
  assert(library.status !== 'ready', 'library incorrectly reported ready during outage');
  log('outage_created', {
    project_id: projectId,
    status: library.status,
    last_error_present: library.lastError !== null,
  });
}

async function outageRetry(tokenA: string): Promise<void> {
  const projectId = requireEnv('PROJECT_ID');
  const retried = await http(tokenA, `/api/files/projects/${projectId}/library/retry`, {
    method: 'POST',
  });
  const space = retried.space as Json;
  assert(space.status === 'ready', `retry status ${String(space.status)}`);
  log('outage_retried', { project_id: projectId, status: space.status });
}

function encode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

await main();
