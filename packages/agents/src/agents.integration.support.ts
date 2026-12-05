import { AppError, type ActorPrincipal, type ErrorCode } from '@webots/contracts';
import type { Db } from '@webots/db';
import { createAgentsService, type AgentsService } from '@webots/agents';
import { LogtoClient } from '@webots/identity';
import { createLogger } from '@webots/kernel';
import { createApp } from '../../../apps/server/src/app.ts';
import { AuthServiceImpl } from '../../../apps/server/src/auth/service.ts';
import { SessionStore } from '../../../apps/server/src/auth/store.ts';
import { loadConfig } from '../../../apps/server/src/config.ts';

export const ORG_ID = 'm502-org';
export const OTHER_ORG_ID = 'm502-other-org';
export const ISSUER = 'http://127.0.0.1:18081/oidc';
export const SESSION_SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
];

export interface Fixture {
  readonly owner: string;
  readonly manager: string;
  readonly outsider: string;
  readonly other: string;
  readonly agentA: string;
  readonly agentB: string;
}

export interface SeedOptions {
  readonly agentBindings?: boolean;
}

export function principal(
  userId: string,
  kind: 'human' | 'agent' = 'human',
  organizationId = ORG_ID,
): ActorPrincipal {
  return {
    userId,
    organizationId,
    kind,
    scopes: SESSION_SCOPES,
  };
}

export function createService(db: Db): AgentsService {
  return createAgentsService(db);
}

export async function seedFixture(
  db: Db,
  options: SeedOptions = {},
): Promise<Fixture> {
  const fixture: Fixture = {
    owner: crypto.randomUUID(),
    manager: crypto.randomUUID(),
    outsider: crypto.randomUUID(),
    other: crypto.randomUUID(),
    agentA: crypto.randomUUID(),
    agentB: crypto.randomUUID(),
  };

  await db.begin(async (tx) => {
    await tx`
      insert into organizations (id, name, status, synced_at)
      values
        (${ORG_ID}, 'M5-02 Organization', 'active', now()),
        (${OTHER_ORG_ID}, 'M5-02 Other Organization', 'active', now())
    `;
    await tx`
      insert into users (id, kind, display_name, status, default_organization_id)
      values
        (${fixture.owner}, 'human', 'Owner Human', 'active', ${ORG_ID}),
        (${fixture.manager}, 'human', 'Manager Human', 'active', ${ORG_ID}),
        (${fixture.outsider}, 'human', 'Outsider Human', 'active', ${ORG_ID}),
        (${fixture.other}, 'human', 'Other Org Human', 'active', ${OTHER_ORG_ID}),
        (${fixture.agentA}, 'agent', 'Worker A', 'active', ${ORG_ID}),
        (${fixture.agentB}, 'agent', 'Worker B', 'active', ${ORG_ID})
    `;
    await tx`
      insert into organization_members (organization_id, user_id, roles, status, synced_at)
      values
        (${ORG_ID}, ${fixture.owner}, array['Owner'], 'active', now()),
        (${ORG_ID}, ${fixture.manager}, array['Member'], 'active', now()),
        (${ORG_ID}, ${fixture.outsider}, array['Member'], 'active', now()),
        (${OTHER_ORG_ID}, ${fixture.other}, array['Owner'], 'active', now()),
        (${ORG_ID}, ${fixture.agentA}, array['Agent'], 'active', now()),
        (${ORG_ID}, ${fixture.agentB}, array['Agent'], 'active', now())
    `;
    await tx`
      insert into agent_profiles (user_id, runtime_kind, runtime_ref, capabilities)
      values
        (${fixture.agentA}, 'logto_m2m', 'agent-app-a', '{}'::jsonb),
        (${fixture.agentB}, 'logto_m2m', 'agent-app-b', '{}'::jsonb)
    `;
    await tx`
      insert into identity_bindings (user_id, issuer, subject, binding_type, last_seen_at)
      values
        (${fixture.owner}, ${ISSUER}, ${`oidc-owner-${fixture.owner}`}, 'oidc_user', now()),
        (${fixture.manager}, ${ISSUER}, ${`oidc-manager-${fixture.manager}`}, 'oidc_user', now()),
        (${fixture.outsider}, ${ISSUER}, ${`oidc-outsider-${fixture.outsider}`}, 'oidc_user', now()),
        (${fixture.other}, ${ISSUER}, ${`oidc-other-${fixture.other}`}, 'oidc_user', now())
    `;
    if (options.agentBindings === true) {
      await tx`
        insert into identity_bindings (user_id, issuer, subject, binding_type, last_seen_at)
        values
          (${fixture.agentA}, ${ISSUER}, 'agent-app-a', 'm2m_app', now()),
          (${fixture.agentB}, ${ISSUER}, 'agent-app-b', 'm2m_app', now())
      `;
    }
  });

  return fixture;
}

export async function createAgentViaService(
  agents: AgentsService,
  ownerId: string,
  name: string,
  requestId: string,
  extra: {
    readonly description?: string | null;
    readonly runtimeKind?: string;
    readonly runtimeRef?: string | null;
  } = {},
): Promise<string> {
  const created = await agents.createAgent(principal(ownerId), {
    requestId,
    name,
    ...(extra.description === undefined ? {} : { description: extra.description }),
    ...(extra.runtimeKind === undefined ? {} : { runtimeKind: extra.runtimeKind }),
    ...(extra.runtimeRef === undefined ? {} : { runtimeRef: extra.runtimeRef }),
  });
  return created.agent.id;
}

export async function seedAgentDeviceAndClaim(
  db: Db,
  agentId: string,
  ownerId: string,
  subject: string,
): Promise<{
  readonly deviceId: string;
  readonly bindingId: string;
  readonly connectionId: string;
  readonly claimCodeId: string;
}> {
  const deviceId = crypto.randomUUID();
  const bindingId = crypto.randomUUID();
  const connectionId = crypto.randomUUID();
  const claimCodeId = crypto.randomUUID();
  const codeHash = 'a'.repeat(64);

  await db.begin(async (tx) => {
    await tx`
      insert into identity_bindings (user_id, issuer, subject, binding_type, last_seen_at)
      values (${agentId}, ${ISSUER}, ${subject}, 'm2m_app', now())
    `;
    await tx`
      insert into devices (id, owner_user_id, name, platform, status)
      values (${deviceId}, ${agentId}, 'Agent device', 'linux', 'active')
    `;
    await tx`
      insert into device_bindings (
        id, device_id, user_id, status, connection_generation
      ) values (
        ${bindingId}, ${deviceId}, ${agentId}, 'active', 1
      )
    `;
    await tx`
      insert into connections (
        id, binding_id, device_id, user_id, generation
      ) values (
        ${connectionId}, ${bindingId}, ${deviceId}, ${agentId}, 1
      )
    `;
    await tx`
      insert into agent_claim_codes (
        id, agent_user_id, code_hash, created_by_user_id, status,
        expires_at, request_key, request_hash
      ) values (
        ${claimCodeId}, ${agentId}, ${codeHash}, ${ownerId}, 'active',
        now() + interval '30 minutes', 'claim-request-1', ${'b'.repeat(64)}
      )
    `;
  });

  return { deviceId, bindingId, connectionId, claimCodeId };
}

export async function seedSession(
  db: Db,
  userId: string,
  organizationId: string,
): Promise<string> {
  const sessionId = crypto.randomUUID();
  await db`
    insert into web_sessions (
      id, user_id, active_organization_id, refresh_token_enc,
      scopes, last_seen_at, expires_at
    ) values (
      ${sessionId}, ${userId}, ${organizationId}, decode('00', 'hex'),
      ${SESSION_SCOPES as string[]}, now(), now() + interval '1 hour'
    )
  `;
  return sessionId;
}

export interface SessionFixture {
  readonly sessionId: string;
  readonly csrf: string;
}

export function sessionHeaders(
  fixture: SessionFixture,
  mutating = false,
): Record<string, string> {
  return {
    cookie: `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`,
    ...(mutating ? { 'x-csrf-token': fixture.csrf } : {}),
  };
}

export function buildTestApp(db: Db, agents: AgentsService) {
  const config = loadConfig({
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    LOGTO_ISSUER: ISSUER,
    LOGTO_INTERNAL_BASE_URL: 'http://127.0.0.1:18081',
    LOGTO_CLIENT_ID: 'test-client',
    LOGTO_CLIENT_SECRET: 'test-client-secret',
    LOGTO_REDIRECT_URI: 'http://127.0.0.1:18090/auth/callback',
    LOGTO_POST_LOGOUT_REDIRECT_URI: 'http://127.0.0.1:18090/',
    LOGTO_API_RESOURCE: 'https://v2.net.peri-code.dev/api',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    APP_ORIGIN: 'http://127.0.0.1:18090',
    MCP_ORGANIZATION_ID: ORG_ID,
    MCP_REQUIRED_SCOPES: 'network:read',
  });
  if (config.auth === null) throw new Error('test auth config is incomplete');

  const logger = createLogger({ service: 'agents-test', sink: () => {} });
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
    store: new SessionStore(db),
    logto,
    logger,
  });

  return createApp({
    config,
    logger,
    auth,
    agents,
    webDistDir: null,
  });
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
