import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import {
  claimIdempotency,
  completeIdempotency,
  ensureActiveOrganizationMembers,
  hashIdempotencyInput,
} from '@webots/project';
import {
  EMPTY_REVOCATION,
  type AgentAuditEntry,
  type AgentAvailabilityResult,
  type AgentClaimStatus,
  type AgentListScope,
  type AgentManagementRole,
  type AgentManagerView,
  type AgentOwnerView,
  type AgentReasonInput,
  type AgentRevocationSummary,
  type AgentStateResult,
  type AgentStatus,
  type AgentTransferDecisionInput,
  type AgentTransferResult,
  type AgentTransferStatus,
  type AgentTransferView,
  type AgentView,
  type ClaimCodeStatus,
  type ClaimCodeView,
  type ConfigureAgentInput,
  type ConfigureAgentResult,
  type CreateAgentInput,
  type CreateAgentResult,
  type CreateAgentTransferInput,
  type CreateAgentTransferResult,
  type CreateClaimCodeInput,
  type CreateClaimCodeResult,
  type DelegateManagerInput,
  type DelegateManagerResult,
  type IncomingAgentTransferView,
  type ListAgentsInput,
  type OrganizationPersonView,
  type RemoveManagerResult,
} from './contracts.ts';
import {
  claimCodeView,
  generateClaimCode,
  hashClaimCode,
  lockAgent,
  normalizeClaimCodeTtl,
} from './claim.ts';
import {
  agentNotFound,
  dateString,
  hasField,
  normalizeAvatarUrl,
  normalizeDescription,
  normalizeName,
  normalizeReason,
  normalizeRuntimeKind,
  normalizeRuntimeRef,
  optionalDateString,
  parseRequestId,
  parseUuid,
} from './sql.ts';
import {
  cancelOpenDeliveries,
  isUniqueViolation,
  normalizeTransferTtl,
  transferView,
  TRANSFER_ACCEPT_OPERATION,
  TRANSFER_CANCEL_OPERATION,
  TRANSFER_CREATE_OPERATION,
  TRANSFER_REJECT_OPERATION,
  type TransferRow,
  type TransferViewRow,
} from './transfer.ts';

const CREATE_OPERATION = 'agent.create';
const CONFIGURE_OPERATION = 'agent.configure';
const DELEGATE_OPERATION = 'agent.delegate';
const DEFAULT_RUNTIME_KIND = 'logto_m2m';
const LIST_LIMIT = 100;
const AUDIT_LIMIT = 50;
const TRANSFER_LIST_LIMIT = 100;

interface AgentRow {
  readonly id: string;
  readonly display_name: string;
  readonly avatar_url: string | null;
  readonly status: AgentStatus;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
  readonly disabled_at: Date | string | null;
  readonly archived_at: Date | string | null;
  readonly suspended_at: Date | string | null;
  readonly suspended_reason: string | null;
  readonly runtime_kind: string | null;
  readonly runtime_ref: string | null;
  readonly capabilities: Record<string, unknown> | null;
  readonly has_binding: boolean;
  readonly has_pending_claim: boolean;
  readonly in_org: boolean;
}

interface ManagementRow {
  readonly role: AgentManagementRole;
}

interface OwnerRow {
  readonly manager_user_id: string;
  readonly display_name: string;
  readonly status: string;
  readonly granted_at: Date | string;
}

interface ManagerRow extends OwnerRow {}

interface ManageAccess {
  readonly row: AgentRow;
  readonly role: AgentManagementRole;
}

interface TransferOutcome {
  readonly transferId: string;
  readonly replayed: boolean;
  readonly expired?: boolean;
}

interface TargetHumanRow {
  readonly id: string;
}

interface AgentChangeRow {
  readonly id: string;
}

interface ClaimCodeRow {
  readonly id: string;
  readonly agent_user_id: string;
  readonly created_by_user_id: string;
  readonly status: ClaimCodeStatus;
  readonly expires_at: Date | string;
  readonly expired: boolean;
  readonly used_at: Date | string | null;
  readonly revoked_at: Date | string | null;
  readonly created_at: Date | string;
}

interface ConfigurePlan {
  readonly name?: string;
  readonly avatarUrl?: string | null;
  readonly description?: string | null;
  readonly runtimeKind?: string;
  readonly runtimeRef?: string | null;
}

/**
 * Local Agent administration. A human creates the local Agent user, profile
 * and owner relation; Logto M2M credentials are intentionally absent until the
 * claim flow (M5-03) binds them. Disable/archive revoke every active identity,
 * device and pending claim in the same transaction so the next request fails
 * authentication while messages/tasks/files keep their original author row.
 */
export class AgentsService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async listAgents(
    principal: ActorPrincipal,
    input: ListAgentsInput = {},
  ): Promise<readonly AgentView[]> {
    if (principal.kind === 'agent') {
      return [await this.getAgent(principal, principal.userId)];
    }

    const scope = normalizeScope(input.scope);
    const includeArchived = input.includeArchived !== false;
    const rows = (await this.#db`
      select distinct u.id
      from users u
      join organization_members om
        on om.organization_id = ${principal.organizationId}
       and om.user_id = u.id
      join agent_managements m
        on m.agent_user_id = u.id
       and m.manager_user_id = ${principal.userId}
       and m.status = 'active'
      where u.kind = 'agent'
        and (${scope === 'all'} or m.role = ${scope})
        and (${includeArchived} or u.status <> 'archived')
      order by u.id
      limit ${LIST_LIMIT}
    `) as unknown as { id: string }[];

    const views: AgentView[] = [];
    for (const row of rows) {
      const access = await this.#loadManageAccess(this.#db, principal, row.id);
      views.push(await this.#toView(this.#db, access.row, access.role, false));
    }
    return views;
  }

  async getAgent(principal: ActorPrincipal, agentIdInput: string): Promise<AgentView> {
    const agentId = parseUuid(agentIdInput, 'agentId');

    if (principal.kind === 'agent') {
      // An Agent token may read itself only. No management identities or
      // device inventory are returned on this path.
      if (agentId !== principal.userId) throw agentNotFound();
      const row = await this.#loadAgentRow(this.#db, principal.organizationId, agentId);
      if (row === null) throw agentNotFound();
      return this.#toView(this.#db, row, 'self', true);
    }

    const access = await this.#loadManageAccess(this.#db, principal, agentId);
    return this.#toView(this.#db, access.row, access.role, false);
  }

  async createAgent(
    principal: ActorPrincipal,
    input: CreateAgentInput,
  ): Promise<CreateAgentResult> {
    assertHuman(principal);
    const requestId = parseRequestId(input.requestId);
    const name = normalizeName(input.name);
    const description =
      input.description === undefined ? null : normalizeDescription(input.description);
    const avatarUrl =
      input.avatarUrl === undefined ? null : normalizeAvatarUrl(input.avatarUrl);
    const runtimeKind =
      input.runtimeKind === undefined
        ? DEFAULT_RUNTIME_KIND
        : normalizeRuntimeKind(input.runtimeKind);
    const runtimeRef =
      input.runtimeRef === undefined ? null : normalizeRuntimeRef(input.runtimeRef);

    const key = {
      organizationId: principal.organizationId,
      userId: principal.userId,
      operation: CREATE_OPERATION,
      requestId,
      requestHash: hashIdempotencyInput({
        organizationId: principal.organizationId,
        ownerUserId: principal.userId,
        name,
        description,
        avatarUrl,
        runtimeKind,
        runtimeRef,
      }),
    };

    const outcome = await this.#db.begin(async (tx) => {
      const claim = await claimIdempotency(tx, key);
      if (claim.replay !== null) {
        return { agentId: readAgentId(claim.replay), replayed: true };
      }

      // A human owner must still be an active member of the active
      // organization. The session already carries the organization context.
      await ensureActiveOrganizationMembers(
        tx,
        principal.organizationId,
        [principal.userId],
        'FORBIDDEN',
      );

      const agentId = crypto.randomUUID();
      const capabilities =
        description === null ? {} : { description };

      await tx`
        insert into users (id, kind, display_name, status, default_organization_id)
        values (
          ${agentId}, 'agent', ${name}, 'active', ${principal.organizationId}
        )
      `;
      await tx`
        insert into organization_members (
          organization_id, user_id, roles, status, synced_at
        ) values (
          ${principal.organizationId}, ${agentId}, array['Agent'], 'active', now()
        )
      `;
      await tx`
        insert into agent_profiles (
          user_id, runtime_kind, runtime_ref, capabilities
        ) values (
          ${agentId}, ${runtimeKind}, ${runtimeRef}, ${tx.json(capabilities)}
        )
      `;
      await tx`
        insert into agent_managements (
          agent_user_id, manager_user_id, role, status, granted_by
        ) values (
          ${agentId}, ${principal.userId}, 'owner', 'active', ${principal.userId}
        )
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.create',
        agentId,
        metadata: {
          requestId,
          after: { name, description, avatarUrl, runtimeKind, runtimeRef },
        },
      });
      await completeIdempotency(tx, key, { agentId });
      return { agentId, replayed: false };
    });

    const agent = await this.getAgent(principal, outcome.agentId);
    return { agent, replayed: outcome.replayed };
  }

  async configureAgent(
    principal: ActorPrincipal,
    agentIdInput: string,
    input: ConfigureAgentInput,
  ): Promise<ConfigureAgentResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const requestId = parseRequestId(input.requestId);
    const plan = normalizeConfigurePlan(input);
    if (Object.keys(plan).length === 0) {
      throw new AppError('INVALID_ARGUMENT', 'At least one Agent field must be provided');
    }

    const key = {
      organizationId: principal.organizationId,
      userId: principal.userId,
      operation: CONFIGURE_OPERATION,
      requestId,
      requestHash: hashIdempotencyInput({
        organizationId: principal.organizationId,
        agentId,
        plan,
      }),
    };

    const outcome = await this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner', 'manager'], 'configure this Agent');

      const claim = await claimIdempotency(tx, key);
      if (claim.replay !== null) {
        return { replayed: true };
      }

      const before = changeSnapshot(access.row);
      const capabilities = capabilitiesObject(access.row.capabilities);
      let profileChanged = false;

      if (hasField(plan, 'description')) {
        if (plan.description === null || plan.description === undefined) {
          delete capabilities.description;
        } else {
          capabilities.description = plan.description;
        }
        profileChanged = true;
      }

      const runtimeKind =
        plan.runtimeKind === undefined
          ? (access.row.runtime_kind ?? 'external')
          : plan.runtimeKind;
      const runtimeRef =
        plan.runtimeRef === undefined ? access.row.runtime_ref : plan.runtimeRef;
      if (plan.runtimeKind !== undefined || plan.runtimeRef !== undefined) {
        profileChanged = true;
      }

      if (plan.name !== undefined || plan.avatarUrl !== undefined) {
        await tx`
          update users
          set display_name = ${plan.name ?? access.row.display_name},
              avatar_url = ${hasField(plan, 'avatarUrl') ? (plan.avatarUrl ?? null) : access.row.avatar_url},
              updated_at = now()
          where id = ${agentId}
        `;
      }

      if (profileChanged) {
        await tx`
          insert into agent_profiles (
            user_id, runtime_kind, runtime_ref, capabilities
          ) values (
            ${agentId}, ${runtimeKind}, ${runtimeRef}, ${tx.json(capabilities)}
          )
          on conflict (user_id) do update
          set runtime_kind = excluded.runtime_kind,
              runtime_ref = excluded.runtime_ref,
              capabilities = excluded.capabilities,
              updated_at = now()
        `;
      }

      const updated = await this.#loadAgentRow(tx, principal.organizationId, agentId);
      if (updated === null) throw agentNotFound();
      const after = changeSnapshot(updated);
      if (!sameSnapshot(before, after)) {
        await this.#audit(tx, {
          organizationId: principal.organizationId,
          actorUserId: principal.userId,
          action: 'agent.configure',
          agentId,
          metadata: { requestId, before, after },
        });
      }

      await completeIdempotency(tx, key, { agentId });
      return { replayed: false };
    });

    const agent = await this.getAgent(principal, agentId);
    return { agent, replayed: outcome.replayed };
  }

  async delegateManager(
    principal: ActorPrincipal,
    agentIdInput: string,
    input: DelegateManagerInput,
  ): Promise<DelegateManagerResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const managerUserId = parseUuid(input.managerUserId, 'managerUserId');
    const requestId = parseRequestId(input.requestId);

    const key = {
      organizationId: principal.organizationId,
      userId: principal.userId,
      operation: DELEGATE_OPERATION,
      requestId,
      requestHash: hashIdempotencyInput({
        organizationId: principal.organizationId,
        agentId,
        managerUserId,
      }),
    };

    const outcome = await this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner'], 'delegate Agent management');

      const claim = await claimIdempotency(tx, key);
      if (claim.replay !== null) return { replayed: true };

      if (managerUserId === access.row.id) {
        throw new AppError('INVALID_ARGUMENT', 'An Agent cannot manage itself');
      }

      const members = await ensureActiveOrganizationMembers(
        tx,
        principal.organizationId,
        [managerUserId],
        'TARGET_INVALID',
      );
      if (members.get(managerUserId)?.kind !== 'human') {
        throw new AppError('TARGET_INVALID', 'Manager must be a human organization member');
      }

      const owner = await this.#loadOwner(tx, agentId);
      if (owner !== null && owner.manager_user_id === managerUserId) {
        throw new AppError('CONFLICT', 'The owner already manages this Agent');
      }

      const existing = (await tx`
        select id from agent_managements
        where agent_user_id = ${agentId}
          and manager_user_id = ${managerUserId}
          and role = 'manager'
          and status = 'active'
        limit 1
      `) as unknown as { id: string }[];

      if (existing.length === 0) {
        await tx`
          insert into agent_managements (
            agent_user_id, manager_user_id, role, status, granted_by
          ) values (
            ${agentId}, ${managerUserId}, 'manager', 'active', ${principal.userId}
          )
        `;
        await this.#audit(tx, {
          organizationId: principal.organizationId,
          actorUserId: principal.userId,
          action: 'agent.manager_delegate',
          agentId,
          metadata: {
            requestId,
            managerUserId,
            before: { relation: null },
            after: { relation: 'manager', status: 'active' },
          },
        });
      }

      await completeIdempotency(tx, key, { agentId, managerUserId });
      return { replayed: existing.length > 0 };
    });

    const manager = await this.#loadManager(this.#db, agentId, managerUserId);
    if (manager === null) {
      throw new AppError('CONFLICT', 'Manager relation was not persisted');
    }
    return { manager, replayed: outcome.replayed };
  }

  async removeManager(
    principal: ActorPrincipal,
    agentIdInput: string,
    managerUserIdInput: string,
  ): Promise<RemoveManagerResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const managerUserId = parseUuid(managerUserIdInput, 'managerUserId');

    await this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner'], 'remove Agent managers');

      const owner = await this.#loadOwner(tx, agentId);
      if (owner !== null && owner.manager_user_id === managerUserId) {
        throw new AppError('CONFLICT', 'The Agent owner cannot be removed');
      }

      const rows = (await tx`
        update agent_managements
        set status = 'revoked',
            revoked_at = now(),
            revoked_by = ${principal.userId}
        where agent_user_id = ${agentId}
          and manager_user_id = ${managerUserId}
          and role = 'manager'
          and status = 'active'
        returning id
      `) as unknown as AgentChangeRow[];
      if (rows.length === 0) {
        throw new AppError('NOT_FOUND', 'Active Agent manager not found');
      }

      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.manager_remove',
        agentId,
        metadata: {
          managerUserId,
          before: { relation: 'manager', status: 'active' },
          after: { relation: 'manager', status: 'revoked' },
        },
      });
    });

    return { removed: true, managerUserId };
  }

  /**
   * Issues one short-lived, single-use claim code. Existing active codes are
   * revoked first so an Agent never has two redeemable codes. Only the SHA-256
   * digest is stored; the plaintext is present in this response only.
   */
  async createClaimCode(
    principal: ActorPrincipal,
    agentIdInput: string,
    input: CreateClaimCodeInput,
  ): Promise<CreateClaimCodeResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const requestId = parseRequestId(input.requestId);
    const ttlSeconds = normalizeClaimCodeTtl(input.ttlSeconds);
    const code = generateClaimCode();
    const codeHash = hashClaimCode(code);
    const requestHash = hashIdempotencyInput({
      organizationId: principal.organizationId,
      agentId,
      ttlSeconds,
    });

    return this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadClaimManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner', 'manager'], 'issue claim codes for this Agent');
      if (access.row.status !== 'active') {
        throw new AppError(
          'CONFLICT',
          'Restore the Agent before issuing a claim code',
        );
      }

      const existing = (await tx`
        select request_hash
        from agent_claim_codes
        where created_by_user_id = ${principal.userId}
          and request_key = ${requestId}
        limit 1
      `) as unknown as { request_hash: string }[];
      if (existing[0] !== undefined) {
        if (existing[0].request_hash !== requestHash) {
          throw new AppError(
            'CONFLICT',
            'requestId was already used with different input',
          );
        }
        throw new AppError(
          'CONFLICT',
          'Claim code was already issued for this requestId and cannot be shown again',
        );
      }

      await tx`
        update agent_claim_codes
        set status = 'expired',
            updated_at = clock_timestamp()
        where agent_user_id = ${agentId}
          and status = 'active'
          and expires_at <= clock_timestamp()
      `;
      await tx`
        update agent_claim_codes
        set status = 'revoked',
            revoked_at = clock_timestamp(),
            updated_at = clock_timestamp()
        where agent_user_id = ${agentId}
          and status = 'active'
      `;

      const rows = (await tx`
        insert into agent_claim_codes (
          agent_user_id, code_hash, created_by_user_id, expires_at,
          request_key, request_hash
        ) values (
          ${agentId}, ${codeHash}, ${principal.userId},
          clock_timestamp() + (${ttlSeconds}::int * interval '1 second'),
          ${requestId}, ${requestHash}
        )
        returning *
      `) as unknown as ClaimCodeRow[];
      const row = rows[0];
      if (!row) throw new Error('claim code insert failed');

      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.claim_code_create',
        agentId,
        metadata: {
          claimCodeId: row.id,
          expiresAt: dateString(row.expires_at),
          ttlSeconds,
        },
      });

      return { claimCode: claimCodeView(row), code };
    });
  }

  async revokeClaimCode(
    principal: ActorPrincipal,
    agentIdInput: string,
    claimCodeIdInput: string,
  ): Promise<ClaimCodeView> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const claimCodeId = parseUuid(claimCodeIdInput, 'claimCodeId');

    return this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadClaimManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner', 'manager'], 'revoke claim codes for this Agent');

      const rows = (await tx`
        select *, (expires_at <= clock_timestamp()) as expired
        from agent_claim_codes
        where id = ${claimCodeId}
          and agent_user_id = ${agentId}
        for update
      `) as unknown as ClaimCodeRow[];
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Claim code not found');
      if (row.status === 'used') {
        throw new AppError('CONFLICT', 'Claim code was already used');
      }
      if (row.status === 'revoked') return claimCodeView(row);
      if (row.status === 'expired' || row.expired) {
        throw new AppError('CONFLICT', 'Claim code has expired');
      }
      if (row.status !== 'active') {
        throw new AppError('CONFLICT', 'Claim code is not active');
      }

      const revoked = (await tx`
        update agent_claim_codes
        set status = 'revoked',
            revoked_at = clock_timestamp(),
            updated_at = clock_timestamp()
        where id = ${claimCodeId}
        returning *
      `) as unknown as ClaimCodeRow[];

      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.claim_code_revoke',
        agentId,
        metadata: {
          claimCodeId,
          expiresAt: dateString(row.expires_at),
        },
      });

      return claimCodeView(revoked[0]!);
    });
  }

  async disableAgent(
    principal: ActorPrincipal,
    agentIdInput: string,
    input: AgentReasonInput = {},
  ): Promise<AgentStateResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const reason = normalizeReason(input.reason);
    // Snapshot the owner before taking the Agent lock. A concurrent transfer
    // acceptance changes the owner while holding the same lock; rejecting that
    // interleaving leaves exactly one of accept/disable as the winner.
    const ownerBefore = await this.#ownerIdOutsideTransaction(agentId);

    return this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner', 'manager'], 'disable this Agent');
      await this.#assertOwnerStable(tx, agentId, ownerBefore);

      if (access.row.status === 'disabled') {
        await this.#cancelPendingTransfers(
          tx,
          principal.organizationId,
          agentId,
          principal.userId,
          'agent_disabled',
        );
        return {
          agent: await this.#toView(tx, access.row, access.role, false),
          changed: false,
          revoked: EMPTY_REVOCATION,
          requiresClaim: access.row.has_binding === false,
        };
      }

      const cancelledTransferIds = await this.#cancelPendingTransfers(
        tx,
        principal.organizationId,
        agentId,
        principal.userId,
        'agent_disabled',
      );
      const revoked = await this.#revokeAgentAccess(
        tx,
        agentId,
        principal.userId,
        'agent_disabled',
      );
      await tx`
        update users
        set status = 'disabled',
            disabled_at = coalesce(disabled_at, now()),
            updated_at = now()
        where id = ${agentId}
      `;
      await tx`
        update agent_profiles
        set suspended_at = null,
            suspended_reason = null,
            updated_at = now()
        where user_id = ${agentId}
          and (suspended_at is not null or suspended_reason is not null)
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.disable',
        agentId,
        metadata: {
          reason,
          before: { status: access.row.status },
          after: { status: 'disabled' },
          revoked,
          cancelledTransferIds,
        },
      });

      const updated = await this.#loadAgentRow(tx, principal.organizationId, agentId);
      if (updated === null) throw agentNotFound();
      return {
        agent: await this.#toView(tx, updated, access.role, false),
        changed: true,
        revoked,
        requiresClaim: true,
      };
    });
  }

  async restoreAgent(
    principal: ActorPrincipal,
    agentIdInput: string,
  ): Promise<AgentStateResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');

    return this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      if (access.row.status === 'archived') {
        throw new AppError('CONFLICT', 'Archived Agents cannot be restored');
      }
      assertRole(access.role, ['owner'], 'restore this Agent');

      if (access.row.status === 'active') {
        return {
          agent: await this.#toView(tx, access.row, access.role, false),
          changed: false,
          revoked: EMPTY_REVOCATION,
          requiresClaim: access.row.has_binding === false,
        };
      }

      await tx`
        update users
        set status = 'active',
            disabled_at = null,
            updated_at = now()
        where id = ${agentId}
      `;
      await tx`
        update agent_profiles
        set suspended_at = null,
            suspended_reason = null,
            updated_at = now()
        where user_id = ${agentId}
          and suspended_at is not null
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.restore',
        agentId,
        metadata: {
          before: { status: access.row.status },
          after: { status: 'active' },
          requiresNewClaim: true,
        },
      });

      const updated = await this.#loadAgentRow(tx, principal.organizationId, agentId);
      if (updated === null) throw agentNotFound();
      return {
        agent: await this.#toView(tx, updated, access.role, false),
        changed: true,
        revoked: EMPTY_REVOCATION,
        requiresClaim: updated.has_binding === false,
      };
    });
  }

  async archiveAgent(
    principal: ActorPrincipal,
    agentIdInput: string,
    input: AgentReasonInput = {},
  ): Promise<AgentStateResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const reason = normalizeReason(input.reason);
    const ownerBefore = await this.#ownerIdOutsideTransaction(agentId);

    return this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      if (access.row.status === 'archived') {
        throw new AppError('CONFLICT', 'Agent is already archived');
      }
      assertRole(access.role, ['owner'], 'archive this Agent');
      await this.#assertOwnerStable(tx, agentId, ownerBefore);

      const cancelledTransferIds = await this.#cancelPendingTransfers(
        tx,
        principal.organizationId,
        agentId,
        principal.userId,
        'agent_archived',
      );
      const revoked = await this.#revokeAgentAccess(
        tx,
        agentId,
        principal.userId,
        'agent_archived',
      );
      await tx`
        update users
        set status = 'archived',
            archived_at = coalesce(archived_at, now()),
            updated_at = now()
        where id = ${agentId}
      `;
      await tx`
        update agent_profiles
        set archived_at = coalesce(archived_at, now()),
            suspended_at = null,
            suspended_reason = null,
            updated_at = now()
        where user_id = ${agentId}
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.archive',
        agentId,
        metadata: {
          reason,
          before: { status: access.row.status },
          after: { status: 'archived' },
          revoked,
          cancelledTransferIds,
        },
      });

      const updated = await this.#loadAgentRow(tx, principal.organizationId, agentId);
      if (updated === null) throw agentNotFound();
      return {
        agent: await this.#toView(tx, updated, access.role, false),
        changed: true,
        revoked,
        requiresClaim: updated.has_binding === false,
      };
    });
  }

  async pauseAgent(
    principal: ActorPrincipal,
    agentIdInput: string,
    input: AgentReasonInput = {},
  ): Promise<AgentAvailabilityResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const reason = normalizeReason(input.reason);

    return this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner', 'manager'], 'pause this Agent');
      if (access.row.status !== 'active') {
        throw new AppError('CONFLICT', 'Only an active Agent can be paused');
      }

      if (access.row.suspended_at !== null) {
        return {
          agent: await this.#toView(tx, access.row, access.role, false),
          changed: false,
        };
      }

      await tx`
        insert into agent_profiles (user_id, suspended_at, suspended_reason)
        values (${agentId}, clock_timestamp(), ${reason})
        on conflict (user_id) do update
        set suspended_at = excluded.suspended_at,
            suspended_reason = excluded.suspended_reason,
            updated_at = now()
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.pause',
        agentId,
        metadata: {
          reason,
          before: { suspendedAt: null },
          after: { suspendedAt: new Date().toISOString() },
        },
      });

      const updated = await this.#loadAgentRow(tx, principal.organizationId, agentId);
      if (updated === null) throw agentNotFound();
      return {
        agent: await this.#toView(tx, updated, access.role, false),
        changed: true,
      };
    });
  }

  async resumeAgent(
    principal: ActorPrincipal,
    agentIdInput: string,
  ): Promise<AgentAvailabilityResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');

    return this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner', 'manager'], 'resume this Agent');
      if (access.row.status !== 'active') {
        throw new AppError('CONFLICT', 'Restore the disabled Agent before resuming it');
      }
      if (access.row.suspended_at === null) {
        return {
          agent: await this.#toView(tx, access.row, access.role, false),
          changed: false,
        };
      }

      await tx`
        update agent_profiles
        set suspended_at = null,
            suspended_reason = null,
            updated_at = now()
        where user_id = ${agentId}
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.resume',
        agentId,
        metadata: {
          before: { suspendedAt: dateString(access.row.suspended_at) },
          after: { suspendedAt: null },
        },
      });

      const updated = await this.#loadAgentRow(tx, principal.organizationId, agentId);
      if (updated === null) throw agentNotFound();
      return {
        agent: await this.#toView(tx, updated, access.role, false),
        changed: true,
      };
    });
  }

  /**
   * Current owner proposes a handover. The owner's confirmation is recorded at
   * proposal time; the target owner must explicitly accept. Exactly one
   * pending request per Agent is enforced by the 0008 partial unique index and
   * the Agent advisory lock.
   */
  async createTransferRequest(
    principal: ActorPrincipal,
    agentIdInput: string,
    input: CreateAgentTransferInput,
  ): Promise<CreateAgentTransferResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const toOwnerUserId = parseUuid(input.toOwnerUserId, 'toOwnerUserId');
    const requestId = parseRequestId(input.requestId);
    const ttlSeconds = normalizeTransferTtl(input.ttlSeconds);
    const requestHash = hashIdempotencyInput({
      organizationId: principal.organizationId,
      agentId,
      toOwnerUserId,
      ttlSeconds,
    });
    const key = {
      organizationId: principal.organizationId,
      userId: principal.userId,
      operation: TRANSFER_CREATE_OPERATION,
      requestId,
      requestHash,
    };

    const outcome = await this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertNotArchived(access.row);
      assertRole(access.role, ['owner'], 'transfer this Agent');
      assertTransferAvailable(access.row);

      const claim = await claimIdempotency(tx, key);
      if (claim.replay !== null) {
        return { transferId: readTransferId(claim.replay), replayed: true };
      }

      if (toOwnerUserId === principal.userId) {
        throw new AppError('CONFLICT', 'An Agent cannot be transferred to its current owner');
      }
      const target = await this.#loadActiveHumanMember(
        tx,
        principal.organizationId,
        toOwnerUserId,
      );
      if (target === null) {
        throw new AppError(
          'FORBIDDEN',
          'Target owner must be an active human member of this organization',
        );
      }

      await this.#expireTransferRows(tx, agentId);
      const pending = (await tx`
        select id from agent_transfer_requests
        where agent_user_id = ${agentId} and status = 'pending'
        limit 1
      `) as unknown as { id: string }[];
      if (pending.length > 0) {
        throw new AppError('CONFLICT', 'This Agent already has a pending ownership transfer');
      }

      let rows: { id: string; expires_at: Date | string }[] = [];
      try {
        rows = (await tx`
          insert into agent_transfer_requests (
            agent_user_id, from_owner_user_id, to_owner_user_id,
            requested_by_user_id, from_confirmed_at, expires_at,
            request_key, request_hash
          ) values (
            ${agentId}, ${principal.userId}, ${toOwnerUserId},
            ${principal.userId}, clock_timestamp(),
            clock_timestamp() + (${ttlSeconds}::int * interval '1 second'),
            ${requestId}, ${requestHash}
          )
          returning id, expires_at
        `) as unknown as { id: string; expires_at: Date | string }[];
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError('CONFLICT', 'This Agent already has a pending ownership transfer');
        }
        throw error;
      }
      const transfer = rows[0];
      if (!transfer) throw new Error('transfer insert failed');

      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.transfer_request',
        agentId,
        metadata: {
          requestId,
          transferId: transfer.id,
          toOwnerUserId,
          expiresAt: dateString(transfer.expires_at),
          before: { ownerUserId: principal.userId },
          after: { ownerUserId: principal.userId, pendingTransferTo: toOwnerUserId },
        },
      });
      await completeIdempotency(tx, key, { transferId: transfer.id });
      return { transferId: transfer.id, replayed: false };
    });

    return {
      transfer: await this.#loadTransferView(this.#db, outcome.transferId),
      replayed: outcome.replayed,
    };
  }

  async listTransferRequests(
    principal: ActorPrincipal,
    agentIdInput: string,
    statusInput?: AgentTransferStatus,
  ): Promise<readonly AgentTransferView[]> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const status = normalizeTransferStatus(statusInput);

    return this.#db.begin(async (tx) => {
      const agent = await this.#loadAgentRow(tx, principal.organizationId, agentId);
      if (agent === null) throw agentNotFound();
      await this.#expireTransferRows(tx, agentId);

      const management = (await tx`
        select 1 from agent_managements
        where agent_user_id = ${agentId}
          and manager_user_id = ${principal.userId}
          and status = 'active'
        limit 1
      `) as unknown as { '?column?': number }[];
      const isManager = management.length > 0;
      if (!isManager) {
        const party = (await tx`
          select 1 from agent_transfer_requests
          where agent_user_id = ${agentId}
            and (
              from_owner_user_id = ${principal.userId}
              or to_owner_user_id = ${principal.userId}
              or requested_by_user_id = ${principal.userId}
            )
          limit 1
        `) as unknown as { '?column?': number }[];
        if (party.length === 0) {
          throw new AppError('FORBIDDEN', 'Agent management permission required');
        }
      }

      const statusFilter = status ?? null;
      const rows = (await tx`
        select
          t.*,
          fu.display_name as from_owner_display_name,
          tu.display_name as to_owner_display_name
        from agent_transfer_requests t
        join users fu on fu.id = t.from_owner_user_id
        join users tu on tu.id = t.to_owner_user_id
        where t.agent_user_id = ${agentId}
          and (${isManager}
            or t.from_owner_user_id = ${principal.userId}
            or t.to_owner_user_id = ${principal.userId}
            or t.requested_by_user_id = ${principal.userId})
          and (${statusFilter}::text is null or t.status = ${statusFilter})
        order by t.requested_at desc, t.id
        limit ${TRANSFER_LIST_LIMIT}
      `) as unknown as TransferViewRow[];
      return rows.map(transferView);
    });
  }

  /**
   * Target owner accepts. One transaction swaps the owner, revokes every old
   * management relation, identity binding, device/connection and claim code,
   * cancels open Deliveries, and records audit. The Agent and all historical
   * authors keep the same users row; the target must claim again with a new
   * Logto subject.
   */
  async acceptTransferRequest(
    principal: ActorPrincipal,
    agentIdInput: string,
    transferIdInput: string,
    input: AgentTransferDecisionInput,
  ): Promise<AgentTransferResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const transferId = parseUuid(transferIdInput, 'transferId');
    const requestId = parseRequestId(input.requestId);
    const key = {
      organizationId: principal.organizationId,
      userId: principal.userId,
      operation: TRANSFER_ACCEPT_OPERATION,
      requestId,
      requestHash: hashIdempotencyInput({
        organizationId: principal.organizationId,
        agentId,
        transferId,
      }),
    };

    const outcome = await this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const row = await this.#loadTransferRow(tx, agentId, transferId);
      if (row === null) throw new AppError('NOT_FOUND', 'Transfer request not found');
      if (row.to_owner_user_id !== principal.userId) {
        throw new AppError('FORBIDDEN', 'Only the target owner can accept this transfer');
      }

      const expired = await this.#expireTransferRow(tx, row);
      if (expired) return { transferId, replayed: false, expired: true } as TransferOutcome;

      const claim = await claimIdempotency(tx, key);
      if (claim.replay !== null) {
        return { transferId: readTransferId(claim.replay), replayed: true };
      }
      if (row.status !== 'pending') {
        throw new AppError('CONFLICT', 'Transfer request is no longer pending');
      }

      const access = await this.#loadAgentRow(tx, principal.organizationId, agentId);
      if (access === null) throw agentNotFound();
      assertTransferAvailable(access);
      const owner = await this.#loadOwner(tx, agentId);
      if (owner === null || owner.manager_user_id !== row.from_owner_user_id) {
        throw new AppError('CONFLICT', 'The Agent owner changed; refresh the transfer');
      }
      const target = await this.#loadActiveHumanMember(
        tx,
        principal.organizationId,
        principal.userId,
      );
      if (target === null) {
        throw new AppError(
          'FORBIDDEN',
          'Target owner must be an active human member of this organization',
        );
      }

      const managers = await this.#loadManagers(tx, agentId);
      const revokedManagements = (await tx`
        update agent_managements
        set status = 'revoked',
            revoked_at = clock_timestamp(),
            revoked_by = ${principal.userId}
        where agent_user_id = ${agentId}
          and status = 'active'
        returning id
      `) as unknown as AgentChangeRow[];
      await tx`
        insert into agent_managements (
          agent_user_id, manager_user_id, role, status, granted_by
        ) values (
          ${agentId}, ${principal.userId}, 'owner', 'active', ${principal.userId}
        )
      `;

      const cancelledDeliveries = await cancelOpenDeliveries(tx, {
        agentUserId: agentId,
        actorUserId: principal.userId,
        reason: 'agent_transferred',
      });
      const revoked = await this.#revokeAgentAccess(
        tx,
        agentId,
        principal.userId,
        'agent_transferred',
      );
      await tx`
        update agent_transfer_requests
        set status = 'accepted',
            from_confirmed_at = coalesce(from_confirmed_at, clock_timestamp()),
            to_confirmed_at = clock_timestamp(),
            resolved_at = clock_timestamp(),
            resolved_by_user_id = ${principal.userId},
            updated_at = clock_timestamp()
        where id = ${transferId}
      `;
      // The owner relation is not stored on users, so bump updated_at to make
      // the ownership change visible to optimistic readers.
      await tx`
        update users set updated_at = now() where id = ${agentId}
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.transfer_accept',
        agentId,
        metadata: {
          requestId,
          transferId,
          fromOwnerUserId: row.from_owner_user_id,
          toOwnerUserId: principal.userId,
          before: {
            ownerUserId: row.from_owner_user_id,
            managers: managers.map((manager) => manager.userId),
          },
          after: { ownerUserId: principal.userId, managers: [] },
          revokedManagements: revokedManagements.length,
          revoked,
          cancelledDeliveries,
        },
      });
      await completeIdempotency(tx, key, { transferId });
      return { transferId, replayed: false };
    });

    if (outcome.expired === true) {
      throw new AppError('CONFLICT', 'Transfer request has expired');
    }
    return {
      transfer: await this.#loadTransferView(this.#db, outcome.transferId),
      replayed: outcome.replayed,
    };
  }

  async rejectTransferRequest(
    principal: ActorPrincipal,
    agentIdInput: string,
    transferIdInput: string,
    input: AgentTransferDecisionInput,
  ): Promise<AgentTransferResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const transferId = parseUuid(transferIdInput, 'transferId');
    const requestId = parseRequestId(input.requestId);
    const key = {
      organizationId: principal.organizationId,
      userId: principal.userId,
      operation: TRANSFER_REJECT_OPERATION,
      requestId,
      requestHash: hashIdempotencyInput({
        organizationId: principal.organizationId,
        agentId,
        transferId,
      }),
    };

    const outcome = await this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const row = await this.#loadTransferRow(tx, agentId, transferId);
      if (row === null) throw new AppError('NOT_FOUND', 'Transfer request not found');
      if (row.to_owner_user_id !== principal.userId) {
        throw new AppError('FORBIDDEN', 'Only the target owner can reject this transfer');
      }

      const expired = await this.#expireTransferRow(tx, row);
      if (expired) return { transferId, replayed: false, expired: true } as TransferOutcome;

      const claim = await claimIdempotency(tx, key);
      if (claim.replay !== null) {
        return { transferId: readTransferId(claim.replay), replayed: true };
      }
      if (row.status !== 'pending') {
        throw new AppError('CONFLICT', 'Transfer request is no longer pending');
      }

      await tx`
        update agent_transfer_requests
        set status = 'rejected',
            resolved_at = clock_timestamp(),
            resolved_by_user_id = ${principal.userId},
            updated_at = clock_timestamp()
        where id = ${transferId}
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.transfer_reject',
        agentId,
        metadata: {
          requestId,
          transferId,
          fromOwnerUserId: row.from_owner_user_id,
          toOwnerUserId: row.to_owner_user_id,
          before: { status: 'pending' },
          after: { status: 'rejected' },
        },
      });
      await completeIdempotency(tx, key, { transferId });
      return { transferId, replayed: false };
    });

    if (outcome.expired === true) {
      throw new AppError('CONFLICT', 'Transfer request has expired');
    }
    return {
      transfer: await this.#loadTransferView(this.#db, outcome.transferId),
      replayed: outcome.replayed,
    };
  }

  async cancelTransferRequest(
    principal: ActorPrincipal,
    agentIdInput: string,
    transferIdInput: string,
    input: AgentTransferDecisionInput,
  ): Promise<AgentTransferResult> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const transferId = parseUuid(transferIdInput, 'transferId');
    const requestId = parseRequestId(input.requestId);
    const key = {
      organizationId: principal.organizationId,
      userId: principal.userId,
      operation: TRANSFER_CANCEL_OPERATION,
      requestId,
      requestHash: hashIdempotencyInput({
        organizationId: principal.organizationId,
        agentId,
        transferId,
      }),
    };

    const outcome = await this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const row = await this.#loadTransferRow(tx, agentId, transferId);
      if (row === null) throw new AppError('NOT_FOUND', 'Transfer request not found');
      if (row.from_owner_user_id !== principal.userId) {
        throw new AppError('FORBIDDEN', 'Only the current owner can cancel this transfer');
      }

      const expired = await this.#expireTransferRow(tx, row);
      if (expired) return { transferId, replayed: false, expired: true } as TransferOutcome;

      const claim = await claimIdempotency(tx, key);
      if (claim.replay !== null) {
        return { transferId: readTransferId(claim.replay), replayed: true };
      }
      if (row.status !== 'pending') {
        throw new AppError('CONFLICT', 'Transfer request is no longer pending');
      }

      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertRole(access.role, ['owner'], 'cancel this transfer');
      const owner = await this.#loadOwner(tx, agentId);
      if (owner === null || owner.manager_user_id !== row.from_owner_user_id) {
        throw new AppError('CONFLICT', 'The Agent owner changed; refresh the transfer');
      }

      await tx`
        update agent_transfer_requests
        set status = 'cancelled',
            resolved_at = clock_timestamp(),
            resolved_by_user_id = ${principal.userId},
            updated_at = clock_timestamp()
        where id = ${transferId}
      `;
      await this.#audit(tx, {
        organizationId: principal.organizationId,
        actorUserId: principal.userId,
        action: 'agent.transfer_cancel',
        agentId,
        metadata: {
          requestId,
          transferId,
          fromOwnerUserId: row.from_owner_user_id,
          toOwnerUserId: row.to_owner_user_id,
          before: { status: 'pending' },
          after: { status: 'cancelled' },
        },
      });
      await completeIdempotency(tx, key, { transferId });
      return { transferId, replayed: false };
    });

    if (outcome.expired === true) {
      throw new AppError('CONFLICT', 'Transfer request has expired');
    }
    return {
      transfer: await this.#loadTransferView(this.#db, outcome.transferId),
      replayed: outcome.replayed,
    };
  }

  /**
   * Metadata only. Plaintext codes are never recoverable after issuance, so
   * this powers the owner/manager list that can revoke an active code.
   */
  async listClaimCodes(
    principal: ActorPrincipal,
    agentIdInput: string,
  ): Promise<readonly ClaimCodeView[]> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');

    return this.#db.begin(async (tx) => {
      await lockAgent(tx, agentId);
      const access = await this.#loadManageAccess(tx, principal, agentId);
      assertRole(access.role, ['owner', 'manager'], 'read claim codes for this Agent');

      await tx`
        update agent_claim_codes
        set status = 'expired',
            updated_at = clock_timestamp()
        where agent_user_id = ${agentId}
          and status = 'active'
          and expires_at <= clock_timestamp()
      `;

      const rows = (await tx`
        select * from agent_claim_codes
        where agent_user_id = ${agentId}
        order by created_at desc, id
        limit 50
      `) as unknown as ClaimCodeRow[];
      return rows.map(claimCodeView);
    });
  }

  /** Active human members of the caller's organization, for manager/transfer pickers. */
  async listOrganizationPeople(
    principal: ActorPrincipal,
  ): Promise<readonly OrganizationPersonView[]> {
    assertHuman(principal);
    const rows = (await this.#db`
      select u.id, u.display_name, u.avatar_url
      from users u
      join organization_members om
        on om.user_id = u.id
       and om.organization_id = ${principal.organizationId}
       and om.status = 'active'
      join organizations o
        on o.id = om.organization_id
       and o.status = 'active'
      where u.kind = 'human'
        and u.status = 'active'
      order by u.display_name, u.id
      limit ${LIST_LIMIT}
    `) as unknown as {
      id: string;
      display_name: string;
      avatar_url: string | null;
    }[];
    return rows.map((row) => ({
      userId: row.id,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
    }));
  }

  /**
   * Pending transfers addressed to the caller. The target is not a manager
   * yet, so this is the only way to discover and accept the transfer.
   */
  async listIncomingTransfers(
    principal: ActorPrincipal,
  ): Promise<readonly IncomingAgentTransferView[]> {
    assertHuman(principal);

    return this.#db.begin(async (tx) => {
      await tx`
        update agent_transfer_requests
        set status = 'expired',
            resolved_at = clock_timestamp(),
            updated_at = clock_timestamp()
        where to_owner_user_id = ${principal.userId}
          and status = 'pending'
          and expires_at <= clock_timestamp()
      `;

      const rows = (await tx`
        select
          t.*,
          fu.display_name as from_owner_display_name,
          tu.display_name as to_owner_display_name,
          au.display_name as agent_display_name
        from agent_transfer_requests t
        join users fu on fu.id = t.from_owner_user_id
        join users tu on tu.id = t.to_owner_user_id
        join users au on au.id = t.agent_user_id
        join organization_members om
          on om.user_id = t.agent_user_id
         and om.organization_id = ${principal.organizationId}
         and om.status = 'active'
        join organizations o
          on o.id = om.organization_id
         and o.status = 'active'
        where t.to_owner_user_id = ${principal.userId}
          and t.status = 'pending'
        order by t.requested_at, t.id
        limit ${TRANSFER_LIST_LIMIT}
      `) as unknown as (TransferViewRow & { agent_display_name: string })[];
      return rows.map((row) => ({
        transfer: transferView(row),
        agentDisplayName: row.agent_display_name,
      }));
    });
  }

  async listAgentAudit(
    principal: ActorPrincipal,
    agentIdInput: string,
    limit = 20,
  ): Promise<readonly AgentAuditEntry[]> {
    assertHuman(principal);
    const agentId = parseUuid(agentIdInput, 'agentId');
    const capped = Number.isInteger(limit) && limit > 0 ? Math.min(limit, AUDIT_LIMIT) : 20;

    await this.#loadManageAccess(this.#db, principal, agentId);

    const rows = (await this.#db`
      select
        a.id::text as id,
        a.action,
        a.actor_user_id,
        u.display_name as actor_display_name,
        a.result,
        a.metadata,
        a.created_at
      from audit_log a
      left join users u on u.id = a.actor_user_id
      where a.object_type = 'agent'
        and a.object_id = ${agentId}
        and a.organization_id = ${principal.organizationId}
      order by a.created_at desc, a.id desc
      limit ${capped}
    `) as unknown as {
      id: string;
      action: string;
      actor_user_id: string;
      actor_display_name: string | null;
      result: string;
      metadata: Record<string, unknown>;
      created_at: Date | string;
    }[];

    return rows.map((row) => ({
      id: row.id,
      action: row.action,
      actorUserId: row.actor_user_id,
      actorDisplayName: row.actor_display_name,
      result: row.result,
      metadata: row.metadata,
      createdAt: dateString(row.created_at),
    }));
  }

  async #loadAgentRow(
    tx: DbExecutor,
    organizationId: string,
    agentId: string,
  ): Promise<AgentRow | null> {
    const rows = (await tx`
      select
        u.id,
        u.display_name,
        u.avatar_url,
        u.status,
        u.created_at,
        u.updated_at,
        u.disabled_at,
        u.archived_at,
        ap.runtime_kind,
        ap.runtime_ref,
        ap.capabilities,
        ap.suspended_at,
        ap.suspended_reason,
        exists (
          select 1 from identity_bindings b
          where b.user_id = u.id
            and b.binding_type = 'm2m_app'
            and b.revoked_at is null
        ) as has_binding,
        exists (
          select 1 from agent_claim_codes c
          where c.agent_user_id = u.id
            and c.status = 'active'
        ) as has_pending_claim,
        exists (
          select 1 from organization_members om
          where om.organization_id = ${organizationId}
            and om.user_id = u.id
        ) as in_org
      from users u
      left join agent_profiles ap on ap.user_id = u.id
      where u.id = ${agentId}
        and u.kind = 'agent'
      limit 1
    `) as unknown as AgentRow[];

    const row = rows[0];
    if (!row || !row.in_org) return null;
    return row;
  }

  async #loadManageAccess(
    tx: DbExecutor,
    principal: ActorPrincipal,
    agentId: string,
  ): Promise<ManageAccess> {
    const row = await this.#loadAgentRow(tx, principal.organizationId, agentId);
    if (row === null) throw agentNotFound();

    const rows = (await tx`
      select role
      from agent_managements
      where agent_user_id = ${agentId}
        and manager_user_id = ${principal.userId}
        and status = 'active'
      order by case role when 'owner' then 0 else 1 end
      limit 1
    `) as unknown as ManagementRow[];

    const relation = rows[0];
    if (relation === undefined) {
      throw new AppError('FORBIDDEN', 'Agent management permission required');
    }
    return { row, role: relation.role };
  }

  /**
   * Claim-code endpoints distinguish "Agent exists outside your organization"
   * (403) from "no such Agent" (404). The task's claim contract requires 403
   * for cross-organization attempts; other Agent administration paths keep the
   * existing 404 anti-enumeration behavior.
   */
  async #loadClaimManageAccess(
    tx: DbExecutor,
    principal: ActorPrincipal,
    agentId: string,
  ): Promise<ManageAccess> {
    try {
      return await this.#loadManageAccess(tx, principal, agentId);
    } catch (error) {
      if (error instanceof AppError && error.code === 'NOT_FOUND') {
        const rows = (await tx`
          select 1 from users where id = ${agentId} and kind = 'agent' limit 1
        `) as unknown as { '?column?': number }[];
        if (rows.length > 0) {
          throw new AppError('FORBIDDEN', 'Agent management permission required');
        }
      }
      throw error;
    }
  }

  async #loadOwner(tx: DbExecutor, agentId: string): Promise<OwnerRow | null> {
    const rows = (await tx`
      select
        m.manager_user_id,
        u.display_name,
        u.status,
        m.granted_at
      from agent_managements m
      join users u on u.id = m.manager_user_id
      where m.agent_user_id = ${agentId}
        and m.role = 'owner'
        and m.status = 'active'
      limit 1
    `) as unknown as OwnerRow[];
    return rows[0] ?? null;
  }

  async #ownerIdOutsideTransaction(agentId: string): Promise<string | null> {
    const owner = await this.#loadOwner(this.#db, agentId);
    return owner?.manager_user_id ?? null;
  }

  async #assertOwnerStable(
    tx: DbExecutor,
    agentId: string,
    expectedOwnerId: string | null,
  ): Promise<void> {
    const owner = await this.#loadOwner(tx, agentId);
    if ((owner?.manager_user_id ?? null) !== expectedOwnerId) {
      throw new AppError(
        'CONFLICT',
        'The Agent owner changed during this request; refresh and retry',
      );
    }
  }

  async #loadActiveHumanMember(
    tx: DbExecutor,
    organizationId: string,
    userId: string,
  ): Promise<TargetHumanRow | null> {
    const rows = (await tx`
      select u.id
      from users u
      join organizations o on o.id = ${organizationId} and o.status = 'active'
      join organization_members om
        on om.user_id = u.id
       and om.organization_id = o.id
       and om.status = 'active'
      where u.id = ${userId}
        and u.kind = 'human'
        and u.status = 'active'
      limit 1
    `) as unknown as TargetHumanRow[];
    return rows[0] ?? null;
  }

  async #expireTransferRows(tx: DbExecutor, agentId: string): Promise<string[]> {
    const rows = (await tx`
      update agent_transfer_requests
      set status = 'expired',
          resolved_at = clock_timestamp(),
          updated_at = clock_timestamp()
      where agent_user_id = ${agentId}
        and status = 'pending'
        and expires_at <= clock_timestamp()
      returning id
    `) as unknown as { id: string }[];
    return rows.map((row) => row.id);
  }

  async #expireTransferRow(tx: DbExecutor, row: TransferRow): Promise<boolean> {
    if (row.status !== 'pending' || !row.expired) return false;
    await tx`
      update agent_transfer_requests
      set status = 'expired',
          resolved_at = clock_timestamp(),
          updated_at = clock_timestamp()
      where id = ${row.id}
        and status = 'pending'
    `;
    return true;
  }

  async #loadTransferRow(
    tx: DbExecutor,
    agentId: string,
    transferId: string,
  ): Promise<TransferRow | null> {
    const rows = (await tx`
      select *, (expires_at <= clock_timestamp()) as expired
      from agent_transfer_requests
      where id = ${transferId}
        and agent_user_id = ${agentId}
      for update
    `) as unknown as TransferRow[];
    return rows[0] ?? null;
  }

  async #loadTransferView(tx: DbExecutor, transferId: string): Promise<AgentTransferView> {
    const rows = (await tx`
      select
        t.*,
        fu.display_name as from_owner_display_name,
        tu.display_name as to_owner_display_name
      from agent_transfer_requests t
      join users fu on fu.id = t.from_owner_user_id
      join users tu on tu.id = t.to_owner_user_id
      where t.id = ${transferId}
      limit 1
    `) as unknown as TransferViewRow[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Transfer request not found');
    return transferView(row);
  }

  async #cancelPendingTransfers(
    tx: DbExecutor,
    organizationId: string,
    agentId: string,
    actorUserId: string,
    reason: string,
  ): Promise<string[]> {
    const rows = (await tx`
      update agent_transfer_requests
      set status = 'cancelled',
          resolved_at = clock_timestamp(),
          resolved_by_user_id = ${actorUserId},
          updated_at = clock_timestamp()
      where agent_user_id = ${agentId}
        and status = 'pending'
      returning id
    `) as unknown as { id: string }[];
    if (rows.length > 0) {
      await this.#audit(tx, {
        organizationId,
        actorUserId,
        action: 'agent.transfer_cancel',
        agentId,
        metadata: {
          reason,
          transferIds: rows.map((row) => row.id),
          before: { status: 'pending' },
          after: { status: 'cancelled' },
        },
      });
    }
    return rows.map((row) => row.id);
  }

  async #loadManagers(tx: DbExecutor, agentId: string): Promise<AgentManagerView[]> {
    const rows = (await tx`
      select
        m.manager_user_id,
        u.display_name,
        u.status,
        m.granted_at
      from agent_managements m
      join users u on u.id = m.manager_user_id
      where m.agent_user_id = ${agentId}
        and m.role = 'manager'
        and m.status = 'active'
      order by m.granted_at, m.manager_user_id
    `) as unknown as ManagerRow[];

    return rows.map((row) => ({
      userId: row.manager_user_id,
      displayName: row.display_name,
      status: row.status,
      since: dateString(row.granted_at),
    }));
  }

  async #loadManager(
    tx: DbExecutor,
    agentId: string,
    managerUserId: string,
  ): Promise<AgentManagerView | null> {
    const rows = (await tx`
      select
        m.manager_user_id,
        u.display_name,
        u.status,
        m.granted_at
      from agent_managements m
      join users u on u.id = m.manager_user_id
      where m.agent_user_id = ${agentId}
        and m.manager_user_id = ${managerUserId}
        and m.role = 'manager'
        and m.status = 'active'
      order by m.granted_at desc
      limit 1
    `) as unknown as ManagerRow[];
    const row = rows[0];
    if (row === undefined) return null;
    return {
      userId: row.manager_user_id,
      displayName: row.display_name,
      status: row.status,
      since: dateString(row.granted_at),
    };
  }

  async #toView(
    tx: DbExecutor,
    row: AgentRow,
    myRole: AgentView['myRole'],
    redactManagement: boolean,
  ): Promise<AgentView> {
    const capabilities = capabilitiesObject(row.capabilities);
    const description =
      typeof capabilities.description === 'string' && capabilities.description.length > 0
        ? capabilities.description
        : null;

    let owner: AgentOwnerView | null = null;
    let managers: readonly AgentManagerView[] = [];
    let deviceCount: number | null = null;
    let claimStatus: AgentClaimStatus = 'unclaimed';

    if (redactManagement) {
      claimStatus = claimStatusOf(row);
    } else {
      const ownerRow = await this.#loadOwner(tx, row.id);
      if (ownerRow !== null) {
        owner = {
          userId: ownerRow.manager_user_id,
          displayName: ownerRow.display_name,
          status: ownerRow.status,
          since: dateString(ownerRow.granted_at),
        };
      }
      managers = await this.#loadManagers(tx, row.id);
      claimStatus = claimStatusOf(row);

      const counts = (await tx`
        select count(*)::int as count
        from devices
        where owner_user_id = ${row.id}
          and status = 'active'
      `) as unknown as { count: number }[];
      deviceCount = counts[0]?.count ?? 0;
    }

    return {
      id: row.id,
      kind: 'agent',
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      description,
      status: row.status,
      myRole,
      createdAt: dateString(row.created_at),
      updatedAt: dateString(row.updated_at),
      disabledAt: optionalDateString(row.disabled_at),
      archivedAt: optionalDateString(row.archived_at),
      suspendedAt: optionalDateString(row.suspended_at),
      suspendedReason: row.suspended_reason,
      profile: {
        runtimeKind: row.runtime_kind ?? 'external',
        runtimeRef: row.runtime_ref,
        description,
        capabilities,
      },
      owner,
      managers,
      deviceCount,
      claimStatus,
    };
  }

  async #revokeAgentAccess(
    tx: DbExecutor,
    agentId: string,
    actorUserId: string,
    reason: 'agent_disabled' | 'agent_archived' | 'agent_transferred',
  ): Promise<AgentRevocationSummary> {
    const connections = (await tx`
      update connections
      set closed_at = now(),
          closed_reason = ${reason}
      where user_id = ${agentId}
        and closed_at is null
      returning id
    `) as unknown as AgentChangeRow[];

    const deviceBindings = (await tx`
      update device_bindings
      set status = 'revoked',
          revoked_at = now(),
          revoked_by = ${actorUserId}
      where user_id = ${agentId}
        and status = 'active'
      returning id
    `) as unknown as AgentChangeRow[];

    const devices = (await tx`
      update devices
      set status = 'revoked',
          revoked_at = now(),
          revoked_by = ${actorUserId}
      where owner_user_id = ${agentId}
        and status = 'active'
      returning id
    `) as unknown as AgentChangeRow[];

    const identityBindings = (await tx`
      update identity_bindings
      set revoked_at = now(),
          revoked_by = ${actorUserId}
      where user_id = ${agentId}
        and revoked_at is null
      returning id
    `) as unknown as AgentChangeRow[];

    const claimCodes = (await tx`
      update agent_claim_codes
      set status = 'revoked',
          revoked_at = now(),
          updated_at = now()
      where agent_user_id = ${agentId}
        and status = 'active'
      returning id
    `) as unknown as AgentChangeRow[];

    return {
      identityBindings: identityBindings.length,
      devices: devices.length,
      deviceBindings: deviceBindings.length,
      connections: connections.length,
      claimCodes: claimCodes.length,
    };
  }

  async #audit(
    tx: DbExecutor,
    input: {
      readonly organizationId: string;
      readonly actorUserId: string;
      readonly action: string;
      readonly agentId: string;
      readonly metadata: Readonly<Record<string, unknown>>;
    },
  ): Promise<void> {
    await tx`
      insert into audit_log (
        organization_id, actor_user_id, action, object_type, object_id, result, metadata
      ) values (
        ${input.organizationId}, ${input.actorUserId}, ${input.action},
        'agent', ${input.agentId}, 'success', ${tx.json(input.metadata)}
      )
    `;
  }
}

export function createAgentsService(db: Db): AgentsService {
  return new AgentsService(db);
}

function normalizeScope(value: AgentListScope | undefined): AgentListScope {
  if (value === undefined) return 'all';
  if (value === 'all' || value === 'owner' || value === 'manager') return value;
  throw new AppError('INVALID_ARGUMENT', 'scope must be all, owner or manager');
}

function normalizeConfigurePlan(input: ConfigureAgentInput): ConfigurePlan {
  const plan: {
    name?: string;
    avatarUrl?: string | null;
    description?: string | null;
    runtimeKind?: string;
    runtimeRef?: string | null;
  } = {};
  if (hasField(input, 'name')) plan.name = normalizeName(input.name);
  if (hasField(input, 'avatarUrl')) {
    plan.avatarUrl = normalizeAvatarUrl(input.avatarUrl);
  }
  if (hasField(input, 'description')) {
    plan.description = normalizeDescription(input.description);
  }
  if (hasField(input, 'runtimeKind')) {
    plan.runtimeKind = normalizeRuntimeKind(input.runtimeKind);
  }
  if (hasField(input, 'runtimeRef')) {
    plan.runtimeRef = normalizeRuntimeRef(input.runtimeRef);
  }
  return plan;
}

function changeSnapshot(row: AgentRow): Record<string, unknown> {
  const capabilities = capabilitiesObject(row.capabilities);
  return {
    name: row.display_name,
    avatarUrl: row.avatar_url,
    description:
      typeof capabilities.description === 'string' ? capabilities.description : null,
    runtimeKind: row.runtime_kind,
    runtimeRef: row.runtime_ref,
  };
}

function sameSnapshot(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function capabilitiesObject(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  return {};
}

function claimStatusOf(row: AgentRow): AgentClaimStatus {
  if (row.has_binding) return 'claimed';
  if (row.has_pending_claim) return 'pending';
  return 'unclaimed';
}

function assertHuman(principal: ActorPrincipal): void {
  if (principal.kind !== 'human') {
    throw new AppError('FORBIDDEN', 'Only a human can manage Agents');
  }
}

function assertNotArchived(row: AgentRow): void {
  if (row.status === 'archived') {
    throw new AppError('CONFLICT', 'Archived Agents are read-only');
  }
}

function assertTransferAvailable(row: AgentRow): void {
  if (row.status !== 'active') {
    throw new AppError('CONFLICT', 'Disabled or archived Agents cannot transfer ownership');
  }
  if (row.suspended_at !== null) {
    throw new AppError('CONFLICT', 'Paused Agents cannot transfer ownership');
  }
}

function normalizeTransferStatus(value: unknown): AgentTransferStatus | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    value === 'pending' ||
    value === 'accepted' ||
    value === 'rejected' ||
    value === 'cancelled' ||
    value === 'expired'
  ) {
    return value;
  }
  throw new AppError(
    'INVALID_ARGUMENT',
    'status must be pending, accepted, rejected, cancelled or expired',
  );
}

function assertRole(
  role: AgentManagementRole,
  allowed: readonly AgentManagementRole[],
  action: string,
): void {
  if (!allowed.includes(role)) {
    throw new AppError('FORBIDDEN', `Only an Agent ${allowed.join('/')} can ${action}`);
  }
}

function readAgentId(result: Readonly<Record<string, unknown>>): string {
  const agentId = result.agentId;
  if (typeof agentId !== 'string') {
    throw new AppError('CONFLICT', 'Idempotent Agent result is invalid');
  }
  return agentId;
}

function readTransferId(result: Readonly<Record<string, unknown>>): string {
  const transferId = result.transferId;
  if (typeof transferId !== 'string') {
    throw new AppError('CONFLICT', 'Idempotent transfer result is invalid');
  }
  return transferId;
}
