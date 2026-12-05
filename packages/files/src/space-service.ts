import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type { Logger } from '@webots/kernel';
import { AcdError, type AcdPort, type AcdRole } from './acd-port.ts';
import {
  acdRoleForProjectRole,
  assertProjectMember,
  listAccessibleLibraries,
  loadProjectForProvisioning,
  loadProjectLibrary,
  loadProjectMemberIds,
  libraryNotFound,
  spaceView,
  type FileSpaceAccess,
  type FileSpaceRow,
  type ProjectRole,
} from './access.ts';
import type { FileSpaceView, FileSpacesView } from './contracts.ts';
import { FILE_LIMITS } from './limits.ts';
import { acdActorForUser, parseUuid, userIdFromAcdActor } from './helpers.ts';

export interface ProvisioningInput {
  readonly projectId: string;
  readonly organizationId: string;
  readonly name: string;
  readonly memberUserIds?: readonly string[];
}

export interface FileSpaceServiceOptions {
  readonly logger?: Logger;
}

interface MemberRoleRow {
  readonly user_id: string;
  readonly role: ProjectRole;
}

interface GrantMemberRow extends MemberRoleRow {
  readonly kind: 'human' | 'agent';
  readonly has_coordinator_binding: boolean;
  readonly live_coordinator_binding: boolean;
}

interface GrantSnapshot {
  readonly projectStatus: string;
  readonly space: FileSpaceRow;
  readonly members: readonly GrantMemberRow[];
}

export type GrantReconcileStatus = 'skipped' | 'applied' | 'failed';

export interface GrantReconcileResult {
  readonly status: GrantReconcileStatus;
  readonly granted: number;
  readonly updated: number;
  readonly revoked: number;
  readonly reason: string | null;
}

/**
 * Owns the WeBots side of project libraries. A space is only marked `ready`
 * after ACD returns a space id and every current project member has a grant;
 * any failure leaves `provisioning`/`error` and can be retried with the same
 * request key.
 */
export class FileSpaceService {
  readonly #db: Db;
  readonly #acd: AcdPort;
  readonly #logger: Logger | undefined;
  readonly #projectLocks = new Map<string, Promise<void>>();

  constructor(db: Db, acd: AcdPort, options: FileSpaceServiceOptions = {}) {
    this.#db = db;
    this.#acd = acd;
    this.#logger = options.logger;
  }

  /** Called inside the project-creation transaction. */
  async ensureProvisioning(tx: DbExecutor, input: ProvisioningInput): Promise<void> {
    await tx`
      insert into file_spaces (
        organization_id, project_id, purpose, template, status, request_key
      ) values (
        ${input.organizationId}, ${input.projectId}, 'library',
        ${[...FILE_LIMITS.spaceTemplate]}, 'provisioning',
        ${crypto.randomUUID()}
      )
      on conflict (project_id) where purpose = 'library' do nothing
    `;
  }

  async list(principal: ActorPrincipal): Promise<FileSpacesView> {
    const access = await this.#db.begin((tx) =>
      listAccessibleLibraries(
        tx,
        principal.userId,
        principal.organizationId,
        principal.representative ?? null,
      ),
    );
    return { spaces: access.map((item) => spaceView(item.space)) };
  }

  /**
   * Returns a ready library or retries provisioning once. Legacy projects that
   * predate 0002 get their row created here rather than in the project path.
   */
  async ensureReady(
    principal: ActorPrincipal,
    projectIdInput: string,
  ): Promise<FileSpaceAccess> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    let access = await this.#loadOrCreateRow(principal, projectId);
    if (access.space.status !== 'ready') {
      await this.provision(projectId);
      access = await this.#db.begin((tx) =>
        loadProjectLibrary(
          tx,
          principal.userId,
          principal.organizationId,
          projectId,
          false,
          principal.representative ?? null,
        ),
      );
    } else if (access.space.last_error !== null) {
      // A previous member/binding change could not reach ACD. Retry lazily so
      // a transient outage heals on the next file call without polling ACD.
      await this.ensureProjectLibraryGrants(projectId);
    }
    if (access.space.status !== 'ready') {
      throw new AppError(
        'UNAVAILABLE',
        access.space.status === 'error'
          ? 'Project library is unavailable; retry provisioning'
          : 'Project library is being provisioned',
      );
    }
    return access;
  }

  async retry(principal: ActorPrincipal, projectIdInput: string): Promise<FileSpaceView> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const access = await this.#loadOrCreateRow(principal, projectId);
    if (access.role !== 'owner' && access.role !== 'admin') {
      throw new AppError('FORBIDDEN', 'Only project owners or admins can retry provisioning');
    }
    await this.provision(projectId);
    const afterProvision = await this.#loadRow(projectId);
    if (afterProvision?.status === 'ready' && afterProvision.last_error !== null) {
      await this.ensureProjectLibraryGrants(projectId);
    }
    const refreshed = await this.#db.begin((tx) =>
      loadProjectLibrary(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        false,
        principal.representative ?? null,
      ),
    );
    return spaceView(refreshed.space);
  }

  /**
   * Idempotent desired-state sync for the project library. ACD remains the
   * grant store; this method diffs it against active project members and
   * Coordinator bindings, then applies only missing/outdated/extra `wb_`
   * grants. It never throws and never changes `status=ready`.
   */
  async ensureProjectLibraryGrants(
    projectIdInput: string,
  ): Promise<GrantReconcileResult> {
    let projectId: string;
    try {
      projectId = parseUuid(projectIdInput, 'projectId');
    } catch {
      return skippedGrants('invalid_project');
    }
    try {
      return await this.#withProjectLock(projectId, () =>
        this.#reconcileGrants(projectId),
      );
    } catch (error) {
      this.#logger?.warn('file_space_grant_reconcile_failed', {
        project_id: projectId,
        error_name: error instanceof Error ? error.name : typeof error,
      });
      return failedGrants('grant synchronization unavailable');
    }
  }

  async assertMember(
    userId: string,
    organizationId: string,
    projectId: string,
    representative: ActorPrincipal['representative'] = undefined,
  ): Promise<void> {
    await this.#db.begin((tx) =>
      assertProjectMember(
        tx,
        userId,
        organizationId,
        projectId,
        representative ?? null,
      ),
    );
  }

  /**
   * Idempotent provisioning. Never throws: the project creation path must not
   * fail after its transaction committed, and callers observe failure through
   * the persisted status.
   */
  async provision(projectId: string): Promise<FileSpaceView | null> {
    return this.#withProjectLock(projectId, () => this.#provision(projectId));
  }

  async #provision(projectId: string): Promise<FileSpaceView | null> {
    let row: FileSpaceRow | null = null;
    try {
      row = await this.#loadRow(projectId);
      if (row === null) {
        await this.#insertProvisioningRow(projectId);
        row = await this.#loadRow(projectId);
      }
      if (row === null) return null;
      if (row.status === 'ready' && row.acd_space_id !== null) return spaceView(row);

      const project = await this.#db.begin((tx) => loadProjectForProvisioning(tx, projectId));
      if (project === null || project.status !== 'active') {
        await this.#recordFailure(row.id, 'Project is not active');
        return await this.#viewOrNull(projectId);
      }

      let acdSpaceId = row.acd_space_id;
      if (acdSpaceId === null) {
        acdSpaceId = await this.#createOrAdoptSpace(projectId, project.name);
        await this.#storeSpaceId(row.id, acdSpaceId);
      }

      const snapshot = await this.#loadGrantSnapshot(projectId);
      if (snapshot === null) throw new Error('project disappeared during provisioning');
      // `ready` is an authorization claim: every active member must be granted
      // before it is set. Re-running this path only applies missing diffs.
      await this.#applyGrants(
        acdSpaceId,
        projectId,
        desiredGrants(snapshot),
      );
      // The service actor remains owner; user grants above are idempotent.
      const ready = await this.#markReady(row.id, acdSpaceId);
      // Close the race where a member is added after the grant snapshot but
      // before `ready`; the diff is a no-op when the set did not change.
      await this.#reconcileGrants(projectId);
      return (await this.#viewOrNull(projectId)) ?? ready;
    } catch (error) {
      const message = sanitizeError(error);
      if (row !== null) await this.#recordFailure(row.id, message).catch(() => undefined);
      this.#logger?.warn('file_space_provision_failed', {
        project_id: projectId,
        error_name: error instanceof Error ? error.name : typeof error,
      });
      return await this.#viewOrNull(projectId).catch(() => null);
    }
  }

  async #reconcileGrants(projectId: string): Promise<GrantReconcileResult> {
    const snapshot = await this.#loadGrantSnapshot(projectId);
    if (snapshot === null) return skippedGrants('project_not_found');
    const { space } = snapshot;
    if (space.status !== 'ready' || space.acd_space_id === null) {
      return skippedGrants('library_not_ready');
    }
    const acdSpaceId = space.acd_space_id;
    const desired = desiredGrants(snapshot);
    let grants;
    try {
      grants = await this.#applyGrants(acdSpaceId, projectId, desired);
    } catch (error) {
      return this.#grantFailure(space, projectId, error);
    }
    await this.#clearGrantFailure(space.id);
    if (grants.granted + grants.updated + grants.revoked > 0) {
      this.#logger?.info('file_space_grants_reconciled', {
        project_id: projectId,
        granted: grants.granted,
        updated: grants.updated,
        revoked: grants.revoked,
      });
    }
    return { status: 'applied', ...grants, reason: null };
  }

  /**
   * ACD is the only grant store. Read the actual grants and apply the minimal
   * diff; never touch non-`wb_` actors such as the service owner.
   */
  async #applyGrants(
    acdSpaceId: string,
    projectId: string,
    desired: ReadonlyMap<string, AcdRole>,
  ): Promise<{ granted: number; updated: number; revoked: number }> {
    const actual = await this.#acd.listGrants(acdSpaceId);
    const actualByActor = new Map(actual.map((grant) => [grant.actorId, grant]));
    let granted = 0;
    let updated = 0;
    let revoked = 0;

    for (const grant of actual) {
      const userId = userIdFromAcdActor(grant.actorId);
      if (userId === null) continue;
      const wanted = desired.get(grant.actorId);
      if (wanted === undefined) {
        await this.#acd.revokeGrant(acdSpaceId, userId);
        revoked += 1;
      } else if (grant.role !== wanted) {
        await this.#acd.grantRole(acdSpaceId, userId, wanted);
        updated += 1;
      }
    }

    for (const [actorId, role] of desired) {
      if (actualByActor.has(actorId)) continue;
      const userId = userIdFromAcdActor(actorId);
      if (userId === null) continue;
      await this.#acd.grantRole(acdSpaceId, userId, role);
      granted += 1;
    }

    this.#logger?.debug?.('file_space_grant_diff', {
      project_id: projectId,
      granted,
      updated,
      revoked,
    });
    return { granted, updated, revoked };
  }

  async #loadGrantSnapshot(projectId: string): Promise<GrantSnapshot | null> {
    return this.#db.begin(async (tx) => {
      const projects = (await tx`
        select status from projects where id = ${projectId} limit 1
      `) as unknown as { status: string }[];
      const project = projects[0];
      if (project === undefined) return null;
      const spaces = (await tx`
        select * from file_spaces
        where project_id = ${projectId} and purpose = 'library'
        limit 1
      `) as unknown as FileSpaceRow[];
      const space = spaces[0];
      if (space === undefined) return null;
      const members = (await tx`
        select
          pm.user_id,
          pm.role,
          u.kind,
          exists (
            select 1 from coordinator_bindings cb
            where cb.project_id = pm.project_id
              and cb.coordinator_user_id = pm.user_id
          ) as has_coordinator_binding,
          exists (
            select 1 from coordinator_bindings cb
            where cb.project_id = pm.project_id
              and cb.coordinator_user_id = pm.user_id
              and cb.status <> 'revoked'
          ) as live_coordinator_binding
        from project_members pm
        join users u on u.id = pm.user_id
        where pm.project_id = ${projectId} and pm.removed_at is null
        order by pm.joined_at, pm.user_id
      `) as unknown as GrantMemberRow[];
      return { projectStatus: project.status, space, members };
    });
  }

  async #grantFailure(
    space: FileSpaceRow,
    projectId: string,
    error: unknown,
  ): Promise<GrantReconcileResult> {
    const reason = grantErrorSummary(error);
    try {
      await this.#db`
        update file_spaces
        set last_error = ${reason}, updated_at = now()
        where id = ${space.id} and status = 'ready'
      `;
    } catch {
      // The original failure is still returned; a DB outage has no better sink.
    }
    this.#logger?.warn('file_space_grant_reconcile_failed', {
      project_id: projectId,
      error_name: error instanceof Error ? error.name : typeof error,
      ...(error instanceof AcdError
        ? { acd_kind: error.kind, acd_status: error.status, acd_code: error.code }
        : {}),
    });
    return failedGrants(reason);
  }

  async #clearGrantFailure(spaceId: string): Promise<void> {
    await this.#db`
      update file_spaces
      set last_error = null, updated_at = now()
      where id = ${spaceId} and status = 'ready' and last_error is not null
    `;
  }

  /**
   * Serializes provision/reconcile per project inside this process. ACD calls
   * must not run inside the DB transaction that snapshots the desired set.
   */
  async #withProjectLock<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#projectLocks.get(projectId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate, () => gate);
    this.#projectLocks.set(projectId, tail);
    await previous.catch(() => undefined);
    try {
      return await work();
    } finally {
      release();
      if (this.#projectLocks.get(projectId) === tail) {
        this.#projectLocks.delete(projectId);
      }
    }
  }

  async #loadOrCreateRow(
    principal: ActorPrincipal,
    projectId: string,
  ): Promise<FileSpaceAccess> {
    try {
      return await this.#db.begin((tx) =>
        loadProjectLibrary(
          tx,
          principal.userId,
          principal.organizationId,
          projectId,
          false,
          principal.representative ?? null,
        ),
      );
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'NOT_FOUND') throw error;
      await this.#db.begin((tx) =>
        assertProjectMember(
          tx,
          principal.userId,
          principal.organizationId,
          projectId,
          principal.representative ?? null,
        ),
      );
      await this.#insertProvisioningRow(projectId);
      return this.#db.begin((tx) =>
        loadProjectLibrary(
          tx,
          principal.userId,
          principal.organizationId,
          projectId,
          false,
          principal.representative ?? null,
        ),
      );
    }
  }

  async #insertProvisioningRow(projectId: string): Promise<void> {
    const project = await this.#db.begin(async (tx) => {
      const row = await loadProjectForProvisioning(tx, projectId);
      if (row === null || row.status !== 'active') throw libraryNotFound();
      const members = await loadProjectMemberIds(tx, projectId);
      return { row, members };
    });
    await this.#db.begin((tx) =>
      this.ensureProvisioning(tx, {
        projectId,
        organizationId: project.row.organization_id,
        name: project.row.name,
        memberUserIds: project.members,
      }),
    );
  }

  async #loadRow(projectId: string): Promise<FileSpaceRow | null> {
    const rows = (await this.#db`
      select * from file_spaces
      where project_id = ${projectId} and purpose = 'library'
      limit 1
    `) as unknown as FileSpaceRow[];
    return rows[0] ?? null;
  }

  async #viewOrNull(projectId: string): Promise<FileSpaceView | null> {
    const row = await this.#loadRow(projectId);
    return row === null ? null : spaceView(row);
  }

  async #createOrAdoptSpace(projectId: string, projectName: string): Promise<string> {
    const name = spaceName(projectId);
    try {
      const space = await this.#acd.createSpace({
        requestId: await this.#requestKey(projectId),
        name,
        mode: 'fixed',
        folders: FILE_LIMITS.spaceTemplate,
      });
      return space.id;
    } catch (error) {
      if (!isTimeout(error)) throw error;
      // A lost response is not a reason to create a second space. The project
      // id is part of the name, so an exact match is unambiguous.
      const spaces = await this.#acd.listServiceSpaces();
      const matches = spaces.filter(
        (space) =>
          space.name === name &&
          space.mode === 'fixed' &&
          FILE_LIMITS.spaceTemplate.every((folder) => space.folders.includes(folder)),
      );
      if (matches.length === 1 && matches[0] !== undefined) return matches[0].id;
      if (matches.length > 1) throw new Error('multiple ACD spaces match this project');
      throw error;
    }
  }

  async #requestKey(projectId: string): Promise<string> {
    const row = await this.#loadRow(projectId);
    if (row === null) throw new Error('file space row disappeared');
    return row.request_key;
  }

  async #storeSpaceId(spaceId: string, acdSpaceId: string): Promise<void> {
    await this.#db`
      update file_spaces
      set acd_space_id = ${acdSpaceId}, updated_at = now()
      where id = ${spaceId} and acd_space_id is null
    `;
  }

  async #markReady(spaceId: string, acdSpaceId: string): Promise<FileSpaceView> {
    const rows = (await this.#db`
      update file_spaces
      set status = 'ready', acd_space_id = ${acdSpaceId}, ready_at = now(),
          last_error = null, updated_at = now()
      where id = ${spaceId}
      returning *
    `) as unknown as FileSpaceRow[];
    const row = rows[0];
    if (row === undefined) throw new Error('file space update failed');
    return spaceView(row);
  }

  async #recordFailure(spaceId: string, message: string): Promise<void> {
    await this.#db`
      update file_spaces
      set status = 'error', last_error = ${message.slice(0, FILE_LIMITS.lastErrorMaxLength)},
          updated_at = now()
      where id = ${spaceId} and status <> 'ready'
    `;
  }
}

export function spaceName(projectId: string): string {
  return `WeBots project ${projectId}`;
}

function desiredGrants(snapshot: GrantSnapshot): Map<string, AcdRole> {
  const desired = new Map<string, AcdRole>();
  if (snapshot.projectStatus !== 'active') return desired;
  for (const member of snapshot.members) {
    // A revoked Coordinator binding is terminal. Its project_members row stays
    // as history, so exclude it from the desired ACD grant set.
    if (
      member.kind === 'agent' &&
      member.has_coordinator_binding &&
      !member.live_coordinator_binding
    ) {
      continue;
    }
    desired.set(acdActorForUser(member.user_id), acdRoleForProjectRole(member.role));
  }
  return desired;
}

function skippedGrants(reason: string): GrantReconcileResult {
  return { status: 'skipped', granted: 0, updated: 0, revoked: 0, reason };
}

function failedGrants(reason: string): GrantReconcileResult {
  return { status: 'failed', granted: 0, updated: 0, revoked: 0, reason };
}

function grantErrorSummary(error: unknown): string {
  if (error instanceof AcdError) {
    return `ACD grant sync failed (${error.code ?? error.kind})`;
  }
  return 'Grant synchronization failed';
}

function sanitizeError(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message;
  return 'ACD provisioning failed';
}

function isTimeout(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error as { kind?: unknown }).kind === 'timeout'
  );
}
