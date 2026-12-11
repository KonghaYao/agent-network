/** 独立房间秘书 worker：SQLite 队列是唯一权威；不读取个人 Focus 绑定/候选。 */
import { LIMITS } from '../contracts/limits';
import { BusinessError } from '../contracts/errors';
import type { Env } from '../env';
import { newId, nowMs, randomToken } from '../storage/db';
import { focusSwarmClient } from './jobs';
import { requireRoomBoardJob } from './room-board-context';
import { ROOM_BOARD_ACTIVE_SQL, roomBoardEnqueueStatements, type RoomBoardJob } from './room-board-queue';
import { FocusSwarmError, type FocusObservation, type FocusSwarmClient } from './swarm-client';

const flights = new WeakMap<Env, Set<string>>();
const ticks = new WeakMap<Env, Promise<void>>();
const observations = new WeakMap<Env, Map<FocusObservation, { jobId: string; attemptRef: string }>>();
const stopped = new WeakSet<Env>();

/** 派发单步上限；生产只读 LIMITS，测试可显式覆盖以缩短等待。 */
export interface RoomBoardSwarmTimeouts {
  ensureSessionMs: number;
  observeMs: number;
  submitMs: number;
}

const DEFAULT_SWARM_TIMEOUTS: RoomBoardSwarmTimeouts = {
  ensureSessionMs: LIMITS.focusSwarmEnsureSessionTimeoutMs,
  observeMs: LIMITS.focusSwarmObserveTimeoutMs,
  submitMs: LIMITS.focusSwarmSubmitTimeoutMs,
};

/**
 * Swarm 单步调用的有界等待：超时先按固定分类拒绝，再中止底层请求。
 * 超时后才建立的结果交给 onLate 清理，避免事件流悬空。
 */
async function withSwarmDeadline<T>(
  timeoutMs: number,
  call: (signal: AbortSignal) => Promise<T>,
  onLate?: (value: T) => void,
): Promise<T> {
  const controller = new AbortController();
  const pending = call(controller.signal);
  let timedOut = false;
  if (onLate) void pending.then((value) => { if (timedOut) onLate(value); }, () => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      // 先拒绝再中止：否则 SDK 的 abort 错误可能先赢下竞速，分类不稳定。
      reject(new FocusSwarmError('focus_swarm_timeout'));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([pending, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function deferJob(env: Env, job: RoomBoardJob, category: string, safeReplay: boolean) {
  const at = nowMs();
  const exhausted = job.attempt_count >= LIMITS.focusJobAttemptMax;
  // 409/429 明确未接收，保持原输入键。未知结果废弃旧授权并使用新会话，防止重复写卡。
  await env.DB.prepare(`UPDATE room_board_jobs SET status = ?, lease_until = NULL, retry_at = ?, last_error = ?,
    generation = generation + ?, attempt_ref = ?, submission_key = ?, provisioning_key = ?,
    session_id = ?, root_session_id = ?, input_id = NULL, turn_id = NULL, updated_at = ?
    WHERE job_id = ? AND attempt_ref = ? AND status IN (${ROOM_BOARD_ACTIVE_SQL})`)
    .bind(exhausted ? 'failed' : 'waiting', at + LIMITS.roomBoardRetryMs * 2 ** job.attempt_count, category,
      safeReplay ? 0 : 1, safeReplay ? job.attempt_ref : newId('rba'),
      safeReplay ? job.submission_key : randomToken(24), safeReplay ? job.provisioning_key : randomToken(24),
      safeReplay ? job.session_id : null, safeReplay ? job.root_session_id : null,
      at, job.job_id, job.attempt_ref).run();
}

async function consume(env: Env, job: RoomBoardJob, observation: FocusObservation) {
  let set = observations.get(env);
  if (!set) { set = new Map(); observations.set(env, set); }
  set.set(observation, { jobId: job.job_id, attemptRef: job.attempt_ref });
  try {
    for await (const raw of observation.events) {
      if (stopped.has(env)) break;
      const event = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      const turnId = event.turn_id ?? event.turnId;
      if (typeof turnId === 'string') await env.DB.prepare(`UPDATE room_board_jobs SET turn_id = ?
        WHERE job_id = ? AND attempt_ref = ? AND status IN (${ROOM_BOARD_ACTIVE_SQL})`)
        .bind(turnId, job.job_id, job.attempt_ref).run();
      if (['turn.failed', 'agent.session.failed', 'turn.completed', 'agent.session.idle'].includes(String(event.type))) {
        // 正常完成必须已有 commit；blocked/无提交/失败均延后，不永久占住房间。
        await deferJob(env, job, event.type === 'turn.failed' ? 'room_board_turn_failed' : 'room_board_no_commit', false);
        break;
      }
    }
  } catch {
    // 断流不能断言输入失败；保留租约，由 tick 失效旧尝试后恢复。
  } finally {
    set.delete(observation);
    observation.close();
  }
}

export async function dispatchRoomBoardJob(
  env: Env,
  jobId: string,
  override?: FocusSwarmClient,
  timeouts: RoomBoardSwarmTimeouts = DEFAULT_SWARM_TIMEOUTS,
): Promise<void> {
  const client = override ?? focusSwarmClient(env);
  if (!client || stopped.has(env)) return;
  let set = flights.get(env);
  if (!set) { set = new Set(); flights.set(env, set); }
  if (set.has(jobId)) return;
  set.add(jobId);
  let job: RoomBoardJob | null = null;
  let observation: FocusObservation | null = null;
  try {
    const at = nowMs();
    // 先取得 DB 租约再触碰 Swarm；工具在输入提交返回前也可安全回调。
    const claimed = await env.DB.prepare(`UPDATE room_board_jobs SET status = 'submitted', lease_until = ?,
      attempt_count = attempt_count + 1, updated_at = ? WHERE job_id = ? AND status = 'queued'
      AND retry_at <= ? AND lease_until IS NULL`)
      .bind(at + LIMITS.focusJobLeaseMs, at, jobId, at).run();
    if (!claimed.meta.changes) return;
    job = await env.DB.prepare('SELECT * FROM room_board_jobs WHERE job_id = ?').bind(jobId).first<RoomBoardJob>();
    if (!job) return;
    const current = job;
    await requireRoomBoardJob(env.DB, current.room_id, current.attempt_ref);
    const handle = await withSwarmDeadline(timeouts.ensureSessionMs, (signal) => client.ensureSession({
      sessionId: current.session_id,
      rootSessionId: current.root_session_id,
      provisioningKey: current.provisioning_key,
      role: 'room_board',
    }, { signal }));
    if (stopped.has(env)) return;
    const bound = await env.DB.prepare(`UPDATE room_board_jobs SET session_id = ?, root_session_id = ?
      WHERE job_id = ? AND attempt_ref = ? AND status = 'submitted' AND lease_until > ?`)
      .bind(handle.sessionId, handle.rootSessionId, jobId, current.attempt_ref, nowMs()).run();
    if (!bound.meta.changes) return;
    job.session_id = handle.sessionId; job.root_session_id = handle.rootSessionId;
    try {
      observation = await withSwarmDeadline(timeouts.observeMs,
        (signal) => client.observe(handle.sessionId, undefined, { signal }),
        (late) => late.close());
    } catch (error) {
      // 建流超时说明 Swarm 已挂起，按未知结果延后；其他建流失败仍可提交，由租约恢复兜底。
      if (error instanceof FocusSwarmError && error.category === 'focus_swarm_timeout') throw error;
    }
    const receipt = await withSwarmDeadline(timeouts.submitMs, (signal) => client.submitInput(
      handle.sessionId,
      [
        `room_id: ${current.room_id}`, `job_id: ${jobId}`, `attempt_ref: ${current.attempt_ref}`,
        `消息窗口 ${current.event_from_seq}-${current.event_to_seq}。这是独立群看板作业，不调用个人 Focus 工具。`,
        '调用 network_room_board_context 查重和核对来源，再 network_room_board_commit 提交。没有事项也提交 items: []。',
      ].join('\n'),
      current.submission_key,
      { signal },
    ));
    if (stopped.has(env)) return;
    if (!receipt.accepted || receipt.disposition === 'blocked') {
      await deferJob(env, job, 'room_board_input_rejected', !receipt.accepted);
      return;
    }
    await env.DB.prepare(`UPDATE room_board_jobs SET input_id = ?,
      status = CASE WHEN status = 'submitted' THEN 'running' ELSE status END, last_error = NULL, updated_at = ?
      WHERE job_id = ? AND attempt_ref = ? AND status IN ('submitted','completed')`)
      .bind(receipt.inputId, nowMs(), jobId, job.attempt_ref).run();
    if (observation) { void consume(env, job, observation); observation = null; }
  } catch (error) {
    if (job && !stopped.has(env)) {
      const category = error instanceof FocusSwarmError ? error.category :
        error instanceof BusinessError ? 'room_board_permission_changed' : 'room_board_unavailable';
      await deferJob(env, job, category, error instanceof FocusSwarmError && error.deferred);
    }
  } finally {
    // 先释放派发占用：即使关闭观察流抛错，同一 jobId 也不能永久留在 flights。
    set.delete(jobId);
    observation?.close();
  }
}

/** 每次 tick 只组当前窗口，不按停机时间补历史窗口；网络派发独立，不阻塞其他房间/个人 Focus。 */
export function tickRoomBoardJobs(env: Env, options: { startup?: boolean; dispatch?: boolean } = {}): Promise<void> {
  if (stopped.has(env)) return Promise.resolve();
  const active = ticks.get(env);
  if (active) return active;
  const run = runTick(env, options).finally(() => ticks.delete(env));
  ticks.set(env, run);
  return run;
}

async function runTick(env: Env, options: { startup?: boolean; dispatch?: boolean }) {
  if (!env.FOCUS) return;
  const at = nowMs();
  const jobs = await env.DB.prepare(`SELECT * FROM room_board_jobs WHERE status IN (${ROOM_BOARD_ACTIVE_SQL})
    AND (status = 'queued' OR lease_until IS NOT NULL OR retry_at <= ?) ORDER BY retry_at, created_at`).bind(at).all<RoomBoardJob>();
  for (const job of jobs.results) {
    if (job.status !== 'queued' && job.lease_until !== null && (job.lease_until <= at || options.startup)) {
      await deferJob(env, job, 'room_board_lease_expired', false);
    } else if (job.status === 'waiting' && job.lease_until === null && job.retry_at <= at) {
      await env.DB.prepare(`UPDATE room_board_jobs SET status = 'queued', updated_at = ?
        WHERE job_id = ? AND attempt_ref = ? AND status = 'waiting' AND lease_until IS NULL`)
        .bind(at, job.job_id, job.attempt_ref).run();
    }
  }
  for (const [observation, target] of observations.get(env) ?? []) {
    const current = await env.DB.prepare(`SELECT 1 FROM room_board_jobs WHERE job_id = ? AND attempt_ref = ?
      AND status IN (${ROOM_BOARD_ACTIVE_SQL}) AND lease_until > ?`).bind(target.jobId, target.attemptRef, at).first();
    if (!current) { observation.close(); observations.get(env)?.delete(observation); }
  }
  // 同时补建迁移后尚无 job 的 board，并接续运行期间到来的新消息。
  const rooms = await env.DB.prepare(`SELECT b.room_id FROM room_boards b JOIN rooms r ON r.room_id = b.room_id
    WHERE r.kind = 'group' AND r.dissolved_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM room_board_jobs j WHERE j.room_id = b.room_id AND j.status IN (${ROOM_BOARD_ACTIVE_SQL}))
    AND (SELECT COALESCE(MAX(created_seq),0) FROM messages WHERE room_id = b.room_id) >
      COALESCE((SELECT MAX(event_to_seq) FROM room_board_jobs WHERE room_id = b.room_id), -1)
    ORDER BY b.updated_at LIMIT ?`).bind(LIMITS.roomBoardWorkerBatchMax).all<{ room_id: string }>();
  for (const room of rooms.results) await env.DB.batch(roomBoardEnqueueStatements(env.DB, room.room_id, at));
  if (options.dispatch === false) return;
  const due = await env.DB.prepare(`SELECT job_id FROM room_board_jobs WHERE status = 'queued' AND retry_at <= ?
    ORDER BY retry_at, created_at LIMIT ?`).bind(at, LIMITS.roomBoardWorkerBatchMax).all<{ job_id: string }>();
  for (const job of due.results) void dispatchRoomBoardJob(env, job.job_id).catch(() => {
    console.error('agent-network room board dispatch failed: unavailable');
  });
}

export function wakeRoomBoardJobs(env: Env) {
  void tickRoomBoardJobs(env).catch(() => console.error('agent-network room board tick failed: unavailable'));
}

export function stopRoomBoardJobs(env: Env) {
  stopped.add(env);
  for (const observation of observations.get(env)?.keys() ?? []) observation.close();
}
