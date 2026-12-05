import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createAgentClaimService, type AgentClaimService, type AgentsService, createAgentsService } from '@webots/agents';
import { createDb, runMigrations, type Db } from '@webots/db';
import { LogtoClient, LogtoResourceVerifier } from '@webots/identity';
import { createLogger } from '@webots/kernel';
import { createNetworkService, type NetworkService } from '@webots/network';
import { generateKeyPair, SignJWT } from 'jose';
import { join } from 'node:path';
import { createApp } from '../../../apps/server/src/app.ts';
import { AuthServiceImpl } from '../../../apps/server/src/auth/service.ts';
import { SessionStore } from '../../../apps/server/src/auth/store.ts';
import { loadConfig } from '../../../apps/server/src/config.ts';
import { AgentIdentityStore } from '../../../apps/server/src/mcp/agent-identity.ts';
import { McpAuthenticator } from '../../../apps/server/src/mcp/auth.ts';
import { AgentClaimAuthenticator } from '../../../apps/server/src/mcp/claim-auth.ts';
import { createMcpService } from '../../../apps/server/src/mcp/service.ts';
import {
  ISSUER,
  ORG_ID,
  OTHER_ORG_ID,
  SESSION_SCOPES,
  seedFixture,
  seedSession,
  sessionHeaders,
  type Fixture,
  type SessionFixture,
} from './agents.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_agents_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;
const REPO_ROOT = join(import.meta.dir, '../../..');
const RESOURCE = 'https://v2.net.peri-code.dev/api';

let db: Db | undefined;
let agents: AgentsService | undefined;
let network: NetworkService | undefined;
let claims: AgentClaimService | undefined;
let app: ReturnType<typeof createApp> | undefined;
let http: ReturnType<typeof Bun.serve> | undefined;
let privateKey: CryptoKey | undefined;
let fixture: Fixture | undefined;
let verifier: LogtoResourceVerifier | undefined;

describeDb('agent claims (real PostgreSQL + HTTP app)', () => {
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
    const keySet = (async () => publicKey) as never;
    verifier = new LogtoResourceVerifier({
      issuer: ISSUER,
      internalBaseUrl: 'http://127.0.0.1:18081',
      audience: RESOURCE,
      organizationId: ORG_ID,
      requiredScopes: ['network:read'],
      keySet,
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

    const logger = createLogger({ service: 'claim-test', sink: () => {} });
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
      name: 'claim-test-mcp',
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
    http = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: app.fetch,
    });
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

  test('owner issues a one-time code and only the digest is stored', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const requestId = 'claim-create-0001';
    const created = await issue(f.agentA, owner, requestId);

    expect(created.code.startsWith('wbc_')).toBe(true);
    expect(created.code.length).toBeGreaterThanOrEqual(20);
    expect(created.claim.agentId).toBe(f.agentA);
    expect(created.claim.createdByUserId).toBe(f.owner);
    expect(created.claim.status).toBe('active');
    expect(new Date(created.claim.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const rows = (await requireDb()`
      select code_hash, status, created_by_user_id, used_at, revoked_at
      from agent_claim_codes
      where id = ${created.claim.id}
    `) as unknown as {
      code_hash: string;
      status: string;
      created_by_user_id: string;
      used_at: Date | null;
      revoked_at: Date | null;
    }[];
    expect(rows[0]?.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]?.code_hash).not.toContain(created.code);
    expect(rows[0]?.status).toBe('active');
    expect(rows[0]?.created_by_user_id).toBe(f.owner);
    expect(rows[0]?.used_at).toBeNull();
    expect(rows[0]?.revoked_at).toBeNull();

    // Replaying the same requestId cannot reveal the secret a second time.
    const replay = await requireApp().request(
      `/api/agents/${f.agentA}/claim-codes`,
      {
        method: 'POST',
        headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
        body: JSON.stringify({ requestId }),
      },
    );
    expect(replay.status).toBe(409);
    const replayBody = JSON.stringify(await replay.json());
    expect(replayBody).not.toContain(created.code);
    expect(replayBody).not.toContain(rows[0]!.code_hash);
  });

  test('manager may issue codes but outsiders and other organizations are denied', async () => {
    const f = requireFixture();
    const manager = await session(f.manager);
    const outsider = await session(f.outsider);
    const other = await session(f.other, OTHER_ORG_ID);

    const issued = await issue(f.agentA, manager);
    expect(issued.claim.createdByUserId).toBe(f.manager);

    const denied = await requireApp().request(`/api/agents/${f.agentA}/claim-codes`, {
      method: 'POST',
      headers: { ...sessionHeaders(outsider, true), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'claim-create-outsider' }),
    });
    expect(denied.status).toBe(403);

    const crossOrg = await requireApp().request(`/api/agents/${f.agentA}/claim-codes`, {
      method: 'POST',
      headers: { ...sessionHeaders(other, true), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'claim-create-other-org' }),
    });
    expect(crossOrg.status).toBe(403);
  });

  test('a new code revokes the previous active code', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const first = await issue(f.agentA, owner, 'claim-first-0001');
    const second = await issue(f.agentA, owner, 'claim-second-0001');

    const rows = (await requireDb()`
      select id, status from agent_claim_codes
      where agent_user_id = ${f.agentA}
      order by created_at, id
    `) as unknown as { id: string; status: string }[];
    expect(rows.find((row) => row.id === first.claim.id)?.status).toBe('revoked');
    expect(rows.find((row) => row.id === second.claim.id)?.status).toBe('active');

    const token = await agentToken(privateKey!, 'claim-subject-1');
    const stale = await confirm(first.code, token);
    expect(stale.status).toBe(409);
    expect(await errorMessage(stale)).toContain('revoked');

    const current = await confirm(second.code, token);
    expect(current.status).toBe(200);
  });

  test('confirm requires a machine-to-machine bearer token', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const issued = await issue(f.agentA, owner);
    const valid = await agentToken(privateKey!, 'claim-subject-2');

    const missing = await requireApp().request('/api/agent-claims/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: issued.code, deviceName: 'worker-a' }),
    });
    expect(missing.status).toBe(401);

    const malformed = await requireApp().request('/api/agent-claims/confirm', {
      method: 'POST',
      headers: {
        authorization: 'Basic abc',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: issued.code, deviceName: 'worker-a' }),
    });
    expect(malformed.status).toBe(401);

    const wrongKey = await generateKeyPair('RS256');
    const forged = await agentToken(wrongKey.privateKey, 'claim-subject-2');
    const forgedResponse = await confirm(issued.code, forged);
    expect(forgedResponse.status).toBe(401);

    const expired = await agentToken(privateKey!, 'claim-subject-2', {
      expiresAt: Math.floor(Date.now() / 1000) - 60,
    });
    expect((await confirm(issued.code, expired)).status).toBe(401);

    // A human-style token has a different client id; the verifier accepts it,
    // but the claim endpoint refuses to treat it as an Agent M2M token.
    const human = await agentToken(privateKey!, f.owner, {
      clientId: 'web-app',
      gty: 'authorization_code',
    });
    const humanResponse = await confirm(issued.code, human);
    expect(humanResponse.status).toBe(403);
    expect(await errorMessage(humanResponse)).toContain('M2M');

    expect((await confirm(issued.code, valid)).status).toBe(200);
  });

  test('valid claim creates an m2m binding, device, binding and open connection', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const issued = await issue(f.agentA, owner);
    const token = await agentToken(privateKey!, 'claim-subject-3');

    const response = await confirm(issued.code, token, {
      deviceName: 'worker-a',
      platform: 'linux',
    });
    expect(response.status).toBe(200);
    const claim = (await response.json()) as {
      claim: {
        agent: { id: string; displayName: string };
        claimCode: { id: string; usedAt: string };
        device: { id: string; name: string; status: string; platform: string | null };
        binding: { id: string; status: string; connectionGeneration: string };
        connection: { id: string; generation: string; closedAt: string | null };
      };
    };
    expect(claim.claim.agent.id).toBe(f.agentA);
    expect(claim.claim.agent.displayName).toBe('Worker A');
    expect(claim.claim.claimCode.id).toBe(issued.claim.id);
    expect(claim.claim.device.name).toBe('worker-a');
    expect(claim.claim.device.platform).toBe('linux');
    expect(claim.claim.device.status).toBe('active');
    expect(claim.claim.binding.status).toBe('active');
    expect(claim.claim.binding.connectionGeneration).toBe('1');
    expect(claim.claim.connection.generation).toBe('1');
    expect(claim.claim.connection.closedAt).toBeNull();

    const bindings = (await requireDb()`
      select user_id, issuer, subject, binding_type
      from identity_bindings
      where user_id = ${f.agentA}
    `) as unknown as {
      user_id: string;
      issuer: string;
      subject: string;
      binding_type: string;
    }[];
    expect(bindings).toEqual([
      {
        user_id: f.agentA,
        issuer: ISSUER,
        subject: 'claim-subject-3',
        binding_type: 'm2m_app',
      },
    ]);

    const codes = (await requireDb()`
      select status, used_at from agent_claim_codes where id = ${issued.claim.id}
    `) as unknown as { status: string; used_at: Date | null }[];
    expect(codes[0]?.status).toBe('used');
    expect(codes[0]?.used_at).not.toBeNull();

    const devices = (await requireDb()`
      select id, owner_user_id, status from devices where owner_user_id = ${f.agentA}
    `) as unknown as { id: string; owner_user_id: string; status: string }[];
    expect(devices).toEqual([
      { id: claim.claim.device.id, owner_user_id: f.agentA, status: 'active' },
    ]);

    const connections = (await requireDb()`
      select id, closed_at from connections where user_id = ${f.agentA}
    `) as unknown as { id: string; closed_at: Date | null }[];
    expect(connections).toEqual([{ id: claim.claim.connection.id, closed_at: null }]);
  });

  test('a used code cannot be redeemed a second time', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const issued = await issue(f.agentA, owner);
    const token = await agentToken(privateKey!, 'claim-subject-4');
    expect((await confirm(issued.code, token)).status).toBe(200);

    const replay = await confirm(issued.code, token);
    expect(replay.status).toBe(409);
    expect(await errorMessage(replay)).toContain('already used');

    const devices = (await requireDb()`
      select id from devices where owner_user_id = ${f.agentA}
    `) as unknown as { id: string }[];
    expect(devices).toHaveLength(1);
  });

  test('unknown, revoked and expired codes fail closed', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const token = await agentToken(privateKey!, 'claim-subject-5');

    const unknown = await confirm('wbc_unknown-code-value-000000000000', token);
    expect(unknown.status).toBe(401);
    const unknownBody = await unknown.text();
    expect(unknownBody).not.toContain('wbc_unknown-code-value-000000000000');

    const issued = await issue(f.agentA, owner);
    const revoke = await requireApp().request(
      `/api/agents/${f.agentA}/claim-codes/${issued.claim.id}`,
      { method: 'DELETE', headers: sessionHeaders(owner, true) },
    );
    expect(revoke.status).toBe(200);
    expect((await confirm(issued.code, token)).status).toBe(409);

    const again = await requireApp().request(
      `/api/agents/${f.agentA}/claim-codes/${issued.claim.id}`,
      { method: 'DELETE', headers: sessionHeaders(owner, true) },
    );
    expect(again.status).toBe(200);

    const expiring = await issue(f.agentA, owner, 'claim-expiry-0001', 60);
    await requireDb()`
      update agent_claim_codes
      set status = 'expired',
          created_at = now() - interval '2 minutes',
          expires_at = now() - interval '1 second',
          updated_at = now()
      where id = ${expiring.claim.id}
    `;
    const expired = await confirm(expiring.code, token);
    expect(expired.status).toBe(409);
    expect(await errorMessage(expired)).toContain('expired');
  });

  test('a subject already bound to another Agent is rejected', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const token = await agentToken(privateKey!, 'claim-shared-subject');

    const codeA = await issue(f.agentA, owner, 'claim-agent-a-0001');
    expect((await confirm(codeA.code, token)).status).toBe(200);

    const codeB = await issue(f.agentB, owner, 'claim-agent-b-0001');
    const conflict = await confirm(codeB.code, token);
    expect(conflict.status).toBe(409);
    expect(await errorMessage(conflict)).toContain('another Agent');

    const devices = (await requireDb()`
      select id from devices where owner_user_id = ${f.agentB}
    `) as unknown as { id: string }[];
    expect(devices).toHaveLength(0);
  });

  test('re-claiming rotates the subject and revokes the old device', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const firstToken = await agentToken(privateKey!, 'claim-subject-old');
    const first = await issue(f.agentA, owner, 'claim-rotate-0001');
    const firstClaim = await claimBody(await confirm(first.code, firstToken));

    const secondToken = await agentToken(privateKey!, 'claim-subject-new');
    const second = await issue(f.agentA, owner, 'claim-rotate-0002');
    const secondResponse = await confirm(second.code, secondToken);
    expect(secondResponse.status).toBe(200);
    const secondClaim = await claimBody(secondResponse);
    expect(secondClaim.claim.device.id).not.toBe(firstClaim.claim.device.id);

    const bindings = (await requireDb()`
      select subject, revoked_at from identity_bindings
      where user_id = ${f.agentA} and binding_type = 'm2m_app'
      order by created_at
    `) as unknown as { subject: string; revoked_at: Date | null }[];
    expect(bindings[0]?.subject).toBe('claim-subject-old');
    expect(bindings[0]?.revoked_at).not.toBeNull();
    expect(bindings[1]?.subject).toBe('claim-subject-new');
    expect(bindings[1]?.revoked_at).toBeNull();

    const devices = (await requireDb()`
      select id, status from devices where owner_user_id = ${f.agentA} order by created_at
    `) as unknown as { id: string; status: string }[];
    expect(devices).toEqual(
      expect.arrayContaining([
        { id: firstClaim.claim.device.id, status: 'revoked' },
        { id: secondClaim.claim.device.id, status: 'active' },
      ]),
    );

    const connections = (await requireDb()`
      select id, closed_at, closed_reason from connections
      where user_id = ${f.agentA} order by connected_at
    `) as unknown as { id: string; closed_at: Date | null; closed_reason: string | null }[];
    const oldConnection = connections.find(
      (row) => row.id === firstClaim.claim.connection.id,
    );
    expect(oldConnection?.closed_at).not.toBeNull();
    expect(oldConnection?.closed_reason).toBe('agent_reclaimed');

    // The old token no longer resolves to any active binding.
    expect(await mcpHttpStatus(firstToken)).toBe(403);

    // The new token belongs to the same Agent but the old device/connection
    // are revoked and closed, so they cannot be reused for another stream.
    const oldDevice = await requireApp().request(
      `/api/network/devices/${firstClaim.claim.device.id}/connections`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secondToken}`,
          'content-type': 'application/json',
        },
        body: '{}',
      },
    );
    expect(oldDevice.status).toBe(404);
    const oldStream = await requireApp().request(
      `/api/network/streams/inbox/events?deviceId=${firstClaim.claim.device.id}&connectionId=${firstClaim.claim.connection.id}`,
      { headers: { authorization: `Bearer ${secondToken}` } },
    );
    expect(oldStream.status).toBe(401);

    const freshCode = await issue(f.agentA, owner, 'claim-rotate-0003');
    const reuseOld = await confirm(freshCode.code, firstToken);
    expect(reuseOld.status).toBe(409);
    expect(await errorMessage(reuseOld)).toContain('already used');
  });

  test('network_me returns the newly claimed Agent user id', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const issued = await issue(f.agentA, owner);
    const token = await agentToken(privateKey!, 'claim-subject-me');
    expect((await confirm(issued.code, token)).status).toBe(200);

    const me = await mcpCall(token, 'network_me', {});
    expect(me.status).toBe(200);
    const payload = await me.json();
    const text = payload.result.content.find(
      (item: { type: string }) => item.type === 'text',
    ).text as string;
    expect(JSON.parse(text)).toMatchObject({
      user_id: f.agentA,
      kind: 'agent',
      name: 'Worker A',
    });
  });

  test('disable revokes the binding, device and code; restore needs a new subject', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const oldToken = await agentToken(privateKey!, 'claim-subject-disabled');
    const before = await issue(f.agentA, owner, 'claim-disable-0001');
    const claimed = await claimBody(await confirm(before.code, oldToken));
    const pending = await issue(f.agentA, owner, 'claim-disable-0002');

    const disable = await requireApp().request(`/api/agents/${f.agentA}/disable`, {
      method: 'POST',
      headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
      body: '{}',
    });
    expect(disable.status).toBe(200);

    const revoked = await confirm(pending.code, oldToken);
    expect(revoked.status).toBe(409);
    expect(await errorMessage(revoked)).toContain('revoked');

    const blocked = await requireApp().request(
      `/api/agents/${f.agentA}/claim-codes`,
      {
        method: 'POST',
        headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: 'claim-disabled-0001' }),
      },
    );
    expect(blocked.status).toBe(409);

    const bindings = (await requireDb()`
      select revoked_at from identity_bindings
      where user_id = ${f.agentA} and binding_type = 'm2m_app'
    `) as unknown as { revoked_at: Date | null }[];
    expect(bindings[0]?.revoked_at).not.toBeNull();
    const devices = (await requireDb()`
      select status from devices where owner_user_id = ${f.agentA}
    `) as unknown as { status: string }[];
    expect(devices[0]?.status).toBe('revoked');
    const connections = (await requireDb()`
      select closed_at from connections where user_id = ${f.agentA}
    `) as unknown as { closed_at: Date | null }[];
    expect(connections[0]?.closed_at).not.toBeNull();
    expect(typeof claimed.claim.connection.id).toBe('string');

    const restore = await requireApp().request(`/api/agents/${f.agentA}/restore`, {
      method: 'POST',
      headers: sessionHeaders(owner, true),
    });
    expect(restore.status).toBe(200);

    const fresh = await issue(f.agentA, owner, 'claim-restore-0001');
    const reuse = await confirm(fresh.code, oldToken);
    expect(reuse.status).toBe(409);
    expect(await errorMessage(reuse)).toContain('already used');

    const newToken = await agentToken(privateKey!, 'claim-subject-restored');
    expect((await confirm(fresh.code, newToken)).status).toBe(200);
    expect((await mcpCall(newToken, 'network_me', {})).status).toBe(200);
  });

  test('an archived Agent is terminal: no code, no claim', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const issued = await issue(f.agentA, owner, 'claim-archive-0001');

    const archive = await requireApp().request(`/api/agents/${f.agentA}/archive`, {
      method: 'POST',
      headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
      body: '{}',
    });
    expect(archive.status).toBe(200);

    const token = await agentToken(privateKey!, 'claim-subject-archived');
    const confirmArchived = await confirm(issued.code, token);
    expect(confirmArchived.status).toBe(409);

    const create = await requireApp().request(
      `/api/agents/${f.agentA}/claim-codes`,
      {
        method: 'POST',
        headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: 'claim-archived-0002' }),
      },
    );
    expect(create.status).toBe(409);
    expect(await errorMessage(create)).toContain('Archived');
  });

  test('concurrent confirmation consumes the code exactly once', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const issued = await issue(f.agentA, owner, 'claim-concurrent-0001');
    const token = await agentToken(privateKey!, 'claim-subject-concurrent');

    const [left, right] = await Promise.all([
      confirm(issued.code, token),
      confirm(issued.code, token),
    ]);
    const statuses = [left.status, right.status].sort();
    expect(statuses).toEqual([200, 409]);

    const bindings = (await requireDb()`
      select id from identity_bindings
      where user_id = ${f.agentA} and binding_type = 'm2m_app' and revoked_at is null
    `) as unknown as { id: string }[];
    expect(bindings).toHaveLength(1);
    const devices = (await requireDb()`
      select id from devices where owner_user_id = ${f.agentA}
    `) as unknown as { id: string }[];
    expect(devices).toHaveLength(1);
  });

  test('used codes cannot be revoked and claim codes are not leaked', async () => {
    const f = requireFixture();
    const owner = await session(f.owner);
    const issued = await issue(f.agentA, owner);
    const token = await agentToken(privateKey!, 'claim-subject-revoke');
    expect((await confirm(issued.code, token)).status).toBe(200);

    const revoke = await requireApp().request(
      `/api/agents/${f.agentA}/claim-codes/${issued.claim.id}`,
      { method: 'DELETE', headers: sessionHeaders(owner, true) },
    );
    expect(revoke.status).toBe(409);

    const audit = (await requireDb()`
      select metadata from audit_log
      where action = 'agent.claim_confirm' and object_id = ${f.agentA}
    `) as unknown as { metadata: Record<string, unknown> }[];
    expect(audit).toHaveLength(1);
    const serialized = JSON.stringify(audit[0]?.metadata);
    expect(serialized).not.toContain(issued.code);
    expect(serialized).not.toContain('code_hash');
  });
});

function requireDb(): Db {
  if (db === undefined) throw new Error('database is not initialized');
  return db;
}

function requireApp() {
  if (app === undefined) throw new Error('app is not initialized');
  return app;
}

function requireFixture(): Fixture {
  if (fixture === undefined) throw new Error('fixture is not initialized');
  return fixture;
}

async function session(
  userId: string,
  organizationId = ORG_ID,
): Promise<SessionFixture> {
  const sessionId = await seedSession(requireDb(), userId, organizationId);
  return { sessionId, csrf: `csrf-${userId.slice(0, 8)}` };
}

interface IssuedCode {
  readonly code: string;
  readonly claim: {
    readonly id: string;
    readonly agentId: string;
    readonly createdByUserId: string;
    readonly status: string;
    readonly expiresAt: string;
  };
}

async function issue(
  agentId: string,
  owner: SessionFixture,
  requestId = `claim-${crypto.randomUUID()}`,
  ttlSeconds?: number,
): Promise<IssuedCode> {
  const response = await requireApp().request(`/api/agents/${agentId}/claim-codes`, {
    method: 'POST',
    headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({
      requestId,
      ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
    }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    code: string;
    claimCode: IssuedCode['claim'];
  };
  return { code: body.code, claim: body.claimCode };
}

async function confirm(
  code: string,
  token: string,
  device: { readonly deviceName: string; readonly platform?: string } = {
    deviceName: 'worker-a',
  },
): Promise<Response> {
  return requireApp().request('/api/agent-claims/confirm', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      code,
      deviceName: device.deviceName,
      ...(device.platform === undefined ? {} : { platform: device.platform }),
    }),
  });
}

async function claimBody(response: Response): Promise<{
  claim: {
    agent: { id: string };
    device: { id: string };
    connection: { id: string };
  };
}> {
  expect(response.status).toBe(200);
  return (await response.json()) as {
    claim: {
      agent: { id: string };
      device: { id: string };
      connection: { id: string };
    };
  };
}

async function errorMessage(response: Response): Promise<string> {
  const body = (await response.json()) as { error?: { message?: string } };
  return body.error?.message ?? '';
}

async function agentToken(
  key: CryptoKey,
  subject: string,
  options: {
    readonly clientId?: string;
    readonly gty?: string;
    readonly expiresAt?: number;
    readonly organizationId?: string;
    readonly scopes?: readonly string[];
  } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    client_id: options.clientId ?? subject,
    organization_id: options.organizationId ?? ORG_ID,
    scope: (options.scopes ?? SESSION_SCOPES).join(' '),
    gty: options.gty ?? 'client_credentials',
  })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(ISSUER)
    .setAudience(RESOURCE)
    .setSubject(subject)
    .setIssuedAt(now)
    .setExpirationTime(options.expiresAt ?? now + 600)
    .sign(key);
}

/**
 * Uses the real `/mcp` endpoint (authenticator + identity store) through the
 * official client. Returns the tool result as JSON.
 */
async function mcpCall(
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Response> {
  if (http === undefined) throw new Error('test server is not initialized');
  const client = new Client(
    { name: 'claim-test-client', version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  try {
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${http.port}/mcp`),
        {
          requestInit: {
            headers: { authorization: `Bearer ${token}` },
          },
        },
      ),
    );
    const result = await client.callTool({ name, arguments: args });
    return Response.json({ result });
  } catch (error) {
    const status =
      typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      typeof (error as { status?: unknown }).status === 'number'
        ? (error as { status: number }).status
        : 500;
    return Response.json({ error: String(error) }, { status });
  } finally {
    await client.close();
  }
}

/** Auth runs before MCP handling, so an initialize POST exposes the status. */
async function mcpHttpStatus(token: string): Promise<number> {
  if (http === undefined) throw new Error('test server is not initialized');
  const response = await fetch(`http://127.0.0.1:${http.port}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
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
        clientInfo: { name: 'claim-test', version: '0.1.0' },
      },
    }),
  });
  return response.status;
}
