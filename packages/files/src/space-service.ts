import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type { Logger } from '@webots/kernel';
import type { AcdPort } from './acd-port.ts';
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
import { parseUuid } from './helpers.ts';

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

      const roles = await this.#db.begin(async (tx) => {
        const members = (await tx`
          select user_id, role from project_members
          where project_id = ${projectId} and removed_at is null
          order by joined_at, user_id
        `) as unknown as MemberRoleRow[];
        return members;
      });
      for (const member of roles) {
        await this.#acd.grantRole(
          acdSpaceId,
          member.user_id,
          acdRoleForProjectRole(member.role),
        );
      }
      // The service actor remains owner; grant changes above are idempotent.
      const ready = await this.#markReady(row.id, acdSpaceId);
      return ready;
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
