import { AppError, type ActorPrincipal, type ErrorCode } from '@webots/contracts';
import { createDb, type Db } from '@webots/db';
import { LogtoClient, LogtoResourceVerifier } from '@webots/identity';
import { createLogger } from '@webots/kernel';
import { createNetworkService, createTaskAssignmentPort, type NetworkService } from '@webots/network';
import { createBoardService, type BoardService } from '@webots/board';
import { createProjectService, type ProjectService } from '@webots/project';
import { createApp } from '../../../apps/server/src/app.ts';
import { AuthServiceImpl } from '../../../apps/server/src/auth/service.ts';
import { SessionStore } from '../../../apps/server/src/auth/store.ts';
import { loadConfig } from '../../../apps/server/src/config.ts';
import { AgentIdentityStore } from '../../../apps/server/src/mcp/agent-identity.ts';
import { McpAuthenticator } from '../../../apps/server/src/mcp/auth.ts';
import { createMcpService } from '../../../apps/server/src/mcp/service.ts';

export const ORG_ID = 'mbprd6p0bkvy';
export const ISSUER = process.env.TEST_LOGTO_ISSUER ?? 'http://127.0.0.1:18081/oidc';
export const INTERNAL_LOGTO =
  process.env.TEST_LOGTO_INTERNAL_BASE_URL ?? 'http://logto:3001';
export const API_RESOURCE =
  process.env.TEST_LOGTO_RESOURCE ?? 'https://v2.net.peri-code.dev/api';
export const TOKEN_ENDPOINT =
  process.env.TEST_LOGTO_TOKEN_ENDPOINT ?? 'http://logto:3001/oidc/token';
export const AGENT_A_ID = process.env.TEST_LOGTO_AGENT_A_ID;
const AGENT_A_SECRET = process.env.TEST_LOGTO_AGENT_A_SECRET;
export const AGENT_B_ID = process.env.TEST_LOGTO_AGENT_B_ID;
const AGENT_B_SECRET = process.env.TEST_LOGTO_AGENT_B_SECRET;
export const HAS_LOGTO_TOKEN = Boolean(
  AGENT_A_ID && AGENT_A_SECRET && AGENT_B_ID && AGENT_B_SECRET,
);

export interface Fixture {
  readonly human1: string;
  readonly human2: string;
  readonly agentA: string;
  readonly agentB: string;
  readonly outsider: string;
  readonly sessionId: string;
  readonly csrf: string;
}

export interface Services {
  readonly db: Db;
  readonly network: NetworkService;
  readonly project: ProjectService;
  readonly board: BoardService;
}

export function createServices(db: Db): Services {
  const network = createNetworkService(db);
  return {
    db,
    network,
    project: createProjectService(db, network),
    board: createBoardService(db, { assignments: createTaskAssignmentPort() }),
  };
}

export function principal(
  userId: string,
  kind: 'human' | 'agent' = 'human',
): ActorPrincipal {
  return {
    userId,
    organizationId: ORG_ID,
    kind,
    scopes: ['task:read', 'task:write', 'network:read', 'network:write'],
  };
}

export async function seedFixture(db: Db): Promise<Fixture> {
  const human1 = crypto.randomUUID();
  const human2 = crypto.randomUUID();
  const agentA = crypto.randomUUID();
  const agentB = crypto.randomUUID();
  const outsider = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const csrf = 'csrf-board-test';

  await db.begin(async (tx) => {
    await tx`
      insert into organizations (id, name, status, synced_at)
      values (${ORG_ID}, 'Board Test', 'active', now())
    `;
    await tx`
      insert into users (id, kind, display_name, status, default_organization_id)
      values
        (${human1}, 'human', 'Human One', 'active', ${ORG_ID}),
        (${human2}, 'human', 'Human Two', 'active', ${ORG_ID}),
        (${agentA}, 'agent', 'Agent A', 'active', ${ORG_ID}),
        (${agentB}, 'agent', 'Agent B', 'active', ${ORG_ID}),
        (${outsider}, 'human', 'Outsider', 'active', null)
    `;
    await tx`
      insert into organization_members (organization_id, user_id, roles, status, synced_at)
      values
        (${ORG_ID}, ${human1}, array['Owner'], 'active', now()),
        (${ORG_ID}, ${human2}, array['Member'], 'active', now()),
        (${ORG_ID}, ${agentA}, array['Agent'], 'active', now()),
        (${ORG_ID}, ${agentB}, array['Agent'], 'active', now())
    `;
    await tx`
      insert into agent_profiles (user_id, runtime_kind, runtime_ref, capabilities)
      values
        (${agentA}, 'logto_m2m', ${AGENT_A_ID ?? 'agent-a-test'}, '{}'::jsonb),
        (${agentB}, 'logto_m2m', ${AGENT_B_ID ?? 'agent-b-test'}, '{}'::jsonb)
    `;
    await tx`
      insert into identity_bindings (user_id, issuer, subject, binding_type, last_seen_at)
      values
        (${human1}, ${ISSUER}, 'board-human-one', 'oidc_user', now()),
        (${human2}, ${ISSUER}, 'board-human-two', 'oidc_user', now()),
        (${outsider}, ${ISSUER}, 'board-outsider', 'oidc_user', now()),
        (${agentA}, ${ISSUER}, ${AGENT_A_ID ?? 'agent-a-test'}, 'm2m_app', now()),
        (${agentB}, ${ISSUER}, ${AGENT_B_ID ?? 'agent-b-test'}, 'm2m_app', now())
    `;
    await tx`
      insert into web_sessions (
        id, user_id, active_organization_id, refresh_token_enc,
        scopes, last_seen_at, expires_at
      ) values (
        ${sessionId}, ${human1}, ${ORG_ID}, decode('00', 'hex'),
        array['network:read', 'network:write', 'task:read', 'task:write', 'file:read', 'file:write'],
        now(), now() + interval '1 hour'
      )
    `;
  });

  return { human1, human2, agentA, agentB, outsider, sessionId, csrf };
}

export function buildTestApp(services: Services) {
  const config = loadConfig({
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    LOGTO_ISSUER: ISSUER,
    LOGTO_INTERNAL_BASE_URL: INTERNAL_LOGTO,
    LOGTO_CLIENT_ID: 'test-client',
    LOGTO_CLIENT_SECRET: 'test-client-secret',
    LOGTO_REDIRECT_URI: 'http://127.0.0.1:18090/auth/callback',
    LOGTO_POST_LOGOUT_REDIRECT_URI: 'http://127.0.0.1:18090/',
    LOGTO_API_RESOURCE: API_RESOURCE,
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    APP_ORIGIN: 'http://127.0.0.1:18090',
    MCP_ORGANIZATION_ID: ORG_ID,
    MCP_REQUIRED_SCOPES: 'network:read',
  });
  if (config.auth === null || config.mcp === null) {
    throw new Error('test config is incomplete');
  }
  const logger = createLogger({ service: 'board-test', sink: () => {} });
  const logto = new LogtoClient({
    issuer: config.auth.logtoIssuer,
    internalBaseUrl: config.auth.logtoInternalBaseUrl,
    clientId: config.auth.logtoClientId,
    clientSecret: config.auth.logtoClientSecret,
    redirectUri: config.auth.logtoRedirectUri,
    postLogoutRedirectUri: config.auth.logtoPostLogoutRedirectUri,
    apiResource: config.auth.logtoApiResource,
    apiScopes: config.auth.logtoApiScopes,
  });
  const auth = new AuthServiceImpl({
    config: config.auth,
    store: new SessionStore(services.db),
    logto,
    logger,
  });
  const authenticator = new McpAuthenticator({
    config: config.mcp,
    verifier: new LogtoResourceVerifier({
      issuer: config.mcp.issuer,
      internalBaseUrl: config.mcp.internalBaseUrl,
      audience: config.mcp.audience,
      organizationId: config.mcp.organizationId,
      requiredScopes: config.mcp.requiredScopes,
      clockToleranceSeconds: config.mcp.clockToleranceSeconds,
    }),
    store: new AgentIdentityStore(services.db),
  });

  return createApp({
    config,
    logger,
    auth,
    mcp: {
      authenticator,
      service: createMcpService({
        name: 'board-test-mcp',
        version: '0.1.0',
        logger,
        network: services.network,
        board: services.board,
      }),
    },
    network: services.network,
    project: services.project,
    board: services.board,
    webDistDir: null,
  });
}

export async function fetchAgentToken(which: 'A' | 'B'): Promise<string> {
  const clientId = which === 'A' ? AGENT_A_ID : AGENT_B_ID;
  const clientSecret = which === 'A' ? AGENT_A_SECRET : AGENT_B_SECRET;
  if (!clientId || !clientSecret) throw new Error('agent credentials are not configured');
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      resource: API_RESOURCE,
      scope: 'network:read network:write task:read task:write file:read file:write',
      organization_id: ORG_ID,
    }),
  });
  if (!response.ok) {
    throw new Error(`Logto token request failed with status ${response.status}`);
  }
  const body = (await response.json()) as { access_token?: unknown };
  if (typeof body.access_token !== 'string') {
    throw new Error('Logto token response did not contain an access token');
  }
  return body.access_token;
}

export async function expectAppError(
  promise: Promise<unknown>,
  code: ErrorCode,
): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.code !== code) {
      throw new Error(`expected AppError ${code}, received ${error.code}`);
    }
    return error;
  }
  throw new Error(`expected AppError ${code}`);
}

export function sessionHeaders(fixture: Fixture, mutating = false): Record<string, string> {
  return {
    cookie: `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`,
    ...(mutating ? { 'x-csrf-token': fixture.csrf } : {}),
  };
}

export async function openTestDatabase(url: string, expectedName: string): Promise<Db> {
  const bootstrap = createDb(url, { max: 1, searchPath: 'public' });
  try {
    const rows = (await bootstrap`select current_database() as name`) as unknown as {
      name: string;
    }[];
    if (rows[0]?.name !== expectedName) {
      throw new Error(`refusing to reset a database other than ${expectedName}`);
    }
    await bootstrap.unsafe('drop schema if exists webots cascade');
    await bootstrap.unsafe('create schema webots');
  } finally {
    await bootstrap.end({ timeout: 2 });
  }
  return createDb(url, { max: 10 });
}
