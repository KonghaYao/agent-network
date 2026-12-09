import { createAcdAdapter } from '@webots/acd';
import { createDb } from '@webots/db';
import { createFileService } from '@webots/files';
import { createLogger } from '@webots/kernel';
import { readFileSync } from 'node:fs';
import { loadConfig } from '../config.ts';

interface SweepCliOptions {
  readonly ttlMs?: number;
  readonly limit?: number;
  readonly maxAttempts?: number;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

/**
 * Runs one bounded orphan-cleanup batch. The server also schedules this every
 * minute; the CLI is the observable acceptance/operations entry point and
 * accepts an explicit TTL so a sweep can be verified without waiting 24h.
 */
export async function runAttachmentCleanupCli(options: SweepCliOptions = {}): Promise<number> {
  const stdout = options.stdout ?? ((line) => process.stdout.write(line));
  const stderr = options.stderr ?? ((line) => process.stderr.write(line));
  const config = loadConfig();
  const databaseUrl = config.dependencies.databaseUrl;
  if (databaseUrl === undefined) {
    stderr(`${JSON.stringify({ ok: false, code: 'DATABASE_URL_REQUIRED' })}\n`);
    return 2;
  }
  if (config.acd === null) {
    stderr(`${JSON.stringify({ ok: false, code: 'ACD_REQUIRED' })}\n`);
    return 2;
  }

  let db: ReturnType<typeof createDb> | undefined;
  try {
    db = createDb(databaseUrl, { max: 2 });
    const acd = createAcdAdapter({
      baseUrl: config.acd.url,
      serviceToken: config.acd.serviceToken,
      issuer: config.acd.issuer,
      audience: config.acd.audience,
      privateKeyPem: readFileSync(config.acd.signingPrivateKeyFile, 'utf8'),
      timeoutMs: config.acd.timeoutMs,
      tokenTtlSeconds: config.acd.tokenTtlSeconds,
    });
    const logger = createLogger({
      service: 'webots-attachment-cleanup',
      sink: (line) => stderr(line),
    });
    const files = createFileService(db, acd, { logger });
    const result = await files.attachmentCleanup.sweep({
      ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
    });
    stdout(`${JSON.stringify({ ok: true, ...result })}\n`);
    return 0;
  } catch (error) {
    stderr(
      `${JSON.stringify({
        ok: false,
        code: 'SWEEP_FAILED',
        error_name: error instanceof Error ? error.name : 'UnknownError',
      })}\n`,
    );
    return 1;
  } finally {
    await db?.end({ timeout: 4 });
  }
}

function numericArg(name: string): number | undefined {
  const prefix = `--${name}=`;
  const arg = process.argv.find((value) => value.startsWith(prefix));
  if (arg === undefined) return undefined;
  const parsed = Number(arg.slice(prefix.length));
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return parsed;
}

if (import.meta.main) {
  const ttlMs = numericArg('ttl-ms');
  const limit = numericArg('limit');
  const maxAttempts = numericArg('max-attempts');
  const code = await runAttachmentCleanupCli({
    ...(ttlMs === undefined ? {} : { ttlMs }),
    ...(limit === undefined ? {} : { limit }),
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
  });
  process.exit(code);
}
