import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Db } from '@webots/db';
import { loadProjectAccess, parseUint, parseUuid, requiredDateString } from '@webots/project';
import { representativeViewerId, visibleRoomIds } from './access.ts';
import type { ActivityView, ListActivityInput } from './contracts.ts';
import { BOARD_LIMITS } from './limits.ts';

interface ActivityRow {
  readonly id: string;
  readonly project_id: string;
  readonly task_id: string | null;
  readonly actor_user_id: string | null;
  readonly actor_display_name: string | null;
  readonly action: string;
  readonly ref: Record<string, unknown>;
  readonly created_at: Date;
}

export class ActivityService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async listActivity(
    principal: ActorPrincipal,
    projectIdInput: string,
    input: ListActivityInput = {},
  ): Promise<readonly ActivityView[]> {
    const projectId = parseUuid(projectIdInput, 'projectId');
    const taskId = input.taskId === undefined ? null : parseUuid(input.taskId, 'taskId');
    const limit = parseUint(
      input.limit,
      'limit',
      BOARD_LIMITS.activityDefault,
      BOARD_LIMITS.activityMax,
    );

    return this.#db.begin(async (tx) => {
      await loadProjectAccess(
        tx,
        principal.userId,
        principal.organizationId,
        projectId,
        false,
        principal.representative ?? null,
      );
      if (taskId !== null) {
        const tasks = (await tx`
          select 1 from tasks where id = ${taskId} and project_id = ${projectId} limit 1
        `) as unknown as { '?column?': number }[];
        if (tasks.length === 0) throw new AppError('NOT_FOUND', 'Task not found');
      }

      const rows = (await tx`
        select a.*, u.display_name as actor_display_name
        from activity a
        left join users u on u.id = a.actor_user_id
        where a.project_id = ${projectId}
          and (${taskId}::uuid is null or a.task_id = ${taskId})
        order by a.created_at desc, a.id desc
        limit ${limit}
      `) as unknown as ActivityRow[];

      const roomIds = new Set<string>();
      for (const row of rows) {
        const roomId = row.ref.roomId;
        const sourceRoomId = row.ref.sourceRoomId;
        if (typeof roomId === 'string') roomIds.add(roomId);
        if (typeof sourceRoomId === 'string') roomIds.add(sourceRoomId);
      }
      const visible = await visibleRoomIds(
        tx,
        representativeViewerId(principal),
        [...roomIds],
      );

      return rows.map((row) => {
        const ref = filterRef(row.ref, visible);
        return {
          id: row.id,
          projectId: row.project_id,
          taskId: row.task_id,
          actorUserId: row.actor_user_id,
          actorDisplayName: row.actor_display_name,
          action: row.action,
          ref,
          createdAt: requiredDateString(row.created_at),
        };
      });
    });
  }
}

export function createActivityService(db: Db): ActivityService {
  return new ActivityService(db);
}

function filterRef(
  ref: Record<string, unknown>,
  visibleRooms: ReadonlySet<string>,
): Record<string, unknown> {
  const result = { ...ref };
  let hidden = false;
  for (const key of ['roomId', 'sourceRoomId']) {
    const value = result[key];
    if (typeof value === 'string' && !visibleRooms.has(value)) {
      delete result[key];
      hidden = true;
    }
  }
  if (hidden) {
    delete result.sourceMessageId;
    result.sourceHidden = true;
  }
  return result;
}
