import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';

export interface IdempotencyKeyInput {
  readonly organizationId: string;
  readonly userId: string;
  readonly operation: string;
  readonly requestId: string;
  readonly requestHash: string;
}

export type IdempotencyClaim =
  | { readonly replay: null }
  | { readonly replay: Readonly<Record<string, unknown>> };

/**
 * The idempotency row is claimed inside the caller's transaction. A competing
 * request blocks on the primary key until the first commits, then reads its
 * result instead of executing the business write twice.
 */
export async function claimIdempotency(
  tx: DbExecutor,
  key: IdempotencyKeyInput,
): Promise<IdempotencyClaim> {
  const inserted = (await tx`
    insert into idempotency_keys (
      organization_id, user_id, operation, request_id, request_hash, result
    ) values (
      ${key.organizationId}, ${key.userId}, ${key.operation}, ${key.requestId},
      ${key.requestHash}, '{}'::jsonb
    )
    on conflict (organization_id, user_id, operation, request_id) do nothing
    returning request_id
  `) as unknown as { request_id: string }[];

  if (inserted.length > 0) return { replay: null };

  const rows = (await tx`
    select request_hash, result from idempotency_keys
    where organization_id = ${key.organizationId}
      and user_id = ${key.userId}
      and operation = ${key.operation}
      and request_id = ${key.requestId}
    for update
  `) as unknown as { request_hash: string; result: Record<string, unknown> }[];
  const row = rows[0];
  if (!row) throw new AppError('CONFLICT', 'Request is already owned by another call');
  if (row.request_hash !== key.requestHash) {
    throw new AppError('CONFLICT', 'requestId was reused with different parameters');
  }
  if (Object.keys(row.result).length === 0) {
    throw new AppError('CONFLICT', 'Request is still being committed');
  }
  return { replay: row.result };
}

export async function completeIdempotency(
  tx: DbExecutor,
  key: IdempotencyKeyInput,
  result: Readonly<Record<string, unknown>>,
): Promise<void> {
  await tx`
    update idempotency_keys
    set result = ${JSON.stringify(result)}::text::jsonb
    where organization_id = ${key.organizationId}
      and user_id = ${key.userId}
      and operation = ${key.operation}
      and request_id = ${key.requestId}
  `;
}

export function hashIdempotencyInput(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
