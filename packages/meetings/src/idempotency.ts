import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';

export interface MeetingIdempotencyKey {
  readonly organizationId: string;
  readonly userId: string;
  readonly requestId: string;
  readonly requestHash: string;
}

export async function claimIdempotency(tx: DbExecutor, key: MeetingIdempotencyKey): Promise<string | null> {
  const inserted = (await tx`
    insert into idempotency_keys (organization_id, user_id, operation, request_id, request_hash, result)
    values (${key.organizationId}, ${key.userId}, 'meeting.create', ${key.requestId}, ${key.requestHash}, '{}'::jsonb)
    on conflict (organization_id, user_id, operation, request_id) do nothing returning request_id
  `) as unknown as unknown[];
  if (inserted.length) return null;
  const rows = (await tx`
    select request_hash, result from idempotency_keys
    where organization_id = ${key.organizationId} and user_id = ${key.userId}
      and operation = 'meeting.create' and request_id = ${key.requestId} for update
  `) as unknown as { request_hash: string; result: { meetingId?: string } }[];
  const row = rows[0];
  if (!row || row.request_hash !== key.requestHash || !row.result.meetingId) {
    throw new AppError('CONFLICT', 'requestId 已用于不同的会议请求');
  }
  return row.result.meetingId;
}

export async function completeIdempotency(tx: DbExecutor, key: MeetingIdempotencyKey, meetingId: string): Promise<void> {
  await tx`
    update idempotency_keys set result = ${JSON.stringify({ meetingId })}::text::jsonb
    where organization_id = ${key.organizationId} and user_id = ${key.userId}
      and operation = 'meeting.create' and request_id = ${key.requestId}
  `;
}

export function hashCreate(value: { parentRoomId: string; title: string | null; participantUserIds: readonly string[] }): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
