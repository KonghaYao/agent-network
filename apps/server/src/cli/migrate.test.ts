import { describe, expect, test } from 'bun:test';
import { runMigrateCli } from './migrate.ts';

interface Capture {
  readonly stdout: string[];
  readonly stderr: string[];
  readonly opts: {
    readonly stdout: (line: string) => void;
    readonly stderr: (line: string) => void;
  };
}

function capture(): Capture {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    opts: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
  };
}

describe('db:migrate CLI', () => {
  test('requires DATABASE_URL and exits 2', async () => {
    const output = capture();
    const code = await runMigrateCli({ databaseUrl: '', ...output.opts });

    expect(code).toBe(2);
    expect(output.stdout).toEqual([]);
    expect(JSON.parse(output.stderr.join(''))).toEqual({
      ok: false,
      code: 'DATABASE_URL_REQUIRED',
      message: 'DATABASE_URL is required',
    });
  }, 15000);

  test('bad connection URL exits non-zero without leaking its password', async () => {
    const output = capture();
    const secret = 'not-a-real-secret-for-tests';
    const code = await runMigrateCli({
      databaseUrl: `postgres://webots_app:${secret}@127.0.0.1:1/webots`,
      ...output.opts,
    });

    expect(code).toBe(1);
    expect(output.stdout).toEqual([]);
    const combined = output.stderr.join('');
    expect(combined).not.toContain(secret);
    expect(combined).not.toContain('webots_app:' + secret);
    const failure = JSON.parse(combined) as { ok?: boolean; code?: string; message?: string };
    expect(failure.ok).toBe(false);
    expect(failure.code).toBe('MIGRATION_FAILED');
    expect(typeof failure.message).toBe('string');
  }, 15000);
});
