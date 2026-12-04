import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MigrationError,
  loadMigrations,
  planMigrations,
  type AppliedMigration,
  type Migration,
} from './migrate.ts';

const TABLES = [
  'schema_migrations',
  'organizations',
  'users',
  'identity_bindings',
  'agent_profiles',
  'agent_managements',
  'web_sessions',
  'organization_members',
  'projects',
  'project_members',
  'project_invitations',
  'idempotency_keys',
  'audit_log',
];

async function withSqlDirectory(
  files: Record<string, string>,
  run: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'webots-db-'));
  try {
    for (const [name, contents] of Object.entries(files)) {
      await writeFile(join(directory, name), contents);
    }
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function migration(version: string, checksum: string): Migration {
  return { version, checksum, sql: `-- ${version}` };
}

function applied(version: string, checksum: string): AppliedMigration {
  return { version, checksum };
}

describe('loadMigrations', () => {
  test('loads the committed 0001 migration with every required table', async () => {
    const migrations = await loadMigrations();

    expect(migrations.map((item) => item.version)).toEqual(['0001_identity_project.sql']);
    expect(migrations[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);

    for (const table of TABLES) {
      const statement =
        table === 'schema_migrations' ? `CREATE TABLE IF NOT EXISTS ${table}` : `CREATE TABLE ${table}`;
      expect(migrations[0]?.sql).toContain(statement);
    }
  });

  test('orders migrations by file name, not directory order', async () => {
    await withSqlDirectory(
      {
        '0002_second.sql': 'select 2;',
        '0010_tenth.sql': 'select 10;',
        '0001_first.sql': 'select 1;',
      },
      async (directory) => {
        const migrations = await loadMigrations(directory);
        expect(migrations.map((item) => item.version)).toEqual([
          '0001_first.sql',
          '0002_second.sql',
          '0010_tenth.sql',
        ]);
      },
    );
  });

  test('rejects files that do not follow the versioned naming scheme', async () => {
    await withSqlDirectory({ '0001_bad-name.sql': 'select 1;' }, async (directory) => {
      await expect(loadMigrations(directory)).rejects.toMatchObject({
        name: 'MigrationError',
        code: 'INVALID_FILE_NAME',
      });
    });
  });

  test('rejects duplicate version prefixes', async () => {
    await withSqlDirectory(
      { '0001_first.sql': 'select 1;', '0001_duplicate.sql': 'select 2;' },
      async (directory) => {
        await expect(loadMigrations(directory)).rejects.toBeInstanceOf(MigrationError);
      },
    );
  });

  test('checksums change when migration content changes', async () => {
    await withSqlDirectory({ '0001_first.sql': 'select 1;' }, async (directory) => {
      const [first] = await loadMigrations(directory);
      await writeFile(join(directory, '0001_first.sql'), 'select 2;');
      const [second] = await loadMigrations(directory);
      expect(first?.checksum).not.toBe(second?.checksum);
    });
  });
});

describe('planMigrations', () => {
  test('returns every migration when the registry is empty', () => {
    const migrations = [migration('0001_a.sql', 'aaa'), migration('0002_b.sql', 'bbb')];
    expect(planMigrations(migrations, [])).toEqual(migrations);
  });

  test('returns no work when every checksum already matches', () => {
    const migrations = [migration('0001_a.sql', 'aaa'), migration('0002_b.sql', 'bbb')];
    const registry = [applied('0001_a.sql', 'aaa'), applied('0002_b.sql', 'bbb')];
    expect(planMigrations(migrations, registry)).toEqual([]);
  });

  test('continues from the first unapplied migration', () => {
    const migrations = [
      migration('0001_a.sql', 'aaa'),
      migration('0002_b.sql', 'bbb'),
      migration('0003_c.sql', 'ccc'),
    ];
    const registry = [applied('0001_a.sql', 'aaa')];
    expect(planMigrations(migrations, registry)).toEqual(migrations.slice(1));
  });

  test('rejects checksum drift for an applied migration', () => {
    expect(() =>
      planMigrations([migration('0001_a.sql', 'changed')], [applied('0001_a.sql', 'original')]),
    ).toThrow(MigrationError);
  });

  test('rejects a registry row whose file is missing', () => {
    expect(() => planMigrations([], [applied('0002_gone.sql', 'bbb')])).toThrow(MigrationError);
  });
});
