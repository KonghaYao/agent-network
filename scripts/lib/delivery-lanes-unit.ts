/**
 * 投递 claim lane 的本地产出测试。
 *
 * 使用内存 SQLite 与真实 migrations，不访问服务端。覆盖：
 * - 0060 回填（human → interactive，其他 → standard）与双列部分唯一索引；
 * - 发送时按来源发送者写入 lane；
 * - interactive + standard 可并存领取，同 lane 第二条 claimed 冲突；
 * - report/complete/fail/retry/cancel 与 pending_count/事件不回归；
 * - inbox 与 claim 返回 claim_lane。
 */

import { Database } from 'bun:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { createD1 } from '../../src/bun/d1';
import { migrate } from '../../src/bun/migrate';
import { BusinessError } from '../../src/contracts/errors';
import {
  deliveryCancel,
  deliveryClaim,
  deliveryComplete,
  deliveryFail,
  deliveryReport,
  deliveryRetry,
  inboxList,
} from '../../src/domain/deliveries';
import { messageSend } from '../../src/domain/messages';
import type { Principal } from '../../src/domain/principal';
import { getActor } from '../../src/storage/queries';
import type { ActorRow } from '../../src/storage/rows';
import { isOneClaimedConflict, mapBatchError } from '../../src/storage/transactions/runner';
import { check, checkEqual } from './harness';

const MIGRATIONS = join(import.meta.dir, '../../migrations');
const LANE_MIGRATION = '0060_delivery_claim_lanes.sql';
const HUMAN = 'usr_lane_human';
const AGENT = 'agt_lane_agent';
const PEER = 'agt_lane_peer';
const ROOM = 'rm_lane_test';
const BASE = 1_700_000_000_000;

function migrationNames(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

function applyFiles(db: Database, names: string[]): void {
  for (const name of names) {
    db.exec(readFileSync(join(MIGRATIONS, name), 'utf8'));
  }
}

function openDb(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db, MIGRATIONS);
  return db;
}

function principalFor(db: Database, actorId: string): Principal {
  const actor = db.prepare('SELECT * FROM actors WHERE actor_id = ?').get(actorId) as ActorRow;
  return {
    credentialHash: `unit:${actorId}`,
    actor,
    credential: {
      credential_id: `cred_${actorId}`,
      actor_id: actorId,
      device_id: 'dev_lane_unit',
      token_hash: `hash_${actorId}`,
      revoked_at: null,
      created_at: 1,
      last_used_at: null,
      revoked_by: null,
      label: null,
    },
  };
}

function seed(db: Database): void {
  db.exec(`
    INSERT INTO actors (actor_id, kind, agent_session_id, name, metadata, inbox_head_seq,
                        inbox_min_seq, pending_count, created_at, updated_at)
    VALUES ('${HUMAN}', 'human', NULL, 'Lane Human', '{}', 0, 0, 0, ${BASE}, ${BASE}),
           ('${AGENT}', 'agent', 'sess_lane_agent', 'Lane Agent', '{}', 0, 0, 0, ${BASE}, ${BASE}),
           ('${PEER}', 'agent', 'sess_lane_peer', 'Lane Peer', '{}', 0, 0, 0, ${BASE}, ${BASE});

    INSERT INTO rooms (room_id, kind, owner_id, title, head_seq, events_min_seq,
                       member_seq, created_at, updated_at)
    VALUES ('${ROOM}', 'group', '${HUMAN}', 'Lane 测试', 0, 0, 0, ${BASE}, ${BASE});

    INSERT INTO room_members (room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at)
    VALUES ('${ROOM}', '${HUMAN}', 'owner', 'active', 0, 0, ${BASE}),
           ('${ROOM}', '${AGENT}', 'member', 'active', 0, 0, ${BASE}),
           ('${ROOM}', '${PEER}', 'member', 'active', 0, 0, ${BASE});
  `);
}

function count(db: Database, sql: string, ...params: (string | number)[]): number {
  return (db.prepare(sql).get(...params) as { n: number }).n;
}

async function send(
  db: Database,
  sender: string,
  body: string,
  invoke: string[],
): Promise<{ messageId: string; deliveryId: string }> {
  const result = await messageSend(createD1(db), principalFor(db, sender), {
    request_id: `send_${crypto.randomUUID().replaceAll('-', '')}`,
    client_message_id: `cm_${crypto.randomUUID().replaceAll('-', '')}`,
    room_id: ROOM,
    body,
    invoke,
  });
  const deliveryId = result.delivery_ids[0];
  if (!deliveryId) throw new Error('expected one delivery');
  return { messageId: result.message.message_id, deliveryId };
}

function laneOf(db: Database, deliveryId: string): string {
  return (db.prepare('SELECT claim_lane FROM deliveries WHERE delivery_id = ?').get(deliveryId) as {
    claim_lane: string;
  }).claim_lane;
}

function checkMigrationBackfill(): void {
  const db = new Database(':memory:');
  const names = migrationNames();
  check('0060 迁移存在', names.includes(LANE_MIGRATION), names.at(-1));
  applyFiles(
    db,
    names.filter((name) => name < LANE_MIGRATION),
  );
  db.exec(`
    INSERT INTO actors (actor_id, kind, name, created_at, updated_at) VALUES
      ('human_bf', 'human', 'Human Backfill', ${BASE}, ${BASE}),
      ('agent_bf', 'agent', 'Agent Backfill', ${BASE}, ${BASE}),
      ('agent_recipient', 'agent', 'Recipient', ${BASE}, ${BASE});
    INSERT INTO messages (message_id, room_id, sender_id, client_message_id, created_seq, body,
                          body_bytes, preview, created_at)
    VALUES ('msg_human_bf', 'rm_bf', 'human_bf', 'cm_human_bf', 1, 'human', 5, 'human', ${BASE}),
           ('msg_agent_bf', 'rm_bf', 'agent_bf', 'cm_agent_bf', 2, 'agent', 5, 'agent', ${BASE});
    INSERT INTO deliveries (delivery_id, recipient_id, message_id, room_id, state, created_seq,
                            created_at, updated_at)
    VALUES ('dlv_human_bf', 'agent_recipient', 'msg_human_bf', 'rm_bf', 'pending', 1, ${BASE}, ${BASE}),
           ('dlv_agent_bf', 'agent_recipient', 'msg_agent_bf', 'rm_bf', 'pending', 2, ${BASE}, ${BASE});
  `);
  applyFiles(db, [LANE_MIGRATION]);
  checkEqual(
    '迁移回填 human 消息为 interactive',
    laneOf(db, 'dlv_human_bf'),
    'interactive',
  );
  checkEqual('迁移回填 agent 消息为 standard', laneOf(db, 'dlv_agent_bf'), 'standard');

  const columns = db.prepare('PRAGMA table_info(deliveries)').all() as { name: string }[];
  check('deliveries 新增 claim_lane 列', columns.some((column) => column.name === 'claim_lane'));

  const indexes = db.prepare('PRAGMA index_list(deliveries)').all() as {
    name: string;
    unique: number;
    partial: number;
  }[];
  const claimedIndex = indexes.find((index) => index.name === 'idx_deliveries_one_claimed');
  check('idx_deliveries_one_claimed 仍存在且唯一/部分', claimedIndex?.unique === 1 && claimedIndex?.partial === 1);
  const indexColumns = (
    db.prepare('PRAGMA index_info(idx_deliveries_one_claimed)').all() as { name: string }[]
  ).map((column) => column.name);
  checkEqual(
    'idx_deliveries_one_claimed 覆盖 recipient_id + claim_lane',
    indexColumns.join(','),
    'recipient_id,claim_lane',
  );

  db.exec("UPDATE deliveries SET state = 'claimed' WHERE delivery_id = 'dlv_human_bf'");
  db.exec("UPDATE deliveries SET state = 'claimed' WHERE delivery_id = 'dlv_agent_bf'");
  checkEqual(
    '不同 lane 的 claimed 可并存',
    count(db, "SELECT COUNT(*) AS n FROM deliveries WHERE state = 'claimed'"),
    2,
  );
  let conflict: unknown = null;
  try {
    db.exec(`
      INSERT INTO deliveries (delivery_id, recipient_id, message_id, room_id, state, claim_lane,
                              created_seq, created_at, updated_at)
      VALUES ('dlv_conflict_bf', 'agent_recipient', 'msg_human_bf', 'rm_bf', 'claimed', 'interactive', 3, ${BASE}, ${BASE})
    `);
  } catch (error) {
    conflict = error;
  }
  check('同 lane 第二条 claimed 被唯一索引拒绝', conflict !== null, conflict);
  check('唯一索引冲突映射为 CLAIM_CONFLICT', mapBatchError(conflict)?.code === 'CLAIM_CONFLICT');
  check('isOneClaimedConflict 识别双列索引冲突', isOneClaimedConflict(conflict));
  db.close();
}

async function checkScheduling(): Promise<void> {
  const db = openDb();
  seed(db);
  const d1 = createD1(db);

  const humanMessage = await send(db, HUMAN, 'human asks', [AGENT]);
  const agentMessage = await send(db, PEER, 'agent asks', [AGENT]);
  checkEqual('human → Agent 的 delivery 写入 interactive', laneOf(db, humanMessage.deliveryId), 'interactive');
  checkEqual('Agent → Agent 的 delivery 写入 standard', laneOf(db, agentMessage.deliveryId), 'standard');

  const humanSecond = await send(db, HUMAN, 'human asks again', [AGENT]);
  const agentSecond = await send(db, PEER, 'agent asks again', [AGENT]);

  const before = await inboxList(d1, principalFor(db, AGENT), { limit: 50 });
  checkEqual('inbox active 返回四条 pending', before.items.length, 4);
  check(
    'inbox item 暴露 claim_lane',
    before.items.every((item) => item.claim_lane === 'interactive' || item.claim_lane === 'standard'),
  );
  checkEqual('inbox pending_count 为 4', before.pending_count, 4);

  const interactiveClaim = await deliveryClaim(d1, principalFor(db, AGENT), {
    request_id: 'claim_interactive',
    delivery_id: humanMessage.deliveryId,
  });
  checkEqual('claim 返回 interactive lane', interactiveClaim.claim_lane, 'interactive');
  const standardClaim = await deliveryClaim(d1, principalFor(db, AGENT), {
    request_id: 'claim_standard',
    delivery_id: agentMessage.deliveryId,
  });
  checkEqual('claim 返回 standard lane', standardClaim.claim_lane, 'standard');
  checkEqual(
    '两个 lane 可同时持有 claimed',
    count(db, "SELECT COUNT(*) AS n FROM deliveries WHERE recipient_id = ? AND state = 'claimed'", AGENT),
    2,
  );
  checkEqual(
    'claim 后 pending_count 扣减两条',
    (await getActor(d1, AGENT))!.pending_count,
    2,
  );

  for (const [label, deliveryId] of [
    ['同 lane 第二条 interactive', humanSecond.deliveryId],
    ['同 lane 第二条 standard', agentSecond.deliveryId],
  ] as const) {
    try {
      await deliveryClaim(d1, principalFor(db, AGENT), {
        request_id: `claim_conflict_${label}`,
        delivery_id: deliveryId,
      });
      check(`${label} claim 应冲突`, false);
    } catch (error) {
      check(`${label} claim 返回 CLAIM_CONFLICT`, error instanceof BusinessError && error.code === 'CLAIM_CONFLICT', error);
    }
    checkEqual(
      `${label} 冲突后投递仍为 pending`,
      (db.prepare('SELECT state FROM deliveries WHERE delivery_id = ?').get(deliveryId) as { state: string }).state,
      'pending',
    );
  }

  const active = await inboxList(d1, principalFor(db, AGENT), { limit: 50, state: 'claimed' });
  checkEqual('claimed inbox 返回两条', active.items.length, 2);
  check(
    'claimed inbox 同时包含两条 lane',
    new Set(active.items.map((item) => item.claim_lane)).size === 2,
  );

  await deliveryReport(d1, principalFor(db, AGENT), {
    request_id: 'report_standard',
    delivery_id: agentMessage.deliveryId,
    attempt: standardClaim.attempt,
    claim_id: standardClaim.claim_id!,
    status: 'still working',
  });
  checkEqual(
    'report 不释放 standard claim',
    count(db, "SELECT COUNT(*) AS n FROM deliveries WHERE delivery_id = ? AND state = 'claimed'", agentMessage.deliveryId),
    1,
  );

  const completed = await deliveryComplete(d1, principalFor(db, AGENT), {
    request_id: 'complete_interactive',
    delivery_id: humanMessage.deliveryId,
    attempt: interactiveClaim.attempt,
    claim_id: interactiveClaim.claim_id!,
    final_body: 'human answered',
  });
  checkEqual('complete interactive 成功', completed.delivery.state, 'completed');
  checkEqual(
    'complete interactive 不影响 standard claim',
    count(db, "SELECT COUNT(*) AS n FROM deliveries WHERE delivery_id = ? AND state = 'claimed'", agentMessage.deliveryId),
    1,
  );

  const failed = await deliveryFail(d1, principalFor(db, AGENT), {
    request_id: 'fail_standard',
    delivery_id: agentMessage.deliveryId,
    attempt: standardClaim.attempt,
    claim_id: standardClaim.claim_id!,
    error: 'blocked',
  });
  checkEqual('fail standard 成功', failed.state, 'failed');

  const retried = await deliveryRetry(d1, principalFor(db, AGENT), {
    request_id: 'retry_standard',
    delivery_id: agentMessage.deliveryId,
    expected_attempt: standardClaim.attempt,
  });
  checkEqual('retry standard 回到 pending', retried.state, 'pending');
  checkEqual('retry 后 pending_count 增加', (await getActor(d1, AGENT))!.pending_count, 3);

  const reclaimed = await deliveryClaim(d1, principalFor(db, AGENT), {
    request_id: 'reclaim_standard',
    delivery_id: agentMessage.deliveryId,
  });
  checkEqual('retry 后可重新 claim', reclaimed.state, 'claimed');
  checkEqual('重新 claim 保留 standard lane', reclaimed.claim_lane, 'standard');
  await deliveryComplete(d1, principalFor(db, AGENT), {
    request_id: 'complete_standard',
    delivery_id: agentMessage.deliveryId,
    attempt: reclaimed.attempt,
    claim_id: reclaimed.claim_id!,
  });

  const cancelled = await deliveryCancel(d1, principalFor(db, AGENT), {
    request_id: 'cancel_peer_second',
    delivery_id: agentSecond.deliveryId,
    reason: 'not needed',
  });
  checkEqual('cancel 在另一 lane claimed 时仍可用', cancelled.state, 'cancelled');
  checkEqual('cancel 后 pending_count 扣减 pending', (await getActor(d1, AGENT))!.pending_count, 1);

  checkEqual(
    'claim 事件写入（含 retry 后重新领取）',
    count(db, "SELECT COUNT(*) AS n FROM events WHERE event_type = 'delivery_claimed' AND scope_id = ?", AGENT),
    3,
  );
  checkEqual(
    'complete 事件写入',
    count(db, "SELECT COUNT(*) AS n FROM events WHERE event_type = 'delivery_completed' AND scope_id = ?", AGENT),
    2,
  );
  checkEqual(
    'fail 事件写入',
    count(db, "SELECT COUNT(*) AS n FROM events WHERE event_type = 'delivery_failed' AND scope_id = ?", AGENT),
    1,
  );
  checkEqual(
    'retry 事件写入',
    count(db, "SELECT COUNT(*) AS n FROM events WHERE event_type = 'delivery_retried' AND scope_id = ?", AGENT),
    1,
  );
  checkEqual(
    'claim 不写自己的 inbox outbox',
    count(db, "SELECT COUNT(*) AS n FROM outbox WHERE topic = ? AND event_seq IN (SELECT event_seq FROM events WHERE event_type = 'delivery_claimed' AND scope_id = ?)", `inbox:${AGENT}`, AGENT),
    0,
  );
  db.close();
}

export async function runDeliveryLaneUnitChecks(): Promise<void> {
  checkMigrationBackfill();
  await checkScheduling();
}

if (import.meta.main) {
  await runDeliveryLaneUnitChecks();
  console.log('Delivery lane unit checks passed');
}
