export type WorkerMode = 'auto' | 'manual';

export interface WorkerConfig {
  readonly mode: WorkerMode;
  readonly once: boolean;
  readonly deliveryId: string | null;
  /** Automatic mode may be pinned to one delivery/task for controlled runs. */
  readonly targetDeliveryId: string | null;
  readonly targetTaskId: string | null;
  /** Manual mode can reuse a claim made by another `/mcp/manual` client. */
  readonly manualClaimFile: string | null;
  readonly baseUrl: string;
  readonly swarmUrl: string;
  readonly swarmApiKey: string;
  readonly swarmCwd: string;
  readonly model: string;
  /** Model-facing MCP endpoint, reachable from the Swarm container. */
  readonly mcpUrl: string;
  /** Host-facing `/mcp` endpoint used for task/file/receipt verification. */
  readonly verifyMcpUrl: string;
  /** Host-facing `/mcp/manual` endpoint used by manual claim/renew/finish. */
  readonly manualMcpUrl: string;
  readonly tokenEndpoint: string;
  readonly resource: string;
  readonly organizationId: string;
  readonly appId: string;
  readonly appSecret: string;
  readonly scopes: readonly string[];
  readonly deviceName: string;
  /** One-time owner-issued code; required on a fresh Agent host. */
  readonly claimCode: string | null;
  readonly statePath: string;
  readonly runsPath: string;
  readonly leaseSeconds: number;
  readonly renewIntervalMs: number;
  readonly pollIntervalMs: number;
  readonly sessionTimeoutMs: number;
}

const DEFAULT_SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
] as const;

export function loadWorkerConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  argv: readonly string[] = process.argv.slice(2),
): WorkerConfig {
  const mode = parseMode(argv, env.WEBOTS_WORKER_MODE);
  const baseUrl = trimUrl(env.WEBOTS_BASE_URL) ?? 'http://127.0.0.1:18090';
  const deliveryId =
    argvValue(argv, '--delivery') ?? normalized(env.WEBOTS_DELIVERY_ID) ?? null;
  if (mode === 'manual' && deliveryId === null) {
    throw new Error('manual mode requires --delivery <id> or WEBOTS_DELIVERY_ID');
  }

  return {
    mode,
    once: argv.includes('--once') || env.WEBOTS_WORKER_ONCE === '1',
    deliveryId,
    targetDeliveryId: normalized(env.WEBOTS_TARGET_DELIVERY_ID) ?? null,
    targetTaskId: normalized(env.WEBOTS_TARGET_TASK_ID) ?? null,
    manualClaimFile: normalized(env.WEBOTS_MANUAL_CLAIM_FILE) ?? null,
    baseUrl,
    swarmUrl: trimUrl(env.WEBOTS_SWARM_URL) ?? 'http://127.0.0.1:18084',
    swarmApiKey: required(env.WEBOTS_SWARM_API_KEY, 'WEBOTS_SWARM_API_KEY'),
    swarmCwd: normalized(env.WEBOTS_SWARM_CWD) ?? '/var/lib/peri-swarm/workspace',
    model: normalized(env.WEBOTS_MODEL) ?? 'deepseek-v4-flash',
    mcpUrl: trimUrl(env.WEBOTS_MCP_URL) ?? 'http://app:18090/mcp',
    verifyMcpUrl: trimUrl(env.WEBOTS_VERIFY_MCP_URL) ?? `${baseUrl}/mcp`,
    manualMcpUrl: trimUrl(env.WEBOTS_MANUAL_MCP_URL) ?? `${baseUrl}/mcp/manual`,
    tokenEndpoint:
      trimUrl(env.WEBOTS_LOGTO_TOKEN_ENDPOINT) ?? 'http://127.0.0.1:18081/oidc/token',
    resource:
      trimUrl(env.WEBOTS_LOGTO_RESOURCE) ?? 'https://v2.net.peri-code.dev/api',
    organizationId:
      normalized(env.WEBOTS_LOGTO_ORGANIZATION_ID) ?? 'mbprd6p0bkvy',
    appId: required(env.WEBOTS_AGENT_APP_ID, 'WEBOTS_AGENT_APP_ID'),
    appSecret: required(env.WEBOTS_AGENT_APP_SECRET, 'WEBOTS_AGENT_APP_SECRET'),
    scopes: parseScopes(env.WEBOTS_AGENT_SCOPES),
    deviceName:
      normalized(env.WEBOTS_WORKER_DEVICE_NAME) ?? `worker-${process.pid}`,
    claimCode: normalized(env.WEBOTS_AGENT_CLAIM_CODE) ?? null,
    statePath:
      normalized(env.WEBOTS_WORKER_STATE_FILE) ?? '.webots-worker-state.json',
    runsPath:
      normalized(env.WEBOTS_WORKER_RUNS_FILE) ?? '.webots-worker-runs.json',
    leaseSeconds: integer(env.WEBOTS_WORKER_LEASE_SECONDS, 180, 1, 900, 'WEBOTS_WORKER_LEASE_SECONDS'),
    renewIntervalMs: integer(
      env.WEBOTS_WORKER_RENEW_MS,
      60_000,
      1_000,
      600_000,
      'WEBOTS_WORKER_RENEW_MS',
    ),
    pollIntervalMs: integer(
      env.WEBOTS_WORKER_POLL_MS,
      2_000,
      250,
      60_000,
      'WEBOTS_WORKER_POLL_MS',
    ),
    sessionTimeoutMs: integer(
      env.WEBOTS_WORKER_TIMEOUT_MS,
      900_000,
      30_000,
      3_600_000,
      'WEBOTS_WORKER_TIMEOUT_MS',
    ),
  };
}

function parseMode(argv: readonly string[], envValue: string | undefined): WorkerMode {
  if (argv.includes('--manual')) return 'manual';
  if (argv.includes('--auto')) return 'auto';
  const value = normalized(envValue);
  if (value === undefined) return 'auto';
  if (value === 'auto' || value === 'manual') return value;
  throw new Error('WEBOTS_WORKER_MODE must be auto or manual');
}

function parseScopes(value: string | undefined): readonly string[] {
  const raw = normalized(value);
  if (raw === undefined) return [...DEFAULT_SCOPES];
  const scopes = raw.split(/[\s,]+/).filter((scope) => scope.length > 0);
  if (scopes.length === 0) throw new Error('WEBOTS_AGENT_SCOPES is empty');
  return scopes;
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const raw = normalized(value);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function argvValue(argv: readonly string[], flag: string): string | null {
  const index = argv.indexOf(flag);
  if (index < 0) return null;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function required(value: string | undefined, name: string): string {
  const normalizedValue = normalized(value);
  if (normalizedValue === undefined) throw new Error(`${name} is required`);
  return normalizedValue;
}

function trimUrl(value: string | undefined): string | undefined {
  const raw = normalized(value);
  return raw === undefined ? undefined : raw.replace(/\/+$/, '');
}

function normalized(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
