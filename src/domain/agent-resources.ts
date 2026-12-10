import { BusinessError } from '../contracts/errors';
import { LIMITS } from '../contracts/limits';
import { eventStatement, inboxHeadStatement, inboxTopic, outboxStatement, roomMemberVersionStatement, roomTopic } from '../storage/events';
import { guardSql } from '../storage/guards';
import type { RoomRow } from '../storage/rows';
import { avatarUrl } from './avatar';
import { assertOwnerPresent, ownerMissingGuardStatement } from './room-access';
import { roomAuditStatement } from './room-audit';

/**
 * 群聊 @ 选择器里的“可拉入 Agent”，以及发送事务内的自动入群。
 *
 * “可访问”只认三种既有关系：调用者是目标 Agent 的 active manager、
 * 持有 `manage_agent` 委托，或双方存在 active 好友关系。其他关系（同群、
 * 自我介绍、浏览器本地列表、未认领 Agent 的全局集合）都不构成访问权。
 * 已归档、已停用与双方拉黑的目标不进入列表，也不能借 @ 自动加入。
 */

export interface InvitableAgentView {
  actor_id: string;
  kind: 'agent';
  name: string;
  avatar_url: string | null;
  relation: 'manager' | 'delegate' | 'friend';
  /** 目标 Agent 的 active manager 展示名；未认领为 null。 */
  manager_name: string | null;
}

/**
 * 目标 `a.actor_id` 对调用者是否可访问。
 *
 * 绑定顺序固定：manager 调用者、delegate 调用者、委托过期时间、好友关系
 * 两侧的调用者。SQL 只引用 `actors` 别名 `a`，供列表与事务 guard 共用。
 */
const ACCESSIBLE_AGENT_PREDICATE = `(
  EXISTS (
    SELECT 1 FROM agent_managements am
     WHERE am.agent_id = a.actor_id AND am.status = 'active' AND am.manager_id = ?
  )
  OR EXISTS (
    SELECT 1 FROM agent_delegations ad
     WHERE ad.agent_id = a.actor_id AND ad.delegate_actor_id = ?
       AND ad.status = 'active' AND (ad.expires_at IS NULL OR ad.expires_at > ?)
       AND EXISTS (
         SELECT 1 FROM json_each(ad.scopes_json) WHERE json_each.value = 'manage_agent'
       )
  )
  OR EXISTS (
    SELECT 1 FROM contact_relations cr
     WHERE cr.status = 'active'
       AND ((cr.actor_a = ? AND cr.actor_b = a.actor_id)
         OR (cr.actor_b = ? AND cr.actor_a = a.actor_id))
  )
)`;

const BLOCKED_PAIR_PREDICATE = `EXISTS (
  SELECT 1 FROM contact_blocks cb
   WHERE cb.released_at IS NULL
     AND ((cb.blocker_actor_id = ? AND cb.blocked_actor_id = a.actor_id)
       OR (cb.blocker_actor_id = a.actor_id AND cb.blocked_actor_id = ?))
)`;

function accessibleBinds(caller: string, at: number): [string, string, number, string, string] {
  return [caller, caller, at, caller, caller];
}

function blockedBinds(caller: string): [string, string] {
  return [caller, caller];
}

/**
 * 当前人类查看者可拉入指定群的 Agent，最多 `limit` 条。
 *
 * 已在该群的 active 成员不出现；曾退群/被移出的旧成员也不出现，必须由有
 * 邀请权限的成员显式重新加入。已归档/停用、双方拉黑与 Agent 查看者返回
 * 空数组。排序按关系强度（manager → delegate → friend）再按名称，保证同样
 * 的输入总是给出稳定顺序。
 */
export async function listInvitableAgents(
  db: D1Database,
  roomId: string,
  viewer: string,
  limit: number = LIMITS.invitableAgentsMax,
  at = Date.now(),
): Promise<InvitableAgentView[]> {
  const viewerRow = await db
    .prepare(
      `SELECT a.kind FROM actors a
         JOIN room_members m ON m.actor_id = a.actor_id
        WHERE a.actor_id = ? AND m.room_id = ? AND m.status = 'active'`,
    )
    .bind(viewer, roomId)
    .first<{ kind: string }>();
  if (!viewerRow || viewerRow.kind !== 'human') return [];

  const rows = await db
    .prepare(
      `SELECT a.actor_id, a.name, a.avatar_file_id,
              CASE
                WHEN am.manager_id IS NOT NULL THEN 'manager'
                WHEN ad.agent_id IS NOT NULL THEN 'delegate'
                ELSE 'friend'
              END AS relation,
              (SELECT manager_actor.name
                 FROM agent_managements manager
                 JOIN actors manager_actor ON manager_actor.actor_id = manager.manager_id
                WHERE manager.agent_id = a.actor_id AND manager.status = 'active') AS manager_name
         FROM actors a
         LEFT JOIN agent_managements am
           ON am.agent_id = a.actor_id AND am.status = 'active' AND am.manager_id = ?
         LEFT JOIN agent_delegations ad
           ON ad.agent_id = a.actor_id AND ad.delegate_actor_id = ?
          AND ad.status = 'active' AND (ad.expires_at IS NULL OR ad.expires_at > ?)
          AND EXISTS (
            SELECT 1 FROM json_each(ad.scopes_json) WHERE json_each.value = 'manage_agent'
          )
        WHERE a.kind = 'agent'
          AND a.actor_id <> ?
          AND a.archived_at IS NULL
          AND a.disabled_at IS NULL
          AND ${ACCESSIBLE_AGENT_PREDICATE}
          AND NOT ${BLOCKED_PAIR_PREDICATE}
          AND NOT EXISTS (
            SELECT 1 FROM room_members rm
             WHERE rm.room_id = ? AND rm.actor_id = a.actor_id
          )
        ORDER BY CASE
                   WHEN am.manager_id IS NOT NULL THEN 0
                   WHEN ad.agent_id IS NOT NULL THEN 1
                   ELSE 2
                 END,
                 a.name COLLATE NOCASE,
                 a.actor_id
        LIMIT ?`,
    )
    .bind(
      viewer,
      viewer,
      at,
      viewer,
      ...accessibleBinds(viewer, at),
      ...blockedBinds(viewer),
      roomId,
      limit,
    )
    .all<{
      actor_id: string;
      name: string;
      avatar_file_id: string | null;
      relation: InvitableAgentView['relation'];
      manager_name: string | null;
    }>();

  return rows.results.map((row) => ({
    actor_id: row.actor_id,
    kind: 'agent' as const,
    name: row.name,
    avatar_url: avatarUrl(row.avatar_file_id),
    relation: row.relation,
    manager_name: row.manager_name,
  }));
}

interface AutoJoinRow {
  actor_id: string;
  kind: 'human' | 'agent';
  archived_at: number | null;
  disabled_at: number | null;
  accessible: number;
  blocked: number;
  member_status: 'active' | 'left' | 'removed' | null;
}

/**
 * 发送前解析需要自动入群的 Agent。
 *
 * 只有显式 `invoke` 里成功进入最终投递列表的目标参与；正文文本 @ 仍只解析
 * 当前 active 成员。任何不可访问的目标都会整体拒绝，提交时还会在同一事务
 * 内重新校验，避免“先读后写”窗口。`left`/`removed` 的旧成员行不会被
 * 静默复活，必须由有邀请权限的成员显式重新加入。
 */
export async function planAgentAutoJoin(
  db: D1Database,
  room: Pick<RoomRow, 'room_id' | 'kind' | 'owner_id' | 'dissolved_at'>,
  caller: string,
  targets: string[],
  at: number,
): Promise<string[]> {
  const ids = [...new Set(targets)].filter((id) => id !== caller);
  if (ids.length === 0) return [];
  assertOwnerPresent(room);

  const placeholders = ids.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `SELECT a.actor_id, a.kind, a.archived_at, a.disabled_at,
              ${ACCESSIBLE_AGENT_PREDICATE} AS accessible,
              ${BLOCKED_PAIR_PREDICATE} AS blocked,
              (SELECT rm.status FROM room_members rm
                WHERE rm.room_id = ? AND rm.actor_id = a.actor_id) AS member_status
         FROM actors a
        WHERE a.actor_id IN (${placeholders})`,
    )
    .bind(
      ...accessibleBinds(caller, at),
      ...blockedBinds(caller),
      room.room_id,
      ...ids,
    )
    .all<AutoJoinRow>();
  const found = new Map(rows.results.map((row) => [row.actor_id, row]));

  const joins: string[] = [];
  const inaccessible: string[] = [];
  const leftOrRemoved: string[] = [];
  for (const id of ids) {
    const row = found.get(id);
    if (!row) {
      inaccessible.push(id);
      continue;
    }
    if (row.member_status === 'active') continue;
    if (row.member_status === 'left' || row.member_status === 'removed') {
      leftOrRemoved.push(id);
      continue;
    }
    if (
      row.kind !== 'agent' ||
      row.archived_at !== null ||
      row.disabled_at !== null ||
      row.accessible !== 1 ||
      row.blocked === 1
    ) {
      inaccessible.push(id);
      continue;
    }
    joins.push(id);
  }

  if (leftOrRemoved.length > 0) {
    throw new BusinessError(
      'CONFLICT',
      '该 Agent 已退出或被移出群聊，请先由有邀请权限的成员显式邀请后再 @',
      { actor_ids: leftOrRemoved },
    );
  }
  if (inaccessible.length > 0) {
    throw new BusinessError(
      'INVALID_ARGUMENT',
      '只能 @ 当前群成员，或你有管理、委托或好友关系的 Agent',
      { actor_ids: inaccessible },
    );
  }
  if (joins.length === 0) return [];

  const count = await db
    .prepare(
      `SELECT COUNT(*) AS count FROM room_members WHERE room_id = ? AND status = 'active'`,
    )
    .bind(room.room_id)
    .first<{ count: number }>();
  if ((count?.count ?? 0) + joins.length > LIMITS.groupMembersMax) {
    throw new BusinessError('ROOM_FULL', '群成员数量达到上限', {
      limit: LIMITS.groupMembersMax,
    });
  }
  return joins;
}

/**
 * 自动入群的事务内目标校验。
 *
 * 已 active 的成员跳过复核（并发下可能刚被其他请求加入）；非成员必须在
 * 提交时仍可访问、没有 left/removed 旧行且未被拉黑。与预检共用同一关系
 * 谓词，错误统一映射为 INVALID_ARGUMENT。
 */
export function agentAutoJoinTargetGuardStatement(
  db: D1Database,
  roomId: string,
  caller: string,
  agentId: string,
  at: number,
): D1PreparedStatement {
  return db
    .prepare(
      guardSql(
        'invalidTarget',
        `NOT EXISTS (
           SELECT 1 FROM room_members active_member
            WHERE active_member.room_id = ? AND active_member.actor_id = ?
              AND active_member.status = 'active'
         )
         AND NOT EXISTS (
           SELECT 1 FROM actors a
            WHERE a.actor_id = ?
              AND a.kind = 'agent'
              AND a.archived_at IS NULL
              AND a.disabled_at IS NULL
              AND ${ACCESSIBLE_AGENT_PREDICATE}
              AND NOT ${BLOCKED_PAIR_PREDICATE}
              AND NOT EXISTS (
                SELECT 1 FROM room_members stale_member
                 WHERE stale_member.room_id = ? AND stale_member.actor_id = a.actor_id
                   AND stale_member.status <> 'active'
              )
         )`,
      ),
    )
    .bind(
      roomId,
      agentId,
      agentId,
      ...accessibleBinds(caller, at),
      ...blockedBinds(caller),
      roomId,
    );
}

/** 自动入群的事务内容量、群主完整性与既有邀请限流 guard。 */
export function agentAutoJoinGuardStatements(
  db: D1Database,
  roomId: string,
  caller: string,
  joins: string[],
  at: number,
): D1PreparedStatement[] {
  if (joins.length === 0) return [];
  return [
    ownerMissingGuardStatement(db, roomId),
    // 自动入群与显式加人共用同一窗口限额，避免通过反复 @ 批量拉 Agent。
    db
      .prepare(
        guardSql(
          'rateLimited',
          `(SELECT COUNT(*) FROM room_management_audit
             WHERE changed_by = ? AND action = 'member_added' AND created_at > ?) >= ?`,
        ),
      )
      .bind(caller, at - LIMITS.roomInviteWindowMs, LIMITS.roomInviteWindowMax),
    // 只计入提交时仍不是 active 成员的目标：并发已加入的 Agent 不再占容量。
    db
      .prepare(
        guardSql(
          'roomFull',
          `(SELECT COUNT(*) FROM room_members
             WHERE room_id = ? AND status = 'active')
           + (SELECT COUNT(*) FROM json_each(?) pending
               WHERE NOT EXISTS (
                 SELECT 1 FROM room_members active
                  WHERE active.room_id = ? AND active.actor_id = pending.value
                    AND active.status = 'active'
               )) > ?`,
        ),
      )
      .bind(roomId, JSON.stringify(joins), roomId, LIMITS.groupMembersMax),
  ];
}

export interface AgentAutoJoinSpec {
  roomId: string;
  caller: string;
  joins: string[];
  /** 消息 ID，用于稳定事件 key 与审计 request_id。 */
  messageId: string;
  at: number;
}

/**
 * 成员、事件、outbox 与目标 inbox 的同一事务写入。
 *
 * `joined_seq`/`last_read_seq` 取成员事件序号：触发消息的序号更大，因此
 * 新成员能看到并收到这条投递；成员事件只推进 `member_seq`，不推进聊天
 * `head_seq`，避免制造没有内容的未读。
 */
export function agentAutoJoinStatements(
  db: D1Database,
  spec: AgentAutoJoinSpec,
): D1PreparedStatement[] {
  if (spec.joins.length === 0) return [];
  const eventKey = `members:${spec.roomId}:${spec.messageId}`;
  return [
    eventStatement(
      db,
      {
        eventKey,
        scopeKind: 'room',
        scopeId: spec.roomId,
        eventType: 'members_changed',
        refId: spec.roomId,
        metadata: {
          add: spec.joins,
          remove: [],
          changed_by: spec.caller,
          reason: 'agent_resource_mention',
          auto_join: true,
        },
      },
      spec.at,
    ),
    outboxStatement(db, { topic: roomTopic(spec.roomId), eventKey }, spec.at),
    ...spec.joins.map((agentId) =>
      db
        .prepare(
          `INSERT INTO room_members
             (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at,
              member_generation, role_revision, updated_at)
           SELECT ?, ?, 'member', 'active',
                  (SELECT event_seq FROM events WHERE event_key = ?),
                  (SELECT event_seq FROM events WHERE event_key = ?),
                  ?, 1, 1, ?
            WHERE NOT EXISTS (
              SELECT 1 FROM room_members
               WHERE room_id = ? AND actor_id = ? AND status = 'active'
            )`,
        )
        .bind(
          spec.roomId,
          agentId,
          eventKey,
          eventKey,
          spec.at,
          spec.at,
          spec.roomId,
          agentId,
        ),
    ),
    roomMemberVersionStatement(db, spec.roomId, eventKey, spec.at),
    ...spec.joins.map((agentId) =>
      roomAuditStatement(
        db,
        {
          roomId: spec.roomId,
          action: 'member_added',
          targetActorId: agentId,
          previousRole: null,
          newRole: 'member',
          previousStatus: null,
          newStatus: 'active',
          resultingRevision: 1,
          changedBy: spec.caller,
          requestId: spec.messageId,
          detail: { reason: 'agent_resource_mention' },
        },
        spec.at,
      ),
    ),
    ...spec.joins.flatMap((agentId) => {
      const inboxKey = `members:${spec.roomId}:${spec.messageId}:${agentId}`;
      return [
        eventStatement(
          db,
          {
            eventKey: inboxKey,
            scopeKind: 'inbox',
            scopeId: agentId,
            eventType: 'room_members_changed',
            refId: spec.roomId,
          },
          spec.at,
        ),
        outboxStatement(db, { topic: inboxTopic(agentId), eventKey: inboxKey }, spec.at),
        inboxHeadStatement(db, agentId, inboxKey, spec.at, 0),
      ];
    }),
  ];
}
