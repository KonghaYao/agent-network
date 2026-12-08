import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type { NetworkPrincipal, NetworkService } from '@webots/network';
import { appendEvent } from '@webots/network';
import {
  ensureActiveOrganizationMembers,
  loadProjectAccess,
  optionalString,
  projectNotFound,
  projectStreamKey,
  recordActivity,
  trimmedOrNull,
} from '@webots/project';
import { findActiveBinding, loadBinding } from './access.ts';
import {
  COORDINATOR_INSTRUCTIONS_VERSION,
  COORDINATOR_MCP_PROTOCOL_VERSION,
  COORDINATOR_SWARM_MODEL,
  type CoordinatorBinding,
  type EnsureBindingResult,
} from './contracts.ts';
import { parseUuid } from './sql.ts';
import { bindingView, type BindingRow } from './views.ts';

interface RequesterContextRow {
  readonly project_status: string;
  readonly organization_id: string;
  readonly requester_display_name: string;
  readonly requester_kind: 'human' | 'agent';
  readonly requester_status: string;
}

const REASON_MAX_LENGTH = 500;

/** Files owns ACD grants; the binding only triggers an idempotent reconcile. */
export interface ProjectLibraryGrantPort {
  ensureProjectLibraryGrants(projectId: string): Promise<unknown>;
}

export interface BindingServiceOptions {
  readonly libraryGrants?: ProjectLibraryGrantPort | null;
}

/**
 * Per-project Coordinator identity. Binding creation is one transaction and
 * never calls Logto or Swarm; the first run creates the external session.
 */
export class BindingService {
  readonly #db: Db;
  readonly #network: NetworkService;
  readonly #model: string;
  readonly #libraryGrants: ProjectLibraryGrantPort | null;

  constructor(
    db: Db,
    network: NetworkService,
    model: string = COORDINATOR_SWARM_MODEL,
    options: BindingServiceOptions = {},
  ) {
    this.#db = db;
    this.#network = network;
    this.#model = model;
    this.#libraryGrants = options.libraryGrants ?? null;
  }

  async ensureBinding(
    projectIdInput: string,
    requestingUserIdInput: string,
  ): Promise<EnsureBindingResult> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const requestingUserId = parseUuid(requestingUserIdInput, 'requestingUserId');

    const result = await this.#db.begin(async (tx) => {
      // Serialize first access per (project, requester). The partial unique
      // indexes remain the backstop if this lock is ever skipped.
      await tx`
        select pg_advisory_xact_lock(
          hashtext(${`coordinator-binding:${projectId}:${requestingUserId}`})::bigint
        )
      `;

      const context = await this.#loadRequesterContext(tx, projectId, requestingUserId);
      await ensureActiveOrganizationMembers(
        tx,
        context.organization_id,
        [requestingUserId],
        'FORBIDDEN',
      );
      await loadProjectAccess(
        tx,
        requestingUserId,
        context.organization_id,
        projectId,
      );

      const existing = await findActiveBinding(tx, projectId, requestingUserId);
      if (existing !== null) {
        const groupRoomId =
          existing.status === 'active'
            ? await this.#ensureProjectGroupMembership(tx, existing)
            : null;
        return { binding: existing, replayed: true, groupRoomId };
      }

      const coordinatorUserId = crypto.randomUUID();
      const bindingId = crypto.randomUUID();
      const displayName = coordinatorDisplayName(context.requester_display_name);

      await tx`
        insert into users (id, kind, display_name, status, default_organization_id)
        values (
          ${coordinatorUserId}, 'agent', ${displayName}, 'active',
          ${context.organization_id}
        )
      `;
      await tx`
        insert into organization_members (
          organization_id, user_id, roles, status, synced_at
        ) values (
          ${context.organization_id}, ${coordinatorUserId}, array['Agent'],
          'active', now()
        )
      `;
      await tx`
        insert into project_members (project_id, user_id, role, invited_by)
        values (${projectId}, ${coordinatorUserId}, 'member', ${requestingUserId})
      `;
      await tx`
        insert into agent_profiles (
          user_id, runtime_kind, runtime_ref, capabilities
        ) values (
          ${coordinatorUserId}, 'coordinator_swarm', ${bindingId},
          ${JSON.stringify({
            mcp_protocol: COORDINATOR_MCP_PROTOCOL_VERSION,
            model: this.#model,
          })}::text::jsonb
        )
      `;
      await tx`
        insert into agent_managements (
          agent_user_id, manager_user_id, role, status, granted_by
        ) values (
          ${coordinatorUserId}, ${requestingUserId}, 'owner', 'active',
          ${requestingUserId}
        )
      `;

      const requesterPrincipal: NetworkPrincipal = {
        userId: requestingUserId,
        organizationId: context.organization_id,
        kind: 'human',
        scopes: [],
      };
      const room = await this.#network.rooms.createDirectInTransaction(
        tx,
        requesterPrincipal,
        { peerUserId: coordinatorUserId },
      );

      const bindings = (await tx`
        insert into coordinator_bindings (
          id, organization_id, project_id, requesting_user_id,
          coordinator_user_id, status, direct_room_id, swarm_logical_id,
          swarm_model, swarm_session_status, swarm_session_generation,
          swarm_last_item_seq, instructions_version
        ) values (
          ${bindingId}, ${context.organization_id}, ${projectId},
          ${requestingUserId}, ${coordinatorUserId}, 'active', ${room.id},
          ${`coordinator-${bindingId}`}, ${this.#model}, 'pending', 1, 0,
          ${COORDINATOR_INSTRUCTIONS_VERSION}
        )
        returning *
      `) as unknown as BindingRow[];
      const row = bindings[0];
      if (!row) throw new Error('coordinator binding insert failed');

      // Proactive triage starts from the binding creation time, never from
      // historical Board activity that predates this Coordinator.
      await tx`
        insert into coordinator_proactive_cursors (binding_id, last_event_at)
        values (${bindingId}, now())
        on conflict (binding_id) do nothing
      `;

      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(projectId),
        type: 'coordinator.binding.created',
        actorUserId: requestingUserId,
        entityType: 'coordinator_binding',
        entityId: bindingId,
        payload: {
          bindingId,
          coordinatorUserId,
          requestingUserId,
        },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId,
        actorUserId: requestingUserId,
        action: 'coordinator.binding.created',
        ref: { bindingId, coordinatorUserId, requestingUserId },
      });

      const binding = bindingView(row);
      const groupRoomId = await this.#ensureProjectGroupMembership(tx, binding);

      return { binding, replayed: false, groupRoomId };
    });
    if (result.groupRoomId !== null) {
      // The Coordinator now sees the project group workspace; mirrors the
      // best-effort ACD reconcile that a normal room member addition runs.
      await this.#network.rooms.notifyWorkspaceChanged(result.groupRoomId);
    }
    await this.#reconcileGrants(projectId);
    return { binding: result.binding, replayed: result.replayed };
  }

  async getBinding(bindingIdInput: string): Promise<CoordinatorBinding> {
    return loadBinding(this.#db, parseUuid(bindingIdInput, 'bindingId'));
  }

  /**
   * Read-only lookup for the requester. A revoked binding is returned when it
   * is the newest row so the UI can explain what happened; `ensureBinding`
   * still excludes revoked rows and creates a fresh binding on re-enable.
   */
  async findLatestBinding(
    projectIdInput: string,
    requestingUserIdInput: string,
  ): Promise<CoordinatorBinding | null> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const requestingUserId = parseUuid(requestingUserIdInput, 'requestingUserId');
    const rows = (await this.#db`
      select * from coordinator_bindings
      where project_id = ${projectId}
        and requesting_user_id = ${requestingUserId}
      order by (status <> 'revoked') desc, created_at desc, id desc
      limit 1
    `) as unknown as BindingRow[];
    const row = rows[0];
    return row === undefined ? null : bindingView(row);
  }

  /** Persists the Swarm session identity only after the external create/reuse. */
  async markSessionActive(
    bindingIdInput: string,
    rootSessionId: string,
    lastItemSeq = 0,
  ): Promise<CoordinatorBinding> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const rows = (await this.#db`
      update coordinator_bindings
      set swarm_session_status = 'active',
          swarm_root_session_id = ${rootSessionId},
          swarm_session_generation = swarm_session_generation + 1,
          swarm_last_item_seq = greatest(swarm_last_item_seq, ${lastItemSeq}),
          swarm_last_seen_at = now(),
          updated_at = now()
      where id = ${bindingId}
      returning *
    `) as unknown as BindingRow[];
    return requireBindingRow(rows);
  }

  async touchSession(bindingIdInput: string, lastItemSeq: number): Promise<void> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    await this.#db`
      update coordinator_bindings
      set swarm_last_item_seq = greatest(swarm_last_item_seq, ${lastItemSeq}),
          swarm_last_seen_at = now(),
          updated_at = now()
      where id = ${bindingId}
    `;
  }

  async markSessionUnavailable(bindingIdInput: string): Promise<void> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    await this.#db`
      update coordinator_bindings
      set swarm_session_status = 'unavailable',
          updated_at = now()
      where id = ${bindingId}
    `;
  }

  async pauseBinding(
    bindingIdInput: string,
    actorUserIdInput: string,
    reason?: string | null,
  ): Promise<CoordinatorBinding> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const actorUserId = parseUuid(actorUserIdInput, 'actorUserId');
    const normalizedReason = normalizeReason(reason, 'pausedReason');

    return this.#db.begin(async (tx) => {
      const binding = await loadBinding(tx, bindingId, true);
      requireRequester(binding, actorUserId);
      if (binding.status === 'revoked') {
        throw new AppError('CONFLICT', 'A revoked coordinator binding cannot be paused');
      }
      if (binding.status === 'paused') return binding;

      const rows = (await tx`
        update coordinator_bindings
        set status = 'paused',
            paused_at = now(),
            paused_reason = ${normalizedReason},
            updated_at = now()
        where id = ${bindingId}
        returning *
      `) as unknown as BindingRow[];
      return requireBindingRow(rows);
    });
  }

  async resumeBinding(
    bindingIdInput: string,
    actorUserIdInput: string,
  ): Promise<CoordinatorBinding> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const actorUserId = parseUuid(actorUserIdInput, 'actorUserId');

    const resumed = await this.#db.begin(async (tx) => {
      const binding = await loadBinding(tx, bindingId, true);
      requireRequester(binding, actorUserId);
      if (binding.status === 'revoked') {
        throw new AppError('CONFLICT', 'A revoked coordinator binding cannot be resumed');
      }
      if (binding.status === 'active') {
        const groupRoomId = await this.#ensureProjectGroupMembership(tx, binding);
        return { binding, groupRoomId };
      }

      const rows = (await tx`
        update coordinator_bindings
        set status = 'active',
            paused_at = null,
            paused_reason = null,
            updated_at = now()
        where id = ${bindingId}
        returning *
      `) as unknown as BindingRow[];
      const resumedBinding = requireBindingRow(rows);
      const groupRoomId = await this.#ensureProjectGroupMembership(tx, resumedBinding);
      return { binding: resumedBinding, groupRoomId };
    });
    if (resumed.groupRoomId !== null) {
      await this.#network.rooms.notifyWorkspaceChanged(resumed.groupRoomId);
    }
    await this.#reconcileGrants(resumed.binding.projectId);
    return resumed.binding;
  }

  async revokeBinding(
    bindingIdInput: string,
    actorUserIdInput: string,
    reason?: string | null,
  ): Promise<CoordinatorBinding> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const actorUserId = parseUuid(actorUserIdInput, 'actorUserId');
    const normalizedReason = normalizeReason(reason, 'revokedReason');

    const revoked = await this.#db.begin(async (tx) => {
      const binding = await loadBinding(tx, bindingId, true);
      requireRequester(binding, actorUserId);
      if (binding.status === 'revoked') return binding;

      // paused_at must clear on revocation: the shape check permits it only
      // while status is paused. Revocation itself stays terminal.
      const rows = (await tx`
        update coordinator_bindings
        set status = 'revoked',
            paused_at = null,
            paused_reason = null,
            revoked_at = now(),
            revoked_reason = ${normalizedReason},
            updated_at = now()
        where id = ${bindingId}
        returning *
      `) as unknown as BindingRow[];

      await tx`
        update agent_managements
        set status = 'revoked', revoked_at = now(), revoked_by = ${actorUserId}
        where agent_user_id = ${binding.coordinatorUserId}
          and status = 'active'
      `;
      await tx`
        update coordinator_watches
        set enabled = false, updated_at = now()
        where binding_id = ${bindingId} and enabled
      `;

      return requireBindingRow(rows);
    });
    // Local revocation is already committed; ACD cleanup is retried by Files.
    await this.#reconcileGrants(revoked.projectId);
    return revoked;
  }

  /**
   * The project group is created before Coordinator enable, so the Agent must
   * join it to receive mentions and be selectable in the composer. This is a
   * system-level membership: the binding owns the Agent identity, not the
   * requesting user's room role. Only the default (earliest linked) group is
   * touched; direct rooms and unrelated groups are left alone.
   */
  async #ensureProjectGroupMembership(
    tx: DbExecutor,
    binding: Pick<CoordinatorBinding, 'projectId' | 'requestingUserId' | 'coordinatorUserId'>,
  ): Promise<string | null> {
    const projectMembers = (await tx`
      select 1 from project_members
      where project_id = ${binding.projectId}
        and user_id = ${binding.coordinatorUserId}
        and removed_at is null
      limit 1
    `) as unknown as unknown[];
    // A removed project member cannot be re-added to a linked room (the
    // room-members-subset trigger would reject it); leave that repair to the
    // project membership flow.
    if (projectMembers.length === 0) return null;

    const rooms = (await tx`
      select r.id
      from project_rooms pr
      join rooms r on r.id = pr.room_id
      where pr.project_id = ${binding.projectId}
        and r.kind = 'group'
        and r.status = 'active'
      order by pr.linked_at, pr.room_id
      limit 1
    `) as unknown as { id: string }[];
    const roomId = rooms[0]?.id;
    if (roomId === undefined) return null;

    const memberships = (await tx`
      select id from room_memberships
      where room_id = ${roomId}
        and user_id = ${binding.coordinatorUserId}
        and left_at is null
      limit 1
    `) as unknown as { id: string }[];
    if (memberships.length > 0) return null;

    await this.#network.rooms.addMemberInTransaction(tx, {
      roomId,
      userId: binding.coordinatorUserId,
      actorUserId: binding.requestingUserId,
      role: 'member',
      via: 'coordinator_binding',
      invitedByUserId: binding.requestingUserId,
    });
    return roomId;
  }

  async #reconcileGrants(projectId: string): Promise<void> {
    if (this.#libraryGrants === null) return;
    try {
      await this.#libraryGrants.ensureProjectLibraryGrants(projectId);
    } catch {
      // Files owns the retry marker; a binding/member change must not fail on
      // a transient ACD outage.
    }
  }

  async #loadRequesterContext(
    tx: DbExecutor,
    projectId: string,
    requestingUserId: string,
  ): Promise<RequesterContextRow> {
    const rows = (await tx`
      select
        p.status as project_status,
        p.organization_id,
        u.display_name as requester_display_name,
        u.kind as requester_kind,
        u.status as requester_status
      from projects p
      join users u on u.id = ${requestingUserId}
      where p.id = ${projectId}
      limit 1
    `) as unknown as RequesterContextRow[];
    const row = rows[0];
    if (!row || row.project_status !== 'active') throw projectNotFound();
    if (row.requester_kind !== 'human') {
      throw new AppError('INVALID_ARGUMENT', 'Only a human can request a coordinator binding');
    }
    if (row.requester_status !== 'active') {
      throw new AppError('FORBIDDEN', 'Requesting user is not active');
    }
    return row;
  }
}

function coordinatorDisplayName(requesterDisplayName: string): string {
  const characters = Array.from(`Coordinator · ${requesterDisplayName}`);
  return characters.slice(0, 200).join('');
}

function normalizeReason(value: string | null | undefined, field: string): string | null {
  if (value === undefined || value === null) return null;
  return trimmedOrNull(optionalString(value, field, REASON_MAX_LENGTH));
}

function requireRequester(binding: CoordinatorBinding, actorUserId: string): void {
  if (binding.requestingUserId !== actorUserId) {
    throw new AppError('FORBIDDEN', 'Only the requesting user can change this binding');
  }
}

function requireBindingRow(rows: readonly BindingRow[]): CoordinatorBinding {
  const row = rows[0];
  if (!row) throw new Error('coordinator binding update failed');
  return bindingView(row);
}
