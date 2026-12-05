import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db } from '@webots/db';
import {
  loadProjectAccess,
  optionalUuid,
  parseUint,
  parseUuid,
} from '@webots/project';
import {
  loadTaskAccess,
  representativeViewerId,
  roomMembership,
  type TaskRow,
} from './access.ts';
import type {
  ListTasksInput,
  MyTasksInput,
  TaskDetailView,
  TaskView,
} from './contracts.ts';
import { parseTaskStatus } from './contracts.ts';
import { BOARD_LIMITS } from './limits.ts';
import { taskDetail, taskViews } from './views.ts';

interface TaskRowWithProject extends TaskRow {
  readonly project_name: string | null;
}

export class QueryService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async listTasks(
    principal: ActorPrincipal,
    projectIdInput: string,
    input: ListTasksInput = {},
  ): Promise<readonly TaskView[]> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const status = input.status === undefined ? null : parseTaskStatus(input.status);
    const assigneeUserId = optionalUuid(input.assigneeUserId, 'assigneeUserId');
    const roomId = optionalUuid(input.roomId, 'roomId');
    const limit = parseUint(input.limit, 'limit', BOARD_LIMITS.listDefault, BOARD_LIMITS.listMax);
    const offset = parseOffset(input.offset);

    return this.#db.begin(async (tx) => {
      await loadProjectAccess(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        false,
        principal.representative ?? null,
      );
      const viewerUserId = representativeViewerId(principal);
      if (roomId !== null && (await roomMembership(tx, viewerUserId, roomId)) === null) {
        throw new AppError('FORBIDDEN', 'Not a member of the source room');
      }

      const rows = (await tx`
        select t.*
        from tasks t
        where t.project_id = ${projectId}
          and (${status}::text is null or t.status = ${status})
          and (${assigneeUserId}::uuid is null or t.assignee_user_id = ${assigneeUserId})
          and (${roomId}::uuid is null or t.source_room_id = ${roomId})
          and not exists (
            select 1 from task_personal_hides h
            where h.task_id = t.id and h.user_id = ${principal.userId}
          )
        order by t.sort_key, t.id
        limit ${limit}
        offset ${offset}
      `) as unknown as TaskRow[];
      return taskViews(tx, viewerUserId, rows);
    });
  }

  async myTasks(
    principal: ActorPrincipal,
    input: MyTasksInput = {},
  ): Promise<readonly TaskView[]> {
    const status = input.status === undefined ? null : parseTaskStatus(input.status);
    const filter = input.filter ?? 'assigned';
    if (filter !== 'assigned' && filter !== 'created') {
      throw new AppError('INVALID_ARGUMENT', 'filter must be assigned or created');
    }
    const limit = parseUint(input.limit, 'limit', BOARD_LIMITS.listDefault, BOARD_LIMITS.listMax);
    const offset = parseOffset(input.offset);
    const representative = principal.representative ?? null;
    const viewerUserId = representativeViewerId(principal);

    return this.#db.begin(async (tx) => {
      if (representative !== null) {
        await loadProjectAccess(
          tx,
          principal.userId,
          principal.organizationId,
          representative.projectId,
          false,
          representative,
        );
      }
      const rows = (await tx`
        select t.*, p.name as project_name
        from tasks t
        join projects p
          on p.id = t.project_id
         and p.organization_id = ${principal.organizationId}
         and p.status = 'active'
        join project_members pm
          on pm.project_id = t.project_id
         and pm.user_id = ${principal.userId}
         and pm.removed_at is null
        where (
            (${filter} = 'assigned' and t.assignee_user_id = ${principal.userId})
            or (${filter} = 'created' and t.created_by = ${principal.userId})
          )
          and (${status}::text is null or t.status = ${status})
          and (
            ${representative?.projectId ?? null}::uuid is null
            or t.project_id = ${representative?.projectId ?? null}::uuid
          )
          and not exists (
            select 1 from task_personal_hides h
            where h.task_id = t.id and h.user_id = ${principal.userId}
          )
        order by t.updated_at desc, t.id
        limit ${limit}
        offset ${offset}
      `) as unknown as TaskRowWithProject[];

      const projectNames = new Map<string, string>();
      for (const row of rows) {
        if (row.project_name !== null) projectNames.set(row.project_id, row.project_name);
      }
      return taskViews(tx, viewerUserId, rows, { projectNames });
    });
  }

  async getTask(
    principal: ActorPrincipal,
    taskIdInput: string,
  ): Promise<TaskDetailView> {
    const taskId = parseUuid(taskIdInput, 'taskId');
    return this.#db.begin(async (tx) => {
      const access = await loadTaskAccess(
        tx,
        principal.userId,
        principal.organizationId,
        taskId,
        false,
        principal.representative ?? null,
      );
      return taskDetail(
        tx,
        representativeViewerId(principal),
        access,
        principal.userId,
      );
    });
  }
}

export function createQueryService(db: Db): QueryService {
  return new QueryService(db);
}

function parseOffset(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 1_000_000
  ) {
    throw new AppError('INVALID_ARGUMENT', 'offset must be an integer between 0 and 1000000');
  }
  return value;
}
