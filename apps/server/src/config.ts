export const SERVICE_NAME = 'webots-server';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 18090;
export const DEFAULT_APP_ORIGIN = 'http://127.0.0.1:18090';
export const DEFAULT_API_RESOURCE = 'https://v2.net.peri-code.dev/api';
export const DEFAULT_API_SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
] as const;
export const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const DEFAULT_MCP_REQUIRED_SCOPES = ['network:read'] as const;
export const DEFAULT_MCP_CLOCK_TOLERANCE_SECONDS = 30;
export const DEFAULT_ACD_TIMEOUT_MS = 5000;
export const DEFAULT_ACD_TOKEN_TTL_SECONDS = 45;
export const DEFAULT_COORDINATOR_MODEL = 'deepseek-v4-flash';
export const DEFAULT_COORDINATOR_MCP_URL = 'http://app:18090/mcp/coordinator';
export const DEFAULT_COORDINATOR_POLL_INTERVAL_MS = 1500;
export const DEFAULT_COORDINATOR_RECONCILE_TIMEOUT_SECONDS = 900;
export const COORDINATOR_TOKEN_SECRET_MIN_BYTES = 32;

export type EnvSource = Readonly<Record<string, string | undefined>>;

export interface DependencyEndpoints {
  readonly databaseUrl: string | undefined;
  readonly logtoIssuer: string | undefined;
  readonly acdUrl: string | undefined;
  readonly swarmUrl: string | undefined;
}

export interface LogtoManagementEnv {
  readonly appId: string;
  readonly appSecret: string;
  readonly apiBase: string;
  readonly resource: string;
  readonly scope: string;
}

export interface AuthConfig {
  readonly databaseUrl: string;
  readonly appOrigin: string;
  readonly sessionSecret: string;
  readonly secureCookies: boolean;
  readonly sessionTtlSeconds: number;
  readonly logtoIssuer: string;
  readonly logtoInternalBaseUrl: string;
  readonly logtoClientId: string;
  readonly logtoClientSecret: string;
  readonly logtoRedirectUri: string;
  readonly logtoPostLogoutRedirectUri: string;
  readonly logtoApiResource: string;
  readonly logtoApiScopes: readonly string[];
  readonly defaultOrganizationId: string | undefined;
  readonly management: LogtoManagementEnv | undefined;
}

export interface McpConfig {
  readonly issuer: string;
  readonly internalBaseUrl: string;
  readonly audience: string;
  readonly organizationId: string;
  readonly requiredScopes: readonly string[];
  readonly clockToleranceSeconds: number;
}

export interface AcdConfig {
  readonly url: string;
  readonly serviceToken: string;
  readonly issuer: string;
  readonly audience: string;
  readonly signingPrivateKeyFile: string;
  readonly timeoutMs: number;
  readonly tokenTtlSeconds: number;
}

export interface CoordinatorConfig {
  readonly swarmUrl: string;
  readonly swarmApiKey: string;
  readonly tokenSecret: string;
  readonly mcpUrl: string;
  readonly model: string;
  readonly pollIntervalMs: number;
  readonly reconcileTimeoutMs: number;
}

export interface ServerConfig {
  readonly service: string;
  readonly version: string;
  readonly host: string;
  readonly port: number;
  readonly dependencies: DependencyEndpoints;
  readonly auth: AuthConfig | null;
  readonly mcp: McpConfig | null;
  readonly acd: AcdConfig | null;
  readonly coordinator: CoordinatorConfig | null;
  readonly webDistDir: string | undefined;
}

export function loadConfig(env: EnvSource = process.env): ServerConfig {
  const appOrigin = normalizeOrigin(normalized(env.APP_ORIGIN) ?? DEFAULT_APP_ORIGIN);
  const databaseUrl = normalized(env.DATABASE_URL);
  const logtoIssuer = normalizeIssuer(normalized(env.LOGTO_ISSUER));
  const logtoClientId = normalized(env.LOGTO_CLIENT_ID);
  const logtoClientSecret = normalized(env.LOGTO_CLIENT_SECRET);
  const sessionSecret = normalized(env.SESSION_SECRET);
  const acdUrl = normalizeBaseUrl(normalized(env.ACD_URL));
  const acd = parseAcd(env, acdUrl);

  const auth: AuthConfig | null =
    databaseUrl !== undefined &&
    logtoIssuer !== undefined &&
    logtoClientId !== undefined &&
    logtoClientSecret !== undefined &&
    sessionSecret !== undefined
      ? {
          databaseUrl,
          appOrigin,
          sessionSecret,
          secureCookies: parseBoolean(env.COOKIE_SECURE, appOrigin.startsWith('https://')),
          sessionTtlSeconds: parseInteger(
            env.SESSION_TTL_SECONDS,
            DEFAULT_SESSION_TTL_SECONDS,
            300,
            90 * 24 * 60 * 60,
          ),
          logtoIssuer,
          logtoInternalBaseUrl: (
            normalized(env.LOGTO_INTERNAL_BASE_URL) ?? new URL(logtoIssuer).origin
          ).replace(/\/$/, ''),
          logtoClientId,
          logtoClientSecret,
          logtoRedirectUri:
            normalized(env.LOGTO_REDIRECT_URI) ?? `${appOrigin}/auth/callback`,
          logtoPostLogoutRedirectUri:
            normalized(env.LOGTO_POST_LOGOUT_REDIRECT_URI) ?? `${appOrigin}/`,
          logtoApiResource: normalized(env.LOGTO_API_RESOURCE) ?? DEFAULT_API_RESOURCE,
          logtoApiScopes: parseScopes(env.LOGTO_API_SCOPES),
          defaultOrganizationId: normalized(env.LOGTO_DEFAULT_ORGANIZATION_ID),
          management: parseManagement(env),
        }
      : null;

  const mcpOrganizationId =
    normalized(env.MCP_ORGANIZATION_ID) ?? auth?.defaultOrganizationId;
  const coordinator = parseCoordinator(env);

  return {
    service: SERVICE_NAME,
    version: normalized(env.SERVICE_VERSION) ?? '0.1.0',
    host: normalized(env.HOST) ?? DEFAULT_HOST,
    port: parsePort(env.PORT),
    dependencies: {
      databaseUrl,
      logtoIssuer,
      acdUrl,
      swarmUrl: normalized(env.SWARM_URL),
    },
    auth,
    mcp:
      auth !== null && mcpOrganizationId !== undefined
        ? {
            issuer: auth.logtoIssuer,
            internalBaseUrl: auth.logtoInternalBaseUrl,
            audience: auth.logtoApiResource,
            organizationId: mcpOrganizationId,
            requiredScopes: parseMcpScopes(env.MCP_REQUIRED_SCOPES),
            clockToleranceSeconds: parseInteger(
              env.MCP_CLOCK_TOLERANCE_SECONDS,
              DEFAULT_MCP_CLOCK_TOLERANCE_SECONDS,
              0,
              300,
            ),
          }
        : null,
    acd,
    coordinator,
    webDistDir: normalized(env.WEB_DIST_DIR),
  };
}

function parseCoordinator(env: EnvSource): CoordinatorConfig | null {
  const swarmUrl = parseOptionalHttpUrl(normalized(env.SWARM_URL), 'SWARM_URL');
  const swarmApiKey = normalized(env.SWARM_API_KEY);
  const tokenSecret = normalized(env.COORDINATOR_TOKEN_SECRET);
  if (swarmUrl === undefined || swarmApiKey === undefined || tokenSecret === undefined) {
    return null;
  }
  if (Buffer.byteLength(tokenSecret, 'utf8') < COORDINATOR_TOKEN_SECRET_MIN_BYTES) {
    throw new Error(
      `COORDINATOR_TOKEN_SECRET must be at least ${COORDINATOR_TOKEN_SECRET_MIN_BYTES} bytes`,
    );
  }
  const mcpUrl =
    parseOptionalHttpUrl(normalized(env.COORDINATOR_MCP_URL), 'COORDINATOR_MCP_URL') ??
    DEFAULT_COORDINATOR_MCP_URL;
  return {
    swarmUrl,
    swarmApiKey,
    tokenSecret,
    mcpUrl,
    model: normalized(env.COORDINATOR_MODEL) ?? DEFAULT_COORDINATOR_MODEL,
    pollIntervalMs: parseInteger(
      env.COORDINATOR_POLL_INTERVAL_MS,
      DEFAULT_COORDINATOR_POLL_INTERVAL_MS,
      250,
      30_000,
    ),
    reconcileTimeoutMs:
      parseInteger(
        env.COORDINATOR_RECONCILE_TIMEOUT_SECONDS,
        DEFAULT_COORDINATOR_RECONCILE_TIMEOUT_SECONDS,
        30,
        86_400,
      ) * 1000,
  };
}

function parseOptionalHttpUrl(
  value: string | undefined,
  name: string,
): string | undefined {
  if (value === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${name} must use http or https`);
  }
  if (url.search !== '' || url.hash !== '') {
    throw new Error(`${name} must not contain a query or fragment`);
  }
  return url.toString().replace(/\/$/, '');
}

export function normalizeIssuer(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('LOGTO_ISSUER must be an absolute http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('LOGTO_ISSUER must use http or https');
  }
  if (url.pathname === '' || url.pathname === '/') {
    url.pathname = '/oidc';
  }
  return url.toString().replace(/\/$/, '');
}

function parseAcd(env: EnvSource, url: string | undefined): AcdConfig | null {
  const serviceToken = normalized(env.ACD_SERVICE_TOKEN);
  const issuer = normalized(env.ACD_TRUSTED_ISSUER);
  const audience = normalized(env.ACD_TRUSTED_AUDIENCE);
  const signingPrivateKeyFile = normalized(env.ACD_SIGNING_PRIVATE_KEY_FILE);
  if (
    url === undefined ||
    serviceToken === undefined ||
    issuer === undefined ||
    audience === undefined ||
    signingPrivateKeyFile === undefined
  ) {
    return null;
  }
  if (issuer.length > 512) throw new Error('ACD_TRUSTED_ISSUER must be at most 512 characters');
  if (audience.length > 256) {
    throw new Error('ACD_TRUSTED_AUDIENCE must be at most 256 characters');
  }
  return {
    url,
    serviceToken,
    issuer,
    audience,
    signingPrivateKeyFile,
    timeoutMs: parseInteger(env.ACD_TIMEOUT_MS, DEFAULT_ACD_TIMEOUT_MS, 500, 30_000),
    tokenTtlSeconds: parseInteger(
      env.ACD_TOKEN_TTL_SECONDS,
      DEFAULT_ACD_TOKEN_TTL_SECONDS,
      5,
      60,
    ),
  };
}

function parseManagement(env: EnvSource): LogtoManagementEnv | undefined {
  const appId = normalized(env.LOGTO_M2M_APP_ID);
  const appSecret = normalized(env.LOGTO_M2M_APP_SECRET);
  const apiBase = normalized(env.LOGTO_M2M_API_BASE);
  const resource = normalized(env.LOGTO_M2M_RESOURCE);
  if (
    appId === undefined ||
    appSecret === undefined ||
    apiBase === undefined ||
    resource === undefined
  ) {
    return undefined;
  }
  return {
    appId,
    appSecret,
    apiBase,
    resource,
    scope: normalized(env.LOGTO_M2M_SCOPE) ?? 'all',
  };
}

function normalizeBaseUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('ACD_URL must be an absolute http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('ACD_URL must use http or https');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new Error('ACD_URL must not contain a query or fragment');
  }
  return url.toString().replace(/\/$/, '');
}

function normalizeOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('APP_ORIGIN must be an absolute http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('APP_ORIGIN must use http or https');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error('APP_ORIGIN must be an origin without path, query or fragment');
  }
  return url.origin;
}

function parseScopes(raw: string | undefined): readonly string[] {
  const value = normalized(raw);
  if (value === undefined) return DEFAULT_API_SCOPES;
  const scopes = [...new Set(value.split(/\s+/).filter(Boolean))];
  if (scopes.length === 0 || scopes.length > 50) {
    throw new Error('LOGTO_API_SCOPES must contain between 1 and 50 scopes');
  }
  return scopes;
}

function parseMcpScopes(raw: string | undefined): readonly string[] {
  const value = normalized(raw);
  if (value === undefined) return DEFAULT_MCP_REQUIRED_SCOPES;
  const scopes = [...new Set(value.split(/\s+/).filter(Boolean))];
  if (scopes.length === 0 || scopes.length > 50) {
    throw new Error('MCP_REQUIRED_SCOPES must contain between 1 and 50 scopes');
  }
  return scopes;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  const value = normalized(raw);
  if (value === undefined) return fallback;
  if (value === '1' || value.toLowerCase() === 'true') return true;
  if (value === '0' || value.toLowerCase() === 'false') return false;
  throw new Error('COOKIE_SECURE must be 0/1 or true/false');
}

function parseInteger(
  raw: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = normalized(raw);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`Integer setting must be between ${minimum} and ${maximum}`);
  }
  return parsed;
}

function normalized(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === '' ? undefined : trimmed;
}

function parsePort(raw: string | undefined): number {
  const value = normalized(raw);
  if (value === undefined) return DEFAULT_PORT;

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    // Do not echo the value: env can contain unrelated secrets.
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return port;
}
