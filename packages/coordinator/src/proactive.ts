import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import { projectStreamKey } from '@webots/project';
import type { CoordinatorBinding, CoordinatorRun } from './contracts.ts';
import { PROACTIVE_LIMITS } from './limits.ts';
import {
  buildProactiveRunInput,
  type ProactivePromptContext,
  type ProactivePromptEvent,
  type ProactivePromptMember,
  type ProactivePromptTask,
} from './prompt.ts';
import { bindingNotFound, parseUuid, seqString } from './sql.ts';
import { bindingView, type BindingRow } from './views.ts';

/**
 * Committed Board/member events are the only event source. Board writes append
 * them in the same transaction, so this module never instruments task writes
 * and a proactive failure can never roll back a human Board operation.
 */
export const PROACTIVE_EVENT_TYPES = [
  'board.task.created',
  'board.task.updated',
  'board.task.assigned',
  'board.task.reopened',
  'board.task.blocked',
  'board.task.completed',
  'board.task.closed',
  'board.task.claimed',
  'board.todo.created',
  'board.todo.updated',
  'board.todo.assigned',
  'board.todo.reopened',
  'board.todo.blocked',
  'board.todo.completed',
  'board.todo.closed',
  'board.todo.deleted',
  'board.dependency.added',
  'board.dependency.removed',
  'project.member.added',
  'project.member.role_changed',
  'project.member.removed',
] as const;

export interface ProactiveTarget {
  readonly bindingId: string;
  readonly projectId: string;
  readonly requestingUserId: string;
  readonly coordinatorUserId: string;
  readonly bindingCreatedAt: string;
  readonly swarmLogicalId: string;
  readonly swarmSessionGeneration: number;
}

export interface ProactiveEvent {
  readonly id: string;
  readonly sourceEventId: string;
  readonly eventType: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly actorUserId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly eventCreatedAt: string;
  readonly enqueuedAt: string;
}

export interface ProactiveStatus {
  readonly enabled: boolean;
  readonly pendingEvents: number;
  readonly lastEventAt: string | null;
  readonly runsLastHour: number;
  readonly lastRunAt: string | null;
  readonly windowSeconds: number;
  readonly runsPerHour: number;
}

export type ProactiveContextTask = ProactivePromptTask;
export type ProactiveContextMember = ProactivePromptMember;
export type ProactiveContextEvent = ProactivePromptContext['recentEvents'][number];
export type ProactiveContext = ProactivePromptContext;

interface TargetRow {
  readonly id: string;
  readonly project_id: string;
  readonly requesting_user_id: string;
  readonly coordinator_user_id: string;
  readonly created_at: Date | string;
  readonly proactive_enabled: boolean;
  readonly swarm_logical_id: string;
  readonly swarm_session_generation: number;
}

interface EventRow {
  readonly id: string;
  readonly source_event_id: string;
  readonly event_type: string;
  readonly entity_type: string | null;
  readonly entity_id: string | null;
  readonly actor_user_id: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly event_created_at: Date | string;
  readonly enqueued_at: Date | string;
}

interface ScanEventRow {
  readonly id: string;
  readonly type: string;
  readonly entity_type: string | null;
  readonly entity_id: string | null;
  readonly actor_user_id: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly created_at: Date | string;
}

interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly created_by: string;
  readonly status: string;
  readonly assignee_user_id: string | null;
  readonly assignee_name: string | null;
  readonly blocked_reason: string | null;
  readonly revision: string | number | bigint;
  readonly updated_at: Date | string;
  readonly todo_total: number;
  readonly todo_done: number;
  readonly open_dependencies: number;
}

interface TodoRow {
  readonly id: string;
  readonly task_id: string;
  readonly title: string;
  readonly description: string | null;
  readonly status: string;
  readonly assignee_user_id: string | null;
  readonly revision: string | number | bigint;
}

interface DependencyRow {
  readonly task_id: string;
  readonly depends_on_task_id: string;
  readonly depends_on_title: string;
  readonly depends_on_status: string;
}

/**
 * One Coordinator per project owns proactive triage: the oldest active binding
 * whose requester is still a project member. This avoids two agents editing
 * the same Board in the same window without adding another ownership table.
 */
export class ProactiveRepository {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async listTargets(): Promise<readonly ProactiveTarget[]> {
    const rows = (await this.#db`
      select distinct on (b.project_id)
        b.id, b.project_id, b.requesting_user_id, b.coordinator_user_id,
        b.created_at, b.proactive_enabled, b.swarm_logical_id,
        b.swarm_session_generation
      from coordinator_bindings b
      join projects p on p.id = b.project_id and p.status = 'active'
      join project_members pm
        on pm.project_id = b.project_id
       and pm.user_id = b.requesting_user_id
       and pm.removed_at is null
      where b.status = 'active'
        and b.proactive_enabled = true
      order by b.project_id, b.created_at, b.id
    `) as unknown as TargetRow[];
    return rows.map((row) => ({
      bindingId: row.id,
      projectId: row.project_id,
      requestingUserId: row.requesting_user_id,
      coordinatorUserId: row.coordinator_user_id,
      bindingCreatedAt: new Date(row.created_at).toISOString(),
      swarmLogicalId: row.swarm_logical_id,
      swarmSessionGeneration: row.swarm_session_generation,
    }));
  }

  /**
   * Reads committed project events after the binding cursor, deduplicates on
   * the source event id and trims the oldest overflow beyond the queue cap.
   * The first scan of a binding starts at its creation time so deployment of
   * this feature never replays historical Board activity.
   */
  async enqueueNewEvents(
    target: ProactiveTarget,
    now = Date.now(),
  ): Promise<{ readonly inserted: number; readonly scanned: number }> {
    const bindingId = parseUuid(target.bindingId, 'bindingId');
    const projectId = parseUuid(target.projectId, 'projectId');

    return this.#db.begin(async (tx) => {
      const cursor = await this.#ensureCursor(tx, target);
      const from = new Date(
        new Date(cursor).getTime() - PROACTIVE_LIMITS.scanOverlapMs,
      );
      const events = (await tx`
        select e.id, e.type, e.entity_type, e.entity_id, e.actor_user_id,
               e.payload, e.created_at
        from events e
        where e.stream_key = ${projectStreamKey(projectId)}
          and e.type = any(${[...PROACTIVE_EVENT_TYPES]}::text[])
          and e.created_at >= ${from}
          and e.actor_user_id is distinct from ${target.coordinatorUserId}
        order by e.created_at, e.id
        limit ${PROACTIVE_LIMITS.batchMax}
      `) as unknown as ScanEventRow[];

      let inserted = 0;
      for (const event of events) {
        const rows = (await tx`
          insert into coordinator_proactive_events (
            binding_id, project_id, source_event_id, event_type,
            entity_type, entity_id, actor_user_id, payload,
            coalesce_key, event_created_at
          ) values (
            ${bindingId}, ${projectId}, ${event.id}, ${event.type},
            ${event.entity_type}, ${event.entity_id}, ${event.actor_user_id},
            ${JSON.stringify(event.payload ?? {})}::text::jsonb,
            ${`project:${projectId}`}, ${event.created_at}
          )
          on conflict (binding_id, source_event_id) do nothing
          returning id
        `) as unknown as { id: string }[];
        if (rows[0] !== undefined) inserted += 1;
      }

      if (events.length > 0) {
        const last = events[events.length - 1];
        if (last !== undefined) {
          await tx`
            update coordinator_proactive_cursors
            set last_event_at = greatest(last_event_at, ${last.created_at}),
                updated_at = now()
            where binding_id = ${bindingId}
          `;
        }
      }

      await tx`
        with overflow as (
          select id
          from coordinator_proactive_events
          where binding_id = ${bindingId} and processed_at is null
          order by enqueued_at desc, id desc
          offset ${PROACTIVE_LIMITS.queueMax}
        )
        update coordinator_proactive_events
        set processed_at = now(), ignored_reason = 'queue_overflow'
        where id in (select id from overflow)
      `;

      return { inserted, scanned: events.length };
    });
  }

  /** Pending events older than the coalescing window, oldest first. */
  async readyBatch(target: ProactiveTarget, now = Date.now()): Promise<readonly ProactiveEvent[]> {
    const bindingId = parseUuid(target.bindingId, 'bindingId');
    const cutoff = new Date(now - PROACTIVE_LIMITS.windowMs);
    const rows = (await this.#db`
      select id, source_event_id, event_type, entity_type, entity_id,
             actor_user_id, payload, event_created_at, enqueued_at
      from coordinator_proactive_events
      where binding_id = ${bindingId}
        and processed_at is null
        and enqueued_at <= ${cutoff}
      order by enqueued_at, id
      limit ${PROACTIVE_LIMITS.batchMax}
    `) as unknown as EventRow[];
    return rows.map(eventView);
  }

  async runsLastHour(projectId: string, now = Date.now()): Promise<number> {
    const rows = (await this.#db`
      select count(*)::int as count
      from coordinator_runs r
      join coordinator_bindings b on b.id = r.binding_id
      where b.project_id = ${projectId}
        and r.source_kind = 'proactive'
        and r.created_at > ${new Date(now - 3_600_000)}
    `) as unknown as { count: number }[];
    return rows[0]?.count ?? 0;
  }

  async lastProactiveRunAt(projectId: string): Promise<string | null> {
    const rows = (await this.#db`
      select max(r.created_at) as at
      from coordinator_runs r
      join coordinator_bindings b on b.id = r.binding_id
      where b.project_id = ${projectId} and r.source_kind = 'proactive'
    `) as unknown as { at: Date | string | null }[];
    const at = rows[0]?.at;
    return at === null || at === undefined ? null : new Date(at).toISOString();
  }

  async projectHasActiveProactiveRun(projectId: string): Promise<boolean> {
    const rows = (await this.#db`
      select 1
      from coordinator_runs r
      join coordinator_bindings b on b.id = r.binding_id
      where b.project_id = ${projectId}
        and r.source_kind = 'proactive'
        and r.status in ('pending', 'dispatching', 'running', 'waiting', 'unknown')
      limit 1
    `) as unknown as { '?column?': number }[];
    return rows.length > 0;
  }

  /** Drops events that cannot run under the current budget or a disable. */
  async ignoreEvents(
    target: ProactiveTarget,
    eventIds: readonly string[],
    reason: 'budget_exhausted' | 'disabled' | 'reset',
  ): Promise<void> {
    if (eventIds.length === 0) return;
    const bindingId = parseUuid(target.bindingId, 'bindingId');
    await this.#db`
      update coordinator_proactive_events
      set processed_at = now(), ignored_reason = ${reason}
      where binding_id = ${bindingId}
        and id = any(${[...eventIds]}::uuid[])
        and processed_at is null
    `;
  }

  async status(
    bindingIdInput: string,
    projectId: string,
    now = Date.now(),
  ): Promise<ProactiveStatus> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    const rows = (await this.#db`
      select
        (select proactive_enabled from coordinator_bindings where id = ${bindingId}) as enabled,
        (select count(*)::int from coordinator_proactive_events
          where binding_id = ${bindingId} and processed_at is null) as pending_events,
        (select max(enqueued_at) from coordinator_proactive_events
          where binding_id = ${bindingId}) as last_event_at
    `) as unknown as {
      enabled: boolean | null;
      pending_events: number;
      last_event_at: Date | string | null;
    }[];
    const row = rows[0];
    return {
      enabled: row?.enabled === true,
      pendingEvents: row?.pending_events ?? 0,
      lastEventAt:
        row?.last_event_at === null || row?.last_event_at === undefined
          ? null
          : new Date(row.last_event_at).toISOString(),
      runsLastHour: await this.runsLastHour(projectId, now),
      lastRunAt: await this.lastProactiveRunAt(projectId),
      windowSeconds: PROACTIVE_LIMITS.windowMs / 1000,
      runsPerHour: PROACTIVE_LIMITS.runsPerHour,
    };
  }

  async setEnabled(
    bindingIdInput: string,
    requestingUserId: string,
    enabled: boolean,
  ): Promise<CoordinatorBinding> {
    const bindingId = parseUuid(bindingIdInput, 'bindingId');
    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        update coordinator_bindings
        set proactive_enabled = ${enabled},
            updated_at = now()
        where id = ${bindingId}
          and requesting_user_id = ${requestingUserId}
          and status = 'active'
        returning *
      `) as unknown as BindingRow[];
      const row = rows[0];
      if (!row) throw bindingNotFound();

      // Pending work is never silently resumed across a disable/enable: a
      // re-enable starts a fresh cursor and must not replay old Board events.
      await tx`
        update coordinator_proactive_events
        set processed_at = now(), ignored_reason = ${enabled ? 'reset' : 'disabled'}
        where binding_id = ${bindingId} and processed_at is null
      `;
      if (enabled) {
        await tx`
          insert into coordinator_proactive_cursors (binding_id, last_event_at)
          values (${bindingId}, now())
          on conflict (binding_id) do update
            set last_event_at = excluded.last_event_at, updated_at = now()
        `;
      }
      return bindingView(row);
    });
  }

  /** Full Board snapshot plus the triggering events for one proactive run. */
  async loadContext(
    target: ProactiveTarget,
    run: CoordinatorRun,
    directRoomId: string,
  ): Promise<ProactiveContext> {
    const projectId = parseUuid(target.projectId, 'projectId');
    const events = await this.#runEvents(run.id);
    const context = await this.loadBoardContext(projectId);
    return {
      ...context,
      runId: run.id,
      bindingId: target.bindingId,
      projectId,
      requesterUserId: target.requestingUserId,
      coordinatorUserId: target.coordinatorUserId,
      directRoomId,
      triggerFrom: events[0]?.eventCreatedAt ?? run.createdAt,
      triggerTo: events[events.length - 1]?.eventCreatedAt ?? run.createdAt,
      triggerEvents: events,
    };
  }

  async buildRequest(
    target: ProactiveTarget,
    run: CoordinatorRun,
    directRoomId: string,
  ): Promise<string> {
    return buildProactiveRunInput(
      await this.loadContext(target, run, directRoomId),
    );
  }

  async loadBoardContext(projectId: string): Promise<Omit<ProactiveContext,
    'runId' | 'bindingId' | 'projectId' | 'requesterUserId' | 'coordinatorUserId' |
    'directRoomId' | 'triggerFrom' | 'triggerTo' | 'triggerEvents'>> {
    const projectRows = (await this.#db`
      select name from projects where id = ${projectId}
    `) as unknown as { name: string }[];
    if (!projectRows[0]) throw new AppError('NOT_FOUND', 'Project not found');

    const members = (await this.#db`
      select pm.user_id, u.display_name, u.kind, pm.role
      from project_members pm
      join users u on u.id = pm.user_id
      where pm.project_id = ${projectId} and pm.removed_at is null
      order by (pm.role = 'owner') desc, u.display_name
    `) as unknown as {
      user_id: string;
      display_name: string;
      kind: string;
      role: string;
    }[];

    const openTasks = (await this.#db`
      select
        t.id, t.title, t.description, t.created_by, t.status, t.assignee_user_id,
        assignee.display_name as assignee_name, t.blocked_reason,
        t.revision, t.updated_at,
        (select count(*)::int from todos td where td.task_id = t.id) as todo_total,
        (select count(*)::int from todos td
          where td.task_id = t.id and td.status = 'done') as todo_done,
        (select count(*)::int from task_dependencies d
          join tasks dep on dep.id = d.depends_on_task_id
          where d.task_id = t.id and dep.status not in ('done', 'closed')) as open_dependencies
      from tasks t
      left join users assignee on assignee.id = t.assignee_user_id
      where t.project_id = ${projectId}
        and t.status in ('pending', 'running', 'blocked')
      order by t.sort_key, t.id
      limit ${PROACTIVE_LIMITS.contextTaskMax}
    `) as unknown as TaskRow[];

    const recentTasks = (await this.#db`
      select
        t.id, t.title, t.description, t.created_by, t.status, t.assignee_user_id,
        assignee.display_name as assignee_name, t.blocked_reason,
        t.revision, t.updated_at,
        (select count(*)::int from todos td where td.task_id = t.id) as todo_total,
        (select count(*)::int from todos td
          where td.task_id = t.id and td.status = 'done') as todo_done,
        (select count(*)::int from task_dependencies d
          join tasks dep on dep.id = d.depends_on_task_id
          where d.task_id = t.id and dep.status not in ('done', 'closed')) as open_dependencies
      from tasks t
      left join users assignee on assignee.id = t.assignee_user_id
      where t.project_id = ${projectId} and t.status in ('done', 'closed')
      order by t.updated_at desc, t.id desc
      limit 10
    `) as unknown as TaskRow[];
    const taskRows = [...openTasks, ...recentTasks];
    const taskIds = taskRows.map((row) => row.id);

    const todos = taskIds.length === 0
      ? []
      : ((await this.#db`
          select id, task_id, title, status, assignee_user_id, revision
          from todos
          where task_id = any(${taskIds}::uuid[])
          order by task_id, sort_key, id
        `) as unknown as TodoRow[]);
    const dependencies = taskIds.length === 0
      ? []
      : ((await this.#db`
          select d.task_id, d.depends_on_task_id,
                 dep.title as depends_on_title, dep.status as depends_on_status
          from task_dependencies d
          join tasks dep on dep.id = d.depends_on_task_id
          where d.task_id = any(${taskIds}::uuid[])
          order by d.task_id, dep.sort_key
        `) as unknown as DependencyRow[]);

    const todosByTask = new Map<string, TodoRow[]>();
    for (const todo of todos) {
      const list = todosByTask.get(todo.task_id) ?? [];
      list.push(todo);
      todosByTask.set(todo.task_id, list);
    }
    const depsByTask = new Map<string, DependencyRow[]>();
    for (const dependency of dependencies) {
      const list = depsByTask.get(dependency.task_id) ?? [];
      list.push(dependency);
      depsByTask.set(dependency.task_id, list);
    }

    const recentEvents = (await this.#db`
      select e.type, e.entity_id, e.payload, e.created_at, u.display_name
      from events e
      left join users u on u.id = e.actor_user_id
      where e.stream_key = ${projectStreamKey(projectId)}
        and (e.type like 'board.%' or e.type like 'project.member.%')
      order by e.created_at desc, e.id desc
      limit ${PROACTIVE_LIMITS.contextRecentEventMax}
    `) as unknown as {
      type: string;
      entity_id: string | null;
      payload: Readonly<Record<string, unknown>>;
      created_at: Date | string;
      display_name: string | null;
    }[];

    const counts: Record<string, number> = {
      pending: 0,
      running: 0,
      blocked: 0,
      done: 0,
      closed: 0,
    };
    const countRows = (await this.#db`
      select status, count(*)::int as count
      from tasks where project_id = ${projectId}
      group by status
    `) as unknown as { status: string; count: number }[];
    for (const row of countRows) counts[row.status] = row.count;

    return {
      projectName: projectRows[0].name,
      members: members.map((row) => ({
        userId: row.user_id,
        displayName: row.display_name,
        kind: row.kind,
        role: row.role,
      })),
      tasks: taskRows.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        createdBy: row.created_by,
        status: row.status,
        assigneeUserId: row.assignee_user_id,
        assigneeName: row.assignee_name,
        blockedReason: row.blocked_reason,
        revision: seqString(row.revision),
        updatedAt: new Date(row.updated_at).toISOString(),
        todoTotal: row.todo_total,
        todoDone: row.todo_done,
        openDependencies: row.open_dependencies,
        todos: (todosByTask.get(row.id) ?? []).map((todo) => ({
          id: todo.id,
          title: todo.title,
          status: todo.status,
          assigneeUserId: todo.assignee_user_id,
          revision: seqString(todo.revision),
        })),
        dependsOn: (depsByTask.get(row.id) ?? []).map((dependency) => ({
          taskId: dependency.depends_on_task_id,
          title: dependency.depends_on_title,
          status: dependency.depends_on_status,
        })),
      })),
      recentEvents: recentEvents.map((event) => ({
        type: event.type,
        taskId: payloadString(event.payload, 'taskId') ?? event.entity_id,
        actorName: event.display_name,
        createdAt: new Date(event.created_at).toISOString(),
      })),
      counts,
    };
  }

  /** Stable idempotency key: project + window bounds + event digest. */
  requestKeyFor(projectId: string, events: readonly ProactiveEvent[]): string {
    const digest = createHash('sha256')
      .update(events.map((event) => event.sourceEventId).sort().join(','))
      .digest('hex')
      .slice(0, 40);
    const first = events[0]?.enqueuedAt ?? new Date(0).toISOString();
    return `proactive:${projectId}:${first}:${digest}`;
  }

  async #ensureCursor(tx: DbExecutor, target: ProactiveTarget): Promise<string> {
    const rows = (await tx`
      select last_event_at from coordinator_proactive_cursors
      where binding_id = ${target.bindingId}
    `) as unknown as { last_event_at: Date | string }[];
    const existing = rows[0];
    if (existing !== undefined) return new Date(existing.last_event_at).toISOString();

    const initial = new Date(target.bindingCreatedAt);
    await tx`
      insert into coordinator_proactive_cursors (binding_id, last_event_at)
      values (${target.bindingId}, ${initial})
      on conflict (binding_id) do nothing
    `;
    return initial.toISOString();
  }

  async #runEvents(runId: string): Promise<readonly ProactiveEvent[]> {
    const rows = (await this.#db`
      select id, source_event_id, event_type, entity_type, entity_id,
             actor_user_id, payload, event_created_at, enqueued_at
      from coordinator_proactive_events
      where run_id = ${runId}
      order by enqueued_at, id
    `) as unknown as EventRow[];
    return rows.map(eventView);
  }
}

function eventView(row: EventRow): ProactiveEvent {
  return {
    id: row.id,
    sourceEventId: row.source_event_id,
    eventType: row.event_type,
    entityType: row.entity_type,
    entityId: row.entity_id,
    actorUserId: row.actor_user_id,
    payload: row.payload,
    eventCreatedAt: new Date(row.event_created_at).toISOString(),
    enqueuedAt: new Date(row.enqueued_at).toISOString(),
  };
}

function payloadString(
  payload: Readonly<Record<string, unknown>>,
  key: string,
): string | null {
  const value = payload[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}
