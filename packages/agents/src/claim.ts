import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  AgentClaimIdentity,
  AgentDevicePort,
  ClaimCodeStatus,
  ClaimCodeView,
  ConfirmAgentClaimInput,
  ConfirmAgentClaimResult,
} from './contracts.ts';
import { dateString, optionalDateString } from './sql.ts';

/** Claim codes are one-time secrets: only a domain-separated digest is stored. */
export const CLAIM_CODE_PREFIX = 'wbc_';
export const CLAIM_CODE_HASH_PREFIX = 'webots:v2:agent-claim:';
export const CLAIM_CODE_TTL_SECONDS = 600;
export const CLAIM_CODE_TTL_MIN_SECONDS = 60;
export const CLAIM_CODE_TTL_MAX_SECONDS = 3600;
const CLAIM_CODE_BYTES = 24;
const CLAIM_CODE_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

interface ClaimCodeRow {
  readonly id: string;
  readonly agent_user_id: string;
  readonly status: ClaimCodeStatus;
  readonly expires_at: Date | string;
  readonly expired: boolean;
  readonly used_at: Date | string | null;
  readonly revoked_at: Date | string | null;
  readonly created_at: Date | string;
}

interface ClaimAgentRow {
  readonly id: string;
  readonly display_name: string;
  readonly kind: string;
  readonly status: string;
  readonly membership_status: string | null;
}

interface SubjectBindingRow {
  readonly user_id: string;
  readonly revoked_at: Date | string | null;
}

export function generateClaimCode(): string {
  return `${CLAIM_CODE_PREFIX}${randomBytes(CLAIM_CODE_BYTES).toString('base64url')}`;
}

export function hashClaimCode(code: string): string {
  return createHash('sha256').update(`${CLAIM_CODE_HASH_PREFIX}${code}`).digest('hex');
}

/**
 * Claim codes are case-sensitive high-entropy strings. A malformed value is
 * treated as an authentication failure, not an argument error, so callers
 * cannot probe code formats.
 */
export function normalizeClaimCode(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError('UNAUTHORIZED', 'Claim code is invalid');
  }
  const code = value.trim();
  if (!CLAIM_CODE_PATTERN.test(code)) {
    throw new AppError('UNAUTHORIZED', 'Claim code is invalid');
  }
  return code;
}

export function normalizeClaimCodeTtl(value: unknown): number {
  if (value === undefined) return CLAIM_CODE_TTL_SECONDS;
  if (!Number.isInteger(value)) {
    throw new AppError('INVALID_ARGUMENT', 'ttlSeconds must be an integer');
  }
  const ttl = value as number;
  if (ttl < CLAIM_CODE_TTL_MIN_SECONDS || ttl > CLAIM_CODE_TTL_MAX_SECONDS) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `ttlSeconds must be between ${CLAIM_CODE_TTL_MIN_SECONDS} and ${CLAIM_CODE_TTL_MAX_SECONDS}`,
    );
  }
  return ttl;
}

export function normalizeClaimDeviceName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'deviceName is required');
  }
  const name = value.trim();
  if (name.length === 0 || name.length > 200) {
    throw new AppError('INVALID_ARGUMENT', 'deviceName must be between 1 and 200 characters');
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new AppError('INVALID_ARGUMENT', 'deviceName must not contain control characters');
  }
  return name;
}

export function normalizeClaimPlatform(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'platform must be a string or null');
  }
  const platform = value.trim();
  if (platform.length === 0) return null;
  if (platform.length > 64) {
    throw new AppError('INVALID_ARGUMENT', 'platform must be at most 64 characters');
  }
  if (/[\u0000-\u001f\u007f]/.test(platform)) {
    throw new AppError('INVALID_ARGUMENT', 'platform must not contain control characters');
  }
  return platform;
}

export function claimCodeView(row: {
  readonly id: string;
  readonly agent_user_id: string;
  readonly created_by_user_id: string;
  readonly status: ClaimCodeStatus;
  readonly expires_at: Date | string;
  readonly used_at: Date | string | null;
  readonly revoked_at: Date | string | null;
  readonly created_at: Date | string;
}): ClaimCodeView {
  return {
    id: row.id,
    agentId: row.agent_user_id,
    createdByUserId: row.created_by_user_id,
    status: row.status,
    expiresAt: dateString(row.expires_at),
    usedAt: optionalDateString(row.used_at),
    revokedAt: optionalDateString(row.revoked_at),
    createdAt: dateString(row.created_at),
  };
}

/**
 * Agent-side claim confirmation. The caller has already verified the Logto
 * bearer token; this service owns the single transaction that consumes the
 * code, rotates the bound subject and replaces the Agent device.
 */
export class AgentClaimService {
  readonly #db: Db;
  readonly #devices: AgentDevicePort;

  constructor(db: Db, devices: AgentDevicePort) {
    this.#db = db;
    this.#devices = devices;
  }

  async confirmClaim(
    identity: AgentClaimIdentity,
    input: ConfirmAgentClaimInput,
  ): Promise<ConfirmAgentClaimResult> {
    const code = normalizeClaimCode(input.code);
    const deviceName = normalizeClaimDeviceName(input.deviceName);
    const platform = normalizeClaimPlatform(input.platform);
    const codeHash = hashClaimCode(code);

    return this.#db.begin(async (tx) => {
      // Read the owner before taking the advisory lock so lock ordering matches
      // disable/archive (agent lock first, then claim-code rows). This avoids a
      // deadlock between a concurrent claim and disable.
      const owners = (await tx`
        select agent_user_id from agent_claim_codes
        where code_hash = ${codeHash}
        limit 1
      `) as unknown as { agent_user_id: string }[];
      const owner = owners[0];
      if (!owner) throw invalidClaimCode();

      await lockAgent(tx, owner.agent_user_id);

      const codes = (await tx`
        select *, (expires_at <= clock_timestamp()) as expired
        from agent_claim_codes
        where code_hash = ${codeHash}
        for update
      `) as unknown as ClaimCodeRow[];
      const claimCode = codes[0];
      if (!claimCode) throw invalidClaimCode();

      const agent = await loadClaimAgent(
        tx,
        claimCode.agent_user_id,
        identity.organizationId,
      );
      if (agent === null) throw invalidClaimCode();
      if (agent.kind !== 'agent') throw invalidClaimCode();
      if (agent.membership_status !== 'active') {
        throw new AppError('FORBIDDEN', 'Agent is not an active member of this organization');
      }
      assertCodeUsable(claimCode);
      if (agent.status !== 'active') {
        throw new AppError('CONFLICT', 'Agent is not active');
      }

      const bindings = (await tx`
        select user_id, revoked_at
        from identity_bindings
        where issuer = ${identity.issuer}
          and subject = ${identity.subject}
        order by created_at
      `) as unknown as SubjectBindingRow[];
      for (const binding of bindings) {
        if (binding.revoked_at !== null) {
          throw new AppError(
            'CONFLICT',
            'This Logto subject was already used; create a new M2M app',
          );
        }
        if (binding.user_id !== agent.id) {
          throw new AppError(
            'CONFLICT',
            'This Logto subject is already bound to another Agent',
          );
        }
      }

      // Re-claiming an already bound Agent rotates its subject. Every old
      // binding is revoked, including an active binding for this same subject.
      const revokedBindings = (await tx`
        update identity_bindings
        set revoked_at = clock_timestamp(),
            revoked_by = ${agent.id}
        where user_id = ${agent.id}
          and binding_type = 'm2m_app'
          and revoked_at is null
        returning id
      `) as unknown as { id: string }[];

      const revokedDevices = await this.#devices.revokeAgentDevices(tx, {
        agentUserId: agent.id,
        actorUserId: agent.id,
        reason: 'agent_reclaimed',
      });

      const provisioned = await this.#devices.provisionAgentDevice(tx, {
        agentUserId: agent.id,
        name: deviceName,
        platform,
      });

      await tx`
        insert into identity_bindings (
          user_id, issuer, subject, binding_type, last_seen_at
        ) values (
          ${agent.id}, ${identity.issuer}, ${identity.subject}, 'm2m_app',
          clock_timestamp()
        )
      `.catch((error: unknown) => {
        // Two concurrent claims for different Agents with the same subject:
        // the earlier non-concurrent check cannot see the other insert yet.
        if (isUniqueViolation(error)) {
          throw new AppError(
            'CONFLICT',
            'This Logto subject is already bound to another Agent',
          );
        }
        throw error;
      });

      const used = (await tx`
        update agent_claim_codes
        set status = 'used',
            used_at = clock_timestamp(),
            updated_at = clock_timestamp()
        where id = ${claimCode.id}
        returning used_at
      `) as unknown as { used_at: Date | string }[];
      const usedAt = used[0]?.used_at;
      if (usedAt === undefined) throw new Error('claim code update failed');

      // One active code per Agent is enforced by an index, but a replay or a
      // manually repaired row must not leave a second code redeemable.
      await tx`
        update agent_claim_codes
        set status = 'revoked',
            revoked_at = clock_timestamp(),
            updated_at = clock_timestamp()
        where agent_user_id = ${agent.id}
          and status = 'active'
          and id <> ${claimCode.id}
      `;

      await tx`
        insert into audit_log (
          organization_id, actor_user_id, action, object_type, object_id,
          result, metadata
        ) values (
          ${identity.organizationId}, ${agent.id}, 'agent.claim_confirm',
          'agent', ${agent.id}, 'success',
          ${tx.json({
            claimCodeId: claimCode.id,
            bindingId: provisioned.binding.id,
            deviceId: provisioned.device.id,
            connectionId: provisioned.connection.id,
            replacedBindings: revokedBindings.length,
            replacedDevices: revokedDevices.devices,
            replacedConnections: revokedDevices.connections,
            deviceName,
            platform,
          })}
        )
      `;

      return {
        agent: {
          id: agent.id,
          displayName: agent.display_name,
          organizationId: identity.organizationId,
        },
        claimCode: {
          id: claimCode.id,
          usedAt: dateString(usedAt),
        },
        device: provisioned.device,
        binding: provisioned.binding,
        connection: provisioned.connection,
      };
    });
  }
}

export function createAgentClaimService(
  db: Db,
  devices: AgentDevicePort,
): AgentClaimService {
  return new AgentClaimService(db, devices);
}

async function loadClaimAgent(
  tx: DbExecutor,
  agentId: string,
  organizationId: string,
): Promise<ClaimAgentRow | null> {
  const rows = (await tx`
    select
      u.id,
      u.display_name,
      u.kind,
      u.status,
      om.status as membership_status
    from users u
    left join organization_members om
      on om.user_id = u.id
     and om.organization_id = ${organizationId}
    where u.id = ${agentId}
    limit 1
  `) as unknown as ClaimAgentRow[];
  return rows[0] ?? null;
}

function assertCodeUsable(row: ClaimCodeRow): void {
  if (row.status === 'used') {
    throw new AppError('CONFLICT', 'Claim code was already used');
  }
  if (row.status === 'revoked') {
    throw new AppError('CONFLICT', 'Claim code was revoked');
  }
  if (row.status === 'expired' || row.expired) {
    throw new AppError('CONFLICT', 'Claim code has expired');
  }
  if (row.status !== 'active') {
    throw new AppError('CONFLICT', 'Claim code is not active');
  }
}

function invalidClaimCode(): AppError {
  return new AppError('UNAUTHORIZED', 'Claim code is invalid');
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: unknown }).code === '23505';
}

/** Same advisory key as Agent administration so claim/disable serialize. */
export async function lockAgent(tx: DbExecutor, agentId: string): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtext(${`agent:${agentId}`})::bigint)`;
}
