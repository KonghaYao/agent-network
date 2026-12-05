import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import { appendEvent, cancelTaskAssignmentsForRecipient, type NetworkService } from '@webots/network';
import {
  countActiveOwners,
  ensureActiveOrganizationMembers,
  isActiveProjectMember,
  loadProjectAccess,
  requireProjectRole,
  type ProjectAccess,
  type ProjectMemberRow,
  type ProjectRow,
} from './access.ts';
import { projectStreamKey, recordActivity } from './activity.ts';
import type {
  CreateProjectInput,
  CreateProjectResult,
  InviteProjectMemberInput,
  ProjectDetailView,
  ProjectInvitationStatus,
  ProjectInvitationView,
  ProjectMemberView,
  ProjectRoomView,
  ProjectRole,
  ProjectView,
} from './contracts.ts';
import { parseProjectRole } from './contracts.ts';
import {
  claimIdempotency,
  completeIdempotency,
  hashIdempotencyInput,
  type IdempotencyKeyInput,
} from './idempotency.ts';
import { PROJECT_LIMITS } from './limits.ts';
import {
  dateString,
  isUniqueViolation,
  optionalString,
  optionalUuid,
  parseRequestId,
  parseUuid,
  requiredDateString,
  requiredString,
  seqString,
  trimmedOrNull,
} from './sql.ts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface NormalizedCreateProject {
  readonly requestId: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly memberUserIds: readonly string[];
  readonly createGroup: { readonly title: string | null; readonly memberUserIds: readonly string[] | null } | null;
  readonly linkRoomId: string | null;
}

interface InvitationRow {
  readonly id: string;
  readonly project_id: string;
  readonly inviter_user_id: string;
  readonly inviter_display_name: string;
  readonly invitee_user_id: string;
  readonly invitee_display_name: string;
  readonly role: ProjectRole;
  readonly status: ProjectInvitationStatus;
  readonly created_at: Date;
  readonly expires_at: Date | null;
}

interface MemberRow extends ProjectMemberRow {
  readonly display_name: string;
  readonly kind: 'human' | 'agent';
}

interface ProjectViewRow extends ProjectRow {
  readonly role: ProjectRole;
  readonly member_count: number;
}

export interface ProjectLibraryProvisioningInput {
  readonly projectId: string;
  readonly organizationId: string;
  readonly name: string;
  readonly memberUserIds: readonly string[];
}

/**
 * Files owns file_spaces. The project transaction asks it to insert the
 * provisioning row atomically, then asks it to provision after commit.
 */
export interface ProjectLibraryPort {
  ensureProvisioning(
    tx: DbExecutor,
    input: ProjectLibraryProvisioningInput,
  ): Promise<void>;
  provision(projectId: string): Promise<unknown>;
  /**
   * Best-effort, idempotent ACD grant reconciliation after membership changes.
   * Files records ACD failures for retry; project mutations must still commit.
   */
  ensureProjectLibraryGrants?(projectId: string): Promise<unknown>;
}

export interface ProjectServiceOptions {
  readonly library?: ProjectLibraryPort | null;
}

export class ProjectService {
  readonly #db: Db;
  readonly #network: NetworkService;
  readonly #library: ProjectLibraryPort | null;

  constructor(db: Db, network: NetworkService, options: ProjectServiceOptions = {}) {
    this.#db = db;
    this.#network = network;
    this.#library = options.library ?? null;
  }

  async createProject(
    principal: ActorPrincipal,
    input: CreateProjectInput,
  ): Promise<CreateProjectResult> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot create projects');
    }
    const normalized = normalizeCreateProject(input);
    const idempotencyKey =
      normalized.requestId === null
        ? null
        : {
            organizationId: principal.organizationId,
            userId: principal.userId,
            operation: 'project.create',
            requestId: normalized.requestId,
            requestHash: hashIdempotencyInput({ operation: 'project.create', ...normalized }),
          };

    const result = await this.#db.begin(async (tx) => {
      if (idempotencyKey !== null) {
        const claim = await claimIdempotency(tx, idempotencyKey);
        if (claim.replay !== null) {
          const projectId = claim.replay.projectId;
          if (typeof projectId !== 'string' || !UUID_PATTERN.test(projectId)) {
            throw new AppError('CONFLICT', 'Idempotent result is invalid');
          }
          return { project: await this.#detail(tx, principal, projectId), replayed: true };
        }
      }

      const memberIds = [
        principal.userId,
        ...normalized.memberUserIds.filter((userId) => userId !== principal.userId),
      ];
      await ensureActiveOrganizationMembers(
        tx,
        principal.organizationId,
        [principal.userId],
        'FORBIDDEN',
      );
      await ensureActiveOrganizationMembers(
        tx,
        principal.organizationId,
        normalized.memberUserIds,
        'TARGET_INVALID',
      );

      const projects = (await tx`
        insert into projects (
          organization_id, name, description, status, created_by,
          membership_generation
        ) values (
          ${principal.organizationId}, ${normalized.name}, ${normalized.description},
          'active', ${principal.userId}, 1
        )
        returning id
      `) as unknown as { id: string }[];
      const projectId = projects[0]?.id;
      if (projectId === undefined) throw new Error('project insert failed');

      await tx`
        insert into project_members (project_id, user_id, role)
        values (${projectId}, ${principal.userId}, 'owner')
      `;
      for (const userId of normalized.memberUserIds) {
        if (userId === principal.userId) continue;
        await tx`
          insert into project_members (project_id, user_id, role)
          values (${projectId}, ${userId}, 'member')
        `;
      }

      if (this.#library !== null) {
        await this.#library.ensureProvisioning(tx, {
          projectId,
          organizationId: principal.organizationId,
          name: normalized.name,
          memberUserIds: memberIds,
        });
      }

      let roomId: string | null = null;
      if (normalized.createGroup !== null) {
        roomId = await this.#createProjectGroup(
          tx,
          principal,
          projectId,
          memberIds,
          normalized.createGroup,
        );
      } else if (normalized.linkRoomId !== null) {
        roomId = await this.#linkExistingRoom(
          tx,
          principal,
          projectId,
          normalized.linkRoomId,
        );
      }

      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(projectId),
        type: 'project.created',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'project',
        entityId: projectId,
        payload: {
          projectId,
          name: normalized.name,
          memberUserIds: memberIds,
          roomId,
        },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action: 'project.created',
        ref: { name: normalized.name, ...(roomId === null ? {} : { roomId }) },
      });

      if (idempotencyKey !== null) {
        await completeIdempotency(tx, idempotencyKey, { projectId });
      }
      return { project: await this.#detail(tx, principal, projectId), replayed: false };
    });

    if (!result.replayed && this.#library !== null) {
      // Provisioning persists its own failure state; the project commit stands
      // and a retry reuses the same file_spaces request key.
      await this.#library.provision(result.project.project.id).catch(() => undefined);
    }
    return result;
  }

  async listProjects(principal: ActorPrincipal): Promise<readonly ProjectView[]> {
    const representative = principal.representative ?? null;
    if (representative !== null) {
      return this.#db.begin(async (tx) => {
        const access = await loadProjectAccess(
          tx,
          principal.userId,
          principal.organizationId,
          representative.projectId,
          false,
          representative,
        );
        const rows = (await tx`
          select
            p.*,
            ${access.role}::text as role,
            (
              select count(*)::int from project_members m
              where m.project_id = p.id and m.removed_at is null
            ) as member_count
          from projects p
          where p.id = ${representative.projectId}
            and p.organization_id = ${principal.organizationId}
            and p.status = 'active'
        `) as unknown as ProjectViewRow[];
        return rows.map(projectView);
      });
    }

    const rows = (await this.#db`
      select
        p.*,
        pm.role,
        (
          select count(*)::int from project_members m
          where m.project_id = p.id and m.removed_at is null
        ) as member_count
      from projects p
      join project_members pm
        on pm.project_id = p.id and pm.user_id = ${principal.userId}
       and pm.removed_at is null
      where p.organization_id = ${principal.organizationId}
        and p.status = 'active'
      order by p.updated_at desc, p.id
      limit ${PROJECT_LIMITS.projectListMax}
    `) as unknown as ProjectViewRow[];
    return rows.map(projectView);
  }

  async getProject(
    principal: ActorPrincipal,
    projectIdInput: string,
  ): Promise<ProjectDetailView> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    return this.#db.begin((tx) => this.#detail(tx, principal, projectId));
  }

  async listMembers(
    principal: ActorPrincipal,
    projectIdInput: string,
  ): Promise<readonly ProjectMemberView[]> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    return this.#db.begin(async (tx) => {
      await loadProjectAccess(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        false,
        principal.representative ?? null,
      );
      return this.#members(tx, projectId);
    });
  }

  async inviteMember(
    principal: ActorPrincipal,
    projectIdInput: string,
    input: InviteProjectMemberInput,
  ): Promise<ProjectInvitationView> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const inviteeUserId = parseUuid(input.inviteeUserId, 'inviteeUserId');
    const role = parseProjectRole(input.role ?? 'member');
    const expiresIn = normalizeInvitationTtl(input.expiresInSeconds);

    return this.#db.begin(async (tx) => {
      const access = await loadProjectAccess(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        true,
        principal.representative ?? null,
      );
      requireProjectRole(access, ['owner', 'admin']);
      if ((role === 'owner' || role === 'admin') && access.role !== 'owner') {
        throw new AppError('FORBIDDEN', 'Only a project owner can grant owner or admin');
      }
      if (inviteeUserId === principal.userId) {
        throw new AppError('INVALID_ARGUMENT', 'A project member cannot invite themselves');
      }
      await ensureActiveOrganizationMembers(
        tx,
        principal.organizationId,
        [inviteeUserId],
        'TARGET_INVALID',
      );
      if (await isActiveProjectMember(tx, projectId, inviteeUserId)) {
        throw new AppError('CONFLICT', 'The user is already an active project member');
      }

      const pending = (await tx`
        select id from project_invitations
        where project_id = ${projectId}
          and invitee_user_id = ${inviteeUserId}
          and status = 'pending'
        limit 1
      `) as unknown as { id: string }[];
      if (pending.length > 0) {
        throw new AppError('CONFLICT', 'An invitation is already pending for this user');
      }

      let invitationId: string;
      try {
        const invitations = (await tx`
          insert into project_invitations (
            project_id, inviter_user_id, invitee_user_id, role, status, expires_at
          ) values (
            ${projectId}, ${principal.userId}, ${inviteeUserId}, ${role}, 'pending',
            now() + make_interval(secs => ${expiresIn})
          )
          returning id
        `) as unknown as { id: string }[];
        const row = invitations[0];
        if (!row) throw new Error('invitation insert failed');
        invitationId = row.id;
      } catch (error) {
        if (isUniqueViolation(error, 'project_invitations_pending_key')) {
          throw new AppError('CONFLICT', 'An invitation is already pending for this user');
        }
        throw error;
      }

      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(projectId),
        type: 'project.member.invited',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'project_invitation',
        entityId: invitationId,
        payload: { projectId, invitationId, inviteeUserId, role },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action: 'project.member.invited',
        ref: { invitationId, inviteeUserId, role },
      });

      const invitations = await this.#invitations(tx, projectId, invitationId);
      const invitation = invitations[0];
      if (!invitation) throw new Error('invitation view missing');
      return invitation;
    });
  }

  async listInvitations(
    principal: ActorPrincipal,
    projectIdInput: string,
  ): Promise<readonly ProjectInvitationView[]> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    return this.#db.begin(async (tx) => {
      const access = await loadProjectAccess(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        false,
        principal.representative ?? null,
      );
      requireProjectRole(access, ['owner', 'admin']);
      return this.#invitations(tx, projectId, null);
    });
  }

  async acceptInvitation(
    principal: ActorPrincipal,
    projectIdInput: string,
    invitationIdInput: string,
  ): Promise<ProjectMemberView> {
    if (principal.representative !== undefined) {
      throw new AppError('FORBIDDEN', 'Representative scope cannot accept invitations');
    }
    const projectId = parseUuid(projectIdInput, 'projectId');
    const invitationId = parseUuid(invitationIdInput, 'invitationId');

    const member = await this.#db.begin(async (tx) => {
      const projects = (await tx`
        select * from projects
        where id = ${projectId}
          and organization_id = ${principal.organizationId}
          and status = 'active'
        for update
      `) as unknown as ProjectRow[];
      if (!projects[0]) throw new AppError('NOT_FOUND', 'Project not found');

      const rows = (await tx`
        select * from project_invitations
        where id = ${invitationId}
          and project_id = ${projectId}
          and invitee_user_id = ${principal.userId}
        for update
      `) as unknown as {
        id: string;
        role: ProjectRole;
        status: ProjectInvitationStatus;
        expires_at: Date | null;
        inviter_user_id: string;
      }[];
      const invitation = rows[0];
      if (!invitation) throw new AppError('NOT_FOUND', 'Invitation not found');
      if (invitation.status !== 'pending') {
        throw new AppError('CONFLICT', 'Invitation was already answered');
      }
      if (invitation.expires_at !== null && invitation.expires_at.getTime() <= Date.now()) {
        throw new AppError('CONFLICT', 'Invitation has expired');
      }

      const active = (await tx`
        select * from project_members
        where project_id = ${projectId} and user_id = ${principal.userId}
        limit 1
      `) as unknown as ProjectMemberRow[];
      let added = false;
      const existing = active[0];
      if (existing !== undefined && existing.removed_at === null) {
        // Re-accepting an invitation is idempotent: keep the current role.
      } else {
        await tx`
          insert into project_members (project_id, user_id, role, invited_by)
          values (${projectId}, ${principal.userId}, ${invitation.role},
                  ${invitation.inviter_user_id})
          on conflict (project_id, user_id) do update
            set role = excluded.role,
                joined_at = now(),
                removed_at = null,
                invited_by = excluded.invited_by
        `;
        added = true;
      }

      await tx`
        update project_invitations
        set status = 'accepted', responded_at = now()
        where id = ${invitationId}
      `;

      if (added) {
        await tx`
          update projects
          set membership_generation = membership_generation + 1, updated_at = now()
          where id = ${projectId}
        `;
        const event = await appendEvent(tx, {
          streamKey: projectStreamKey(projectId),
          type: 'project.member.added',
          actorUserId: principal.userId,
          onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
          entityType: 'project_member',
          entityId: principal.userId,
          payload: {
            projectId,
            userId: principal.userId,
            role: invitation.role,
            invitationId,
          },
        });
        await recordActivity(tx, {
          sourceEventId: event.eventId,
          projectId,
          actorUserId: principal.userId,
          onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
          action: 'project.member.added',
          ref: { userId: principal.userId, role: invitation.role, invitationId },
        });
      }

      const members = await this.#members(tx, projectId);
      const member = members.find((row) => row.userId === principal.userId);
      if (!member) throw new Error('project member view missing');
      return member;
    });
    await this.#reconcileLibraryGrants(projectId);
    return member;
  }

  async changeMemberRole(
    principal: ActorPrincipal,
    projectIdInput: string,
    userIdInput: string,
    roleInput: unknown,
  ): Promise<ProjectMemberView> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const userId = parseUuid(userIdInput, 'userId');
    const role = parseProjectRole(roleInput);

    const member = await this.#db.begin(async (tx) => {
      const access = await loadProjectAccess(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        true,
        principal.representative ?? null,
      );
      requireProjectRole(access, ['owner', 'admin']);

      const target = await this.#activeMember(tx, projectId, userId);
      if (
        access.role === 'admin' &&
        (target.role === 'owner' || role === 'owner' || role === 'admin')
      ) {
        throw new AppError('FORBIDDEN', 'Only a project owner can change owner or admin roles');
      }
      if (target.role === 'owner' && role !== 'owner') {
        const owners = await countActiveOwners(tx, projectId);
        if (owners <= 1) {
          throw new AppError('CONFLICT', 'A project must keep at least one owner');
        }
      }
      if (target.role === role) return memberView(target);

      await tx`
        update project_members
        set role = ${role}
        where project_id = ${projectId} and user_id = ${userId}
      `;
      await tx`
        update projects
        set membership_generation = membership_generation + 1, updated_at = now()
        where id = ${projectId}
      `;

      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(projectId),
        type: 'project.member.role_changed',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'project_member',
        entityId: userId,
        payload: { projectId, userId, fromRole: target.role, role },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action: 'project.member.role_changed',
        ref: { userId, fromRole: target.role, role },
      });

      return memberView({ ...target, role });
    });
    await this.#reconcileLibraryGrants(projectId);
    return member;
  }

  async removeMember(
    principal: ActorPrincipal,
    projectIdInput: string,
    userIdInput: string,
  ): Promise<void> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const userId = parseUuid(userIdInput, 'userId');

    const removedRoomIds = await this.#db.begin(async (tx) => {
      const access = await loadProjectAccess(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        true,
        principal.representative ?? null,
      );
      requireProjectRole(access, ['owner', 'admin']);
      const target = await this.#activeMember(tx, projectId, userId);
      if (target.role === 'owner') {
        if (access.role !== 'owner') {
          throw new AppError('FORBIDDEN', 'Only a project owner can remove an owner');
        }
        const owners = await countActiveOwners(tx, projectId);
        if (owners <= 1) {
          throw new AppError('CONFLICT', 'A project must keep at least one owner');
        }
      }

      // Rooms are locked in id order so concurrent removals cannot deadlock.
      const rooms = (await tx`
        select pr.room_id
        from project_rooms pr
        join room_memberships rm
          on rm.room_id = pr.room_id
         and rm.user_id = ${userId}
         and rm.left_at is null
        where pr.project_id = ${projectId}
        order by pr.room_id
      `) as unknown as { room_id: string }[];
      for (const room of rooms) {
        await this.#network.rooms.revokeMembershipInTransaction(tx, {
          roomId: room.room_id,
          userId,
          actorUserId: principal.userId,
          onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
          reason: 'project_member_removed',
          deliveryReason: 'project_member_removed',
        });
      }

      await tx`
        update project_members
        set removed_at = now()
        where project_id = ${projectId} and user_id = ${userId} and removed_at is null
      `;
      await tx`
        update projects
        set membership_generation = membership_generation + 1, updated_at = now()
        where id = ${projectId}
      `;
      await cancelTaskAssignmentsForRecipient(tx, {
        projectId,
        userId,
        reason: 'project_member_removed',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
      });

      const event = await appendEvent(tx, {
        streamKey: projectStreamKey(projectId),
        type: 'project.member.removed',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'project_member',
        entityId: userId,
        payload: {
          projectId,
          userId,
          role: target.role,
          roomIds: rooms.map((room) => room.room_id),
        },
      });
      await recordActivity(tx, {
        sourceEventId: event.eventId,
        projectId,
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        action: 'project.member.removed',
        ref: { userId, role: target.role },
      });
      return rooms.map((room) => room.room_id);
    });
    await this.#reconcileLibraryGrants(projectId);
    for (const roomId of removedRoomIds) {
      await this.#network.rooms.notifyWorkspaceChanged(roomId);
    }
  }

  async #reconcileLibraryGrants(projectId: string): Promise<void> {
    const library = this.#library;
    if (library?.ensureProjectLibraryGrants === undefined) return;
    try {
      await library.ensureProjectLibraryGrants(projectId);
    } catch {
      // Files persists ACD failures on file_spaces.last_error and retries on
      // the next membership/file operation; the local membership change stands.
    }
  }

  async #createProjectGroup(
    tx: DbExecutor,
    principal: ActorPrincipal,
    projectId: string,
    projectMemberIds: readonly string[],
    input: { readonly title: string | null; readonly memberUserIds: readonly string[] | null },
  ): Promise<string> {
    const members =
      input.memberUserIds === null
        ? projectMemberIds
        : [principal.userId, ...input.memberUserIds.filter((id) => id !== principal.userId)];
    const outsider = members.find((userId) => !projectMemberIds.includes(userId));
    if (outsider !== undefined) {
      throw new AppError('TARGET_INVALID', 'Project room members must be project members', {
        details: [{ field: 'memberUserIds', reason: `not_a_project_member:${outsider}` }],
      });
    }
    if (members.length < 2) {
      throw new AppError('INVALID_ARGUMENT', 'A project group needs at least two members');
    }

    const room = await this.#network.rooms.createGroupInTransaction(tx, principal, {
      memberUserIds: members.filter((userId) => userId !== principal.userId),
      ...(input.title === null ? {} : { title: input.title }),
    });
    await tx`
      insert into project_rooms (project_id, room_id, linked_by)
      values (${projectId}, ${room.id}, ${principal.userId})
    `;

    const event = await appendEvent(tx, {
      streamKey: projectStreamKey(projectId),
      type: 'project.room.linked',
      actorUserId: principal.userId,
      onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
      entityType: 'room',
      entityId: room.id,
      payload: { projectId, roomId: room.id, created: true },
    });
    await recordActivity(tx, {
      sourceEventId: event.eventId,
      projectId,
      actorUserId: principal.userId,
      onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
      action: 'project.room.linked',
      ref: { roomId: room.id, created: true },
    });
    return room.id;
  }

  async #linkExistingRoom(
    tx: DbExecutor,
    principal: ActorPrincipal,
    projectId: string,
    roomId: string,
  ): Promise<string> {
    const rooms = (await tx`
      select id, title from rooms
      where id = ${roomId}
        and organization_id = ${principal.organizationId}
        and kind = 'group'
        and status = 'active'
      for update
    `) as unknown as { id: string; title: string | null }[];
    if (!rooms[0]) throw new AppError('NOT_FOUND', 'Room not found');

    const memberships = (await tx`
      select role from room_memberships
      where room_id = ${roomId} and user_id = ${principal.userId} and left_at is null
      limit 1
    `) as unknown as { role: 'owner' | 'admin' | 'member' }[];
    const membership = memberships[0];
    if (!membership) throw new AppError('NOT_FOUND', 'Room not found');
    if (membership.role === 'member') {
      throw new AppError('FORBIDDEN', 'Only a room owner or admin can link it to a project');
    }

    const outsiders = (await tx`
      select rm.user_id, u.display_name
      from room_memberships rm
      join users u on u.id = rm.user_id
      where rm.room_id = ${roomId}
        and rm.left_at is null
        and not exists (
          select 1 from project_members pm
          where pm.project_id = ${projectId}
            and pm.user_id = rm.user_id
            and pm.removed_at is null
        )
    `) as unknown as { user_id: string; display_name: string }[];
    if (outsiders.length > 0) {
      throw new AppError(
        'TARGET_INVALID',
        'Every room member must be a project member before linking',
        {
          details: outsiders.map((row) => ({
            field: 'linkRoomId',
            reason: `not_a_project_member:${row.user_id}`,
          })),
        },
      );
    }

    await tx`
      insert into project_rooms (project_id, room_id, linked_by)
      values (${projectId}, ${roomId}, ${principal.userId})
    `;
    const event = await appendEvent(tx, {
      streamKey: projectStreamKey(projectId),
      type: 'project.room.linked',
      actorUserId: principal.userId,
      onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
      entityType: 'room',
      entityId: roomId,
      payload: { projectId, roomId, created: false },
    });
    await recordActivity(tx, {
      sourceEventId: event.eventId,
      projectId,
      actorUserId: principal.userId,
      onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
      action: 'project.room.linked',
      ref: { roomId, created: false },
    });
    return roomId;
  }

  async #detail(
    tx: DbExecutor,
    principal: ActorPrincipal,
    projectId: string,
  ): Promise<ProjectDetailView> {
    const access = await loadProjectAccess(
      tx,
      principal.userId,
      principal.organizationId,
      projectId,
      false,
      principal.representative ?? null,
    );
    const members = await this.#members(tx, projectId);
    const viewerUserId = principal.representative?.requestingUserId ?? principal.userId;
    const rows = (await tx`
      select pr.room_id, pr.linked_at, r.kind, r.title
      from project_rooms pr
      join rooms r on r.id = pr.room_id
      join room_memberships rm
        on rm.room_id = pr.room_id
       and rm.user_id = ${viewerUserId}
       and rm.left_at is null
      where pr.project_id = ${projectId}
      order by pr.linked_at, pr.room_id
    `) as unknown as {
      room_id: string;
      linked_at: Date;
      kind: 'group';
      title: string | null;
    }[];
    const rooms: ProjectRoomView[] = rows.map((row) => ({
      roomId: row.room_id,
      roomKind: 'group',
      title: row.title,
      linkedAt: requiredDateString(row.linked_at),
    }));
    return {
      project: await this.#projectView(tx, access),
      members,
      rooms,
    };
  }

  async #projectView(tx: DbExecutor, access: ProjectAccess): Promise<ProjectView> {
    const rows = (await tx`
      select count(*)::int as count from project_members
      where project_id = ${access.project.id} and removed_at is null
    `) as unknown as { count: number }[];
    return {
      id: access.project.id,
      organizationId: access.project.organization_id,
      name: access.project.name,
      description: access.project.description,
      status: access.project.status,
      createdBy: access.project.created_by,
      membershipGeneration: seqString(access.project.membership_generation),
      role: access.role,
      memberCount: rows[0]?.count ?? 0,
      createdAt: requiredDateString(access.project.created_at),
      updatedAt: requiredDateString(access.project.updated_at),
    };
  }

  async #members(tx: DbExecutor, projectId: string): Promise<readonly ProjectMemberView[]> {
    const rows = (await tx`
      select pm.*, u.display_name, u.kind
      from project_members pm
      join users u on u.id = pm.user_id
      where pm.project_id = ${projectId} and pm.removed_at is null
      order by pm.joined_at, pm.user_id
    `) as unknown as MemberRow[];
    return rows.map(memberView);
  }

  async #activeMember(
    tx: DbExecutor,
    projectId: string,
    userId: string,
  ): Promise<MemberRow> {
    const rows = (await tx`
      select pm.*, u.display_name, u.kind
      from project_members pm
      join users u on u.id = pm.user_id
      where pm.project_id = ${projectId}
        and pm.user_id = ${userId}
        and pm.removed_at is null
      for update of pm
    `) as unknown as MemberRow[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Project member not found');
    return row;
  }

  async #invitations(
    tx: DbExecutor,
    projectId: string,
    invitationId: string | null,
  ): Promise<readonly ProjectInvitationView[]> {
    const rows =
      invitationId === null
        ? ((await tx`
            select
              i.*,
              inviter.display_name as inviter_display_name,
              invitee.display_name as invitee_display_name
            from project_invitations i
            join users inviter on inviter.id = i.inviter_user_id
            join users invitee on invitee.id = i.invitee_user_id
            where i.project_id = ${projectId}
            order by i.created_at desc, i.id
            limit ${PROJECT_LIMITS.invitationListMax}
          `) as unknown as InvitationRow[])
        : ((await tx`
            select
              i.*,
              inviter.display_name as inviter_display_name,
              invitee.display_name as invitee_display_name
            from project_invitations i
            join users inviter on inviter.id = i.inviter_user_id
            join users invitee on invitee.id = i.invitee_user_id
            where i.project_id = ${projectId} and i.id = ${invitationId}
          `) as unknown as InvitationRow[]);

    return rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      inviterUserId: row.inviter_user_id,
      inviterDisplayName: row.inviter_display_name,
      inviteeUserId: row.invitee_user_id,
      inviteeDisplayName: row.invitee_display_name,
      role: row.role,
      status: row.status,
      createdAt: requiredDateString(row.created_at),
      expiresAt: dateString(row.expires_at),
    }));
  }
}

export function createProjectService(
  db: Db,
  network: NetworkService,
  options: ProjectServiceOptions = {},
): ProjectService {
  return new ProjectService(db, network, options);
}

function memberView(row: MemberRow): ProjectMemberView {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    kind: row.kind,
    role: row.role,
    joinedAt: requiredDateString(row.joined_at),
  };
}

function projectView(row: ProjectViewRow): ProjectView {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    description: row.description,
    status: row.status,
    createdBy: row.created_by,
    membershipGeneration: seqString(row.membership_generation),
    role: row.role,
    memberCount: row.member_count,
    createdAt: requiredDateString(row.created_at),
    updatedAt: requiredDateString(row.updated_at),
  };
}

function normalizeCreateProject(input: CreateProjectInput): NormalizedCreateProject {
  const name = trimmedOrNull(requiredString(input.name, 'name', PROJECT_LIMITS.nameMax));
  if (name === null) throw new AppError('INVALID_ARGUMENT', 'name cannot be blank');
  const description = trimmedOrNull(
    optionalString(input.description, 'description', PROJECT_LIMITS.descriptionMax),
  );
  const requestId = parseRequestId(input.requestId);
  const linkRoomId = optionalUuid(input.linkRoomId, 'linkRoomId');

  if (input.createGroup !== undefined && linkRoomId !== null) {
    throw new AppError(
      'INVALID_ARGUMENT',
      'createGroup and linkRoomId cannot be combined',
    );
  }
  if (!Array.isArray(input.memberUserIds ?? [])) {
    throw new AppError('INVALID_ARGUMENT', 'memberUserIds must be an array');
  }
  const memberUserIds = uniqueUuids(input.memberUserIds ?? [], 'memberUserIds');

  let createGroup: NormalizedCreateProject['createGroup'] = null;
  if (input.createGroup !== undefined) {
    if (
      typeof input.createGroup !== 'object' ||
      input.createGroup === null ||
      Array.isArray(input.createGroup)
    ) {
      throw new AppError('INVALID_ARGUMENT', 'createGroup must be an object');
    }
    if (
      input.createGroup.memberUserIds !== undefined &&
      !Array.isArray(input.createGroup.memberUserIds)
    ) {
      throw new AppError('INVALID_ARGUMENT', 'createGroup.memberUserIds must be an array');
    }
    const groupMembers =
      input.createGroup.memberUserIds === undefined
        ? null
        : uniqueUuids(input.createGroup.memberUserIds, 'createGroup.memberUserIds');
    const title = trimmedOrNull(
      optionalString(input.createGroup.title, 'createGroup.title', 200),
    );
    createGroup = { title, memberUserIds: groupMembers };
  }

  return { requestId, name, description, memberUserIds, createGroup, linkRoomId };
}

function uniqueUuids(values: readonly unknown[], field: string): string[] {
  const result = new Set<string>();
  for (const value of values) {
    result.add(parseUuid(value, field));
  }
  if (result.size > PROJECT_LIMITS.memberBatchMax) {
    throw new AppError(
      'LIMIT',
      `${field} can contain at most ${PROJECT_LIMITS.memberBatchMax} entries`,
    );
  }
  return [...result];
}

function normalizeInvitationTtl(value: unknown): number {
  if (value === undefined || value === null) {
    return PROJECT_LIMITS.invitationTtlSecondsDefault;
  }
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > PROJECT_LIMITS.invitationTtlSecondsMax
  ) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `expiresInSeconds must be between 1 and ${PROJECT_LIMITS.invitationTtlSecondsMax}`,
    );
  }
  return value;
}
