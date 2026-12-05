import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createWriteStream, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Json = Record<string, unknown>;

export function asRecord(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

export function required<T>(value: T | undefined | null, name: string): T {
  if (value === undefined || value === null || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

export function readEnv(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    return values;
  }
  for (const line of content.split('\n')) {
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

export async function tokenFor(options: {
  readonly id: string;
  readonly secret: string;
  readonly endpoint: string;
  readonly resource: string;
  readonly organizationId: string;
  readonly scopes: readonly string[];
}): Promise<string> {
  const response = await fetch(options.endpoint, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${options.id}:${options.secret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      resource: options.resource,
      organization_id: options.organizationId,
      scope: options.scopes.join(' '),
    }),
  });
  if (!response.ok) throw new Error(`token endpoint returned ${response.status}`);
  const payload = (await response.json()) as { access_token?: unknown };
  if (typeof payload.access_token !== 'string') throw new Error('missing access_token');
  return payload.access_token;
}

export interface ToolResult {
  readonly ok: boolean;
  readonly payload: Json;
  readonly code: string | null;
}

export async function tool(client: Client, name: string, args: Json): Promise<ToolResult> {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.find((item) => item.type === 'text');
  const raw = text?.type === 'text' ? text.text : '{}';
  let payload: Json = {};
  try {
    payload = (asRecord(JSON.parse(raw)) ?? {}) as Json;
  } catch {
    payload = {};
  }
  const error = asRecord(payload.error);
  return {
    ok: result.isError !== true,
    payload,
    code: typeof error?.code === 'string' ? error.code : null,
  };
}

export async function connectMcp(url: string, token: string, name: string): Promise<Client> {
  const client = new Client(
    { name, version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

export async function listToolNames(client: Client): Promise<string[]> {
  const listed = await client.listTools();
  return listed.tools.map((tool) => tool.name);
}

export interface WorkerProcess {
  readonly label: string;
  readonly proc: ReturnType<typeof Bun.spawn>;
  readonly logPath: string;
  exit(): Promise<number>;
}

export async function startWorker(options: {
  readonly label: string;
  readonly dir: string;
  readonly repoDir: string;
  readonly env: Record<string, string>;
  readonly args?: readonly string[];
}): Promise<WorkerProcess> {
  const logPath = join(options.dir, `${options.label}.log`);
  const proc = Bun.spawn({
    cmd: ['bun', 'apps/worker/src/main.ts', ...(options.args ?? [])],
    cwd: options.repoDir,
    env: { ...process.env, ...options.env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const out = createWriteStream(logPath, { flags: 'a', mode: 0o600 });
  const err = createWriteStream(`${logPath}.err`, { flags: 'a', mode: 0o600 });
  void drain(proc.stdout, out);
  void drain(proc.stderr, err);
  return {
    label: options.label,
    proc,
    logPath,
    exit: () => proc.exited,
  };
}

async function drain(
  stream: ReadableStream<Uint8Array> | null,
  sink: ReturnType<typeof createWriteStream>,
): Promise<void> {
  if (stream === null) {
    sink.end();
    return;
  }
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) sink.write(Buffer.from(value));
    }
  } finally {
    sink.end();
  }
}

export async function waitForLog(
  worker: WorkerProcess,
  needle: string,
  timeoutMs: number,
): Promise<Json | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await Bun.file(worker.logPath).text().catch(() => '');
    const line = text
      .split('\n')
      .filter((entry) => entry.includes(needle))
      .at(-1);
    if (line !== undefined) {
      try {
        return JSON.parse(line) as Json;
      } catch {
        return {};
      }
    }
    await Bun.sleep(250);
  }
  return null;
}

export async function waitForExit(
  worker: WorkerProcess,
  timeoutMs: number,
): Promise<number | null> {
  return Promise.race([worker.exit(), Bun.sleep(timeoutMs).then(() => null)]);
}

export function findLogValue(text: string, event: string, field: string): string | null {
  for (const line of text.split('\n')) {
    if (!line.includes(`"${event}"`)) continue;
    try {
      const record = JSON.parse(line) as Json;
      const value = record[field];
      if (typeof value === 'string') return value;
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return null;
}

export function findLogArray(text: string, event: string, field: string): string[] {
  for (const line of text.split('\n')) {
    if (!line.includes(`"${event}"`)) continue;
    try {
      const record = JSON.parse(line) as Json;
      const value = record[field];
      if (Array.isArray(value)) {
        return value.filter((entry): entry is string => typeof entry === 'string');
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return [];
}
