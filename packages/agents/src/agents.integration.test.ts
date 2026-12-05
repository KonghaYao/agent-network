import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createDb, runMigrations, type Db } from '@webots/db';
import type { AgentsService } from '@webots/agents';
import { AgentIdentityStore } from '../../../apps/server/src/mcp/agent-identity.ts';
import {
  buildTestApp,
  createAgentViaService,
  createService,
  expectAppError,
  ISSUER,
  ORG_ID,
  OTHER_ORG_ID,
  principal,
  seedAgentDeviceAndClaim,
  seedFixture,
  seedSession,
  sessionHeaders,
  type Fixture,
} from './agents.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_agents_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;
const REPO_ROOT = join(import.meta.dir, '../../..');
const PROVISION_CLI = join(REPO_ROOT, 'apps/server/src/cli/provision-agents.ts');
const MCP_ISSUER = ISSUER;

let db: Db | undefined;
let agents: AgentsService | undefined;
let app: ReturnType<typeof buildTestApp> | undefined;
let fixture: Fixture | undefined;

describeDb('agents lifecycle (real PostgreSQL)', () => {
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
    agents = createService(db);
    app = buildTestApp(db, agents);
  });

  afterAll(async () => {
    await db?.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await requireDb().unsafe(
      'truncate table users, organizations, event_streams, audit_log restart identity cascade',
    );
    fixture = await seedFixture(requireDb());
  });

  test('createAgent creates a local unclaimed Agent owned by the human without credentials', async () => {
    const f = requireFixture();
    const result = await requireAgents().createAgent(principal(f.owner), {
      requestId: 'agent-create-0001',
      name: '  Planner  ',
      description: 'Plans work',
      runtimeKind: 'logto_m2m',
      runtimeRef: 'pending-logto-app',
    });

    expect(result.replayed).toBe(false);
    expect(result.agent.displayName).toBe('Planner');
    expect(result.agent.status).toBe('active');
    expect(result.agent.myRole).toBe('owner');
    expect(result.agent.claimStatus).toBe('unclaimed');
    expect(result.agent.deviceCount).toBe(0);
    expect(result.agent.owner?.userId).toBe(f.owner);
    expect(result.agent.managers).toEqual([]);
    expect(result.agent.profile.description).toBe('Plans work');
    expect(result.agent.profile.runtimeKind).toBe('logto_m2m');

    const users = (await requireDb()`
      select kind, status, display_name from users where id = ${result.agent.id}
    `) as unknown as { kind: string; status: string; display_name: string }[];
    expect(users[0]).toMatchObject({
      kind: 'agent',
      status: 'active',
      display_name: 'Planner',
    });

    const profiles = (await requireDb()`
      select runtime_kind, runtime_ref from agent_profiles where user_id = ${result.agent.id}
    `) as unknown as { runtime_kind: string; runtime_ref: string | null }[];
    expect(profiles[0]).toEqual({
      runtime_kind: 'logto_m2m',
      runtime_ref: 'pending-logto-app',
    });

    const management = (await requireDb()`
      select role, status, granted_by
      from agent_managements
      where agent_user_id = ${result.agent.id} and status = 'active'
    `) as unknown as { role: string; status: string; granted_by: string }[];
    expect(management).toEqual([{ role: 'owner', status: 'active', granted_by: f.owner }]);

    const membership = (await requireDb()`
      select roles from organization_members
      where organization_id = ${ORG_ID} and user_id = ${result.agent.id}
    `) as unknown as { roles: string[] }[];
    expect(membership[0]?.roles).toEqual(['Agent']);

    const audit = (await requireDb()`
      select action, actor_user_id, metadata
      from audit_log
      where object_type = 'agent' and object_id = ${result.agent.id}
      order by id
    `) as unknown as {
      action: string;
      actor_user_id: string;
      metadata: Record<string, unknown>;
    }[];
    expect(audit[0]?.action).toBe('agent.create');
    expect(audit[0]?.actor_user_id).toBe(f.owner);
    expect(audit[0]?.metadata).toMatchObject({
      after: { name: 'Planner', description: 'Plans work' },
    });

    const serialized = JSON.stringify(result).toLowerCase();
    for (const forbidden of ['token', 'secret', 'password', 'code_hash']) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  test('createAgent is idempotent and concurrent, and rejects a reused key with different input', async () => {
    const f = requireFixture();
    const requestId = 'agent-create-concurrent';
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        requireAgents().createAgent(principal(f.owner), {
          requestId,
          name: 'Concurrent Agent',
        }),
      ),
    );

    const ids = new Set(results.map((result) => result.agent.id));
    expect(ids.size).toBe(1);
    expect(results.filter((result) => result.replayed === false)).toHaveLength(1);

    const created = results[0]!.agent.id;
    const counts = (await requireDb()`
      select
        (select count(*)::int from users where id = ${created}) as users,
        (select count(*)::int from agent_managements
          where agent_user_id = ${created} and role = 'owner' and status = 'active') as owners
    `) as unknown as { users: number; owners: number }[];
    expect(counts[0]).toEqual({ users: 1, owners: 1 });

    const replay = await requireAgents().createAgent(principal(f.owner), {
      requestId,
      name: 'Concurrent Agent',
    });
    expect(replay.replayed).toBe(true);
    expect(replay.agent.id).toBe(created);

    await expectAppError(
      requireAgents().createAgent(principal(f.owner), {
        requestId,
        name: 'Different Agent',
      }),
      'CONFLICT',
    );
  });

  test('list and get enforce owner/manager/self visibility across organizations', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Visible Agent',
      'agent-create-visible',
    );

    const ownerList = await requireAgents().listAgents(principal(f.owner));
    expect(ownerList.map((agent) => agent.id)).toEqual([agentId]);
    expect(ownerList[0]?.myRole).toBe('owner');

    const ownerOnly = await requireAgents().listAgents(principal(f.owner), {
      scope: 'owner',
    });
    expect(ownerOnly).toHaveLength(1);
    const managerOnlyBefore = await requireAgents().listAgents(principal(f.owner), {
      scope: 'manager',
    });
    expect(managerOnlyBefore).toHaveLength(0);

    await expectAppError(requireAgents().getAgent(principal(f.manager), agentId), 'FORBIDDEN');
    await expectAppError(
      requireAgents().getAgent(principal(f.outsider), agentId),
      'FORBIDDEN',
    );
    await expectAppError(
      requireAgents().getAgent(principal(f.other, 'human', OTHER_ORG_ID), agentId),
      'NOT_FOUND',
    );
    expect(
      await requireAgents().listAgents(principal(f.other, 'human', OTHER_ORG_ID)),
    ).toEqual([]);

    await requireAgents().delegateManager(principal(f.owner), agentId, {
      requestId: 'agent-delegate-visible',
      managerUserId: f.manager,
    });
    const managerList = await requireAgents().listAgents(principal(f.manager));
    expect(managerList.map((agent) => agent.id)).toEqual([agentId]);
    expect(managerList[0]?.myRole).toBe('manager');

    const self = await requireAgents().getAgent(principal(f.agentA, 'agent'), f.agentA);
    expect(self.myRole).toBe('self');
    expect(self.owner).toBeNull();
    expect(self.managers).toEqual([]);
    expect(self.deviceCount).toBeNull();
    await expectAppError(
      requireAgents().getAgent(principal(f.agentA, 'agent'), agentId),
      'NOT_FOUND',
    );
  });

  test('configureAgent updates owner and manager fields and records before/after audit', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Planner',
      'agent-configure-create',
    );

    const configured = await requireAgents().configureAgent(
      principal(f.owner),
      agentId,
      {
        requestId: 'agent-configure-owner',
        name: 'Planner Renamed',
        description: 'Owns the roadmap',
        avatarUrl: 'https://example.test/avatar.png',
        runtimeKind: 'logto_m2m',
        runtimeRef: 'runtime-ref-1',
      },
    );
    expect(configured.replayed).toBe(false);
    expect(configured.agent.displayName).toBe('Planner Renamed');
    expect(configured.agent.avatarUrl).toBe('https://example.test/avatar.png');
    expect(configured.agent.description).toBe('Owns the roadmap');
    expect(configured.agent.profile.runtimeRef).toBe('runtime-ref-1');

    await requireAgents().delegateManager(principal(f.owner), agentId, {
      requestId: 'agent-configure-delegate',
      managerUserId: f.manager,
    });
    const byManager = await requireAgents().configureAgent(
      principal(f.manager),
      agentId,
      {
        requestId: 'agent-configure-manager',
        description: 'Managed description',
      },
    );
    expect(byManager.agent.description).toBe('Managed description');
    expect(byManager.agent.myRole).toBe('manager');

    const audit = (await requireDb()`
      select action, actor_user_id, metadata
      from audit_log
      where object_type = 'agent' and object_id = ${agentId} and action = 'agent.configure'
      order by id
    `) as unknown as {
      action: string;
      actor_user_id: string;
      metadata: {
        requestId: string;
        before: Record<string, unknown>;
        after: Record<string, unknown>;
      };
    }[];
    expect(audit).toHaveLength(2);
    expect(audit[0]?.actor_user_id).toBe(f.owner);
    expect(audit[0]?.metadata.before).toMatchObject({ name: 'Planner' });
    expect(audit[0]?.metadata.after).toMatchObject({ name: 'Planner Renamed' });
    expect(audit[1]?.actor_user_id).toBe(f.manager);
    expect(audit[1]?.metadata.before).toMatchObject({ description: 'Owns the roadmap' });
    expect(audit[1]?.metadata.after).toMatchObject({ description: 'Managed description' });

    await expectAppError(
      requireAgents().configureAgent(principal(f.outsider), agentId, {
        requestId: 'agent-configure-outsider',
        name: 'Nope',
      }),
      'FORBIDDEN',
    );
  });

  test('configureAgent is idempotent and concurrent and rejects reused request ids', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Idempotent Configure',
      'agent-configure-idem-create',
    );

    const requestId = 'agent-configure-idem';
    const first = await requireAgents().configureAgent(principal(f.owner), agentId, {
      requestId,
      name: 'Configured Once',
    });
    const replay = await requireAgents().configureAgent(principal(f.owner), agentId, {
      requestId,
      name: 'Configured Once',
    });
    expect(replay.replayed).toBe(true);
    expect(first.agent.id).toBe(replay.agent.id);
    expect(replay.agent.displayName).toBe('Configured Once');

    await expectAppError(
      requireAgents().configureAgent(principal(f.owner), agentId, {
        requestId,
        name: 'Different Name',
      }),
      'CONFLICT',
    );

    const concurrentRequest = 'agent-configure-concurrent';
    const concurrent = await Promise.all(
      Array.from({ length: 6 }, () =>
        requireAgents().configureAgent(principal(f.owner), agentId, {
          requestId: concurrentRequest,
          description: 'Concurrent description',
        }),
      ),
    );
    for (const result of concurrent) {
      expect(result.agent.description).toBe('Concurrent description');
    }
    const audits = (await requireDb()`
      select id from audit_log
      where object_type = 'agent'
        and object_id = ${agentId}
        and action = 'agent.configure'
        and metadata->>'requestId' = ${concurrentRequest}
    `) as unknown as { id: string }[];
    expect(audits).toHaveLength(1);
  });

  test('delegateManager is owner-only, validates the target and is unique under concurrency', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Delegated Agent',
      'agent-delegate-create',
    );

    const [first, second] = await Promise.all([
      requireAgents().delegateManager(principal(f.owner), agentId, {
        requestId: 'agent-delegate-first',
        managerUserId: f.manager,
      }),
      requireAgents().delegateManager(principal(f.owner), agentId, {
        requestId: 'agent-delegate-second',
        managerUserId: f.manager,
      }),
    ]);
    expect(first.manager.userId).toBe(f.manager);
    expect(second.manager.userId).toBe(f.manager);

    const managers = (await requireDb()`
      select count(*)::int as count
      from agent_managements
      where agent_user_id = ${agentId} and role = 'manager' and status = 'active'
    `) as unknown as { count: number }[];
    expect(managers[0]?.count).toBe(1);

    await expectAppError(
      requireAgents().delegateManager(principal(f.owner), agentId, {
        requestId: 'agent-delegate-self',
        managerUserId: f.owner,
      }),
      'CONFLICT',
    );
    await expectAppError(
      requireAgents().delegateManager(principal(f.manager), agentId, {
        requestId: 'agent-delegate-by-manager',
        managerUserId: f.outsider,
      }),
      'FORBIDDEN',
    );
    await expectAppError(
      requireAgents().delegateManager(principal(f.owner), agentId, {
        requestId: 'agent-delegate-agent-target',
        managerUserId: f.agentB,
      }),
      'TARGET_INVALID',
    );
    await expectAppError(
      requireAgents().delegateManager(principal(f.owner), agentId, {
        requestId: 'agent-delegate-other-org',
        managerUserId: f.other,
      }),
      'TARGET_INVALID',
    );
  });

  test('manager can read, configure and disable but cannot delegate, restore, archive or remove', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Manager Bounds',
      'agent-manager-bounds-create',
    );
    await requireAgents().delegateManager(principal(f.owner), agentId, {
      requestId: 'agent-manager-bounds-delegate',
      managerUserId: f.manager,
    });

    const view = await requireAgents().getAgent(principal(f.manager), agentId);
    expect(view.myRole).toBe('manager');

    const configured = await requireAgents().configureAgent(
      principal(f.manager),
      agentId,
      { requestId: 'agent-manager-bounds-configure', name: 'Configured By Manager' },
    );
    expect(configured.agent.displayName).toBe('Configured By Manager');

    await expectAppError(
      requireAgents().delegateManager(principal(f.manager), agentId, {
        requestId: 'agent-manager-bounds-delegate-nope',
        managerUserId: f.outsider,
      }),
      'FORBIDDEN',
    );
    await expectAppError(
      requireAgents().restoreAgent(principal(f.manager), agentId),
      'FORBIDDEN',
    );
    await expectAppError(
      requireAgents().archiveAgent(principal(f.manager), agentId),
      'FORBIDDEN',
    );
    await expectAppError(
      requireAgents().removeManager(principal(f.manager), agentId, f.manager),
      'FORBIDDEN',
    );

    const disabled = await requireAgents().disableAgent(principal(f.manager), agentId, {
      reason: 'manager maintenance',
    });
    expect(disabled.changed).toBe(true);
    expect(disabled.agent.status).toBe('disabled');
  });

  test('removeManager revokes access and the owner can never be removed', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Removable Manager',
      'agent-remove-create',
    );
    await requireAgents().delegateManager(principal(f.owner), agentId, {
      requestId: 'agent-remove-delegate',
      managerUserId: f.manager,
    });

    await expectAppError(
      requireAgents().removeManager(principal(f.manager), agentId, f.manager),
      'FORBIDDEN',
    );
    await expectAppError(
      requireAgents().removeManager(principal(f.owner), agentId, f.owner),
      'CONFLICT',
    );
    await expectAppError(
      requireAgents().removeManager(principal(f.owner), agentId, f.outsider),
      'NOT_FOUND',
    );

    const removed = await requireAgents().removeManager(
      principal(f.owner),
      agentId,
      f.manager,
    );
    expect(removed).toEqual({ removed: true, managerUserId: f.manager });
    await expectAppError(requireAgents().getAgent(principal(f.manager), agentId), 'FORBIDDEN');

    const audit = (await requireDb()`
      select action from audit_log
      where object_type = 'agent'
        and object_id = ${agentId}
        and action = 'agent.manager_remove'
    `) as unknown as { action: string }[];
    expect(audit).toHaveLength(1);
  });

  test('disableAgent revokes identity bindings, devices, connections and pending claim codes', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Disable Agent',
      'agent-disable-create',
    );
    const seeded = await seedAgentDeviceAndClaim(
      requireDb(),
      agentId,
      f.owner,
      'agent-disable-subject',
    );

    const disabled = await requireAgents().disableAgent(principal(f.owner), agentId, {
      reason: 'security incident',
    });
    expect(disabled.changed).toBe(true);
    expect(disabled.agent.status).toBe('disabled');
    expect(disabled.agent.claimStatus).toBe('unclaimed');
    expect(disabled.revoked).toEqual({
      identityBindings: 1,
      devices: 1,
      deviceBindings: 1,
      connections: 1,
      claimCodes: 1,
    });

    const rows = (await requireDb()`
      select
        u.status as user_status,
        (select count(*)::int from identity_bindings
          where user_id = ${agentId} and revoked_at is not null) as revoked_bindings,
        (select count(*)::int from devices
          where id = ${seeded.deviceId} and status = 'revoked') as revoked_devices,
        (select count(*)::int from device_bindings
          where id = ${seeded.bindingId} and status = 'revoked') as revoked_device_bindings,
        (select count(*)::int from connections
          where id = ${seeded.connectionId} and closed_at is not null) as closed_connections,
        (select count(*)::int from agent_claim_codes
          where id = ${seeded.claimCodeId} and status = 'revoked') as revoked_claims
      from users u where u.id = ${agentId}
    `) as unknown as {
      user_status: string;
      revoked_bindings: number;
      revoked_devices: number;
      revoked_device_bindings: number;
      closed_connections: number;
      revoked_claims: number;
    }[];
    expect(rows[0]).toEqual({
      user_status: 'disabled',
      revoked_bindings: 1,
      revoked_devices: 1,
      revoked_device_bindings: 1,
      closed_connections: 1,
      revoked_claims: 1,
    });

    const store = new AgentIdentityStore(requireDb());
    const resolution = await store.resolve({
      issuer: MCP_ISSUER,
      subject: 'agent-disable-subject',
      organizationId: ORG_ID,
      scopes: ['network:read'],
    });
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) expect(resolution.failure).toBe('revoked_binding');

    const again = await requireAgents().disableAgent(principal(f.owner), agentId);
    expect(again.changed).toBe(false);
    expect(again.agent.status).toBe('disabled');
  });

  test('restoreAgent reactivates the local user but requires a new claim subject', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Restore Agent',
      'agent-restore-create',
    );
    await seedAgentDeviceAndClaim(requireDb(), agentId, f.owner, 'agent-restore-old');
    await requireAgents().delegateManager(principal(f.owner), agentId, {
      requestId: 'agent-restore-delegate',
      managerUserId: f.manager,
    });
    await requireAgents().disableAgent(principal(f.owner), agentId);

    await expectAppError(
      requireAgents().restoreAgent(principal(f.manager), agentId),
      'FORBIDDEN',
    );

    const restored = await requireAgents().restoreAgent(principal(f.owner), agentId);
    expect(restored.changed).toBe(true);
    expect(restored.agent.status).toBe('active');
    expect(restored.requiresClaim).toBe(true);
    expect(restored.agent.claimStatus).toBe('unclaimed');

    const store = new AgentIdentityStore(requireDb());
    const oldToken = await store.resolve({
      issuer: MCP_ISSUER,
      subject: 'agent-restore-old',
      organizationId: ORG_ID,
      scopes: ['network:read'],
    });
    expect(oldToken.ok).toBe(false);
    if (!oldToken.ok) expect(oldToken.failure).toBe('revoked_binding');

    await requireDb()`
      insert into identity_bindings (user_id, issuer, subject, binding_type, last_seen_at)
      values (${agentId}, ${MCP_ISSUER}, 'agent-restore-new', 'm2m_app', now())
    `;
    const newToken = await store.resolve({
      issuer: MCP_ISSUER,
      subject: 'agent-restore-new',
      organizationId: ORG_ID,
      scopes: ['network:read'],
    });
    expect(newToken.ok).toBe(true);
    const claimed = await requireAgents().getAgent(principal(f.owner), agentId);
    expect(claimed.claimStatus).toBe('claimed');
  });

  test('archiveAgent is terminal, keeps management history and rejects every mutation', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Archive Agent',
      'agent-archive-create',
    );
    const seeded = await seedAgentDeviceAndClaim(
      requireDb(),
      agentId,
      f.owner,
      'agent-archive-subject',
    );
    expect(seeded.claimCodeId).toHaveLength(36);
    await requireAgents().delegateManager(principal(f.owner), agentId, {
      requestId: 'agent-archive-delegate',
      managerUserId: f.manager,
    });

    await expectAppError(
      requireAgents().archiveAgent(principal(f.manager), agentId),
      'FORBIDDEN',
    );

    const archived = await requireAgents().archiveAgent(principal(f.owner), agentId, {
      reason: 'retired',
    });
    expect(archived.changed).toBe(true);
    expect(archived.agent.status).toBe('archived');
    expect(archived.agent.archivedAt).not.toBeNull();
    expect(archived.agent.owner?.userId).toBe(f.owner);
    expect(archived.agent.managers.map((manager) => manager.userId)).toEqual([f.manager]);
    expect(archived.revoked).toEqual({
      identityBindings: 1,
      devices: 1,
      deviceBindings: 1,
      connections: 1,
      claimCodes: 1,
    });

    const profile = (await requireDb()`
      select archived_at from agent_profiles where user_id = ${agentId}
    `) as unknown as { archived_at: Date | null }[];
    expect(profile[0]?.archived_at).not.toBeNull();

    const store = new AgentIdentityStore(requireDb());
    const resolution = await store.resolve({
      issuer: MCP_ISSUER,
      subject: 'agent-archive-subject',
      organizationId: ORG_ID,
      scopes: ['network:read'],
    });
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) expect(resolution.failure).toBe('revoked_binding');

    const visible = await requireAgents().getAgent(principal(f.owner), agentId);
    expect(visible.status).toBe('archived');
    const filtered = await requireAgents().listAgents(principal(f.owner), {
      includeArchived: false,
    });
    expect(filtered.map((agent) => agent.id)).not.toContain(agentId);
    const all = await requireAgents().listAgents(principal(f.owner));
    expect(all.map((agent) => agent.id)).toContain(agentId);

    await expectAppError(
      requireAgents().archiveAgent(principal(f.owner), agentId),
      'CONFLICT',
    );
    await expectAppError(
      requireAgents().restoreAgent(principal(f.owner), agentId),
      'CONFLICT',
    );
    await expectAppError(
      requireAgents().disableAgent(principal(f.owner), agentId),
      'CONFLICT',
    );
    await expectAppError(
      requireAgents().configureAgent(principal(f.owner), agentId, {
        requestId: 'agent-archive-configure',
        name: 'Nope',
      }),
      'CONFLICT',
    );
  });

  test('archiving never changes message, task or file authors', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Historical Author',
      'agent-author-create',
    );

    const projectId = crypto.randomUUID();
    const roomId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const fileId = crypto.randomUUID();

    await requireDb().begin(async (tx) => {
      await tx`
        insert into projects (id, organization_id, name, status, created_by)
        values (${projectId}, ${ORG_ID}, 'Author project', 'active', ${f.owner})
      `;
      await tx`
        insert into project_members (project_id, user_id, role, invited_by)
        values (${projectId}, ${f.owner}, 'owner', ${f.owner})
      `;
      await tx`
        insert into rooms (id, organization_id, kind, title, created_by)
        values (${roomId}, ${ORG_ID}, 'group', 'Author room', ${f.owner})
      `;
      await tx`
        insert into messages (
          id, room_id, sender_user_id, room_seq, client_message_id, content_hash, body
        ) values (
          ${messageId}, ${roomId}, ${agentId}, 1, 'author-message-1', ${'c'.repeat(64)},
          'authored by the Agent'
        )
      `;
      await tx`
        insert into tasks (id, project_id, title, created_by, sort_key)
        values (${taskId}, ${projectId}, 'Authored task', ${agentId}, '00000000000000000001')
      `;
      await tx`
        insert into file_spaces (
          id, organization_id, project_id, purpose, acd_space_id, template,
          status, request_key, ready_at
        ) values (
          ${spaceId}, ${ORG_ID}, ${projectId}, 'library', 'acd-author-space',
          array['Research'], 'ready', 'author-space-key', now()
        )
      `;
      await tx`
        insert into file_refs (
          id, space_id, acd_file_id, acd_version_id, path, name, mime_type,
          size_bytes, author_user_id, version_seq, sha256
        ) values (
          ${fileId}, ${spaceId}, 'acd-file', 'acd-version', '/author.txt', 'author.txt',
          'text/plain', 12, ${agentId}, 1, ${'d'.repeat(64)}
        )
      `;
    });

    await requireAgents().archiveAgent(principal(f.owner), agentId);

    const rows = (await requireDb()`
      select
        (select sender_user_id from messages where id = ${messageId}) as message_author,
        (select created_by from tasks where id = ${taskId}) as task_author,
        (select author_user_id from file_refs where id = ${fileId}) as file_author,
        (select display_name from users where id = ${agentId}) as agent_name
    `) as unknown as {
      message_author: string;
      task_author: string;
      file_author: string;
      agent_name: string;
    }[];
    expect(rows[0]).toEqual({
      message_author: agentId,
      task_author: agentId,
      file_author: agentId,
      agent_name: 'Historical Author',
    });
  });

  test('HTTP create/list/audit routes enforce session, CSRF and idempotent replay', async () => {
    const f = requireFixture();
    const session = { sessionId: await seedSession(requireDb(), f.owner, ORG_ID), csrf: 'csrf-owner' };

    const unauthenticated = await requireApp().request('/api/agents');
    expect(unauthenticated.status).toBe(401);

    const noCsrf = await requireApp().request('/api/agents', {
      method: 'POST',
      headers: { ...sessionHeaders(session), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'http-agent-create-1', name: 'HTTP Agent' }),
    });
    expect(noCsrf.status).toBe(403);

    const created = await requireApp().request('/api/agents', {
      method: 'POST',
      headers: { ...sessionHeaders(session, true), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'http-agent-create-1', name: 'HTTP Agent' }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      agent: { id: string; displayName: string };
      replayed: boolean;
    };
    expect(createdBody.replayed).toBe(false);
    expect(createdBody.agent.displayName).toBe('HTTP Agent');

    const replay = await requireApp().request('/api/agents', {
      method: 'POST',
      headers: { ...sessionHeaders(session, true), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'http-agent-create-1', name: 'HTTP Agent' }),
    });
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as { agent: { id: string }; replayed: boolean };
    expect(replayBody.replayed).toBe(true);
    expect(replayBody.agent.id).toBe(createdBody.agent.id);

    const list = await requireApp().request('/api/agents', {
      headers: sessionHeaders(session),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { agents: { id: string }[] };
    expect(listBody.agents.map((agent) => agent.id)).toEqual([createdBody.agent.id]);

    const invalidScope = await requireApp().request('/api/agents?scope=nope', {
      headers: sessionHeaders(session),
    });
    expect(invalidScope.status).toBe(400);

    const audit = await requireApp().request(
      `/api/agents/${createdBody.agent.id}/audit`,
      { headers: sessionHeaders(session) },
    );
    expect(audit.status).toBe(200);
    const auditBody = (await audit.json()) as { audit: { action: string }[] };
    expect(auditBody.audit.map((entry) => entry.action)).toContain('agent.create');
  });

  test('HTTP manager authority and cross-organization isolation map to 403/404', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'HTTP Managed Agent',
      'http-managed-create',
    );
    const owner = { sessionId: await seedSession(requireDb(), f.owner, ORG_ID), csrf: 'csrf-owner-2' };
    const manager = {
      sessionId: await seedSession(requireDb(), f.manager, ORG_ID),
      csrf: 'csrf-manager-2',
    };
    const outsider = {
      sessionId: await seedSession(requireDb(), f.outsider, ORG_ID),
      csrf: 'csrf-outsider-2',
    };
    const other = {
      sessionId: await seedSession(requireDb(), f.other, OTHER_ORG_ID),
      csrf: 'csrf-other-2',
    };

    const delegated = await requireApp().request(
      `/api/agents/${agentId}/managers`,
      {
        method: 'POST',
        headers: { ...sessionHeaders(owner, true), 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: 'http-delegate-manager',
          managerUserId: f.manager,
        }),
      },
    );
    expect(delegated.status).toBe(201);

    const managerGet = await requireApp().request(`/api/agents/${agentId}`, {
      headers: sessionHeaders(manager),
    });
    expect(managerGet.status).toBe(200);
    const managerBody = (await managerGet.json()) as { agent: { myRole: string } };
    expect(managerBody.agent.myRole).toBe('manager');

    const noCsrfConfigure = await requireApp().request(`/api/agents/${agentId}`, {
      method: 'PATCH',
      headers: { ...sessionHeaders(manager), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'http-manager-configure', name: 'No CSRF' }),
    });
    expect(noCsrfConfigure.status).toBe(403);

    const managerConfigure = await requireApp().request(`/api/agents/${agentId}`, {
      method: 'PATCH',
      headers: { ...sessionHeaders(manager, true), 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'http-manager-configure', name: 'Manager Configured' }),
    });
    expect(managerConfigure.status).toBe(200);

    const managerArchive = await requireApp().request(
      `/api/agents/${agentId}/archive`,
      {
        method: 'POST',
        headers: sessionHeaders(manager, true),
      },
    );
    expect(managerArchive.status).toBe(403);

    const outsiderGet = await requireApp().request(`/api/agents/${agentId}`, {
      headers: sessionHeaders(outsider),
    });
    expect(outsiderGet.status).toBe(403);

    const otherGet = await requireApp().request(`/api/agents/${agentId}`, {
      headers: sessionHeaders(other),
    });
    expect(otherGet.status).toBe(404);

    const managerList = await requireApp().request('/api/agents', {
      headers: sessionHeaders(manager),
    });
    expect(managerList.status).toBe(200);
    const managerListBody = (await managerList.json()) as { agents: { id: string }[] };
    expect(managerListBody.agents.map((agent) => agent.id)).toEqual([agentId]);
  });

  test('HTTP disable, restore and archive follow the state machine', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'HTTP Lifecycle Agent',
      'http-lifecycle-create',
    );
    const owner = { sessionId: await seedSession(requireDb(), f.owner, ORG_ID), csrf: 'csrf-owner-3' };

    const noCsrf = await requireApp().request(`/api/agents/${agentId}/disable`, {
      method: 'POST',
      headers: sessionHeaders(owner),
    });
    expect(noCsrf.status).toBe(403);

    const disabled = await requireApp().request(`/api/agents/${agentId}/disable`, {
      method: 'POST',
      headers: sessionHeaders(owner, true),
      body: JSON.stringify({ reason: 'http test' }),
    });
    expect(disabled.status).toBe(200);
    const disabledBody = (await disabled.json()) as {
      changed: boolean;
      agent: { status: string };
    };
    expect(disabledBody.changed).toBe(true);
    expect(disabledBody.agent.status).toBe('disabled');

    const restored = await requireApp().request(`/api/agents/${agentId}/restore`, {
      method: 'POST',
      headers: sessionHeaders(owner, true),
    });
    expect(restored.status).toBe(200);
    const restoredBody = (await restored.json()) as {
      requiresClaim: boolean;
      agent: { status: string };
    };
    expect(restoredBody.agent.status).toBe('active');
    expect(restoredBody.requiresClaim).toBe(true);

    const archived = await requireApp().request(`/api/agents/${agentId}/archive`, {
      method: 'POST',
      headers: sessionHeaders(owner, true),
    });
    expect(archived.status).toBe(200);
    const archivedBody = (await archived.json()) as { agent: { status: string } };
    expect(archivedBody.agent.status).toBe('archived');

    const archivedAgain = await requireApp().request(`/api/agents/${agentId}/archive`, {
      method: 'POST',
      headers: sessionHeaders(owner, true),
    });
    expect(archivedAgain.status).toBe(409);

    const restoreArchived = await requireApp().request(`/api/agents/${agentId}/restore`, {
      method: 'POST',
      headers: sessionHeaders(owner, true),
    });
    expect(restoreArchived.status).toBe(409);

    const hidden = await requireApp().request('/api/agents?includeArchived=false', {
      headers: sessionHeaders(owner),
    });
    const hiddenBody = (await hidden.json()) as { agents: { id: string }[] };
    expect(hiddenBody.agents.map((agent) => agent.id)).not.toContain(agentId);
  });

  test('audit reads show actors and before/after without secrets', async () => {
    const f = requireFixture();
    const agentId = await createAgentViaService(
      requireAgents(),
      f.owner,
      'Audit Agent',
      'agent-audit-create',
    );
    await requireAgents().configureAgent(principal(f.owner), agentId, {
      requestId: 'agent-audit-configure',
      name: 'Audit Agent Renamed',
    });
    await requireAgents().delegateManager(principal(f.owner), agentId, {
      requestId: 'agent-audit-delegate',
      managerUserId: f.manager,
    });
    await requireAgents().disableAgent(principal(f.owner), agentId);

    const audit = await requireAgents().listAgentAudit(principal(f.owner), agentId);
    expect(audit.map((entry) => entry.action)).toEqual(
      expect.arrayContaining([
        'agent.create',
        'agent.configure',
        'agent.manager_delegate',
        'agent.disable',
      ]),
    );
    for (const entry of audit) {
      expect(entry.actorUserId).toBe(f.owner);
      expect(entry.result).toBe('success');
      const serialized = JSON.stringify(entry.metadata).toLowerCase();
      for (const forbidden of ['token', 'secret', 'password']) {
        expect(serialized).not.toContain(forbidden);
      }
    }

    await expectAppError(
      requireAgents().listAgentAudit(principal(f.outsider), agentId),
      'FORBIDDEN',
    );
  });

  test('provisioning backfills Worker A/B owners idempotently and leaves Coordinator management alone', async () => {
    const f = requireFixture();
    await requireDb()`
      insert into identity_bindings (user_id, issuer, subject, binding_type, last_seen_at)
      values
        (${f.agentA}, ${MCP_ISSUER}, 'agent-app-a', 'm2m_app', now()),
        (${f.agentB}, ${MCP_ISSUER}, 'agent-app-b', 'm2m_app', now())
    `;

    const coordinatorId = crypto.randomUUID();
    await requireDb().begin(async (tx) => {
      await tx`
        insert into users (id, kind, display_name, status, default_organization_id)
        values (${coordinatorId}, 'agent', 'Coordinator', 'active', ${ORG_ID})
      `;
      await tx`
        insert into organization_members (organization_id, user_id, roles, status, synced_at)
        values (${ORG_ID}, ${coordinatorId}, array['Agent'], 'active', now())
      `;
      await tx`
        insert into agent_profiles (user_id, runtime_kind, runtime_ref, capabilities)
        values (${coordinatorId}, 'coordinator_swarm', 'coordinator-app', '{}'::jsonb)
      `;
      await tx`
        insert into agent_managements (
          agent_user_id, manager_user_id, role, status, granted_by
        ) values (
          ${coordinatorId}, ${f.manager}, 'owner', 'active', ${f.manager}
        )
      `;
    });

    const first = await runProvisioning();
    expect(first.code).toBe(0);
    const firstBody = JSON.parse(first.stdout) as {
      ok: boolean;
      owner_user_id: string;
      agents: { user_id: string; owner_user_id: string; owner_action: string }[];
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.owner_user_id).toBe(f.owner);
    expect(firstBody.agents).toHaveLength(2);
    for (const agent of firstBody.agents) {
      expect(agent.owner_user_id).toBe(f.owner);
      expect(agent.owner_action).toBe('created');
    }
    expect(first.stdout.toLowerCase()).not.toContain('token');
    expect(first.stdout.toLowerCase()).not.toContain('secret');

    const afterFirst = (await requireDb()`
      select agent_user_id, manager_user_id, count(*)::int as count
      from agent_managements
      where role = 'owner' and status = 'active'
        and agent_user_id in (${f.agentA}, ${f.agentB}, ${coordinatorId})
      group by agent_user_id, manager_user_id
      order by agent_user_id
    `) as unknown as { agent_user_id: string; manager_user_id: string; count: number }[];
    expect(afterFirst).toHaveLength(3);
    for (const row of afterFirst) {
      expect(row.count).toBe(1);
      if (row.agent_user_id === coordinatorId) {
        expect(row.manager_user_id).toBe(f.manager);
      } else {
        expect(row.manager_user_id).toBe(f.owner);
      }
    }

    const second = await runProvisioning();
    expect(second.code).toBe(0);
    const secondBody = JSON.parse(second.stdout) as {
      agents: { owner_user_id: string; owner_action: string }[];
    };
    for (const agent of secondBody.agents) {
      expect(agent.owner_user_id).toBe(f.owner);
      expect(agent.owner_action).toBe('unchanged');
    }

    const counts = (await requireDb()`
      select manager_user_id, count(*)::int as count
      from agent_managements
      where role = 'owner' and status = 'active'
        and agent_user_id in (${f.agentA}, ${f.agentB})
      group by manager_user_id
    `) as unknown as { manager_user_id: string; count: number }[];
    expect(counts).toEqual([{ manager_user_id: f.owner, count: 2 }]);

    const coordinatorOwner = (await requireDb()`
      select manager_user_id from agent_managements
      where agent_user_id = ${coordinatorId} and role = 'owner' and status = 'active'
    `) as unknown as { manager_user_id: string }[];
    expect(coordinatorOwner).toEqual([{ manager_user_id: f.manager }]);

    const visible = await requireAgents().listAgents(principal(f.owner));
    expect(visible.map((agent) => agent.id)).toEqual(
      expect.arrayContaining([f.agentA, f.agentB]),
    );
    for (const agent of visible) {
      if (agent.id === f.agentA || agent.id === f.agentB) {
        expect(agent.myRole).toBe('owner');
        expect(agent.owner?.userId).toBe(f.owner);
      }
    }
  });
});

function requireDb(): Db {
  if (db === undefined) throw new Error('test database is not ready');
  return db;
}

function requireAgents(): AgentsService {
  if (agents === undefined) throw new Error('agents service is not ready');
  return agents;
}

function requireApp(): ReturnType<typeof buildTestApp> {
  if (app === undefined) throw new Error('test app is not ready');
  return app;
}

function requireFixture(): Fixture {
  if (fixture === undefined) throw new Error('fixture is not ready');
  return fixture;
}

async function runProvisioning(): Promise<{
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
  const processHandle = Bun.spawn([process.execPath, PROVISION_CLI], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      DATABASE_URL: TEST_URL,
      PROVISION_ISSUER: MCP_ISSUER,
      PROVISION_ORGANIZATION_ID: ORG_ID,
      PROVISION_AGENTS_JSON: JSON.stringify([
        { key: 'worker_a', appId: 'agent-app-a', name: 'Worker A' },
        { key: 'worker_b', appId: 'agent-app-b', name: 'Worker B' },
      ]),
      PROVISION_OWNER_USER_ID: '',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(processHandle.stdout).text(),
    new Response(processHandle.stderr).text(),
    processHandle.exited,
  ]);
  return { code, stdout, stderr };
}
