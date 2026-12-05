import { createDb, MigrationError, runMigrations, type Db } from '@webots/db';

const MAX_ERROR_LENGTH = 400;

export interface MigrateCliOptions {
  readonly databaseUrl?: string;
  readonly sqlDirectory?: string;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

interface MigrateSuccess {
  readonly ok: true;
  readonly applied: string[];
  readonly skipped: string[];
}

interface MigrateFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

function writeLine(write: (line: string) => void, payload: MigrateSuccess | MigrateFailure): void {
  write(`${JSON.stringify(payload)}\n`);
}

/**
 * Removes the connection string and its password from driver errors. The CLI
 * must never echo DATABASE_URL, even when the URL itself is malformed.
 */
export function redactMigrateError(error: unknown, databaseUrl: string): string {
  let message = error instanceof Error ? error.message : String(error);

  if (databaseUrl.length > 0) {
    message = message.split(databaseUrl).join('[redacted]');
  }

  try {
    const url = new URL(databaseUrl);
    const secrets = [url.password, decodeURIComponent(url.password)];
    for (const secret of secrets) {
      if (secret.length > 0) message = message.split(secret).join('[redacted]');
    }
  } catch {
    // A malformed URL has no parsed password; the raw replacement above and
    // the URL-pattern replacement below still cover the connection string.
  }

  message = message.replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-url]');
  const trimmed = message.trim();
  return (trimmed.length > 0 ? trimmed : 'migration failed').slice(0, MAX_ERROR_LENGTH);
}

/**
 * Applies pending migrations from DATABASE_URL. Success prints one JSON line
 * with applied/skipped versions; failure prints one JSON line with a code and
 * a redacted message and returns a non-zero exit code.
 */
export async function runMigrateCli(options: MigrateCliOptions = {}): Promise<number> {
  const stdout = options.stdout ?? ((line: string) => process.stdout.write(line));
  const stderr = options.stderr ?? ((line: string) => process.stderr.write(line));
  const raw = options.databaseUrl ?? process.env.DATABASE_URL;
  const databaseUrl = raw?.trim() ?? '';

  if (databaseUrl.length === 0) {
    writeLine(stderr, {
      ok: false,
      code: 'DATABASE_URL_REQUIRED',
      message: 'DATABASE_URL is required',
    });
    return 2;
  }

  let db: Db | undefined;
  try {
    db = createDb(databaseUrl, { max: 1, onnotice: () => undefined });
    const result = await runMigrations(
      db,
      options.sqlDirectory === undefined ? {} : { sqlDirectory: options.sqlDirectory },
    );
    writeLine(stdout, { ok: true, applied: result.applied, skipped: result.skipped });
    return 0;
  } catch (error) {
    writeLine(stderr, {
      ok: false,
      code: error instanceof MigrationError ? error.code : 'MIGRATION_FAILED',
      message: redactMigrateError(error, databaseUrl),
    });
    return 1;
  } finally {
    if (db !== undefined) {
      await db.end({ timeout: 5 }).catch(() => undefined);
    }
  }
}

if (import.meta.main) {
  process.exit(await runMigrateCli());
}
