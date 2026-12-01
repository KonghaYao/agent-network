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
import { avatarUrl } from './avatar';
import { actorId, type Principal } from './principal';

/**
 * 自我介绍（纯展示资料）。
 *
 * intro 是 registered-only 的公开说明：任何已注册 actor 都能读取全部字段
 * （department/function/所属人/名下 Agent 名称），写入只允许本人或目标
 * Agent 的 active manager。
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

/**
 * 房间成员行携带的紧凑 intro 摘要。
 *
 * 完整 owned Agent 名称仍由 `network_intro_get` 返回；这里只给归属计数，
 * 避免 room_get 为每个成员展开大列表。语料与 intro_get 一致：任何已注册
 * 查看者都可读，不按好友/群聊/管理关系过滤；`owner` 只来自 active
 * `agent_managements`，human 恒为 null，归档 Agent 不计入 owned 数量。
 */
export interface IntroSummaryView {
  department: string;
  agent_function: string;
  owner: IntroOwnerView | null;
  owned_agent_count: number;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',');
}

/**
 * 按房间成员批量读取 intro 摘要。
 *
 * 固定三条查询（资料、owner、human 名下计数），不随成员数增长；返回的
 * Map 为每个传入成员都提供默认摘要，缺失 `actor_profiles` 行等价于未填写。
 */
export async function introSummariesForMembers(
  db: D1Database,
  members: ReadonlyArray<{ actor_id: string; kind: 'human' | 'agent' }>,
): Promise<Map<string, IntroSummaryView>> {
  const summaries = new Map<string, IntroSummaryView>();
  if (members.length === 0) return summaries;

  for (const member of members) {
    summaries.set(member.actor_id, {
      department: '',
      agent_function: '',
      owner: null,
      owned_agent_count: 0,
    });
  }

  const memberIds = members.map((member) => member.actor_id);
  const agentIds = members
    .filter((member) => member.kind === 'agent')
    .map((member) => member.actor_id);
  const humanIds = members
    .filter((member) => member.kind === 'human')
    .map((member) => member.actor_id);

  const [profiles, owners, ownedCounts] = await Promise.all([
    db
      .prepare(
        `SELECT actor_id, department, agent_function
           FROM actor_profiles
          WHERE actor_id IN (${placeholders(memberIds.length)})`,
      )
      .bind(...memberIds)
      .all<{ actor_id: string; department: string; agent_function: string }>(),
    agentIds.length === 0
      ? Promise.resolve({ results: [] as Array<{ actor_id: string; owner_actor_id: string; owner_name: string }> })
      : db
          .prepare(
            `SELECT m.agent_id AS actor_id, m.manager_id AS owner_actor_id, a.name AS owner_name
               FROM agent_managements m
               JOIN actors a ON a.actor_id = m.manager_id
              WHERE m.status = 'active'
                AND m.agent_id IN (${placeholders(agentIds.length)})`,
          )
          .bind(...agentIds)
          .all<{ actor_id: string; owner_actor_id: string; owner_name: string }>(),
    humanIds.length === 0
      ? Promise.resolve({ results: [] as Array<{ actor_id: string; n: number }> })
      : db
          .prepare(
            `SELECT m.manager_id AS actor_id, COUNT(*) AS n
               FROM agent_managements m
               JOIN actors a ON a.actor_id = m.agent_id
              WHERE m.status = 'active' AND a.kind = 'agent' AND a.archived_at IS NULL
                AND m.manager_id IN (${placeholders(humanIds.length)})
              GROUP BY m.manager_id`,
          )
          .bind(...humanIds)
          .all<{ actor_id: string; n: number }>(),
  ]);

  for (const row of profiles.results) {
    const summary = summaries.get(row.actor_id);
    if (!summary) continue;
    summary.department = row.department;
    summary.agent_function = row.agent_function;
  }
  for (const row of owners.results) {
    const summary = summaries.get(row.actor_id);
    if (!summary) continue;
    summary.owner = { actor_id: row.owner_actor_id, name: row.owner_name };
  }
  for (const row of ownedCounts.results) {
    const summary = summaries.get(row.actor_id);
    if (!summary) continue;
    summary.owned_agent_count = row.n;
  }
  return summaries;
}

interface IntroValues {
  department: string;
  agentFunction: string;
  updatedAt: number | null;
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
 * 任何已注册 principal 读取该 human 的自我介绍时，都返回其全部 active 管理
 * 且未归档的 Agent 名称，不按查看者与 Agent 的好友/群聊/管理关系二次过滤。
 * 读取没有关系门槛（read 全量）；写权限仍限定本人或目标 Agent 的 active
 * manager。`owned_agents_truncated` 只表示超过 `LIMITS.introOwnedAgentsMax`
 * 的 payload 截断，不代表名称隐藏。已归档 Agent 不进入列表，owner 仍可通过
 * 工具按 actor_id 编辑。
 */
async function ownedAgents(
  db: D1Database,
  ownerActorId: string,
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
        ORDER BY a.name COLLATE NOCASE ASC, a.actor_id ASC
        LIMIT ?`,
    )
    .bind(ownerActorId, LIMITS.introOwnedAgentsMax + 1)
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
      ? await ownedAgents(db, target.actor_id)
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

/**
 * 读取自我介绍；省略 actor_id 时读取自己。
 *
 * 读权限只要求调用方已注册、目标 actor 存在：intro 是 registered-only 的
 * 公开说明，好友、群聊、管理、direct 房间、拉黑与删除好友都不参与判定。
 */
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
