import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  createAgentClaimService,
  createAgentsService,
  type AgentClaimService,
  type AgentsService,
} from '@webots/agents';
import { AppError } from '@webots/contracts';
import { createDb, runMigrations, type Db } from '@webots/db';
import { LogtoClient, LogtoResourceVerifier } from '@webots/identity';
import { createLogger } from '@webots/kernel';
import {
  createNetworkService,
  createTaskAssignmentForTask,
  type NetworkService,
} from '@webots/network';
import { generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../../apps/server/src/app.ts';
import { AuthServiceImpl } from '../../../apps/server/src/auth/service.ts';
import { SessionStore } from '../../../apps/server/src/auth/store.ts';
import { loadConfig } from '../../../apps/server/src/config.ts';
import { AgentIdentityStore } from '../../../apps/server/src/mcp/agent-identity.ts';
import { McpAuthenticator } from '../../../apps/server/src/mcp/auth.ts';
import { AgentClaimAuthenticator } from '../../../apps/server/src/mcp/claim-auth.ts';
import { createMcpService } from '../../../apps/server/src/mcp/service.ts';
import {
  expectAppError,
  ISSUER,
  ORG_ID,
  OTHER_ORG_ID,
  principal,
  seedAgentDeviceAndClaim,
  seedFixture,
  seedSession,
  sessionHeaders,
  SESSION_SCOPES,
  type Fixture,
  type SessionFixture,
} from './agents.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_agents_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;
const RESOURCE = 'https://v2.net.peri-code.dev/api';

let db: Db | undefined;
let agents: AgentsService | undefined;
let network: NetworkService | undefined;
let claims: AgentClaimService | undefined;
let app: ReturnType<typeof createApp> | undefined;
let http: ReturnType<typeof Bun.serve> | undefined;
let privateKey: CryptoKey | undefined;
let fixture: Fixture | undefined;

interface SeededWork {
  readonly roomId: string;
  readonly messageId: string;
  readonly historicalMessageId: string;
  readonly pendingDeliveryId: string;
  readonly claimedDeliveryId: string;
  readonly deviceId: string;
  readonly connectionId: string;
  readonly claimCodeId: string;
}

interface IssuedCode {
  readonly code: string;
  readonly claimCodeId: string;
}

describeDb('agent ownership transfer (real PostgreSQL + HTTP app)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const bootstrap = createDb(TEST_URL, { max: 1, searchPath: 'public' });
    try {
      const rows = (await bootstrap`select current_database() as name`) as unknown as {
        name: string;
      }[];
      if (rows[0]?.name !== 'webots_agents_test') {
        throw new Error('refusing to reset a database other than webots_agents_test');
      }
      await bootstrap.unsafe('drop schema if exists webots cascade');
      await bootstrap.unsafe('create schema webots');
    } finally {
      await bootstrap.end({ timeout: 2 });
    }

    db = createDb(TEST_URL, { max: 12 });
    const migrations = await runMigrations(db);
    expect(migrations.applied).toContain('0008_agent_management.sql');

    agents = createAgentsService(db);
    network = createNetworkService(db);
    claims = createAgentClaimService(db, network.devices);

    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const publicKey = pair.publicKey;
    const verifier = new LogtoResourceVerifier({
      issuer: ISSUER,
      internalBaseUrl: 'http://127.0.0.1:18081',
      audience: RESOURCE,
      organizationId: ORG_ID,
      requiredScopes: ['network:read'],
      keySet: (async () => publicKey) as never,
    });

    const config = loadConfig({
      DATABASE_URL: TEST_URL,
      LOGTO_ISSUER: ISSUER,
      LOGTO_INTERNAL_BASE_URL: 'http://127.0.0.1:18081',
      LOGTO_CLIENT_ID: 'test-client',
      LOGTO_CLIENT_SECRET: 'test-client-secret',
      LOGTO_REDIRECT_URI: 'http://127.0.0.1:18090/auth/callback',
      LOGTO_POST_LOGOUT_REDIRECT_URI: 'http://127.0.0.1:18090/',
      LOGTO_API_RESOURCE: RESOURCE,
      SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
      APP_ORIGIN: 'http://127.0.0.1:18090',
      MCP_ORGANIZATION_ID: ORG_ID,
      MCP_REQUIRED_SCOPES: 'network:read',
    });
    if (config.auth === null || config.mcp === null) {
      throw new Error('test auth/mcp config is incomplete');
    }

    const logger = createLogger({ service: 'transfer-test', sink: () => {} });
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
    const store = new AgentIdentityStore(db);
    const mcpService = createMcpService({
      name: 'transfer-test-mcp',
      version: '0.1.0',
      logger,
      network,
    });

    app = createApp({
      config,
      logger,
      auth,
      network,
      agents,
      agentClaims: {
        authenticator: new AgentClaimAuthenticator({
          config: config.mcp,
          verifier,
        }),
        service: claims,
      },
      mcp: {
        authenticator: new McpAuthenticator({
          config: config.mcp,
          verifier,
          store,
        }),
        service: mcpService,
      },
      webDistDir: null,
    });
    http = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
  });

  afterAll(async () => {
    http?.stop(true);
    await db?.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await requireDb().unsafe(
      'truncate table users, organizations, event_streams, audit_log restart identity cascade',
    );
    fixture = await seedFixture(requireDb());
    await requireDb()`
      insert into agent_managements (
        agent_user_id, manager_user_id, role, status, granted_by
      ) values
        (${fixture.agentA}, ${fixture.owner}, 'owner', 'active', ${fixture.owner}),
        (${fixture.agentA}, ${fixture.manager}, 'manager', 'active', ${fixture.owner}),
        (${fixture.agentB}, ${fixture.owner}, 'owner', 'active', ${fixture.owner})
    `;
  });

  test('owner initiates and target accepts; old owner/token/device/deliveries are revoked and a new subject can claim', async () => {
    const f = requireFixture();
    const seeded = await seedWork(f);
    const owner = await session(f.owner);
    const target = await session(f.manager);

    const created = await createTransfer(f.agentA, owner, f.manager, 'transfer-create-0001');
    expect(created.status).toBe(201);
    expect(created.body.transfer.status).toBe('pending');
    expect(created.body.transfer.fromOwnerUserId).toBe(f.owner);
    expect(created.body.transfer.toOwnerUserId).toBe(f.manager);
    expect(created.body.transfer.fromConfirmedAt).not.toBeNull();
    expect(created.body.transfer.toConfirmedAt).toBeNull();

    const ownerList = await listTransfers(f.agentA, owner);
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.transfers.map((item) => item.id)).toContain(created.body.transfer.id);
    const targetList = await listTransfers(f.agentA, target);
    expect(targetList.status).toBe(200);
    expect(targetList.body.transfers).toHaveLength(1);

    const accepted = await acceptTransfer(
      f.agentA,
      created.body.transfer.id,
      target,
      'transfer-accept-0001',
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body.transfer.status).toBe('accepted');
    expect(accepted.body.transfer.fromConfirmedAt).not.toBeNull();
    expect(accepted.body.transfer.toConfirmedAt).not.toBeNull();

    expect((await getAgent(f.agentA, owner)).status).toBe(403);
    const newOwnerView = await getAgent(f.agentA, target);
    expect(newOwnerView.status).toBe(200);
    expect(newOwnerView.body.agent.owner.userId).toBe(f.manager);
    expect(newOwnerView.body.agent.myRole).toBe('owner');

    const management = (await requireDb()`
      select role, status, manager_user_id
      from agent_managements
      where agent_user_id = ${f.agentA}
      order by granted_at, id
    `) as unknown as { role: string; status: string; manager_user_id: string }[];
    expect(management.filter((row) => row.status === 'active')).toEqual([
      { role: 'owner', status: 'active', manager_user_id: f.manager },
    ]);
    expect(management.some((row) => row.manager_user_id === f.manager && row.status === 'revoked')).toBe(true);

    const state = (await requireDb()`
      select
        (select count(*)::int from devices
          where owner_user_id = ${f.agentA} and status = 'active') as active_devices,
        (select count(*)::int from device_bindings
          where user_id = ${f.agentA} and status = 'active') as active_bindings,
        (select count(*)::int from connections
          where user_id = ${f.agentA} and closed_at is null) as open_connections,
        (select count(*)::int from identity_bindings
          where user_id = ${f.agentA} and revoked_at is null) as active_bindings_identity,
        (select count(*)::int from agent_claim_codes
          where agent_user_id = ${f.agentA} and status = 'active') as active_codes
    `) as unknown as {
      active_devices: number;
      active_bindings: number;
      open_connections: number;
      active_bindings_identity: number;
      active_codes: number;
    }[];
    expect(state[0]).toEqual({
      active_devices: 0,
      active_bindings: 0,
      open_connections: 0,
      active_bindings_identity: 0,
      active_codes: 0,
    });

    await expectAppError(
      requireNetwork().devices.touchConnection(principal(f.agentA, 'agent'), seeded.connectionId),
      'UNAUTHORIZED',
    );

    const deliveries = (await requireDb()`
      select id, status, origin_kind from deliveries
      where recipient_user_id = ${f.agentA}
      order by id
    `) as unknown as { id: string; status: string; origin_kind: string }[];
    expect(deliveries).toHaveLength(3);
    expect(deliveries.every((row) => row.status === 'cancelled')).toBe(true);
    expect(deliveries.map((row) => row.origin_kind).sort()).toEqual([
      'message',
      'message',
      'task_assignment',
    ]);
    const attempts = (await requireDb()`
      select outcome from delivery_attempts
      where delivery_id = ${seeded.claimedDeliveryId}
    `) as unknown as { outcome: string | null }[];
    expect(attempts[0]?.outcome).toBe('cancelled');
    const inbox = (await requireDb()`
      select pending_count from inbox_state where user_id = ${f.agentA}
    `) as unknown as { pending_count: number }[];
    expect(inbox[0]?.pending_count).toBe(0);
    const cancelEvents = (await requireDb()`
      select id from events
      where stream_key = ${`inbox:${f.agentA}`} and type = 'delivery.cancelled'
    `) as unknown as { id: string }[];
    expect(cancelEvents).toHaveLength(3);

    const historical = (await requireDb()`
      select sender_user_id from messages where id = ${seeded.historicalMessageId}
    `) as unknown as { sender_user_id: string }[];
    expect(historical[0]?.sender_user_id).toBe(f.agentA);
    const authorRows = (await requireDb()`
      select id, kind, status from users where id = ${f.agentA}
    `) as unknown as { id: string; kind: string; status: string }[];
    expect(authorRows[0]).toEqual({ id: f.agentA, kind: 'agent', status: 'active' });

    const oldToken = await agentToken(privateKey!, 'agent-app-a');
    expect((await getAgentWithToken(f.agentA, oldToken)).status).toBe(403);
    const oldSubject = await new AgentIdentityStore(requireDb()).resolve({
      issuer: ISSUER,
      subject: 'agent-app-a',
      organizationId: ORG_ID,
      scopes: SESSION_SCOPES,
    });
    expect(oldSubject.ok).toBe(false);
    if (!oldSubject.ok) expect(oldSubject.failure).toBe('revoked_binding');

    const issued = await issueCode(f.agentA, target, 'transfer-claim-0001');
    expect(issued.status).toBe(201);
    const staleSubject = await confirm(issued.body.code, oldToken);
    expect(staleSubject.status).toBe(409);
    expect(await errorMessage(staleSubject)).toContain('already used');

    const newSubjectToken = await agentToken(privateKey!, 'agent-app-a-new');
    const confirmed = await confirm(issued.body.code, newSubjectToken);
    expect(confirmed.status).toBe(200);
    const confirmedBody = (await confirmed.json()) as {
      claim: { agent: { id: string }; device: { id: string } };
    };
    expect(confirmedBody.claim.agent.id).toBe(f.agentA);
    expect((await getAgentWithToken(f.agentA, newSubjectToken)).status).toBe(200);

    const newSubject = await new AgentIdentityStore(requireDb()).resolve({
      issuer: ISSUER,
      subject: 'agent-app-a-new',
      organizationId: ORG_ID,
      scopes: SESSION_SCOPES,
    });
    expect(newSubject.ok).toBe(true);
    if (newSubject.ok) expect(newSubject.principal.userId).toBe(f.agentA);

    const audit = (await requireDb()`
      select action, metadata from audit_log
      where object_type = 'agent' and object_id = ${f.agentA}
        and action like 'agent.transfer%'
      order by id
    `) as unknown as { action: string; metadata: Record<string, unknown> }[];
    expect(audit.map((row) => row.action)).toEqual([
      'agent.transfer_request',
      'agent.transfer_accept',
    ]);
    const acceptAudit = audit[1]!.metadata as {
      before?: { ownerUserId?: string };
      after?: { ownerUserId?: string };
      cancelledDeliveries?: { pending?: number; claimed?: number };
    };
    expect(acceptAudit.before?.ownerUserId).toBe(f.owner);
    expect(acceptAudit.after?.ownerUserId).toBe(f.manager);
    expect(acceptAudit.cancelledDeliveries).toEqual({ pending: 2, claimed: 1 });
    expect(JSON.stringify(audit)).not.toContain('agent-app-a-new');
    expect(JSON.stringify(audit)).not.toContain('wbc_');
  });

  test('target rejection and owner cancellation preserve ownership', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const target = await session(f.manager);

    const rejectedCreate = await createTransfer(f.agentA, owner, f.manager, 'transfer-reject-create');
    const rejected = await rejectTransfer(
      f.agentA,
      rejectedCreate.body.transfer.id,
      target,
      'transfer-reject-0001',
    );
    expect(rejected.status).toBe(200);
    expect(rejected.body.transfer.status).toBe('rejected');
    const ownerAfterReject = await getAgent(f.agentA, owner);
    expect(ownerAfterReject.status).toBe(200);
    expect(ownerAfterReject.body.agent.owner.userId).toBe(f.owner);

    const cancelledCreate = await createTransfer(f.agentA, owner, f.manager, 'transfer-cancel-create');
    const cancelled = await cancelTransfer(
      f.agentA,
      cancelledCreate.body.transfer.id,
      owner,
      'transfer-cancel-0001',
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.transfer.status).toBe('cancelled');
    const acceptCancelled = await acceptTransfer(
      f.agentA,
      cancelledCreate.body.transfer.id,
      target,
      'transfer-cancel-accept',
    );
    expect(acceptCancelled.status).toBe(409);
    expect((await getAgent(f.agentA, owner)).body.agent.owner.userId).toBe(f.owner);
  });

  test('expired transfer cannot be accepted and frees the single pending slot', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const target = await session(f.manager);

    const created = await createTransfer(f.agentA, owner, f.manager, 'transfer-expire-create');
    await requireDb()`
      update agent_transfer_requests
      set expires_at = requested_at + interval '1 millisecond'
      where id = ${created.body.transfer.id}
    `;
    const expired = await acceptTransfer(
      f.agentA,
      created.body.transfer.id,
      target,
      'transfer-expire-accept',
    );
    expect(expired.status).toBe(409);
    expect(expired.message).toContain('expired');
    const rows = (await requireDb()`
      select status, resolved_at from agent_transfer_requests
      where id = ${created.body.transfer.id}
    `) as unknown as { status: string; resolved_at: Date | null }[];
    expect(rows[0]?.status).toBe('expired');
    expect(rows[0]?.resolved_at).not.toBeNull();

    const next = await createTransfer(f.agentA, owner, f.manager, 'transfer-expire-next');
    expect(next.status).toBe(201);
  });

  test('self, cross-organization, non-owner and non-target attempts are denied', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const manager = await session(f.manager);
    const outsider = await session(f.outsider);
    const other = await session(f.other, OTHER_ORG_ID);

    const self = await createTransferRequest(f.agentA, owner, f.owner, 'transfer-self-0001');
    expect(self.status).toBe(409);

    const crossOrg = await createTransferRequest(f.agentA, owner, f.other, 'transfer-cross-org');
    expect(crossOrg.status).toBe(403);

    const agentTarget = await createTransferRequest(f.agentA, owner, f.agentB, 'transfer-agent-target');
    expect(agentTarget.status).toBe(403);

    const managerCreate = await createTransferRequest(f.agentA, manager, f.manager, 'transfer-manager-create');
    expect(managerCreate.status).toBe(403);
    const outsiderCreate = await createTransferRequest(f.agentA, outsider, f.manager, 'transfer-outsider-create');
    expect(outsiderCreate.status).toBe(403);
    const otherOrgCreate = await createTransferRequest(f.agentA, other, f.other, 'transfer-other-org-create');
    expect([403, 404]).toContain(otherOrgCreate.status);

    const created = await createTransfer(f.agentA, owner, f.manager, 'transfer-party-create');
    const outsiderAccept = await acceptTransfer(
      f.agentA,
      created.body.transfer.id,
      outsider,
      'transfer-outsider-accept',
    );
    expect(outsiderAccept.status).toBe(403);
    const outsiderReject = await rejectTransfer(
      f.agentA,
      created.body.transfer.id,
      outsider,
      'transfer-outsider-reject',
    );
    expect(outsiderReject.status).toBe(403);
    const outsiderCancel = await cancelTransfer(
      f.agentA,
      created.body.transfer.id,
      outsider,
      'transfer-outsider-cancel',
    );
    expect(outsiderCancel.status).toBe(403);
    expect((await getAgent(f.agentA, owner)).body.agent.owner.userId).toBe(f.owner);
  });

  test('one pending transfer per Agent and requestId replay return the same request', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);

    const first = await createTransfer(f.agentA, owner, f.manager, 'transfer-idem-create');
    expect(first.status).toBe(201);
    const replay = await createTransfer(f.agentA, owner, f.manager, 'transfer-idem-create');
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.transfer.id).toBe(first.body.transfer.id);

    const changedPayload = await createTransferRequest(
      f.agentA,
      owner,
      f.outsider,
      'transfer-idem-create',
    );
    expect(changedPayload.status).toBe(409);
    const second = await createTransfer(f.agentA, owner, f.outsider, 'transfer-second-create');
    expect(second.status).toBe(409);
    const pending = (await requireDb()`
      select count(*)::int as count from agent_transfer_requests
      where agent_user_id = ${f.agentA} and status = 'pending'
    `) as unknown as { count: number }[];
    expect(pending[0]?.count).toBe(1);
  });

  test('accept is idempotent and a second accept request cannot re-run revocation', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const target = await session(f.manager);

    const created = await createTransfer(f.agentA, owner, f.manager, 'transfer-idem-accept-create');
    const first = await acceptTransfer(
      f.agentA,
      created.body.transfer.id,
      target,
      'transfer-idem-accept',
    );
    expect(first.status).toBe(200);
    const replay = await acceptTransfer(
      f.agentA,
      created.body.transfer.id,
      target,
      'transfer-idem-accept',
    );
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.transfer.id).toBe(first.body.transfer.id);

    const repeated = await acceptTransfer(
      f.agentA,
      created.body.transfer.id,
      target,
      'transfer-idem-accept-other',
    );
    expect(repeated.status).toBe(409);
    const activeOwners = (await requireDb()`
      select count(*)::int as count from agent_managements
      where agent_user_id = ${f.agentA} and role = 'owner' and status = 'active'
    `) as unknown as { count: number }[];
    expect(activeOwners[0]?.count).toBe(1);
  });

  test('paused Agents cannot initiate or accept, and task assignment reports AGENT_UNAVAILABLE', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const target = await session(f.manager);

    const paused = await requireApp().request(`/api/agents/${f.agentA}/pause`, {
      method: 'POST',
      headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'maintenance' }),
    });
    expect(paused.status).toBe(200);
    const pausedBody = (await paused.json()) as {
      agent: { suspendedAt: string | null; suspendedReason: string | null };
      changed: boolean;
    };
    expect(pausedBody.changed).toBe(true);
    expect(pausedBody.agent.suspendedAt).not.toBeNull();
    expect(pausedBody.agent.suspendedReason).toBe('maintenance');

    const blockedCreate = await createTransferRequest(
      f.agentA,
      owner,
      f.manager,
      'transfer-paused-create',
    );
    expect(blockedCreate.status).toBe(409);

    await expectAppError(
      requireDb().begin((tx) =>
        createTaskAssignmentForTask(tx, {
          taskId: crypto.randomUUID(),
          projectId: crypto.randomUUID(),
          assignmentRevision: '1',
          assigneeUserId: f.agentA,
          actorUserId: f.owner,
          onBehalfOfUserId: null,
          sourceRoomId: null,
          sourceMessageId: null,
        }),
      ),
      'AGENT_UNAVAILABLE',
    );

    const resumed = await requireApp().request(`/api/agents/${f.agentA}/resume`, {
      method: 'POST',
      headers: sessionHeaders(owner, true),
    });
    expect(resumed.status).toBe(200);
    expect(((await resumed.json()) as { changed: boolean }).changed).toBe(true);

    const created = await createTransfer(f.agentA, owner, f.manager, 'transfer-paused-created');
    const pausedAgain = await requireApp().request(`/api/agents/${f.agentA}/pause`, {
      method: 'POST',
      headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(pausedAgain.status).toBe(200);
    const blockedAccept = await acceptTransfer(
      f.agentA,
      created.body.transfer.id,
      target,
      'transfer-paused-accept',
    );
    expect(blockedAccept.status).toBe(409);
    const rows = (await requireDb()`
      select status from agent_transfer_requests where id = ${created.body.transfer.id}
    `) as unknown as { status: string }[];
    expect(rows[0]?.status).toBe('pending');
  });

  test('disable and archive cancel pending transfers before the Agent becomes unavailable', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const target = await session(f.manager);

    const disabledCreate = await createTransfer(f.agentA, owner, f.manager, 'transfer-disable-create');
    const disabled = await requireApp().request(`/api/agents/${f.agentA}/disable`, {
      method: 'POST',
      headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'test-disable' }),
    });
    expect(disabled.status).toBe(200);
    const disabledTransfer = (await requireDb()`
      select status from agent_transfer_requests where id = ${disabledCreate.body.transfer.id}
    `) as unknown as { status: string }[];
    expect(disabledTransfer[0]?.status).toBe('cancelled');
    const blocked = await acceptTransfer(
      f.agentA,
      disabledCreate.body.transfer.id,
      target,
      'transfer-disable-accept',
    );
    expect(blocked.status).toBe(409);

    await requireApp().request(`/api/agents/${f.agentA}/restore`, {
      method: 'POST',
      headers: sessionHeaders(owner, true),
    });
    const archivedCreate = await createTransfer(f.agentA, owner, f.manager, 'transfer-archive-create');
    const archived = await requireApp().request(`/api/agents/${f.agentA}/archive`, {
      method: 'POST',
      headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'test-archive' }),
    });
    expect(archived.status).toBe(200);
    const archivedTransfer = (await requireDb()`
      select status from agent_transfer_requests where id = ${archivedCreate.body.transfer.id}
    `) as unknown as { status: string }[];
    expect(archivedTransfer[0]?.status).toBe('cancelled');
    const profile = (await requireDb()`
      select archived_at, suspended_at, suspended_reason
      from agent_profiles where user_id = ${f.agentA}
    `) as unknown as {
      archived_at: Date | null;
      suspended_at: Date | null;
      suspended_reason: string | null;
    }[];
    expect(profile[0]?.archived_at).not.toBeNull();
    expect(profile[0]?.suspended_at).toBeNull();
    expect(profile[0]?.suspended_reason).toBeNull();
  });

  test('concurrent accept and disable leave exactly one successful transition', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const target = await session(f.manager);
    const created = await createTransfer(f.agentA, owner, f.manager, 'transfer-race-create');

    const [acceptResult, disableResult] = await Promise.allSettled([
      requireAgents().acceptTransferRequest(
        principal(f.manager),
        f.agentA,
        created.body.transfer.id,
        { requestId: 'transfer-race-accept' },
      ),
      requireAgents().disableAgent(principal(f.owner), f.agentA, { reason: 'race' }),
    ]);

    const fulfilled = [acceptResult, disableResult].filter(
      (result) => result.status === 'fulfilled',
    );
    expect(fulfilled).toHaveLength(1);

    const state = (await requireDb()`
      select
        (select status from agent_transfer_requests
          where id = ${created.body.transfer.id}) as transfer_status,
        (select status from users where id = ${f.agentA}) as user_status,
        (select manager_user_id from agent_managements
          where agent_user_id = ${f.agentA} and role = 'owner' and status = 'active'
          limit 1) as owner_user_id
    `) as unknown as {
      transfer_status: string;
      user_status: string;
      owner_user_id: string | null;
    }[];
    const row = state[0]!;
    if (acceptResult.status === 'fulfilled') {
      expect(row.transfer_status).toBe('accepted');
      expect(row.user_status).toBe('active');
      expect(row.owner_user_id).toBe(f.manager);
    } else {
      expect(row.transfer_status).toBe('cancelled');
      expect(row.user_status).toBe('disabled');
      expect(row.owner_user_id).toBe(f.owner);
    }
  });

  test('HTTP transfer routes require CSRF and report conflicts without leaking secrets', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const missingCsrf = await requireApp().request(
      `/api/agents/${f.agentA}/transfer-requests`,
      {
        method: 'POST',
        headers: {
          cookie: sessionHeaders(owner).cookie ?? '',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ requestId: 'transfer-csrf-0001', toOwnerUserId: f.manager }),
      },
    );
    expect(missingCsrf.status).toBe(403);

    const created = await createTransfer(f.agentA, owner, f.manager, 'transfer-http-0001');
    const bodyText = JSON.stringify(created.body);
    expect(bodyText).not.toContain('agent-app-a');
    expect(bodyText).not.toContain('wbc_');
    const filtered = await requireApp().request(
      `/api/agents/${f.agentA}/transfer-requests?status=accepted`,
      { headers: sessionHeaders(owner) },
    );
    expect(filtered.status).toBe(200);
    expect(((await filtered.json()) as { transfers: unknown[] }).transfers).toEqual([]);
  });
});

function requireDb(): Db {
  if (db === undefined) throw new Error('test database is not initialized');
  return db;
}

function requireAgents(): AgentsService {
  if (agents === undefined) throw new Error('agents service is not initialized');
  return agents;
}

function requireNetwork(): NetworkService {
  if (network === undefined) throw new Error('network service is not initialized');
  return network;
}

function requireFixture(): Fixture {
  if (fixture === undefined) throw new Error('fixture is not initialized');
  return fixture;
}

function requireApp(): ReturnType<typeof createApp> {
  if (app === undefined) throw new Error('test app is not initialized');
  return app;
}

async function session(
  userId: string,
  organizationId = ORG_ID,
): Promise<SessionFixture> {
  const sessionId = await seedSession(requireDb(), userId, organizationId);
  return { sessionId, csrf: `csrf-${userId.slice(0, 8)}` };
}

async function seedWork(f: Fixture): Promise<SeededWork> {
  const seeded = await seedAgentDeviceAndClaim(
    requireDb(),
    f.agentA,
    f.owner,
    'agent-app-a',
  );
  const roomId = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const historicalMessageId = crypto.randomUUID();
  const pendingDeliveryId = crypto.randomUUID();
  const taskDeliveryId = crypto.randomUUID();
  const claimedDeliveryId = crypto.randomUUID();
  const claimId = crypto.randomUUID();

  await requireDb().begin(async (tx) => {
    await tx`
      insert into rooms (
        id, organization_id, kind, title, created_by, head_seq,
        membership_generation, last_message_seq, last_message_at
      ) values (
        ${roomId}, ${ORG_ID}, 'group', 'Transfer room', ${f.owner}, 2, 1, 2, now()
      )
    `;
    await tx`
      insert into messages (
        id, room_id, sender_user_id, room_seq, client_message_id,
        content_hash, body, body_format
      ) values
        (${messageId}, ${roomId}, ${f.agentA}, 1, 'transfer-message-1',
          ${'c'.repeat(64)}, 'historical author', 'text'),
        (${historicalMessageId}, ${roomId}, ${f.agentA}, 2, 'transfer-message-2',
          ${'d'.repeat(64)}, 'second message', 'text')
    `;
    await tx`
      insert into deliveries (
        id, recipient_user_id, origin_kind, origin_id, source_message_id,
        room_id, dedupe_key, status, attempt, max_attempts,
        recipient_room_membership_generation
      ) values (
        ${pendingDeliveryId}, ${f.agentA}, 'message', ${messageId},
        ${messageId}, ${roomId}, ${`message:${messageId}:${f.agentA}:pending`},
        'pending', 0, 3, 1
      )
    `;
    await tx`
      insert into deliveries (
        id, recipient_user_id, origin_kind, origin_id, dedupe_key,
        status, attempt, max_attempts, recipient_project_generation
      ) values (
        ${taskDeliveryId}, ${f.agentA}, 'task_assignment', ${crypto.randomUUID()},
        ${`task:${taskDeliveryId}:${f.agentA}`}, 'pending', 0, 3, 1
      )
    `;
    await tx`
      insert into deliveries (
        id, recipient_user_id, origin_kind, origin_id, source_message_id,
        room_id, dedupe_key, status, attempt, max_attempts,
        claim_id, claimed_by_user_id, claimed_by_device_id, claimed_by_connection_id,
        claimed_at, lease_expires_at, recipient_room_membership_generation
      ) values (
        ${claimedDeliveryId}, ${f.agentA}, 'message', ${historicalMessageId},
        ${historicalMessageId}, ${roomId}, ${`message:${historicalMessageId}:${f.agentA}:claimed`},
        'claimed', 1, 3, ${claimId}, ${f.agentA}, ${seeded.deviceId},
        ${seeded.connectionId}, now(), now() + interval '5 minutes', 1
      )
    `;
    await tx`
      insert into delivery_attempts (
        delivery_id, attempt, claim_id, claimed_by_user_id, device_id,
        connection_id, claimed_at, lease_expires_at
      ) values (
        ${claimedDeliveryId}, 1, ${claimId}, ${f.agentA}, ${seeded.deviceId},
        ${seeded.connectionId}, now(), now() + interval '5 minutes'
      )
    `;
    await tx`
      insert into inbox_state (user_id, pending_count)
      values (${f.agentA}, 2)
      on conflict (user_id) do update set pending_count = 2, updated_at = now()
    `;
  });

  return {
    roomId,
    messageId,
    historicalMessageId,
    pendingDeliveryId,
    claimedDeliveryId,
    deviceId: seeded.deviceId,
    connectionId: seeded.connectionId,
    claimCodeId: seeded.claimCodeId,
  };
}

interface TransferBody {
  readonly transfer: {
    readonly id: string;
    readonly status: string;
    readonly fromOwnerUserId: string;
    readonly toOwnerUserId: string;
    readonly fromConfirmedAt: string | null;
    readonly toConfirmedAt: string | null;
  };
  readonly replayed: boolean;
}

interface TransferResponse {
  readonly status: number;
  readonly body: TransferBody;
  readonly message: string;
}

async function transferResponse(response: Response): Promise<TransferResponse> {
  const text = await response.text();
  const parsed = JSON.parse(text) as TransferBody & {
    readonly error?: { readonly message?: string };
  };
  return {
    status: response.status,
    body: parsed,
    message: parsed.error?.message ?? '',
  };
}

async function createTransferRequest(
  agentId: string,
  actor: SessionFixture,
  toOwnerUserId: string,
  requestId: string,
): Promise<Response> {
  return requireApp().request(`/api/agents/${agentId}/transfer-requests`, {
    method: 'POST',
    headers: { ...sessionHeaders(actor, true), 'content-type': 'application/json' },
    body: JSON.stringify({ requestId, toOwnerUserId }),
  });
}

async function createTransfer(
  agentId: string,
  actor: SessionFixture,
  toOwnerUserId: string,
  requestId: string,
): Promise<TransferResponse> {
  const response = await createTransferRequest(agentId, actor, toOwnerUserId, requestId);
  return transferResponse(response);
}

async function listTransfers(
  agentId: string,
  actor: SessionFixture,
): Promise<{ status: number; body: { transfers: TransferBody['transfer'][] } }> {
  const response = await requireApp().request(`/api/agents/${agentId}/transfer-requests`, {
    headers: sessionHeaders(actor),
  });
  return {
    status: response.status,
    body: (await response.json()) as { transfers: TransferBody['transfer'][] },
  };
}

async function acceptTransfer(
  agentId: string,
  transferId: string,
  actor: SessionFixture,
  requestId: string,
): Promise<TransferResponse> {
  return decide(agentId, transferId, actor, requestId, 'accept');
}

async function rejectTransfer(
  agentId: string,
  transferId: string,
  actor: SessionFixture,
  requestId: string,
): Promise<TransferResponse> {
  return decide(agentId, transferId, actor, requestId, 'reject');
}

async function cancelTransfer(
  agentId: string,
  transferId: string,
  actor: SessionFixture,
  requestId: string,
): Promise<TransferResponse> {
  return decide(agentId, transferId, actor, requestId, 'cancel');
}

async function decide(
  agentId: string,
  transferId: string,
  actor: SessionFixture,
  requestId: string,
  action: 'accept' | 'reject' | 'cancel',
): Promise<TransferResponse> {
  const response = await requireApp().request(
    `/api/agents/${agentId}/transfer-requests/${transferId}/${action}`,
    {
      method: 'POST',
      headers: { ...sessionHeaders(actor, true), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId }),
    },
  );
  return transferResponse(response);
}

async function getAgent(
  agentId: string,
  actor: SessionFixture,
): Promise<{ status: number; body: { agent: { owner: { userId: string }; myRole: string } } }> {
  const response = await requireApp().request(`/api/agents/${agentId}`, {
    headers: sessionHeaders(actor),
  });
  return {
    status: response.status,
    body: (await response.json()) as {
      agent: { owner: { userId: string }; myRole: string };
    },
  };
}

async function getAgentWithToken(agentId: string, token: string): Promise<Response> {
  return requireApp().request(`/api/agents/${agentId}`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

async function issueCode(
  agentId: string,
  actor: SessionFixture,
  requestId: string,
): Promise<{ status: number; body: IssuedCode }> {
  const response = await requireApp().request(`/api/agents/${agentId}/claim-codes`, {
    method: 'POST',
    headers: { ...sessionHeaders(actor, true), 'content-type': 'application/json' },
    body: JSON.stringify({ requestId }),
  });
  return { status: response.status, body: (await response.json()) as IssuedCode };
}

async function confirm(code: string, token: string): Promise<Response> {
  return requireApp().request('/api/agent-claims/confirm', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ code, deviceName: 'worker-a' }),
  });
}

async function errorMessage(response: Response): Promise<string> {
  const body = (await response.json()) as { error?: { message?: string } };
  return body.error?.message ?? '';
}

async function agentToken(key: CryptoKey, subject: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    client_id: subject,
    organization_id: ORG_ID,
    scope: SESSION_SCOPES.join(' '),
    gty: 'client_credentials',
  })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(ISSUER)
    .setAudience(RESOURCE)
    .setSubject(subject)
    .setIssuedAt(now)
    .setExpirationTime(now + 600)
    .sign(key);
}
