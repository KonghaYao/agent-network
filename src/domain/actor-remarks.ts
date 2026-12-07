import { BusinessError } from '../contracts/errors';
import { LIMITS } from '../contracts/limits';
import type {
  ActorRemarkSetInput,
  ActorRemarksGetInput,
  ActorTagDeleteInput,
  ActorTagListInput,
} from '../contracts/schemas';
import { assertUtf8Text } from '../contracts/text';
import { nowMs, sha256Hex, stableStringify } from '../storage/db';
import { getActor } from '../storage/queries';
import { operationsStatement, resolveReplay, runIdempotent } from '../storage/transactions/runner';
import { actorId, type Principal } from './principal';

/**
 * 私有备注与标签。
 *
 * owner 永远从 Bearer principal 推导；任何读写 SQL 都强制
 * `owner_actor_id = ?`。目标 actor 不会看到备注，备注也不写入
 * `actors`/`actor_profiles`/消息，不建立好友关系，不改变房间授权。
 *
 * 写操作只经 `runIdempotent` 更新三张私有表与 `operations`；不写
 * events/outbox/inbox，不推进 pending_count/head_seq/last_read_seq。
 */

export interface ActorTagRef {
  tag_id: string;
  name: string;
}

export interface ActorRemarkState {
  remark: string;
  tags: ActorTagRef[];
  /** 备注或任一新链接的最近更新时间（毫秒字符串）。 */
  updated_at: string;
}

export interface ActorRemarkView extends ActorRemarkState {
  actor_id: string;
}

export interface ActorRemarksResult {
  items: ActorRemarkView[];
}

export interface ActorRemarkSetResult extends ActorRemarkView {
  idempotent: boolean;
}

export interface ActorTagListItem extends ActorTagRef {
  contact_count: number;
  updated_at: string;
}

export interface ActorTagListResult {
  items: ActorTagListItem[];
}

export interface ActorTagDeleteResult {
  tag_id: string;
  deleted: boolean;
  idempotent: boolean;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',');
}

/** 字符数按 Unicode 码点计算，与 SQLite `length(text)` 的口径一致。 */
function charCount(value: string): number {
  return Array.from(value).length;
}

function normalizeRemark(value: string): string {
  const trimmed = value.trim();
  assertUtf8Text(
    trimmed,
    { maxBytes: LIMITS.remarkMaxBytes },
    {
      control: '备注不能包含控制字符或换行',
      tooLarge: `备注不能超过 ${LIMITS.remarkMaxBytes} 字节`,
    },
  );
  if (charCount(trimmed) > LIMITS.remarkMaxChars) {
    throw new BusinessError('INVALID_ARGUMENT', `备注最多 ${LIMITS.remarkMaxChars} 个字符`);
  }
  return trimmed;
}

function normalizeTagName(value: string): string {
  const trimmed = value.trim();
  assertUtf8Text(
    trimmed,
    { maxBytes: LIMITS.tagNameMaxBytes },
    {
      control: '标签名不能包含控制字符或换行',
      tooLarge: `标签名不能超过 ${LIMITS.tagNameMaxBytes} 字节`,
    },
  );
  const length = charCount(trimmed);
  if (length < 1 || length > LIMITS.tagNameMaxChars) {
    throw new BusinessError('INVALID_ARGUMENT', `标签名需要 1–${LIMITS.tagNameMaxChars} 个字符`);
  }
  return trimmed;
}

/**
 * 确定性标签 ID：同一 owner 的同名标签在任何请求、任何实例上收敛到同一行。
 * 迁移与写路径共享该规则；标签改名（P1）保留原 ID。
 */
async function deterministicTagId(owner: string, name: string): Promise<string> {
  const digest = await sha256Hex(`${owner}\u0000${name}`);
  return `atag_${digest.slice(0, 32)}`;
}

/**
 * 批量读取 owner 对若干目标的私有状态。
 *
 * 固定两条查询（备注 + 标签链接），不随目标数增长。没有备注也没有标签的
 * 目标不出现在 Map 中；调用方按空状态处理。目标是否存在、是否好友、是否
 * 已归档都不影响读取。
 */
export async function loadRemarkStates(
  db: D1Database,
  owner: string,
  targetIds: readonly string[],
): Promise<Map<string, ActorRemarkState>> {
  const ids = [...new Set(targetIds)];
  const states = new Map<string, ActorRemarkState>();
  if (ids.length === 0) return states;

  const marks = placeholders(ids.length);
  const [remarks, links] = await Promise.all([
    db
      .prepare(
        `SELECT target_actor_id, remark, updated_at
           FROM actor_remarks
          WHERE owner_actor_id = ? AND target_actor_id IN (${marks})`,
      )
      .bind(owner, ...ids)
      .all<{ target_actor_id: string; remark: string; updated_at: number }>(),
    db
      .prepare(
        `SELECT l.target_actor_id, t.tag_id, t.name, l.created_at
           FROM actor_tag_links l
           JOIN actor_tags t
             ON t.tag_id = l.tag_id AND t.owner_actor_id = l.owner_actor_id
          WHERE l.owner_actor_id = ? AND l.target_actor_id IN (${marks})
          ORDER BY t.name ASC, t.tag_id ASC`,
      )
      .bind(owner, ...ids)
      .all<{
        target_actor_id: string;
        tag_id: string;
        name: string;
        created_at: number;
      }>(),
  ]);

  const touched = new Map<string, number>();
  for (const row of remarks.results) {
    touched.set(row.target_actor_id, row.updated_at);
    if (row.remark !== '') {
      states.set(row.target_actor_id, {
        remark: row.remark,
        tags: [],
        updated_at: String(row.updated_at),
      });
    }
  }
  for (const row of links.results) {
    const state = states.get(row.target_actor_id) ?? {
      remark: '',
      tags: [],
      updated_at: String(row.created_at),
    };
    state.tags.push({ tag_id: row.tag_id, name: row.name });
    const previous = touched.get(row.target_actor_id) ?? 0;
    const updatedAt = Math.max(previous, row.created_at);
    touched.set(row.target_actor_id, updatedAt);
    state.updated_at = String(updatedAt);
    states.set(row.target_actor_id, state);
  }
  return states;
}

/** 读取备注与标签；只返回有状态的目标，顺序沿用去重后的请求顺序。 */
export async function actorRemarksGet(
  db: D1Database,
  principal: Principal,
  input: ActorRemarksGetInput,
): Promise<ActorRemarksResult> {
  const owner = actorId(principal);
  const ids = [...new Set(input.actor_ids)];
  const states = await loadRemarkStates(db, owner, ids);
  const items: ActorRemarkView[] = [];
  for (const id of ids) {
    const state = states.get(id);
    if (!state) continue;
    items.push({ actor_id: id, ...state });
  }
  return { items };
}

interface OwnerTagRow {
  tag_id: string;
  name: string;
}

async function ownerTags(db: D1Database, owner: string): Promise<OwnerTagRow[]> {
  const rows = await db
    .prepare('SELECT tag_id, name FROM actor_tags WHERE owner_actor_id = ? ORDER BY name ASC')
    .bind(owner)
    .all<OwnerTagRow>();
  return rows.results;
}

async function resolveTagSelection(
  db: D1Database,
  owner: string,
  tagIds: readonly string[],
  tagNames: readonly string[],
): Promise<{ selected: ActorTagRef[]; newTags: ActorTagRef[] }> {
  const existing = await ownerTags(db, owner);
  const byId = new Map(existing.map((tag) => [tag.tag_id, tag]));
  const byName = new Map(existing.map((tag) => [tag.name, tag]));
  const selected = new Map<string, ActorTagRef>();

  for (const tagId of tagIds) {
    const tag = byId.get(tagId);
    if (!tag) {
      throw new BusinessError('INVALID_ARGUMENT', '标签不存在或不属于当前身份');
    }
    selected.set(tag.tag_id, tag);
  }

  const newTags: ActorTagRef[] = [];
  const seenNames = new Set<string>();
  for (const rawName of tagNames) {
    const name = normalizeTagName(rawName);
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    const found = byName.get(name);
    if (found) {
      selected.set(found.tag_id, found);
      continue;
    }
    const tagId = await deterministicTagId(owner, name);
    const collision = byId.get(tagId);
    if (collision) {
      if (collision.name !== name) {
        throw new BusinessError('CONFLICT', '标签 ID 冲突，请重试');
      }
      selected.set(collision.tag_id, collision);
      continue;
    }
    const tag: ActorTagRef = { tag_id: tagId, name };
    selected.set(tag.tag_id, tag);
    newTags.push(tag);
  }

  if (selected.size > LIMITS.tagsPerTargetMax) {
    throw new BusinessError(
      'INVALID_ARGUMENT',
      `每个联系人最多 ${LIMITS.tagsPerTargetMax} 个标签`,
    );
  }
  if (existing.length + newTags.length > LIMITS.tagsPerOwnerMax) {
    throw new BusinessError(
      'INVALID_ARGUMENT',
      `每个身份最多 ${LIMITS.tagsPerOwnerMax} 个标签`,
    );
  }

  return {
    selected: [...selected.values()].sort((left, right) => {
      if (left.name !== right.name) return left.name < right.name ? -1 : 1;
      return left.tag_id < right.tag_id ? -1 : left.tag_id > right.tag_id ? 1 : 0;
    }),
    newTags,
  };
}

/**
 * 全量替换 owner 对 target 的备注与标签。
 *
 * `remark=''` 且最终无标签时删除备注行，回到“未设置”状态；有标签时保留
 * 空备注行。标签名自动创建或复用，标签 ID 确定性生成。同 `request_id`
 * 同参数重放返回首次结果（`idempotent=true`），不同参数冲突。
 */
export async function actorRemarkSet(
  db: D1Database,
  principal: Principal,
  input: ActorRemarkSetInput,
): Promise<ActorRemarkSetResult> {
  const owner = actorId(principal);
  const payloadHash = await sha256Hex(stableStringify(input));
  const replay = await resolveReplay(db, owner, input.request_id, payloadHash);
  if (replay.found) {
    return { ...(replay.result as ActorRemarkSetResult), idempotent: true };
  }

  if (input.actor_id === owner) {
    throw new BusinessError('INVALID_ARGUMENT', '不能给自己设置备注');
  }
  const target = await getActor(db, input.actor_id);
  if (!target) throw new BusinessError('NOT_FOUND', '目标 actor 不存在');

  const remark = normalizeRemark(input.remark);
  const { selected, newTags } = await resolveTagSelection(
    db,
    owner,
    input.tag_ids ?? [],
    input.tag_names ?? [],
  );
  const at = nowMs();
  const hasState = remark !== '' || selected.length > 0;
  const result: ActorRemarkSetResult = {
    actor_id: input.actor_id,
    remark,
    tags: selected,
    updated_at: String(at),
    idempotent: false,
  };

  const statements: D1PreparedStatement[] = [
    operationsStatement(
      db,
      owner,
      input.request_id,
      payloadHash,
      JSON.stringify(result),
      at,
    ),
  ];
  if (hasState) {
    statements.push(
      db
        .prepare(
          `INSERT INTO actor_remarks
             (owner_actor_id, target_actor_id, remark, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(owner_actor_id, target_actor_id) DO UPDATE SET
             remark = excluded.remark,
             updated_at = excluded.updated_at`,
        )
        .bind(owner, input.actor_id, remark, at, at),
    );
  } else {
    statements.push(
      db
        .prepare('DELETE FROM actor_remarks WHERE owner_actor_id = ? AND target_actor_id = ?')
        .bind(owner, input.actor_id),
    );
  }
  statements.push(
    db
      .prepare('DELETE FROM actor_tag_links WHERE owner_actor_id = ? AND target_actor_id = ?')
      .bind(owner, input.actor_id),
  );
  for (const tag of selected) {
    statements.push(
      db
        .prepare(
          `INSERT INTO actor_tags (tag_id, owner_actor_id, name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(tag_id) DO UPDATE SET updated_at = excluded.updated_at`,
        )
        .bind(tag.tag_id, owner, tag.name, at, at),
    );
  }
  for (const tag of selected) {
    statements.push(
      db
        .prepare(
          `INSERT INTO actor_tag_links (owner_actor_id, tag_id, target_actor_id, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(owner_actor_id, tag_id, target_actor_id) DO NOTHING`,
        )
        .bind(owner, tag.tag_id, input.actor_id, at),
    );
  }

  await runIdempotent(db, {
    actorId: owner,
    requestId: input.request_id,
    payloadHash,
    result,
    build: () => statements,
  });
  return result;
}

/** owner 的标签字典与去重目标数；按名称排序。 */
export async function actorTagList(
  db: D1Database,
  principal: Principal,
  _input: ActorTagListInput,
): Promise<ActorTagListResult> {
  const owner = actorId(principal);
  const rows = await db
    .prepare(
      `SELECT t.tag_id, t.name, t.updated_at,
              COUNT(DISTINCT l.target_actor_id) AS contact_count
         FROM actor_tags t
         LEFT JOIN actor_tag_links l
           ON l.tag_id = t.tag_id AND l.owner_actor_id = t.owner_actor_id
        WHERE t.owner_actor_id = ?
        GROUP BY t.tag_id, t.name, t.updated_at
        ORDER BY t.name ASC, t.tag_id ASC
        LIMIT ?`,
    )
    .bind(owner, LIMITS.tagListMax)
    .all<{
      tag_id: string;
      name: string;
      updated_at: number;
      contact_count: number;
    }>();

  return {
    items: rows.results.map((row) => ({
      tag_id: row.tag_id,
      name: row.name,
      contact_count: row.contact_count,
      updated_at: String(row.updated_at),
    })),
  };
}

/**
 * 删除 owner 的标签及其全部链接。
 *
 * 标签不存在（含已删除或其他 owner 的标签）统一返回 deleted=false，
 * 不泄露存在性；同一 request_id 重放返回首次结果。删除链接后，若某目标
 * 既无备注也无其他标签，清理空的 `actor_remarks` 行。
 */
export async function actorTagDelete(
  db: D1Database,
  principal: Principal,
  input: ActorTagDeleteInput,
): Promise<ActorTagDeleteResult> {
  const owner = actorId(principal);
  const payloadHash = await sha256Hex(stableStringify(input));
  const replay = await resolveReplay(db, owner, input.request_id, payloadHash);
  if (replay.found) {
    return { ...(replay.result as ActorTagDeleteResult), idempotent: true };
  }

  const existing = await db
    .prepare('SELECT tag_id FROM actor_tags WHERE owner_actor_id = ? AND tag_id = ?')
    .bind(owner, input.tag_id)
    .first<{ tag_id: string }>();
  const at = nowMs();
  const result: ActorTagDeleteResult = {
    tag_id: input.tag_id,
    deleted: Boolean(existing),
    idempotent: !existing,
  };

  const statements: D1PreparedStatement[] = [
    operationsStatement(
      db,
      owner,
      input.request_id,
      payloadHash,
      JSON.stringify(result),
      at,
    ),
  ];
  if (existing) {
    statements.push(
      db
        .prepare(
          `DELETE FROM actor_remarks
            WHERE owner_actor_id = ? AND remark = ''
              AND target_actor_id IN (
                SELECT target_actor_id FROM actor_tag_links
                 WHERE owner_actor_id = ? AND tag_id = ?
              )
              AND NOT EXISTS (
                SELECT 1 FROM actor_tag_links other
                 WHERE other.owner_actor_id = actor_remarks.owner_actor_id
                   AND other.target_actor_id = actor_remarks.target_actor_id
                   AND other.tag_id <> ?
              )`,
        )
        .bind(owner, owner, input.tag_id, input.tag_id),
      db
        .prepare('DELETE FROM actor_tag_links WHERE owner_actor_id = ? AND tag_id = ?')
        .bind(owner, input.tag_id),
      db
        .prepare('DELETE FROM actor_tags WHERE owner_actor_id = ? AND tag_id = ?')
        .bind(owner, input.tag_id),
    );
  }

  await runIdempotent(db, {
    actorId: owner,
    requestId: input.request_id,
    payloadHash,
    result,
    build: () => statements,
  });
  return result;
}
