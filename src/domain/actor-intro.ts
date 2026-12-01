import { BusinessError } from '../contracts/errors';
import { LIMITS } from '../contracts/limits';
import type { IntroGetInput, IntroUpdateInput } from '../contracts/schemas';
import { hasControlChars } from '../contracts/text';
import { nowMs, sha256Hex, stableStringify, utf8Bytes } from '../storage/db';
import { guardSql } from '../storage/guards';
import {
  getActor,
  getActiveAgentManagement,
  getActorProfile,
} from '../storage/queries';
import type { ActorRow } from '../storage/rows';
import { operationsStatement, resolveReplay, runIdempotent } from '../storage/transactions/runner';
import { managementAccess } from './agent-access';
import { avatarUrl } from './avatar';
import { actorId, type Principal } from './principal';

/**
 * 自我介绍（纯展示资料）。
 *
 * 数据库只有 `actor_profiles` 一行：human 的 `department`、agent 的
 * `agent_function` 与 `updated_at`。姓名继续来自 `actors.name`，所属关系
 * 继续来自 active `agent_managements`，不保存快照。
 *
 * 本域不写 events/outbox，不推进 inbox/pending/head/unread，也不参与任何
 * 授权、排序、投递或房间能力判定。
 */

export interface IntroOwnerView {
  actor_id: string;
  name: string;
}

export interface IntroOwnedAgentView {
  actor_id: string;
  name: string;
  avatar_url: string | null;
}

export interface IntroProfileView {
  actor_id: string;
  kind: 'human' | 'agent';
  name: string;
  avatar_url: string | null;
  department: string;
  agent_function: string;
  owner: IntroOwnerView | null;
  owned_agent_count: number;
  owned_agents: IntroOwnedAgentView[];
  owned_agents_truncated: boolean;
  can_edit: boolean;
  updated_at: string | null;
}

interface IntroValues {
  department: string;
  agentFunction: string;
  updatedAt: number | null;
}

function sortedPairKey(left: string, right: string): string {
  return left < right ? `${left}|${right}` : `${right}|${left}`;
}

/**
 * 读权限：本人、双向 active 好友、同一 active 未解散群聊的成员，或调用者
 * active 管理/受托管理的 Agent。知道 actor_id、单侧收藏、pending 申请都不
 * 构成可见性。
 *
 * 同房只认 `rooms.kind = 'group'`：direct 房间在好友关系结束后不会解散，
 * 拉黑/删除好友/管理权交接后仍可能保留双方 active 成员；若把 direct 也
 * 当作同房授权，这些已经结束的关系会继续泄漏资料。direct 房间本身的读取
 * 仍按既有房间成员语义，只是不再作为自我介绍授权。
 */
async function canReadIntro(
  db: D1Database,
  callerActorId: string,
  callerKind: 'human' | 'agent',
  target: ActorRow,
): Promise<boolean> {
  if (callerActorId === target.actor_id) return true;

  const access = await db
    .prepare(
      `SELECT
         EXISTS (
           SELECT 1 FROM contact_relations
            WHERE pair_key = ? AND status = 'active'
         ) AS friend,
         EXISTS (
           SELECT 1
             FROM room_members me
             JOIN room_members other
               ON other.room_id = me.room_id
              AND other.actor_id = ?
              AND other.status = 'active'
             JOIN rooms r
               ON r.room_id = me.room_id
              AND r.kind = 'group'
              AND r.dissolved_at IS NULL
            WHERE me.actor_id = ? AND me.status = 'active'
         ) AS same_room`,
    )
    .bind(sortedPairKey(callerActorId, target.actor_id), target.actor_id, callerActorId)
    .first<{ friend: number; same_room: number }>();

  if (access?.friend === 1 || access?.same_room === 1) return true;

  if (target.kind === 'agent' && callerKind === 'human') {
    const managed = await managementAccess(db, callerActorId, target.actor_id, nowMs());
    // manager/delegate 可读；Agent 本人已在入口返回 true。
    if (managed && managed.role !== 'agent') return true;
  }
  return false;
}

/** 编辑权限：本人；或 human 调用者是目标 Agent 的 active manager。delegate 只读。 */
async function canEditIntro(
  db: D1Database,
  callerActorId: string,
  callerKind: 'human' | 'agent',
  target: ActorRow,
): Promise<boolean> {
  if (callerActorId === target.actor_id) return true;
  if (callerKind !== 'human' || target.kind !== 'agent') return false;
  const management = await getActiveAgentManagement(db, target.actor_id);
  return management?.manager_id === callerActorId;
}

async function introOwner(
  db: D1Database,
  agentId: string,
): Promise<IntroOwnerView | null> {
  return db
    .prepare(
      `SELECT m.manager_id AS actor_id, a.name
         FROM agent_managements m
         JOIN actors a ON a.actor_id = m.manager_id
        WHERE m.agent_id = ? AND m.status = 'active'`,
    )
    .bind(agentId)
    .first<IntroOwnerView>();
}

/**
 * human 的 owned_agents 读取。
 *
 * `owned_agent_count` 是未归档 Agent 总数；`owned_agents` 只返回查看者本来
 * 可见的名称（好友 / 同活跃群聊 / 自己管理或受托管理），隐藏项只计数。
 * stale direct 房间不提供名称可见性，理由与 `canReadIntro` 相同。
 * 已归档 Agent 不进入列表，owner 仍可通过工具按 actor_id 编辑。
 */
async function ownedAgents(
  db: D1Database,
  viewerActorId: string,
  ownerActorId: string,
  at: number,
): Promise<{
  count: number;
  items: IntroOwnedAgentView[];
  truncated: boolean;
}> {
  const countRow = await db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM agent_managements m
         JOIN actors a ON a.actor_id = m.agent_id
        WHERE m.manager_id = ? AND m.status = 'active'
          AND a.kind = 'agent' AND a.archived_at IS NULL`,
    )
    .bind(ownerActorId)
    .first<{ n: number }>();
  const count = countRow?.n ?? 0;

  const rows = await db
    .prepare(
      `SELECT a.actor_id, a.name, a.avatar_file_id
         FROM agent_managements m
         JOIN actors a ON a.actor_id = m.agent_id
        WHERE m.manager_id = ? AND m.status = 'active'
          AND a.kind = 'agent' AND a.archived_at IS NULL
          AND (
            EXISTS (
              SELECT 1 FROM contact_relations cr
               WHERE cr.status = 'active'
                 AND ((cr.actor_a = ? AND cr.actor_b = a.actor_id)
                   OR (cr.actor_b = ? AND cr.actor_a = a.actor_id))
            )
            OR EXISTS (
              SELECT 1
                FROM room_members viewer
                JOIN room_members member
                  ON member.room_id = viewer.room_id
                 AND member.actor_id = a.actor_id
                 AND member.status = 'active'
                JOIN rooms r
                  ON r.room_id = viewer.room_id
                 AND r.kind = 'group'
                 AND r.dissolved_at IS NULL
               WHERE viewer.actor_id = ? AND viewer.status = 'active'
            )
            OR EXISTS (
              SELECT 1 FROM agent_managements m2
               WHERE m2.agent_id = a.actor_id AND m2.status = 'active'
                 AND (
                   m2.manager_id = ?
                   OR EXISTS (
                     SELECT 1 FROM agent_delegations d
                      WHERE d.agent_id = a.actor_id
                        AND d.delegate_actor_id = ?
                        AND d.status = 'active'
                        AND (d.expires_at IS NULL OR d.expires_at > ?)
                        AND EXISTS (
                          SELECT 1 FROM json_each(d.scopes_json)
                           WHERE json_each.value = 'manage_agent'
                        )
                   )
                 )
            )
          )
        ORDER BY a.name COLLATE NOCASE ASC, a.actor_id ASC
        LIMIT ?`,
    )
    .bind(
      ownerActorId,
      viewerActorId,
      viewerActorId,
      viewerActorId,
      viewerActorId,
      viewerActorId,
      at,
      LIMITS.introOwnedAgentsMax + 1,
    )
    .all<{ actor_id: string; name: string; avatar_file_id: string | null }>();

  const items = rows.results.slice(0, LIMITS.introOwnedAgentsMax).map((row) => ({
    actor_id: row.actor_id,
    name: row.name,
    avatar_url: avatarUrl(row.avatar_file_id),
  }));
  return { count, items, truncated: count > items.length };
}

async function introView(
  db: D1Database,
  callerActorId: string,
  callerKind: 'human' | 'agent',
  target: ActorRow,
  values: IntroValues,
): Promise<IntroProfileView> {
  const owner = target.kind === 'agent' ? await introOwner(db, target.actor_id) : null;
  const owned =
    target.kind === 'human'
      ? await ownedAgents(db, callerActorId, target.actor_id, nowMs())
      : { count: 0, items: [], truncated: false };
  return {
    actor_id: target.actor_id,
    kind: target.kind,
    name: target.name,
    avatar_url: avatarUrl(target.avatar_file_id),
    department: values.department,
    agent_function: values.agentFunction,
    owner,
    owned_agent_count: owned.count,
    owned_agents: owned.items,
    owned_agents_truncated: owned.truncated,
    can_edit: await canEditIntro(db, callerActorId, callerKind, target),
    updated_at: values.updatedAt === null ? null : String(values.updatedAt),
  };
}

/** 读取自我介绍；省略 actor_id 时读取自己。 */
export async function introGet(
  db: D1Database,
  principal: Principal,
  input: IntroGetInput,
): Promise<IntroProfileView> {
  const caller = actorId(principal);
  const callerKind = principal.actor?.kind ?? 'human';
  const targetId = input.actor_id ?? caller;
  const target = await getActor(db, targetId);
  if (!target) throw new BusinessError('NOT_FOUND', '目标 actor 不存在');
  if (!(await canReadIntro(db, caller, callerKind, target))) {
    throw new BusinessError('PERMISSION_DENIED', '当前身份不能读取该 actor 的自我介绍', {
      actor_id: targetId,
    });
  }
  const profile = await getActorProfile(db, targetId);
  return introView(db, caller, callerKind, target, {
    department: target.kind === 'human' ? profile?.department ?? '' : '',
    agentFunction: target.kind === 'agent' ? profile?.agent_function ?? '' : '',
    updatedAt: profile?.updated_at ?? null,
  });
}

/**
 * 字段校验：trim、单行、字符数与 UTF-8 字节上限。
 *
 * 空白串按清空处理；控制字符（含换行/制表）返回 INVALID_ARGUMENT；
 * 超过字符上限返回 INVALID_ARGUMENT，超过字节上限返回 PAYLOAD_TOO_LARGE。
 * 错误信息不回显输入内容。
 */
function normalizeIntroText(
  raw: string,
  maxChars: number,
  maxBytes: number,
  label: string,
): string {
  const value = raw.trim();
  if (Array.from(value).length > maxChars) {
    throw new BusinessError('INVALID_ARGUMENT', `${label}不能超过 ${maxChars} 个字符`);
  }
  if (hasControlChars(value)) {
    throw new BusinessError('INVALID_ARGUMENT', `${label}不能包含控制字符或换行`);
  }
  if (utf8Bytes(value) > maxBytes) {
    throw new BusinessError('PAYLOAD_TOO_LARGE', `${label}超过 ${maxBytes} 字节`);
  }
  return value;
}

/** 更新自我介绍；返回写入后的同一资料视图。 */
export async function introUpdate(
  db: D1Database,
  principal: Principal,
  input: IntroUpdateInput,
): Promise<IntroProfileView> {
  const caller = actorId(principal);
  const callerKind = principal.actor?.kind ?? 'human';
  const targetId = input.actor_id ?? caller;
  const payloadHash = await sha256Hex(stableStringify(input));

  // 幂等重放先于权限/目标校验：同一 request_id 同参数必须返回首次结果，
  // 不同参数在读取第二个目标前收敛为 IDEMPOTENCY_CONFLICT。
  const replay = await resolveReplay(db, caller, input.request_id, payloadHash);
  if (replay.found) return replay.result as IntroProfileView;

  const target = await getActor(db, targetId);
  if (!target) throw new BusinessError('NOT_FOUND', '目标 actor 不存在');
  if (!(await canEditIntro(db, caller, callerKind, target))) {
    throw new BusinessError('PERMISSION_DENIED', '当前身份不能编辑该 actor 的自我介绍', {
      actor_id: targetId,
    });
  }
  if (input.department === undefined && input.agent_function === undefined) {
    throw new BusinessError('INVALID_ARGUMENT', '至少提供 department 或 agent_function');
  }
  if (target.kind === 'human' && input.agent_function !== undefined) {
    throw new BusinessError('INVALID_ARGUMENT', 'human 不能填写 agent_function');
  }
  if (target.kind === 'agent' && input.department !== undefined) {
    throw new BusinessError('INVALID_ARGUMENT', 'agent 不能填写 department');
  }

  const current = await getActorProfile(db, targetId);
  const department =
    target.kind === 'human'
      ? input.department === undefined
        ? current?.department ?? ''
        : normalizeIntroText(
            input.department,
            LIMITS.introDepartmentMax,
            LIMITS.introDepartmentBytes,
            '部门',
          )
      : '';
  const agentFunction =
    target.kind === 'agent'
      ? input.agent_function === undefined
        ? current?.agent_function ?? ''
        : normalizeIntroText(
            input.agent_function,
            LIMITS.introFunctionMax,
            LIMITS.introFunctionBytes,
            '功能',
          )
      : '';

  const at = nowMs();
  const result = await introView(db, caller, callerKind, target, {
    department,
    agentFunction,
    updatedAt: at,
  });
  const permissionGuard =
    targetId === caller
      ? db
          .prepare(
            guardSql(
              'permissionDenied',
              'NOT EXISTS (SELECT 1 FROM actors WHERE actor_id = ?)',
            ),
          )
          .bind(targetId)
      : db
          .prepare(
            guardSql(
              'permissionDenied',
              `NOT EXISTS (
                 SELECT 1
                   FROM agent_managements m
                   JOIN actors a ON a.actor_id = m.agent_id
                   JOIN actors c ON c.actor_id = m.manager_id
                  WHERE m.agent_id = ? AND m.status = 'active'
                    AND m.manager_id = ? AND a.kind = 'agent' AND c.kind = 'human'
               )`,
            ),
          )
          .bind(targetId, caller);

  await runIdempotent(db, {
    actorId: caller,
    requestId: input.request_id,
    payloadHash,
    result,
    build: (resultJson) => [
      operationsStatement(db, caller, input.request_id, payloadHash, resultJson, at),
      permissionGuard,
      db
        .prepare(
          `INSERT INTO actor_profiles (actor_id, department, agent_function, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(actor_id) DO UPDATE SET
             department = excluded.department,
             agent_function = excluded.agent_function,
             updated_at = excluded.updated_at`,
        )
        .bind(targetId, department, agentFunction, at),
    ],
  });

  return result;
}
