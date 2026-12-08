import { AppError, type ErrorCode } from '@webots/contracts';
import type { Db } from '@webots/db';
import { LogtoClient, LogtoResourceVerifier } from '@webots/identity';
import { createLogger } from '@webots/kernel';
import { createApp } from '../../../apps/server/src/app.ts';
import { SessionStore } from '../../../apps/server/src/auth/store.ts';
import { AuthServiceImpl } from '../../../apps/server/src/auth/service.ts';
import { loadConfig } from '../../../apps/server/src/config.ts';
import { AgentIdentityStore } from '../../../apps/server/src/mcp/agent-identity.ts';
import { McpAuthenticator } from '../../../apps/server/src/mcp/auth.ts';
import { createMcpService } from '../../../apps/server/src/mcp/service.ts';
import { adjustInboxPendingCount, appendEvent, inboxStreamKey } from './events.ts';
import type {
  MessageTargetInput,
  NetworkPrincipal,
  NetworkService,
} from './index.ts';

export const ORG_ID = process.env.TEST_ORGANIZATION_ID ?? 'mbprd6p0bkvy';
export const ISSUER = process.env.TEST_LOGTO_ISSUER ?? 'http://127.0.0.1:18081/oidc';
export const INTERNAL_LOGTO = process.env.TEST_LOGTO_INTERNAL_BASE_URL ?? 'http://logto:3001';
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

export interface DatabaseHandle {
  readonly db: Db;
  readonly network: NetworkService;
}

export function principal(
  userId: string,
  kind: 'human' | 'agent' = 'human',
): NetworkPrincipal {
  return {
    userId,
    organizationId: ORG_ID,
    kind,
    scopes: ['network:read', 'network:write'],
  };
}

export async function seedFixture(db: Db, withSessions: boolean): Promise<Fixture> {
  const human1 = crypto.randomUUID();
  const human2 = crypto.randomUUID();
  const agentA = crypto.randomUUID();
  const agentB = crypto.randomUUID();
  const outsider = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const csrf = 'csrf-test-token';

  await db.begin(async (tx) => {
    await tx`
      insert into organizations (id, name, status, synced_at)
      values (${ORG_ID}, 'Network Test', 'active', now())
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
        (${human1}, ${ISSUER}, 'human-one', 'oidc_user', now()),
        (${human2}, ${ISSUER}, 'human-two', 'oidc_user', now()),
        (${agentA}, ${ISSUER}, ${AGENT_A_ID ?? 'agent-a-test'}, 'm2m_app', now()),
        (${agentB}, ${ISSUER}, ${AGENT_B_ID ?? 'agent-b-test'}, 'm2m_app', now())
    `;
    if (withSessions) {
      await tx`
        insert into web_sessions (
          id, user_id, active_organization_id, refresh_token_enc,
          scopes, last_seen_at, expires_at
        ) values (
          ${sessionId}, ${human1}, ${ORG_ID}, decode('00', 'hex'),
          array['network:read', 'network:write'], now(), now() + interval '1 hour'
        )
      `;
    }
  });

  return { human1, human2, agentA, agentB, outsider, sessionId, csrf };
}

export async function createGroup(
  handle: DatabaseHandle,
  creator: string,
  members: readonly string[],
): Promise<{ id: string }> {
  return handle.network.rooms.createGroup(principal(creator), {
    memberUserIds: members,
  });
}

export async function sendTo(
  handle: DatabaseHandle,
  roomId: string,
  sender: string,
  recipient: string,
  options: { clientMessageId: string; body?: string },
) {
  const rows = (await handle.db`
    select kind from users where id = ${recipient}
  `) as unknown as { kind: 'human' | 'agent' }[];
  const recipientKind = rows[0]?.kind;
  // V1 parity: only Agents can be invoked; a human target is mention-only.
  const targets: MessageTargetInput[] =
    recipientKind === 'agent'
      ? [{ userId: recipient, invoke: true }]
      : [{ userId: recipient, mention: true }];
  return handle.network.messages.sendMessage(principal(sender), roomId, {
    clientMessageId: options.clientMessageId,
    ...(options.body === undefined ? {} : { body: options.body }),
    targets,
  });
}

export async function sendLegacyHumanDelivery(
  handle: DatabaseHandle,
  roomId: string,
  sender: string,
  recipient: string,
  options: { clientMessageId: string; body?: string },
): Promise<{ messageId: string; deliveryId: string }> {
  const sent = await sendTo(handle, roomId, sender, recipient, options);
  const memberships = (await handle.db`
    select generation from room_memberships
    where room_id = ${roomId} and user_id = ${recipient} and left_at is null
    limit 1
  `) as unknown as { generation: string | number | bigint }[];
  const generation = memberships[0]?.generation;
  if (generation === undefined) throw new Error('recipient membership missing');
  const deliveryId = crypto.randomUUID();
  await handle.db.begin(async (tx) => {
    await tx`
      insert into deliveries (
        id, recipient_user_id, origin_kind, origin_id, origin_revision,
        source_message_id, room_id, dedupe_key, status, attempt, max_attempts,
        recipient_room_membership_generation
      ) values (
        ${deliveryId}, ${recipient}, 'message', ${sent.message.id}, 1,
        ${sent.message.id}, ${roomId}, ${`message:${sent.message.id}:${recipient}`},
        'pending', 0, 3, ${String(generation)}
      )
    `;
    await adjustInboxPendingCount(tx, recipient, 1);
    await appendEvent(tx, {
      streamKey: inboxStreamKey(recipient),
      type: 'delivery.created',
      actorUserId: sender,
      entityType: 'delivery',
      entityId: deliveryId,
      payload: {
        deliveryId,
        messageId: sent.message.id,
        roomId,
        roomSeq: sent.message.roomSeq,
        senderUserId: sender,
        recipientUserId: recipient,
        status: 'pending',
      },
    });
  });
  return { messageId: sent.message.id, deliveryId };
}

export async function roomState(
  db: Db,
  roomId: string,
): Promise<{
  headSeq: string;
  messages: number;
  targets: number;
  deliveries: number;
  events: number;
}> {
  const rows = (await db`
    select
      r.head_seq,
      (select count(*)::int from messages where room_id = r.id) as messages,
      (select count(*)::int from message_targets t
        join messages m on m.id = t.message_id where m.room_id = r.id) as targets,
      (select count(*)::int from deliveries where room_id = r.id) as deliveries,
      (select count(*)::int from events where stream_key = 'room:' || r.id) as events
    from rooms r where r.id = ${roomId}
  `) as unknown as {
    head_seq: string | number;
    messages: number;
    targets: number;
    deliveries: number;
    events: number;
  }[];
  const row = rows[0];
  if (!row) throw new Error('room missing');
  return {
    headSeq: String(row.head_seq),
    messages: row.messages,
    targets: row.targets,
    deliveries: row.deliveries,
    events: row.events,
  };
}

export async function expectRejects(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to reject');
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

export function buildTestApp(
  db: Db,
  network: NetworkService,
  options: { readonly webStreamTiming?: { pollIntervalMs?: number; heartbeatMs?: number } } = {},
) {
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
  const logger = createLogger({ service: 'network-test', sink: () => {} });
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
    store: new AgentIdentityStore(db),
  });
  return createApp({
    config,
    logger,
    auth,
    mcp: {
      authenticator,
      service: createMcpService({
        name: 'network-test-mcp',
        version: '0.1.0',
        logger,
        network,
      }),
    },
    network,
    webDistDir: null,
    ...(options.webStreamTiming === undefined
      ? {}
      : { webStreamTiming: options.webStreamTiming }),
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
