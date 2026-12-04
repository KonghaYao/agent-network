import { LIMITS } from '../contracts/limits';
import { wakeFocusWatch } from '../focus/watch';
import { wakeRoomBoardJobs } from '../focus/room-board-jobs';
import { backoffMs, nowMs } from '../storage/db';
import type { Env } from '../env';
import { fanoutStreamItems, type OutboxStreamRow } from './stream';

type OutboxDueRow = OutboxStreamRow;

export interface DrainResult {
  claimed: number;
  published: number;
  failed: number;
  oldestPendingAgeMs: number | null;
  streamActors: number;
  streamFrames: number;
  streamItems: number;
  streamDropped: number;
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

interface DrainCoordinator {
  active: Promise<DrainResult> | null;
  queued: Promise<DrainResult> | null;
}

/**
 * 同一 Env 上的 drain 单飞状态。
 *
 * 请求 fast-path、定时维护与 presence sweep 可能同时到达；串行化后既能
 * 避免重复扫描/写 SQLite，也能保证在 drain 已开始后才提交的 outbox 行
 * 由一轮后续 drain 覆盖。`drainOutbox` 自身仍以租约和条件更新保证幂等。
 */
const drainCoordinators = new WeakMap<Env, DrainCoordinator>();

function startDrain(env: Env, coordinator: DrainCoordinator): Promise<DrainResult> {
  const running = drainOutbox(env);
  coordinator.active = running;
  const settle = () => {
    // 有待执行轮次时保留 active，让新触发合并到 queued。
    if (coordinator.queued === null && coordinator.active === running) {
      coordinator.active = null;
    }
  };
  void running.then(settle, settle);
  return running;
}

/**
 * 发布 SQLite outbox 中的变更提示。
 *
 * - 30 秒租约竞争待发布行；topic 只作为内部写分区键，不再发布到 hub。
 * - 每条事件由 `fanoutStreamItems` 映射为统一 stream item 并按 actor 扇出。
 * - 成员变化不再以专用提示关闭订阅；客户端按 `room.membership` 自行收敛。
 * - 失败按指数退避加 jitter 重排，记录保留，不静默丢弃。
 */
export async function drainOutbox(env: Env, limit = LIMITS.outboxBatchMax): Promise<DrainResult> {
  const db = env.DB;
  const now = nowMs();

  await db
    .prepare(
      "UPDATE outbox SET status = 'pending', lease_token = NULL, lease_until = NULL WHERE status = 'processing' AND lease_until IS NOT NULL AND lease_until < ?",
    )
    .bind(now)
    .run();

  const due = await db
    .prepare(
      `SELECT o.outbox_id, o.topic, o.event_seq, o.attempts, o.created_at,
              e.scope_kind, e.scope_id, e.event_type, e.ref_id, e.metadata
         FROM outbox o JOIN events e ON e.event_seq = o.event_seq
        WHERE o.status = 'pending' AND o.next_attempt_at <= ?
        ORDER BY o.next_attempt_at ASC, o.event_seq ASC, o.outbox_id ASC
        LIMIT ?`,
    )
    .bind(now, limit)
    .all<OutboxDueRow>();

  const leaseToken = crypto.randomUUID();
  const leaseUntil = now + LIMITS.outboxLeaseMs;
  const claimed: OutboxDueRow[] = [];
  for (const row of due.results) {
    const result = await db
      .prepare(
        "UPDATE outbox SET status = 'processing', lease_token = ?, lease_until = ? WHERE outbox_id = ? AND status = 'pending'",
      )
      .bind(leaseToken, leaseUntil, row.outbox_id)
      .run();
    if ((result.meta.changes ?? 0) > 0) claimed.push(row);
  }

  // 已提交房间事件先唤醒 Watch 中心（异步、单飞）；失败不影响本次 fan-out，
  // 下一次唤醒或 60s 维护会按持久游标补扫。
  wakeFocusWatch(env, claimed);
  if (claimed.length > 0) wakeRoomBoardJobs(env);

  // 统一 actor stream：按事件映射后 fan-out。outbox 的 topic 仅是内部
  // 写分区键，cutover 后不再作为可订阅 URI 或 hub topic 发布。
  let streamStats = {
    streamActors: 0,
    streamFrames: 0,
    streamItems: 0,
    streamDropped: 0,
  };
  let fanoutFailed = false;
  try {
    streamStats = await fanoutStreamItems(db, env, claimed);
  } catch (error) {
    console.error('agent-network stream fan-out failed', error);
    fanoutFailed = true;
  }

  let published = 0;
  let failed = 0;
  const requeue = async (row: OutboxDueRow) => {
    await db
      .prepare(
        `UPDATE outbox
            SET status = 'pending', attempts = attempts + 1, next_attempt_at = ?,
                lease_token = NULL, lease_until = NULL
          WHERE outbox_id = ? AND lease_token = ?`,
      )
      .bind(now + backoffMs(row.attempts), row.outbox_id, leaseToken)
      .run();
  };
  if (fanoutFailed) {
    for (const row of claimed) {
      await requeue(row);
      failed += 1;
    }
  } else {
    for (const batch of chunks(claimed, 50)) {
      try {
        const placeholders = batch.map(() => '?').join(',');
        await db
          .prepare(
            `UPDATE outbox
                SET status = 'completed', completed_at = ?, attempts = attempts + 1,
                    lease_token = NULL, lease_until = NULL
              WHERE outbox_id IN (${placeholders}) AND lease_token = ?`,
          )
          .bind(now, ...batch.map((row) => row.outbox_id), leaseToken)
          .run();
        published += batch.length;
      } catch (error) {
        console.error('agent-network outbox completion failed', error);
        failed += batch.length;
        for (const row of batch) {
          await requeue(row);
        }
      }
    }
  }

  const oldest = await db
    .prepare("SELECT MIN(created_at) AS oldest FROM outbox WHERE status IN ('pending', 'processing')")
    .first<{ oldest: number | null }>();

  return {
    claimed: claimed.length,
    published,
    failed,
    oldestPendingAgeMs:
      oldest?.oldest === null || oldest?.oldest === undefined ? null : now - oldest.oldest,
    ...streamStats,
  };
}

/**
 * 触发一次 outbox drain，并对同一 Env 做单飞与合并。
 *
 * - 空闲时立即开始；
 * - 已有 drain 运行时最多排队一轮，覆盖本次触发前刚提交的行；
 * - 调用方仍需处理返回的 rejection（outbox 行会保留，下一轮可重试）。
 */
export function scheduleOutboxDrain(env: Env): Promise<DrainResult> {
  let coordinator = drainCoordinators.get(env);
  if (!coordinator) {
    coordinator = { active: null, queued: null };
    drainCoordinators.set(env, coordinator);
  }
  const state = coordinator;
  if (state.active === null) return startDrain(env, state);
  if (state.queued !== null) return state.queued;

  const runNext = () => {
    if (state.queued === holder.queued) state.queued = null;
    return startDrain(env, state);
  };
  const holder: { queued: Promise<DrainResult> | null } = { queued: null };
  const queued: Promise<DrainResult> = state.active.then(runNext, runNext);
  holder.queued = queued;
  state.queued = queued;
  return queued;
}
