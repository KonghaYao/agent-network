/**
 * 联系人/群成员私有备注与标签验收（进程内真实 migrations + D1 shim）。
 *
 * 覆盖：owner 隔离、CRUD、标签创建/复用/删除、幂等重放、限制、
 * `contacts_list` 富化与 tag_id 过滤、跨 owner 不可见，以及“无事件/无投递”。
 *
 * 运行：bun scripts/verify-remarks.ts
 */
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createD1 } from '../src/bun/d1';
import { migrate } from '../src/bun/migrate';
import { BusinessError } from '../src/contracts/errors';
import {
  actorRemarkSet,
  actorRemarksGet,
  actorTagDelete,
  actorTagList,
} from '../src/domain/actor-remarks';
import { contactsList, contactAdd } from '../src/domain/contacts';
import type { Principal } from '../src/domain/principal';
import { getActor } from '../src/storage/queries';
import { check, checkEqual, checksPassed, newRequestId } from './lib/harness';

const MIGRATIONS = resolve(import.meta.dir, '../migrations');
const AT = Date.now();

function insertActor(
  sqlite: Database,
  actorId: string,
  kind: 'human' | 'agent',
  name: string,
  archived = false,
): void {
  sqlite
    .prepare(
      `INSERT INTO actors
         (actor_id, kind, agent_session_id, name, metadata, inbox_head_seq, inbox_min_seq,
          pending_count, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, '{}', 0, 0, 0, ?, ?, ?)`,
    )
    .run(
      actorId,
      kind,
      kind === 'agent' ? `sess_${actorId}` : null,
      name,
      AT,
      AT,
      archived ? AT : null,
    );
}

function addContact(sqlite: Database, owner: string, target: string, createdAt: number): void {
  sqlite
    .prepare('INSERT INTO contacts (owner_actor_id, target_actor_id, created_at) VALUES (?, ?, ?)')
    .run(owner, target, createdAt);
}

function addFriend(sqlite: Database, left: string, right: string): void {
  const [a, b] = left < right ? [left, right] : [right, left];
  sqlite
    .prepare(
      `INSERT INTO contact_relations
         (pair_key, actor_a, actor_b, status, source, created_at, updated_at, ended_at)
       VALUES (?, ?, ?, 'active', 'request', ?, ?, NULL)`,
    )
    .run(`${a}|${b}`, a, b, AT, AT);
}

async function principalFor(db: D1Database, actorId: string): Promise<Principal> {
  const actor = await getActor(db, actorId);
  if (!actor) throw new Error(`missing seeded actor ${actorId}`);
  return { credentialHash: 'probe', actor, credential: null };
}

async function expectCode(label: string, run: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await run();
  } catch (error) {
    const actual =
      error instanceof BusinessError
        ? error.code
        : typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : String(error);
    checkEqual(label, actual, code);
    return;
  }
  throw new Error(`${label} 未按预期失败`);
}

function scalar(sqlite: Database, sql: string, ...params: string[]): number {
  const row = sqlite.prepare(sql).get(...params) as { n: number } | null;
  return row?.n ?? 0;
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'agentnet-remarks-'));
  const sqlite = new Database(join(root, 'remarks.sqlite'), { create: true });
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  migrate(sqlite, MIGRATIONS);
  const db = createD1(sqlite);

  const owner = 'usr_remark_owner';
  const friend = 'usr_remark_friend';
  const other = 'usr_remark_other';
  const stranger = 'usr_remark_stranger';
  const archived = 'agt_remark_archived';
  const peer = 'usr_remark_peer';

  try {
    insertActor(sqlite, owner, 'human', '备注主人');
    insertActor(sqlite, friend, 'human', '好友原名');
    insertActor(sqlite, other, 'human', '另一个好友');
    insertActor(sqlite, stranger, 'human', '陌生人');
    insertActor(sqlite, archived, 'agent', '已归档 Agent', true);
    insertActor(sqlite, peer, 'human', '对端用户');

    addContact(sqlite, owner, friend, AT - 3000);
    addContact(sqlite, owner, other, AT - 2000);
    addContact(sqlite, owner, archived, AT - 1000);
    addContact(sqlite, friend, owner, AT - 500);
    addFriend(sqlite, owner, friend);
    addFriend(sqlite, owner, other);

    const ownerPrincipal = await principalFor(db, owner);
    const friendPrincipal = await principalFor(db, friend);

    const eventsBefore = scalar(sqlite, 'SELECT COUNT(*) AS n FROM events');
    const outboxBefore = scalar(sqlite, 'SELECT COUNT(*) AS n FROM outbox');
    const inboxBefore = scalar(
      sqlite,
      'SELECT pending_count + inbox_head_seq AS n FROM actors WHERE actor_id = ?',
      owner,
    );
    const friendInboxBefore = scalar(
      sqlite,
      'SELECT pending_count + inbox_head_seq AS n FROM actors WHERE actor_id = ?',
      friend,
    );
    const relationsBefore = scalar(sqlite, 'SELECT COUNT(*) AS n FROM contact_relations');
    const actorNamesBefore = sqlite
      .prepare('SELECT actor_id, name FROM actors ORDER BY actor_id')
      .all();

    // 初始：contacts_list 已带空备注/标签，且不要求备注存在。
    const initial = await contactsList(db, ownerPrincipal, {});
    checkEqual('初始可见联系人数量（归档 Agent 隐藏）', initial.items.length, 2);
    check(
      '初始联系人不含备注与标签',
      initial.items.every((item) => item.remark === '' && item.tags.length === 0),
      initial.items,
    );

    const setRequest = newRequestId('remark_set');
    const first = await actorRemarkSet(db, ownerPrincipal, {
      request_id: setRequest,
      actor_id: friend,
      remark: '  供应商-张工  ',
      tag_names: ['供应商', '重点'],
    });
    checkEqual('备注保存时 trim', first.remark, '供应商-张工');
    checkEqual('标签创建数量', first.tags.length, 2);
    checkEqual('首次写入 idempotent=false', first.idempotent, false);
    check(
      '标签 ID 使用确定性前缀',
      first.tags.every((tag) => tag.tag_id.startsWith('atag_')),
      first.tags,
    );

    const replay = await actorRemarkSet(db, ownerPrincipal, {
      request_id: setRequest,
      actor_id: friend,
      remark: '  供应商-张工  ',
      tag_names: ['供应商', '重点'],
    });
    checkEqual('同 request_id 重放返回首次结果', replay.remark, first.remark);
    checkEqual('重放标签集合一致', JSON.stringify(replay.tags), JSON.stringify(first.tags));
    checkEqual('重放 idempotent=true', replay.idempotent, true);
    checkEqual(
      '重放不新增 operations',
      scalar(
        sqlite,
        'SELECT COUNT(*) AS n FROM operations WHERE actor_id = ? AND request_id = ?',
        owner,
        setRequest,
      ),
      1,
    );

    await expectCode(
      '同一 request_id 不同参数冲突',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: setRequest,
          actor_id: friend,
          remark: '改了参数',
        }),
      'IDEMPOTENCY_CONFLICT',
    );

    const lookup = await actorRemarksGet(db, ownerPrincipal, { actor_ids: [friend, friend, other] });
    checkEqual('remarks_get 去重后返回有状态目标', lookup.items.length, 1);
    checkEqual('remarks_get 备注', lookup.items[0]?.remark, '供应商-张工');
    checkEqual(
      'remarks_get 标签按名称排序',
      (lookup.items[0]?.tags ?? []).map((tag) => tag.name).join(','),
      '供应商,重点',
    );

    const enriched = await contactsList(db, ownerPrincipal, {});
    const friendView = enriched.items.find((item) => item.actor_id === friend);
    checkEqual('contacts_list 返回备注', friendView?.remark, '供应商-张工');
    checkEqual('contacts_list 返回标签数', friendView?.tags.length, 2);
    checkEqual(
      'contacts_list 不改变真实名称',
      friendView?.name,
      '好友原名',
    );

    const supplier = first.tags.find((tag) => tag.name === '供应商')!;
    const filtered = await contactsList(db, ownerPrincipal, { tag_id: supplier.tag_id });
    checkEqual('tag_id 过滤只返回命中联系人', filtered.items.length, 1);
    checkEqual('tag_id 过滤命中目标', filtered.items[0]?.actor_id, friend);

    // 全量替换：省略 tag_names 但显式回传 tag_ids，只保留供应商。
    const replace = await actorRemarkSet(db, ownerPrincipal, {
      request_id: newRequestId('remark_replace'),
      actor_id: friend,
      remark: '新备注',
      tag_ids: [supplier.tag_id],
    });
    checkEqual('全量替换后标签数', replace.tags.length, 1);
    checkEqual('全量替换复用原 tag_id', replace.tags[0]?.tag_id, supplier.tag_id);

    // 同名标签在另一个目标上复用同一行。
    const reuse = await actorRemarkSet(db, ownerPrincipal, {
      request_id: newRequestId('remark_reuse'),
      actor_id: other,
      remark: '',
      tag_names: ['供应商'],
    });
    checkEqual('同名标签复用 tag_id', reuse.tags[0]?.tag_id, supplier.tag_id);

    const tags = await actorTagList(db, ownerPrincipal, {});
    checkEqual('标签字典数量（全量替换不删除未使用标签）', tags.items.length, 2);
    checkEqual(
      '标签使用计数',
      tags.items.find((tag) => tag.tag_id === supplier.tag_id)?.contact_count,
      2,
    );

    // 无备注、仅标签的目标仍应在 remarks_get 出现。
    const otherLookup = await actorRemarksGet(db, ownerPrincipal, { actor_ids: [other] });
    checkEqual('仅标签目标也返回', otherLookup.items[0]?.actor_id, other);
    checkEqual('仅标签目标备注为空', otherLookup.items[0]?.remark, '');

    // 清空备注与标签：行被删除，contacts_list 回到空状态。
    const cleared = await actorRemarkSet(db, ownerPrincipal, {
      request_id: newRequestId('remark_clear'),
      actor_id: friend,
      remark: '',
    });
    checkEqual('清空后无标签', cleared.tags.length, 0);
    checkEqual(
      '清空且无标签时删除备注行',
      scalar(
        sqlite,
        'SELECT COUNT(*) AS n FROM actor_remarks WHERE owner_actor_id = ? AND target_actor_id = ?',
        owner,
        friend,
      ),
      0,
    );
    const afterClear = await contactsList(db, ownerPrincipal, {});
    checkEqual(
      '清空后 contacts_list 备注为空',
      afterClear.items.find((item) => item.actor_id === friend)?.remark,
      '',
    );

    // 重新给 friend 与 other 挂标签，用于游标与删除测试。
    const tagged = await actorRemarkSet(db, ownerPrincipal, {
      request_id: newRequestId('remark_retag'),
      actor_id: friend,
      remark: '',
      tag_names: ['供应商'],
    });
    const tagId = tagged.tags[0]!.tag_id;
    const page1 = await contactsList(db, ownerPrincipal, { limit: 1, tag_id: tagId });
    checkEqual('标签筛选分页 first page', page1.items.length, 1);
    checkEqual('标签筛选分页 has_more', page1.has_more, true);
    check('标签筛选分页返回游标', Boolean(page1.next_cursor));
    await expectCode(
      '筛选游标不能跨 scope 重用',
      () => contactsList(db, ownerPrincipal, { limit: 1, cursor: page1.next_cursor! }),
      'INVALID_ARGUMENT',
    );

    // 删除标签：清链接、清空备注行、其他 owner 同名标签不受影响。
    await actorRemarkSet(db, friendPrincipal, {
      request_id: newRequestId('friend_tag'),
      actor_id: owner,
      remark: '',
      tag_names: ['供应商'],
    });
    const deleteRequest = newRequestId('tag_delete');
    const deleted = await actorTagDelete(db, ownerPrincipal, {
      request_id: deleteRequest,
      tag_id: tagId,
    });
    checkEqual('标签删除 deleted=true', deleted.deleted, true);
    checkEqual('首次标签删除 idempotent=false', deleted.idempotent, false);
    checkEqual(
      '标签链接级联清理',
      scalar(sqlite, 'SELECT COUNT(*) AS n FROM actor_tag_links WHERE tag_id = ?', tagId),
      0,
    );
    checkEqual(
      '删除标签清理空备注行',
      scalar(
        sqlite,
        "SELECT COUNT(*) AS n FROM actor_remarks WHERE owner_actor_id = ? AND remark = ''",
        owner,
      ),
      0,
    );
    checkEqual(
      '删除标签保留其他 owner 同名标签',
      scalar(sqlite, 'SELECT COUNT(*) AS n FROM actor_tags WHERE name = ?', '供应商'),
      1,
    );
    const deletedReplay = await actorTagDelete(db, ownerPrincipal, {
      request_id: deleteRequest,
      tag_id: tagId,
    });
    checkEqual('标签删除重放 idempotent=true', deletedReplay.idempotent, true);
    checkEqual('标签删除重放 deleted=true', deletedReplay.deleted, true);
    const deletedAgain = await actorTagDelete(db, ownerPrincipal, {
      request_id: newRequestId('tag_delete_again'),
      tag_id: tagId,
    });
    checkEqual('再次删除返回 deleted=false', deletedAgain.deleted, false);
    checkEqual('再次删除 idempotent=true', deletedAgain.idempotent, true);

    // owner 隔离：B 看不到 A 的备注/标签，也不能使用 A 的标签 ID。
    const ownerTag = await actorRemarkSet(db, ownerPrincipal, {
      request_id: newRequestId('owner_tag_again'),
      actor_id: friend,
      remark: 'A 的备注',
      tag_names: ['A 标签'],
    });
    const ownerTagId = ownerTag.tags[0]!.tag_id;
    // B 自己给 A 也设过一个标签，但 B 永远读不到 A 对 B 的备注/标签。
    const bLookupSelf = await actorRemarksGet(db, friendPrincipal, { actor_ids: [friend] });
    checkEqual('B 读不到 A 对 B 的备注', bLookupSelf.items.length, 0);
    const bLookupOwner = await actorRemarksGet(db, friendPrincipal, { actor_ids: [owner] });
    checkEqual('B 读到的是自己给 A 的标签', bLookupOwner.items[0]?.tags[0]?.name, '供应商');
    check(
      'B 读不到 A 的标签名',
      !(bLookupOwner.items[0]?.tags ?? []).some((tag) => tag.name === 'A 标签'),
      bLookupOwner.items,
    );
    const bContacts = await contactsList(db, friendPrincipal, {});
    const bOwnerView = bContacts.items.find((item) => item.actor_id === owner);
    checkEqual('B 的联系人列表显示自己的空备注', bOwnerView?.remark, '');
    check(
      'B 的联系人列表不含 A 的标签',
      !(bOwnerView?.tags ?? []).some((tag) => tag.name === 'A 标签'),
      bOwnerView,
    );
    const bTags = await actorTagList(db, friendPrincipal, {});
    checkEqual('B 只看到自己的标签', bTags.items.length, 1);
    checkEqual('B 的标签名', bTags.items[0]?.name, '供应商');
    await expectCode(
      'B 不能使用 A 的 tag_id',
      () =>
        actorRemarkSet(db, friendPrincipal, {
          request_id: newRequestId('cross_tag'),
          actor_id: owner,
          remark: '',
          tag_ids: [ownerTagId],
        }),
      'INVALID_ARGUMENT',
    );

    // 目标、自己与归档 Agent。
    await expectCode(
      '不能给自己设置备注',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: newRequestId('self'),
          actor_id: owner,
          remark: '自己',
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      '未知目标返回 NOT_FOUND',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: newRequestId('missing'),
          actor_id: 'usr_missing',
          remark: 'x',
        }),
      'NOT_FOUND',
    );
    const archivedSet = await actorRemarkSet(db, ownerPrincipal, {
      request_id: newRequestId('archived'),
      actor_id: archived,
      remark: '归档 Agent',
      tag_names: ['归档'],
    });
    checkEqual('归档 Agent 可设置备注', archivedSet.remark, '归档 Agent');
    const archivedLookup = await actorRemarksGet(db, ownerPrincipal, { actor_ids: [archived] });
    checkEqual('归档 Agent 备注可读', archivedLookup.items[0]?.remark, '归档 Agent');
    const archivedContacts = await contactsList(db, ownerPrincipal, {});
    check(
      '归档 Agent 不出现在联系人列表',
      archivedContacts.items.every((item) => item.actor_id !== archived),
      archivedContacts.items,
    );

    // 限制。
    await expectCode(
      '备注超过 64 字符',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: newRequestId('long_remark'),
          actor_id: friend,
          remark: '字'.repeat(65),
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      '备注包含换行',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: newRequestId('newline'),
          actor_id: friend,
          remark: '第一行\n第二行',
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      '标签名超过 16 字符',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: newRequestId('long_tag'),
          actor_id: friend,
          remark: '',
          tag_names: ['标'.repeat(17)],
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      '标签名空白',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: newRequestId('empty_tag'),
          actor_id: friend,
          remark: '',
          tag_names: ['   '],
        }),
      'INVALID_ARGUMENT',
    );
    await expectCode(
      '单目标标签超过 10 个',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: newRequestId('too_many_tags'),
          actor_id: friend,
          remark: '',
          tag_names: Array.from({ length: 11 }, (_, index) => `标签${index}`),
        }),
      'INVALID_ARGUMENT',
    );

    // 每 owner 50 个标签：直接填充到上限后，新增标签被拒。
    sqlite
      .prepare('DELETE FROM actor_tag_links WHERE owner_actor_id = ?')
      .run(owner);
    sqlite.prepare('DELETE FROM actor_tags WHERE owner_actor_id = ?').run(owner);
    sqlite.prepare('DELETE FROM actor_remarks WHERE owner_actor_id = ?').run(owner);
    const insertTag = sqlite.prepare(
      `INSERT INTO actor_tags (tag_id, owner_actor_id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (let index = 0; index < 50; index += 1) {
      insertTag.run(`atag_limit_${index}`, owner, `上限${index}`, AT, AT);
    }
    await expectCode(
      'owner 标签总数超过 50',
      () =>
        actorRemarkSet(db, ownerPrincipal, {
          request_id: newRequestId('owner_limit'),
          actor_id: friend,
          remark: '',
          tag_names: ['第 51 个'],
        }),
      'INVALID_ARGUMENT',
    );

    // contact_add 返回同一份备注/标签字段，保持写接口对象完整。
    const added = await contactAdd(db, ownerPrincipal, {
      request_id: newRequestId('contact_add'),
      actor_id: peer,
    });
    checkEqual('contact_add 返回空备注', added.contact.remark, '');
    checkEqual('contact_add 返回空标签', added.contact.tags.length, 0);
    await actorRemarkSet(db, ownerPrincipal, {
      request_id: newRequestId('peer_remark'),
      actor_id: peer,
      remark: '新联系人备注',
      tag_ids: ['atag_limit_0'],
    });
    const addedAgain = await contactAdd(db, ownerPrincipal, {
      request_id: newRequestId('contact_add_again'),
      actor_id: peer,
    });
    checkEqual('contact_add 返回已有备注', addedAgain.contact.remark, '新联系人备注');
    checkEqual('contact_add 返回已有标签', addedAgain.contact.tags.length, 1);

    // 无事件/无投递/无身份与关系写入。
    checkEqual('不写 events', scalar(sqlite, 'SELECT COUNT(*) AS n FROM events'), eventsBefore);
    checkEqual('不写 outbox', scalar(sqlite, 'SELECT COUNT(*) AS n FROM outbox'), outboxBefore);
    checkEqual(
      '不推进 owner inbox',
      scalar(
        sqlite,
        'SELECT pending_count + inbox_head_seq AS n FROM actors WHERE actor_id = ?',
        owner,
      ),
      inboxBefore,
    );
    checkEqual(
      '不推进目标 inbox',
      scalar(
        sqlite,
        'SELECT pending_count + inbox_head_seq AS n FROM actors WHERE actor_id = ?',
        friend,
      ),
      friendInboxBefore,
    );
    checkEqual(
      '不改变好友关系',
      scalar(sqlite, 'SELECT COUNT(*) AS n FROM contact_relations'),
      relationsBefore,
    );
    checkEqual(
      '不改变 actors.name',
      JSON.stringify(sqlite.prepare('SELECT actor_id, name FROM actors ORDER BY actor_id').all()),
      JSON.stringify(actorNamesBefore),
    );

    console.log(`\n备注与标签验收通过：${checksPassed()} 项检查`);
  } finally {
    sqlite.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
