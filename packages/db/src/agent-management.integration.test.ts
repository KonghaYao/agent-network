import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createDb, type Db } from './index.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_agent_management_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

const EXPECTED_VERSIONS = [
  '0001_identity_project.sql',
  '0002_files.sql',
  '0003_network_core.sql',
  '0004_device_connections.sql',
  '0005_project_board.sql',
  '0006_file_refs_foreign_keys.sql',
  '0007_coordinator.sql',
  '0008_agent_management.sql',
  '0009_social_governance.sql',
  '0010_room_workspace.sql',
  '0011_task_personal_hides.sql',
  '0012_contact_annotations.sql',
  '0013_coordinator_proactive.sql',
  '0014_message_thread_quote.sql',
  '0015_message_search.sql',
  '0016_room_policies.sql',
  '0017_attachment_cleanup.sql',
  '0018_meetings.sql',
];
const REPO_ROOT = join(import.meta.dir, '../../..');
const MIGRATE_CLI = join(REPO_ROOT, 'apps/server/src/cli/migrate.ts');

interface Fixture {
  readonly orgId: string;
  readonly human1: string;
  readonly human2: string;
  readonly human3: string;
  readonly agent1: string;
  readonly agent2: string;
}

interface ClaimCodeInput {
  readonly agentUserId: string;
  readonly codeHash?: string;
  readonly createdByUserId?: string;
  readonly status?: string;
  readonly expiresAt?: Date;
  readonly usedAt?: Date | null;
  readonly revokedAt?: Date | null;
  readonly requestKey?: string;
  readonly requestHash?: string;
  readonly createdAt?: Date;
}

interface TransferInput {
  readonly agentUserId: string;
  readonly fromOwnerUserId: string;
  readonly toOwnerUserId: string;
  readonly requestedByUserId: string;
  readonly status?: string;
  readonly requestKey?: string;
  readonly requestHash?: string;
  readonly requestedAt?: Date;
  readonly fromConfirmedAt?: Date | null;
  readonly toConfirmedAt?: Date | null;
  readonly resolvedAt?: Date | null;
  readonly resolvedByUserId?: string | null;
  readonly expiresAt?: Date;
}

let db: Db;
let migrated = false;

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function futureDate(minutes = 30): Date {
  return new Date(Date.now() + minutes * 60_000);
}

async function resetSchema(url: string): Promise<void> {
  const bootstrap = createDb(url, {
    max: 1,
    searchPath: 'public',
    onnotice: () => undefined,
  });
  try {
    const rows = (await bootstrap`select current_database() as name`) as unknown as {
      name: string;
    }[];
    if (rows[0]?.name !== 'webots_agent_management_test') {
      throw new Error('refusing to reset a database other than webots_agent_management_test');
    }
    await bootstrap.unsafe('drop schema if exists webots cascade');
    await bootstrap.unsafe('create schema webots');
  } finally {
    await bootstrap.end({ timeout: 2 });
  }
}

async function runMigrateCli(): Promise<{ code: number; stdout: string; stderr: string }> {
  if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
  const processHandle = Bun.spawn([process.execPath, MIGRATE_CLI], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: TEST_URL },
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

async function expectSqlError(
  promise: Promise<unknown>,
  code: string,
  constraint: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const candidate = error as { code?: string; constraint_name?: string };
    if (candidate.code !== code) {
      throw new Error(`expected SQL error ${code}, received ${candidate.code ?? 'none'}`);
    }
    if (candidate.constraint_name !== constraint) {
      throw new Error(
        `expected constraint ${constraint}, received ${candidate.constraint_name ?? 'none'}`,
      );
    }
    return;
  }
  throw new Error(`expected SQL error ${code} ${constraint}`);
}

async function seed(database: Db): Promise<Fixture> {
  const fixture: Fixture = {
    orgId: 'm501-org',
    human1: crypto.randomUUID(),
    human2: crypto.randomUUID(),
    human3: crypto.randomUUID(),
    agent1: crypto.randomUUID(),
    agent2: crypto.randomUUID(),
  };

  await database`
    insert into organizations (id, name, status, synced_at)
    values (${fixture.orgId}, 'M5-01', 'active', now())
  `;
  await database`
    insert into users (id, kind, display_name, status, default_organization_id)
    values
      (${fixture.human1}, 'human', 'Owner One', 'active', ${fixture.orgId}),
      (${fixture.human2}, 'human', 'Owner Two', 'active', ${fixture.orgId}),
      (${fixture.human3}, 'human', 'Owner Three', 'active', ${fixture.orgId}),
      (${fixture.agent1}, 'agent', 'Agent One', 'active', ${fixture.orgId}),
      (${fixture.agent2}, 'agent', 'Agent Two', 'active', ${fixture.orgId})
  `;
  await database`
    insert into agent_profiles (user_id, runtime_kind, runtime_ref)
    values
      (${fixture.agent1}, 'logto_m2m', 'agent-one'),
      (${fixture.agent2}, 'logto_m2m', 'agent-two')
  `;

  return fixture;
}

async function grantOwner(
  database: Db,
  agentUserId: string,
  managerUserId: string,
): Promise<void> {
  await database`
    insert into agent_managements
      (agent_user_id, manager_user_id, role, status, granted_by)
    values (${agentUserId}, ${managerUserId}, 'owner', 'active', ${managerUserId})
  `;
}

async function insertClaimCode(
  database: Db,
  fixture: Fixture,
  input: ClaimCodeInput,
): Promise<string> {
  const rows = (await database`
    insert into agent_claim_codes (
      agent_user_id, code_hash, created_by_user_id, status, expires_at,
      used_at, revoked_at, request_key, request_hash, created_at
    ) values (
      ${input.agentUserId},
      ${input.codeHash ?? digest(crypto.randomUUID())},
      ${input.createdByUserId ?? fixture.human1},
      ${input.status ?? 'active'},
      ${input.expiresAt ?? futureDate()},
      ${input.usedAt ?? null},
      ${input.revokedAt ?? null},
      ${input.requestKey ?? crypto.randomUUID()},
      ${input.requestHash ?? digest('claim-request')},
      ${input.createdAt ?? new Date()}
    )
    returning id
  `) as unknown as { id: string }[];
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('claim code insert returned no id');
  return id;
}

async function insertTransfer(
  database: Db,
  fixture: Fixture,
  input: TransferInput,
): Promise<string> {
  const rows = (await database`
    insert into agent_transfer_requests (
      agent_user_id, from_owner_user_id, to_owner_user_id, requested_by_user_id,
      status, request_key, request_hash, requested_at, from_confirmed_at,
      to_confirmed_at, resolved_at, resolved_by_user_id, expires_at
    ) values (
      ${input.agentUserId},
      ${input.fromOwnerUserId},
      ${input.toOwnerUserId},
      ${input.requestedByUserId},
      ${input.status ?? 'pending'},
      ${input.requestKey ?? crypto.randomUUID()},
      ${input.requestHash ?? digest('transfer-request')},
      ${input.requestedAt ?? new Date()},
      ${input.fromConfirmedAt ?? null},
      ${input.toConfirmedAt ?? null},
      ${input.resolvedAt ?? null},
      ${input.resolvedByUserId ?? null},
      ${input.expiresAt ?? futureDate()}
    )
    returning id
  `) as unknown as { id: string }[];
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('transfer insert returned no id');
  return id;
}

describeDb('agent management schema and db:migrate (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    await resetSchema(TEST_URL);
    db = createDb(TEST_URL, { max: 10, onnotice: () => undefined });
  });

  afterAll(async () => {
    await db?.end({ timeout: 4 });
  });

  beforeEach(async () => {
    if (!migrated) return;
    await db.unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('db:migrate applies 0001-0008 once and a second run is a no-op', async () => {
    const first = await runMigrateCli();
    expect(first.code).toBe(0);
    const firstOutput = JSON.parse(first.stdout) as {
      ok: boolean;
      applied: string[];
      skipped: string[];
    };
    expect(firstOutput).toEqual({ ok: true, applied: EXPECTED_VERSIONS, skipped: [] });

    const second = await runMigrateCli();
    expect(second.code).toBe(0);
    const secondOutput = JSON.parse(second.stdout) as {
      ok: boolean;
      applied: string[];
      skipped: string[];
    };
    expect(secondOutput).toEqual({ ok: true, applied: [], skipped: EXPECTED_VERSIONS });

    migrated = true;
    const rows = (await db`
      select version, checksum from schema_migrations order by version
    `) as unknown as { version: string; checksum: string }[];
    expect(rows.map((row) => row.version)).toEqual(EXPECTED_VERSIONS);
    expect(rows.every((row) => /^[0-9a-f]{64}$/.test(row.checksum))).toBe(true);
  }, 30_000);

  test('0008 installs tables, columns, indexes and constraints', async () => {
    const tables = (await db`
      select table_name from information_schema.tables
      where table_schema = 'webots'
        and table_name in ('agent_claim_codes', 'agent_transfer_requests')
      order by table_name
    `) as unknown as { table_name: string }[];
    expect(tables.map((row) => row.table_name)).toEqual([
      'agent_claim_codes',
      'agent_transfer_requests',
    ]);

    const columns = (await db`
      select table_name, column_name from information_schema.columns
      where table_schema = 'webots'
        and table_name in ('agent_claim_codes', 'agent_transfer_requests', 'agent_profiles')
      order by table_name, column_name
    `) as unknown as { table_name: string; column_name: string }[];
    const names = columns.map((row) => `${row.table_name}.${row.column_name}`);
    for (const expected of [
      'agent_claim_codes.agent_user_id',
      'agent_claim_codes.code_hash',
      'agent_claim_codes.created_by_user_id',
      'agent_claim_codes.expires_at',
      'agent_claim_codes.used_at',
      'agent_claim_codes.revoked_at',
      'agent_claim_codes.single_use',
      'agent_claim_codes.request_key',
      'agent_transfer_requests.agent_user_id',
      'agent_transfer_requests.from_owner_user_id',
      'agent_transfer_requests.to_owner_user_id',
      'agent_transfer_requests.status',
      'agent_transfer_requests.requested_at',
      'agent_transfer_requests.from_confirmed_at',
      'agent_transfer_requests.to_confirmed_at',
      'agent_transfer_requests.request_key',
      'agent_profiles.suspended_at',
      'agent_profiles.suspended_reason',
      'agent_profiles.archived_at',
    ]) {
      expect(names).toContain(expected);
    }
    expect(names).not.toContain('agent_claim_codes.code');

    const indexes = (await db`
      select indexname from pg_indexes where schemaname = 'webots'
    `) as unknown as { indexname: string }[];
    const indexNames = indexes.map((row) => row.indexname);
    for (const expected of [
      'agent_claim_codes_code_hash_key',
      'agent_claim_codes_request_key',
      'agent_claim_codes_active_agent_key',
      'agent_transfer_requests_request_key',
      'agent_transfer_requests_pending_agent_key',
      'agent_managements_active_owner_key',
    ]) {
      expect(indexNames).toContain(expected);
    }

    const constraints = (await db`
      select conname from pg_constraint c
      join pg_namespace n on n.oid = c.connamespace
      where n.nspname = 'webots'
    `) as unknown as { conname: string }[];
    const constraintNames = constraints.map((row) => row.conname);
    for (const expected of [
      'agent_claim_codes_hash_check',
      'agent_claim_codes_single_use_check',
      'agent_claim_codes_expiry_check',
      'agent_claim_codes_used_shape_check',
      'agent_claim_codes_revoked_shape_check',
      'agent_transfer_requests_status_check',
      'agent_transfer_requests_distinct_owners_check',
      'agent_transfer_requests_pending_confirmation_check',
      'agent_transfer_requests_accepted_shape_check',
      'agent_profiles_suspended_shape_check',
    ]) {
      expect(constraintNames).toContain(expected);
    }
  });

  test('claim codes store a digest and only target agents', async () => {
    const fixture = await seed(db);
    const codeHash = digest('one-time-code');
    const id = await insertClaimCode(db, fixture, {
      agentUserId: fixture.agent1,
      codeHash,
    });

    const rows = (await db`
      select code_hash, single_use, status from agent_claim_codes where id = ${id}
    `) as unknown as { code_hash: string; single_use: boolean; status: string }[];
    expect(rows[0]).toEqual({ code_hash: codeHash, single_use: true, status: 'active' });

    await expectSqlError(
      insertClaimCode(db, fixture, {
        agentUserId: fixture.human1,
        codeHash: digest('human-target'),
      }),
      '23514',
      'agent_claim_codes_agent_only',
    );
    await expectSqlError(
      insertClaimCode(db, fixture, {
        agentUserId: fixture.agent2,
        codeHash: 'plaintext-code',
      }),
      '23514',
      'agent_claim_codes_hash_check',
    );
    await expectSqlError(
      insertClaimCode(db, fixture, {
        agentUserId: fixture.agent2,
        status: 'bogus',
      }),
      '23514',
      'agent_claim_codes_status_check',
    );
  });

  test('claim codes reject expired inserts and terminal reuse', async () => {
    const fixture = await seed(db);
    await expectSqlError(
      insertClaimCode(db, fixture, {
        agentUserId: fixture.agent1,
        codeHash: digest('expired-code'),
        createdAt: new Date(Date.now() - 60 * 60_000),
        expiresAt: new Date(Date.now() - 60_000),
      }),
      '23514',
      'agent_claim_codes_expired',
    );

    const id = await insertClaimCode(db, fixture, {
      agentUserId: fixture.agent1,
      codeHash: digest('used-code'),
    });
    await db`
      update agent_claim_codes
      set status = 'used', used_at = now(), updated_at = now()
      where id = ${id}
    `;
    await expectSqlError(
      db`
        update agent_claim_codes
        set status = 'active', used_at = null, updated_at = now()
        where id = ${id}
      `,
      '23514',
      'agent_claim_codes_terminal',
    );

    const rows = (await db`
      select status, used_at from agent_claim_codes where id = ${id}
    `) as unknown as { status: string; used_at: Date | null }[];
    expect(rows[0]?.status).toBe('used');
    expect(rows[0]?.used_at).not.toBeNull();
  });

  test('claim codes enforce unique digest, request key and active code per Agent', async () => {
    const fixture = await seed(db);
    const firstHash = digest('first-code');
    const firstId = await insertClaimCode(db, fixture, {
      agentUserId: fixture.agent1,
      codeHash: firstHash,
      requestKey: 'claim-request-one',
    });

    await expectSqlError(
      insertClaimCode(db, fixture, {
        agentUserId: fixture.agent2,
        codeHash: firstHash,
        requestKey: 'claim-request-two',
      }),
      '23505',
      'agent_claim_codes_code_hash_key',
    );
    await expectSqlError(
      insertClaimCode(db, fixture, {
        agentUserId: fixture.agent2,
        requestKey: 'claim-request-one',
      }),
      '23505',
      'agent_claim_codes_request_key',
    );
    await expectSqlError(
      insertClaimCode(db, fixture, {
        agentUserId: fixture.agent1,
        requestKey: 'claim-request-three',
      }),
      '23505',
      'agent_claim_codes_active_agent_key',
    );

    await db`
      update agent_claim_codes
      set status = 'used', used_at = now(), updated_at = now()
      where id = ${firstId}
    `;
    const replacement = await insertClaimCode(db, fixture, {
      agentUserId: fixture.agent1,
      requestKey: 'claim-request-three',
    });
    expect(replacement).not.toBe(firstId);
  });

  test('transfers require an agent target, distinct owners and the active owner', async () => {
    const fixture = await seed(db);
    await grantOwner(db, fixture.agent1, fixture.human1);

    await expectSqlError(
      insertTransfer(db, fixture, {
        agentUserId: fixture.agent1,
        fromOwnerUserId: fixture.human1,
        toOwnerUserId: fixture.human1,
        requestedByUserId: fixture.human1,
        fromConfirmedAt: new Date(),
      }),
      '23514',
      'agent_transfer_requests_distinct_owners_check',
    );
    await expectSqlError(
      insertTransfer(db, fixture, {
        agentUserId: fixture.human2,
        fromOwnerUserId: fixture.human1,
        toOwnerUserId: fixture.human3,
        requestedByUserId: fixture.human1,
      }),
      '23514',
      'agent_transfer_requests_agent_only',
    );
    await expectSqlError(
      insertTransfer(db, fixture, {
        agentUserId: fixture.agent1,
        fromOwnerUserId: fixture.human2,
        toOwnerUserId: fixture.human3,
        requestedByUserId: fixture.human2,
      }),
      '23514',
      'agent_transfer_requests_owner_mismatch',
    );

    const id = await insertTransfer(db, fixture, {
      agentUserId: fixture.agent1,
      fromOwnerUserId: fixture.human1,
      toOwnerUserId: fixture.human2,
      requestedByUserId: fixture.human1,
      fromConfirmedAt: new Date(),
      requestKey: 'transfer-one',
    });
    const rows = (await db`
      select status, request_key from agent_transfer_requests where id = ${id}
    `) as unknown as { status: string; request_key: string }[];
    expect(rows[0]).toEqual({ status: 'pending', request_key: 'transfer-one' });
  });

  test('one pending transfer per Agent and idempotent request keys', async () => {
    const fixture = await seed(db);
    await grantOwner(db, fixture.agent1, fixture.human1);
    await grantOwner(db, fixture.agent2, fixture.human1);

    const firstId = await insertTransfer(db, fixture, {
      agentUserId: fixture.agent1,
      fromOwnerUserId: fixture.human1,
      toOwnerUserId: fixture.human2,
      requestedByUserId: fixture.human1,
      requestKey: 'transfer-key-one',
    });

    await expectSqlError(
      insertTransfer(db, fixture, {
        agentUserId: fixture.agent1,
        fromOwnerUserId: fixture.human1,
        toOwnerUserId: fixture.human3,
        requestedByUserId: fixture.human1,
        requestKey: 'transfer-key-two',
      }),
      '23505',
      'agent_transfer_requests_pending_agent_key',
    );
    await expectSqlError(
      insertTransfer(db, fixture, {
        agentUserId: fixture.agent2,
        fromOwnerUserId: fixture.human1,
        toOwnerUserId: fixture.human2,
        requestedByUserId: fixture.human1,
        requestKey: 'transfer-key-one',
      }),
      '23505',
      'agent_transfer_requests_request_key',
    );

    await db`
      update agent_transfer_requests
      set status = 'rejected', resolved_at = now(), resolved_by_user_id = ${fixture.human2},
          updated_at = now()
      where id = ${firstId}
    `;
    const nextId = await insertTransfer(db, fixture, {
      agentUserId: fixture.agent1,
      fromOwnerUserId: fixture.human1,
      toOwnerUserId: fixture.human2,
      requestedByUserId: fixture.human1,
      requestKey: 'transfer-key-two',
      fromConfirmedAt: new Date(),
    });
    expect(nextId).not.toBe(firstId);
  });

  test('accepted transfers need both confirmations and terminal states are final', async () => {
    const fixture = await seed(db);
    await grantOwner(db, fixture.agent1, fixture.human1);

    const id = await insertTransfer(db, fixture, {
      agentUserId: fixture.agent1,
      fromOwnerUserId: fixture.human1,
      toOwnerUserId: fixture.human2,
      requestedByUserId: fixture.human1,
      fromConfirmedAt: new Date(),
    });

    await expectSqlError(
      db`
        update agent_transfer_requests
        set status = 'accepted', resolved_at = now(), resolved_by_user_id = ${fixture.human2},
            updated_at = now()
        where id = ${id}
      `,
      '23514',
      'agent_transfer_requests_accepted_shape_check',
    );

    await db`
      update agent_transfer_requests
      set status = 'accepted', to_confirmed_at = now(), resolved_at = now(),
          resolved_by_user_id = ${fixture.human2}, updated_at = now()
      where id = ${id}
    `;
    await expectSqlError(
      db`
        update agent_transfer_requests
        set status = 'pending', resolved_at = null, updated_at = now()
        where id = ${id}
      `,
      '23514',
      'agent_transfer_requests_terminal',
    );

    await expectSqlError(
      insertTransfer(db, fixture, {
        agentUserId: fixture.agent1,
        fromOwnerUserId: fixture.human1,
        toOwnerUserId: fixture.human2,
        requestedByUserId: fixture.human1,
        status: 'bogus',
        resolvedAt: new Date(),
      }),
      '23514',
      'agent_transfer_requests_status_check',
    );
  });

  test('0001 active-owner uniqueness still holds for transfer acceptance', async () => {
    const fixture = await seed(db);
    await grantOwner(db, fixture.agent1, fixture.human1);

    await expectSqlError(
      grantOwner(db, fixture.agent1, fixture.human2),
      '23505',
      'agent_managements_active_owner_key',
    );

    await db`
      update agent_managements
      set status = 'revoked', revoked_at = now(), revoked_by = ${fixture.human1}
      where agent_user_id = ${fixture.agent1}
        and manager_user_id = ${fixture.human1}
        and role = 'owner'
        and status = 'active'
    `;
    await grantOwner(db, fixture.agent1, fixture.human2);
    const owners = (await db`
      select manager_user_id from agent_managements
      where agent_user_id = ${fixture.agent1} and role = 'owner' and status = 'active'
    `) as unknown as { manager_user_id: string }[];
    expect(owners.map((row) => row.manager_user_id)).toEqual([fixture.human2]);
  });

  test('claim and transfer references keep historical users instead of deleting them', async () => {
    const fixture = await seed(db);
    await insertClaimCode(db, fixture, {
      agentUserId: fixture.agent1,
      codeHash: digest('history-code'),
    });

    await expectSqlError(
      db`delete from users where id = ${fixture.agent1}`,
      '23503',
      'agent_claim_codes_agent_user_id_fkey',
    );
    const rows = (await db`
      select id, kind from users where id = ${fixture.agent1}
    `) as unknown as { id: string; kind: string }[];
    expect(rows[0]).toEqual({ id: fixture.agent1, kind: 'agent' });
  });

  test('agent profile pause and archive markers keep their shape', async () => {
    const fixture = await seed(db);
    await db`
      update agent_profiles
      set suspended_at = now(), suspended_reason = 'maintenance', updated_at = now()
      where user_id = ${fixture.agent1}
    `;
    await db`
      update agent_profiles
      set archived_at = now(), updated_at = now()
      where user_id = ${fixture.agent1}
    `;
    const rows = (await db`
      select suspended_at, suspended_reason, archived_at
      from agent_profiles where user_id = ${fixture.agent1}
    `) as unknown as {
      suspended_at: Date | null;
      suspended_reason: string | null;
      archived_at: Date | null;
    }[];
    expect(rows[0]?.suspended_at).not.toBeNull();
    expect(rows[0]?.suspended_reason).toBe('maintenance');
    expect(rows[0]?.archived_at).not.toBeNull();

    await expectSqlError(
      db`
        update agent_profiles
        set suspended_at = null, updated_at = now()
        where user_id = ${fixture.agent1}
      `,
      '23514',
      'agent_profiles_suspended_shape_check',
    );
  });

  test('db:migrate reports checksum drift with a non-zero exit', async () => {
    const rows = (await db`
      select checksum from schema_migrations where version = '0008_agent_management.sql'
    `) as unknown as { checksum: string }[];
    const original = rows[0]?.checksum;
    if (original === undefined) throw new Error('0008 is not registered');

    await db`
      update schema_migrations set checksum = ${'0'.repeat(64)}
      where version = '0008_agent_management.sql'
    `;
    try {
      const result = await runMigrateCli();
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      const failure = JSON.parse(result.stderr) as {
        ok: boolean;
        code: string;
        message: string;
      };
      expect(failure.ok).toBe(false);
      expect(failure.code).toBe('CHECKSUM_MISMATCH');
      expect(failure.message).not.toContain('postgres://');
    } finally {
      await db`
        update schema_migrations set checksum = ${original}
        where version = '0008_agent_management.sql'
      `;
    }
  }, 30_000);
});
