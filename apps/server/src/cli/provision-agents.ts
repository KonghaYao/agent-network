import { createDb, type DbExecutor } from '@webots/db';
import { normalizeIssuer } from '../config.ts';

const MAX_AGENTS = 16;
const DEFAULT_ROLE = 'Agent';
const DEFAULT_RUNTIME_KIND = 'logto_m2m';
const MCP_CAPABILITIES = {
  mcp_protocol: '2026-07-28',
  mcp_tools: ['network_me'],
};

interface AgentSpec {
  readonly key: string;
  readonly appId: string;
  readonly name: string;
}

type PendingAction = 'created' | 'rebound' | 'existing' | 'updated';

interface AgentResult {
  readonly key: string;
  readonly app_id: string;
  readonly user_id: string;
  readonly action: 'created' | 'rebound' | 'updated' | 'unchanged';
  readonly owner_user_id: string;
  readonly owner_action: 'created' | 'unchanged' | 'kept_existing';
}

interface ProvisionResult {
  readonly organization_id: string;
  readonly organization_name: string;
  readonly owner_user_id: string;
  readonly owner_display_name: string;
  readonly agents: readonly AgentResult[];
}

interface OwnerIdentity {
  readonly userId: string;
  readonly displayName: string;
}

const databaseUrl = readEnv('DATABASE_URL') ?? fail('DATABASE_URL is required');
const issuer =
  normalizeIssuer(readEnv('PROVISION_ISSUER') ?? readEnv('LOGTO_ISSUER')) ??
  fail('LOGTO_ISSUER or PROVISION_ISSUER is required');
const organizationId =
  readEnv('PROVISION_ORGANIZATION_ID') ??
  readEnv('LOGTO_DEFAULT_ORGANIZATION_ID') ??
  fail('PROVISION_ORGANIZATION_ID or LOGTO_DEFAULT_ORGANIZATION_ID is required');
const role = readEnv('PROVISION_AGENT_ROLE') ?? DEFAULT_ROLE;
const runtimeKind = readEnv('PROVISION_RUNTIME_KIND') ?? DEFAULT_RUNTIME_KIND;
const ownerUserId = readEnv('PROVISION_OWNER_USER_ID');

if (!/^https?:\/\/[^\s]+$/.test(issuer)) fail('issuer must be an absolute http(s) URL');
if (!isSafeId(organizationId)) fail('organization id contains unsupported characters');
if (ownerUserId !== undefined && !isUuid(ownerUserId)) {
  fail('PROVISION_OWNER_USER_ID must be a UUID');
}
if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(role)) fail('agent role contains unsupported characters');
if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(runtimeKind)) {
  fail('runtime kind contains unsupported characters');
}

const agents = readAgentSpecs();
const db = createDb(databaseUrl, { max: 1 });

try {
  const result = await db.begin(async (tx) => provision(tx, agents));
  process.stdout.write(`${JSON.stringify({ ok: true, ...result }, null, 2)}\n`);
} catch (error) {
  fail(error instanceof Error ? error.message.slice(0, 300) : 'provisioning failed');
} finally {
  await db.end({ timeout: 5 });
}

async function provision(tx: DbExecutor, specs: readonly AgentSpec[]): Promise<ProvisionResult> {
  const organizations = (await tx`
    select id, name, status
    from organizations
    where id = ${organizationId}
    limit 1
  `) as unknown as { id: string; name: string; status: string }[];

  const organization = organizations[0];
  if (!organization) {
    throw new Error(
      `organization ${organizationId} is not projected locally; complete a BFF login first`,
    );
  }
  if (organization.status !== 'active') {
    throw new Error(`organization ${organizationId} is not active`);
  }

  const owner = await resolveOwner(tx, ownerUserId);

  const results: AgentResult[] = [];
  for (const spec of specs) {
    await tx`select pg_advisory_xact_lock(hashtext(${`m2m:${issuer}:${spec.appId}`})::bigint)`;

    const activeBindings = (await tx`
      select id, user_id
      from identity_bindings
      where issuer = ${issuer}
        and subject = ${spec.appId}
        and binding_type = 'm2m_app'
        and revoked_at is null
      limit 1
    `) as unknown as { id: string; user_id: string }[];

    let userId: string;
    let action: PendingAction;

    if (activeBindings[0] !== undefined) {
      userId = activeBindings[0].user_id;
      action = 'existing';
    } else {
      const previousBindings = (await tx`
        select user_id
        from identity_bindings
        where issuer = ${issuer}
          and subject = ${spec.appId}
          and binding_type = 'm2m_app'
        order by created_at desc
        limit 1
      `) as unknown as { user_id: string }[];

      if (previousBindings[0] !== undefined) {
        userId = previousBindings[0].user_id;
        action = 'rebound';
      } else {
        userId = crypto.randomUUID();
        action = 'created';
      }

      const existingUsers = (await tx`
        select kind
        from users
        where id = ${userId}
        limit 1
      `) as unknown as { kind: string }[];
      if (existingUsers[0] !== undefined && existingUsers[0].kind !== 'agent') {
        throw new Error(`user ${userId} is not an agent`);
      }
      if (existingUsers[0] === undefined) {
        await tx`
          insert into users (id, kind, display_name, status, default_organization_id)
          values (${userId}, 'agent', ${spec.name}, 'active', ${organizationId})
        `;
      }

      await tx`
        insert into identity_bindings
          (user_id, issuer, subject, binding_type, last_seen_at)
        values (${userId}, ${issuer}, ${spec.appId}, 'm2m_app', now())
      `;
    }

    const users = (await tx`
      select kind, display_name, status, default_organization_id
      from users
      where id = ${userId}
      limit 1
    `) as unknown as {
      kind: string;
      display_name: string;
      status: string;
      default_organization_id: string | null;
    }[];
    const user = users[0];
    if (!user) throw new Error(`user ${userId} is missing`);
    if (user.kind !== 'agent') throw new Error(`user ${userId} is not an agent`);

    const profiles = (await tx`
      select runtime_kind, runtime_ref, capabilities
      from agent_profiles
      where user_id = ${userId}
      limit 1
    `) as unknown as {
      runtime_kind: string;
      runtime_ref: string | null;
      capabilities: Record<string, unknown>;
    }[];
    const profile = profiles[0];

    const memberships = (await tx`
      select roles, status, revoked_at
      from organization_members
      where organization_id = ${organizationId} and user_id = ${userId}
      limit 1
    `) as unknown as {
      roles: string[] | null;
      status: string;
      revoked_at: Date | null;
    }[];
    const membership = memberships[0];

    const needsUserUpdate =
      user.display_name !== spec.name ||
      user.status !== 'active' ||
      user.default_organization_id !== organizationId;
    const needsProfileUpdate =
      profile === undefined ||
      profile.runtime_kind !== runtimeKind ||
      profile.runtime_ref !== spec.appId ||
      profile.capabilities.mcp_protocol !== MCP_CAPABILITIES.mcp_protocol ||
      JSON.stringify(profile.capabilities.mcp_tools) !== JSON.stringify(MCP_CAPABILITIES.mcp_tools);
    const needsMembershipUpdate =
      membership === undefined ||
      membership.status !== 'active' ||
      membership.revoked_at !== null ||
      !sameRoles(membership.roles, [role]);

    if (needsUserUpdate) {
      await tx`
        update users
        set display_name = ${spec.name},
            status = 'active',
            default_organization_id = ${organizationId},
            disabled_at = null,
            archived_at = null,
            updated_at = now()
        where id = ${userId}
      `;
    }

    if (needsProfileUpdate) {
      await tx`
        insert into agent_profiles
          (user_id, runtime_kind, runtime_ref, capabilities)
        values (
          ${userId},
          ${runtimeKind},
          ${spec.appId},
          ${tx.json(MCP_CAPABILITIES)}
        )
        on conflict (user_id) do update
        set runtime_kind = excluded.runtime_kind,
            runtime_ref = excluded.runtime_ref,
            capabilities = excluded.capabilities,
            updated_at = now()
      `;
    }

    if (needsMembershipUpdate) {
      await tx`
        insert into organization_members
          (organization_id, user_id, roles, status, synced_at)
        values (${organizationId}, ${userId}, ${[role]}::text[], 'active', now())
        on conflict (organization_id, user_id) do update
        set roles = excluded.roles,
            status = 'active',
            synced_at = now(),
            revoked_at = null
      `;
    }

    if (action === 'existing' && (needsUserUpdate || needsProfileUpdate || needsMembershipUpdate)) {
      action = 'updated';
    }

    // Worker A/B previously had no owner row; the backfill is idempotent and
    // never touches the Coordinator binding, which owns itself separately.
    const ownerState = await ensureAgentOwner(tx, userId, owner);

    const finalAction: AgentResult['action'] =
      action === 'existing' ? 'unchanged' : action;

    results.push({
      key: spec.key,
      app_id: spec.appId,
      user_id: userId,
      action: finalAction,
      owner_user_id: ownerState.ownerUserId,
      owner_action: ownerState.action,
    });
  }

  return {
    organization_id: organization.id,
    organization_name: organization.name,
    owner_user_id: owner.userId,
    owner_display_name: owner.displayName,
    agents: results,
  };
}

async function resolveOwner(
  tx: DbExecutor,
  explicitOwnerUserId: string | undefined,
): Promise<OwnerIdentity> {
  if (explicitOwnerUserId !== undefined) {
    const rows = (await tx`
      select u.id, u.display_name
      from users u
      join organization_members om
        on om.organization_id = ${organizationId}
       and om.user_id = u.id
      where u.id = ${explicitOwnerUserId}
        and u.kind = 'human'
        and u.status = 'active'
        and om.status = 'active'
      limit 1
    `) as unknown as { id: string; display_name: string }[];
    const row = rows[0];
    if (!row) {
      throw new Error(
        `PROVISION_OWNER_USER_ID ${explicitOwnerUserId} is not an active human member of ${organizationId}`,
      );
    }
    return { userId: row.id, displayName: row.display_name };
  }

  // Deterministic fallback: the first active human with the organization
  // Owner role. Explicit selection is available for non-standard role names.
  const rows = (await tx`
    select u.id, u.display_name
    from users u
    join organization_members om
      on om.organization_id = ${organizationId}
     and om.user_id = u.id
    where u.kind = 'human'
      and u.status = 'active'
      and om.status = 'active'
      and 'Owner' = any(om.roles)
    order by u.created_at, u.id
    limit 1
  `) as unknown as { id: string; display_name: string }[];
  const row = rows[0];
  if (!row) {
    throw new Error(
      'no active organization Owner human found; set PROVISION_OWNER_USER_ID explicitly',
    );
  }
  return { userId: row.id, displayName: row.display_name };
}

async function ensureAgentOwner(
  tx: DbExecutor,
  agentUserId: string,
  owner: OwnerIdentity,
): Promise<{ action: AgentResult['owner_action']; ownerUserId: string }> {
  await tx`
    select pg_advisory_xact_lock(hashtext(${`agent-owner:${agentUserId}`})::bigint)
  `;

  const owners = (await tx`
    select manager_user_id
    from agent_managements
    where agent_user_id = ${agentUserId}
      and role = 'owner'
      and status = 'active'
    limit 1
  `) as unknown as { manager_user_id: string }[];

  const existing = owners[0];
  if (existing !== undefined) {
    return existing.manager_user_id === owner.userId
      ? { action: 'unchanged', ownerUserId: existing.manager_user_id }
      : { action: 'kept_existing', ownerUserId: existing.manager_user_id };
  }

  await tx`
    insert into agent_managements (
      agent_user_id, manager_user_id, role, status, granted_by
    ) values (
      ${agentUserId}, ${owner.userId}, 'owner', 'active', ${owner.userId}
    )
  `;
  return { action: 'created', ownerUserId: owner.userId };
}

function readAgentSpecs(): AgentSpec[] {
  const raw = readEnv('PROVISION_AGENTS_JSON');
  const specs: AgentSpec[] = [];

  if (raw !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      fail('PROVISION_AGENTS_JSON must be valid JSON');
    }
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > MAX_AGENTS) {
      fail(`PROVISION_AGENTS_JSON must be an array of 1..${MAX_AGENTS} agents`);
    }
    for (const [index, item] of parsed.entries()) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        fail(`PROVISION_AGENTS_JSON[${index}] must be an object`);
      }
      const record = item as Record<string, unknown>;
      specs.push({
        key: typeof record.key === 'string' ? record.key : `agent_${index + 1}`,
        appId: typeof record.appId === 'string' ? record.appId : '',
        name: typeof record.name === 'string' ? record.name : '',
      });
    }
  } else {
    for (const index of [1, 2]) {
      const appId = readEnv(`AGENT_${index}_APP_ID`);
      if (appId === undefined) {
        fail(`AGENT_${index}_APP_ID is required (or set PROVISION_AGENTS_JSON)`);
      }
      specs.push({
        key: `agent_${index}`,
        appId,
        name: readEnv(`AGENT_${index}_NAME`) ?? `WeBots V2 Agent ${index === 1 ? 'A' : 'B'}`,
      });
    }
  }

  const keys = new Set<string>();
  const appIds = new Set<string>();
  for (const [index, spec] of specs.entries()) {
    if (!isSafeId(spec.key)) fail(`agent[${index}] key contains unsupported characters`);
    if (!isSafeId(spec.appId)) fail(`agent[${index}] appId contains unsupported characters`);
    if (
      spec.name.length === 0 ||
      spec.name.length > 200 ||
      /[\u0000-\u001f\u007f]/.test(spec.name)
    ) {
      fail(`agent[${index}] name must be 1..200 characters without control characters`);
    }
    if (keys.has(spec.key)) fail(`duplicate agent key: ${spec.key}`);
    if (appIds.has(spec.appId)) fail(`duplicate agent app id: ${spec.appId}`);
    keys.add(spec.key);
    appIds.add(spec.appId);
  }

  return specs;
}

function sameRoles(actual: readonly string[] | null, expected: readonly string[]): boolean {
  if (actual === null || actual.length !== expected.length) return false;
  const left = [...actual].sort();
  const right = [...expected].sort();
  return left.every((roleName, index) => roleName === right[index]);
}

function isSafeId(value: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,256}$/.test(value);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === '' ? undefined : value;
}

function fail(message: string): never {
  process.stderr.write(`${JSON.stringify({ ok: false, error: message })}\n`);
  process.exit(1);
}
