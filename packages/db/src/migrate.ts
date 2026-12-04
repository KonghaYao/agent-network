import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './client.ts';

const MIGRATION_FILE_PATTERN = /^(\d{4})_[a-z0-9_]+\.sql$/;
const MIGRATIONS_LOCK = 'webots-next:schema-migrations';

const REGISTRY_DDL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )
`;

export interface Migration {
  version: string;
  checksum: string;
  sql: string;
}

export interface AppliedMigration {
  version: string;
  checksum: string;
}

export interface RunMigrationsOptions {
  sqlDirectory?: string;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export type MigrationErrorCode =
  | 'INVALID_FILE_NAME'
  | 'DUPLICATE_VERSION'
  | 'CHECKSUM_MISMATCH'
  | 'UNKNOWN_APPLIED_MIGRATION';

export class MigrationError extends Error {
  readonly code: MigrationErrorCode;

  constructor(code: MigrationErrorCode, message: string) {
    super(message);
    this.name = 'MigrationError';
    this.code = code;
  }
}

export function defaultSqlDirectory(): string {
  return join(import.meta.dir, 'sql');
}

export async function loadMigrations(
  sqlDirectory: string = defaultSqlDirectory(),
): Promise<Migration[]> {
  const entries = await readdir(sqlDirectory, { withFileTypes: true });
  const sqlFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.sql'));

  for (const file of sqlFiles) {
    if (!MIGRATION_FILE_PATTERN.test(file.name)) {
      throw new MigrationError(
        'INVALID_FILE_NAME',
        `Invalid migration file name: ${file.name}`,
      );
    }
  }

  const names = sqlFiles.map((file) => file.name).sort();
  const prefixes = new Set<string>();
  for (const name of names) {
    const prefix = name.slice(0, 4);
    if (prefixes.has(prefix)) {
      throw new MigrationError('DUPLICATE_VERSION', `Duplicate migration version: ${prefix}`);
    }
    prefixes.add(prefix);
  }

  return Promise.all(
    names.map(async (version) => {
      const sql = await readFile(join(sqlDirectory, version), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      return { version, checksum, sql };
    }),
  );
}

export function planMigrations(
  migrations: readonly Migration[],
  applied: readonly AppliedMigration[],
): Migration[] {
  const knownVersions = new Set(migrations.map((migration) => migration.version));
  for (const row of applied) {
    if (!knownVersions.has(row.version)) {
      throw new MigrationError(
        'UNKNOWN_APPLIED_MIGRATION',
        `Applied migration is missing from disk: ${row.version}`,
      );
    }
  }

  const appliedByVersion = new Map(applied.map((row) => [row.version, row]));
  const pending: Migration[] = [];

  for (const migration of migrations) {
    const row = appliedByVersion.get(migration.version);
    if (!row) {
      pending.push(migration);
      continue;
    }
    if (row.checksum !== migration.checksum) {
      throw new MigrationError(
        'CHECKSUM_MISMATCH',
        `Checksum mismatch for applied migration: ${migration.version}`,
      );
    }
  }

  return pending;
}

async function ensureRegistry(db: Db): Promise<void> {
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${MIGRATIONS_LOCK})::bigint)`;
    await tx.unsafe(REGISTRY_DDL);
  });
}

async function readApplied(db: Db): Promise<AppliedMigration[]> {
  const rows = await db`select version, checksum from schema_migrations order by version`;
  return rows.map((row) => ({
    version: String(row.version),
    checksum: String(row.checksum),
  }));
}

/**
 * Applies pending migrations in filename order. Each migration and its registry
 * row commit together, so a failure leaves neither a partial schema nor a row.
 */
export async function runMigrations(
  db: Db,
  options: RunMigrationsOptions = {},
): Promise<MigrationResult> {
  const migrations = await loadMigrations(options.sqlDirectory);
  await ensureRegistry(db);

  const pending = planMigrations(migrations, await readApplied(db));
  const pendingVersions = new Set(pending.map((migration) => migration.version));
  const applied: string[] = [];
  const skipped = migrations
    .filter((migration) => !pendingVersions.has(migration.version))
    .map((migration) => migration.version);

  for (const migration of pending) {
    const outcome = await db.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${MIGRATIONS_LOCK})::bigint)`;

      const existing = await tx`
        select checksum from schema_migrations where version = ${migration.version}
      `;
      if (existing.length > 0) {
        const checksum = String(existing[0]?.checksum ?? '');
        if (checksum !== migration.checksum) {
          throw new MigrationError(
            'CHECKSUM_MISMATCH',
            `Checksum mismatch for applied migration: ${migration.version}`,
          );
        }
        return 'skipped' as const;
      }

      await tx.unsafe(migration.sql);
      await tx`
        insert into schema_migrations (version, checksum)
        values (${migration.version}, ${migration.checksum})
      `;
      return 'applied' as const;
    });

    if (outcome === 'applied') {
      applied.push(migration.version);
    } else {
      skipped.push(migration.version);
    }
  }

  return { applied, skipped };
}
