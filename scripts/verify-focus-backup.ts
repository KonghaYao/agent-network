/**
 * Focus 数据备份/恢复演练（本地）。
 *
 * 用 SQLite `VACUUM INTO` 生成一致性备份，再打开备份与恢复副本做
 * `PRAGMA integrity_check` 和关键表计数。证明迁移后的库可按文件备份恢复；
 * 生产仍需在真实快照/卷副本上执行同一演练。
 *
 * 运行：bun scripts/verify-focus-backup.ts
 */

import { Database } from 'bun:sqlite';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createD1 } from '../src/bun/d1';
import { migrate } from '../src/bun/migrate';
import { focusEnable } from '../src/domain/focus/bindings';
import type { Principal } from '../src/domain/principal';
import { nowMs } from '../src/storage/db';
import { check, checkEqual, checksPassed } from './lib/harness';

const MIGRATIONS = join(import.meta.dir, '../migrations');
const AT = nowMs();

function principalFor(db: Database, actor: string): Principal {
  const row = db.prepare('SELECT * FROM actors WHERE actor_id = ?').get(actor) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new Error('missing actor');
  return { credentialHash: `hash_${actor}`, actor: row as never, credential: null };
}

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'webbots-focus-backup-'));
  const sourcePath = join(dir, 'source.sqlite');
  const backupPath = join(dir, 'backup.sqlite');
  const restoredPath = join(dir, 'restored.sqlite');
  try {
    const source = new Database(sourcePath);
    source.exec('PRAGMA foreign_keys = ON;');
    migrate(source, MIGRATIONS);
    source.exec(`
      INSERT INTO actors (actor_id, kind, agent_session_id, name, metadata, inbox_head_seq, inbox_min_seq, pending_count, created_at, updated_at)
      VALUES ('usr_backup', 'human', NULL, 'Backup Owner', '{}', 0, 0, 0, ${AT}, ${AT});
      INSERT INTO rooms (room_id, kind, owner_id, title, head_seq, events_min_seq, member_seq, created_at, updated_at)
      VALUES ('rm_backup', 'group', 'usr_backup', 'Backup Room', 0, 0, 0, ${AT}, ${AT});
      INSERT INTO room_members (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at, role_revision, updated_at)
      VALUES ('rm_backup', 'usr_backup', 'owner', 'active', 0, 0, ${AT}, 1, ${AT});
      INSERT INTO messages (message_id, room_id, sender_id, client_message_id, created_seq, body, body_bytes, preview, created_at)
      VALUES ('msg_backup', 'rm_backup', 'usr_backup', 'cm_backup', 1, 'backup body', 11, 'backup body', ${AT});
    `);
    const d1 = createD1(source);
    const enabled = await focusEnable(d1, principalFor(source, 'usr_backup'), {
      request_id: 'backup_enable',
    });
    const secretary = enabled.secretary_actor_id as string;
    source
      .prepare(
        `UPDATE focus_bindings
            SET status='active', session_id='sess_backup', root_session_id='root_backup', updated_at=?
          WHERE owner_actor_id='usr_backup'`,
      )
      .run(AT);
    source
      .prepare(
        `INSERT INTO focus_items
           (item_id, owner_actor_id, secretary_actor_id, title, column_key, next_step,
            waiting_on, due_at, due_text, summary, version, archived_at, archived_by,
            created_at, updated_at)
         VALUES ('fit_backup', 'usr_backup', ?, 'Backup card', 'tracking', '', NULL, NULL, NULL,
                 '', 1, NULL, NULL, ?, ?)`,
      )
      .run(secretary, AT, AT);
    source
      .prepare(
        `INSERT INTO focus_evidence
           (evidence_id, item_id, owner_actor_id, source_kind, source_key, room_id, message_id,
            delivery_id, source_revision, purpose, occurred_at, created_at)
         VALUES ('fev_backup', 'fit_backup', 'usr_backup', 'message', 'message:msg_backup',
                 'rm_backup', 'msg_backup', NULL, 1, 'source', ?, ?)`,
      )
      .run(AT, AT);

    const before = source
      .prepare(
        `SELECT (SELECT COUNT(*) FROM focus_items) AS items,
                (SELECT COUNT(*) FROM focus_bindings) AS bindings,
                (SELECT COUNT(*) FROM focus_evidence) AS evidence,
                (SELECT COUNT(*) FROM schema_migrations) AS migrations`,
      )
      .get() as { items: number; bindings: number; evidence: number; migrations: number };

    source.prepare('VACUUM INTO ?').run(backupPath);
    source.close();

    const backup = new Database(backupPath, { readonly: true });
    try {
      checkEqual(
        '备份 integrity_check',
        (backup.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined)
          ?.integrity_check,
        'ok',
      );
      const after = backup
        .prepare(
          `SELECT (SELECT COUNT(*) FROM focus_items) AS items,
                  (SELECT COUNT(*) FROM focus_bindings) AS bindings,
                  (SELECT COUNT(*) FROM focus_evidence) AS evidence,
                  (SELECT COUNT(*) FROM schema_migrations) AS migrations`,
        )
        .get() as typeof before;
      checkEqual('备份保留事项', after.items, before.items);
      checkEqual('备份保留绑定', after.bindings, before.bindings);
      checkEqual('备份保留证据', after.evidence, before.evidence);
      checkEqual('备份保留迁移记录', after.migrations, before.migrations);
      checkEqual('迁移记录为 49', before.migrations, 49);
      const taskColumns = backup
        .prepare("SELECT COUNT(*) AS n FROM pragma_table_info('messages') WHERE name LIKE 'task_%'")
        .get() as { n: number };
      checkEqual('备份中旧 Task 列为零', taskColumns.n, 0);
    } finally {
      backup.close();
    }

    copyFileSync(backupPath, restoredPath);
    const restored = new Database(restoredPath);
    try {
      checkEqual(
        '恢复副本 integrity_check',
        (restored.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined)
          ?.integrity_check,
        'ok',
      );
      checkEqual(
        '恢复副本保留事项',
        (restored.prepare('SELECT COUNT(*) AS n FROM focus_items').get() as { n: number }).n,
        1,
      );
      checkEqual(
        '恢复副本保留证据',
        (restored.prepare('SELECT COUNT(*) AS n FROM focus_evidence').get() as { n: number }).n,
        1,
      );
      checkEqual(
        '恢复副本保留归档屏障字段',
        (restored.prepare('SELECT archived_at FROM focus_items WHERE item_id = ?').get('fit_backup') as {
          archived_at: number | null;
        }).archived_at,
        null,
      );
    } finally {
      restored.close();
    }
    console.log(`Focus 备份/恢复演练通过：${checksPassed()} 项检查`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await main().catch((error) => {
  console.error('Focus 备份/恢复演练失败:', error);
  process.exit(1);
});
