/**
 * 一次性运维脚本，不迁移、不联网、不加入定时任务。
 * bun scripts/focus-relevance-cleanup.ts --db /path/to/production.sqlite --owner usr_... [--apply]
 * 默认只读 dry-run，仅输出定位 ID，不输出消息、卡面正文或凭据。
 */
import { Database } from 'bun:sqlite';
import { parseArgs } from 'node:util';
import { createD1 } from '../src/bun/d1';
import { focusArchive } from '../src/domain/focus/items';
import { resolveFocusRelevance } from '../src/domain/focus/relevance';
import type { FocusEvidenceRow } from '../src/domain/focus/types';
import { getActor } from '../src/storage/queries';

type CleanupItem = { item_id: string; version: number };
type Disposition = 'unrelated' | 'related' | 'unknown';

async function disposition(db: D1Database, owner: string, item: CleanupItem): Promise<Disposition> {
  const evidence = await db.prepare(
    'SELECT * FROM focus_evidence WHERE item_id = ? AND owner_actor_id = ?',
  ).bind(item.item_id, owner).all<FocusEvidenceRow>();
  if (evidence.results.length === 0) return 'unknown';
  const sources: Array<{ message_id: string; room_id: string }> = [];
  let unknown = false;
  for (const row of evidence.results) {
    let messageId = row.message_id;
    if (row.source_kind === 'delivery') {
      const delivery = await db.prepare(
        'SELECT message_id, room_id FROM deliveries WHERE delivery_id = ?',
      ).bind(row.delivery_id).first<{ message_id: string; room_id: string }>();
      if (!delivery || delivery.room_id !== row.room_id || (messageId && messageId !== delivery.message_id)) {
        unknown = true;
        continue;
      }
      messageId = delivery.message_id;
    }
    if (!messageId || !row.room_id) unknown = true;
    else sources.push({ message_id: messageId, room_id: row.room_id });
  }
  const relevance = await resolveFocusRelevance(db, owner, sources);
  if (sources.some((source) => relevance.get(source.message_id) === true)) return 'related';
  if (unknown || sources.some((source) => !relevance.has(source.message_id))) return 'unknown';
  return 'unrelated';
}

export async function cleanupFocusRelevance(
  sqlite: Database,
  owner: string,
  apply = false,
  log: (line: string) => void = console.log,
): Promise<{ scanned: number; unrelated: number; archived: number; kept: number; skipped: number }> {
  const db = createD1(sqlite);
  const actor = await getActor(db, owner);
  if (!actor || actor.kind !== 'human') throw new Error('owner 必须是已存在的 human actor');
  // 仅离线运维调用领域逻辑，不创建凭据、不改变认证或工具授权。
  const principal = { actor, credential: null, credentialHash: '' };
  const result = { scanned: 0, unrelated: 0, archived: 0, kept: 0, skipped: 0 };
  log(`${apply ? 'APPLY' : 'DRY-RUN'} owner=${owner}`);
  let after = '';
  while (true) {
    const items = await db.prepare(
      `SELECT item_id, version FROM focus_items WHERE owner_actor_id = ? AND archived_at IS NULL
       AND item_id > ? ORDER BY item_id LIMIT 100`,
    ).bind(owner, after).all<CleanupItem>();
    if (items.results.length === 0) break;
    for (const item of items.results) {
      // apply 在同一写锁内复查来源和版本，避免秘书并发补入相关证据后被错误归档。
      if (apply) sqlite.exec('BEGIN IMMEDIATE');
      try {
        const current = await db.prepare(
          'SELECT item_id, version FROM focus_items WHERE item_id = ? AND owner_actor_id = ? AND archived_at IS NULL',
        ).bind(item.item_id, owner).first<CleanupItem>();
        const state = current ? await disposition(db, owner, current) : 'unknown';
        let archiveVersion: number | null = null;
        if (state === 'unrelated' && current && apply) {
          const receipt = await focusArchive(db, principal, {
            item_id: current.item_id,
            expected_version: current.version,
            request_id: `focus-relevance-cleanup:${current.item_id}:v${current.version}`,
          });
          archiveVersion = receipt.version;
        }
        if (apply) sqlite.exec('COMMIT');
        result.scanned += 1;
        if (state === 'unrelated') result.unrelated += 1;
        else if (state === 'related') result.kept += 1;
        else result.skipped += 1;
        if (archiveVersion !== null) result.archived += 1;
        const action = state === 'unrelated' ? (apply ? 'ARCHIVED' : 'WOULD_ARCHIVE')
          : state === 'related' ? 'KEEP' : 'SKIP_UNKNOWN';
        log(`${action} item_id=${item.item_id} version=${current?.version ?? item.version}${archiveVersion === null ? '' : ` -> ${archiveVersion}`}`);
      } catch (error) {
        if (apply && sqlite.inTransaction) sqlite.exec('ROLLBACK');
        throw error;
      }
    }
    after = items.results.at(-1)!.item_id;
  }
  log(JSON.stringify(result));
  return result;
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: { db: { type: 'string' }, owner: { type: 'string' }, apply: { type: 'boolean', default: false } },
    strict: true,
    allowPositionals: false,
  });
  if (!values.db || !values.owner) {
    throw new Error('用法：bun scripts/focus-relevance-cleanup.ts --db <SQLite 路径> --owner <actor_id> [--apply]');
  }
  const sqlite = new Database(values.db, values.apply
    ? { readwrite: true, create: false }
    : { readonly: true, create: false });
  try {
    sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    await cleanupFocusRelevance(sqlite, values.owner, values.apply);
  } finally {
    sqlite.close();
  }
}
