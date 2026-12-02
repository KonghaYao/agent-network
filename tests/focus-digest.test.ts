import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createD1 } from '../src/bun/d1';
import { migrate } from '../src/bun/migrate';
import { LIMITS } from '../src/contracts/limits';
import type { Env } from '../src/env';
import type { Principal } from '../src/domain/principal';
import { getActor } from '../src/storage/queries';
import { digestCandidates, focusDigestList } from '../src/focus/digest-data';
import { digestSlot, parseDigestAnswer, tickFocusDigest } from '../src/focus/digest';
import { ensureJobs } from '../src/focus/jobs';
import { FocusSwarmError, type FocusSwarmClient } from '../src/focus/swarm-client';

const SLOT = Date.parse('2026-12-01T00:00:00+08:00');
let db: Database;
let d1: D1Database;
let env: Env;
let submitted: string[];
let answer: string;
let client: FocusSwarmClient;

function scalar(sql: string) { return db.prepare(sql).get() as Record<string, number | string | null>; }
function message(room: string, seq: number, at = SLOT - 1000, sender = 'owner') {
  db.prepare(`INSERT INTO messages(message_id, room_id, sender_id, client_message_id, created_seq,
    body, body_bytes, preview, created_at) VALUES (?, ?, ?, ?, ?, '进度输入', 12, '', ?)`)
    .run(`m${seq}`, room, sender, `c${seq}`, seq, at);
}
function room(id: string) {
  db.prepare(`INSERT INTO rooms(room_id, kind, owner_id, title, created_at, updated_at)
    VALUES (?, 'group', 'owner', ?, 0, 0)`).run(id, `群${id}`);
  db.prepare(`INSERT INTO room_members(room_id, actor_id, role, status, joined_seq, last_read_seq, joined_at, updated_at)
    VALUES (?, 'owner', 'owner', 'active', 0, 999, 0, 0)`).run(id);
}
async function principal(actor = 'owner'): Promise<Principal> {
  return { credentialHash: '', credential: null, actor: await getActor(d1, actor) };
}
function runState() { return scalar('SELECT * FROM focus_digest_runs'); }
function secretaryJob() {
  db.exec(`INSERT INTO focus_jobs(job_id, owner_actor_id, secretary_actor_id, attempt_ref,
    submission_key, status, generation, event_from_seq, event_to_seq)
    VALUES ('job', 'owner', 'secretary', 'a', 's', 'queued', 1, 1, 1)`);
}
async function blockedRun() {
  message('r1', 1);
  await tickFocusDigest(env, SLOT, client);
  db.prepare(`UPDATE focus_digest_runs SET status = 'blocked', retry_at = ?, updated_at = ?`)
    .run(SLOT + LIMITS.focusDigestBlockedRetryMs, SLOT);
}

beforeEach(() => {
  db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, `${import.meta.dir}/../migrations`);
  d1 = createD1(db);
  env = { DB: d1 } as Env;
  db.exec(`INSERT INTO actors(actor_id, kind, name, created_at, updated_at) VALUES
    ('owner', 'human', '本人', 0, 0), ('other', 'human', '他人', 0, 0), ('secretary', 'agent', '秘书', 0, 0);
    INSERT INTO focus_bindings(owner_actor_id, secretary_actor_id, provisioning_key, session_id,
      root_session_id, status) VALUES ('owner', 'secretary', 'provision', 'existing', 'root', 'active');`);
  room('r1');
  submitted = [];
  answer = '';
  client = {
    ensureSession: async (binding) => {
      expect(binding.sessionId).toBe('existing');
      return { sessionId: 'existing', rootSessionId: 'root' };
    },
    submitInput: async (session, text, key) => {
      expect(session).toBe('existing');
      submitted.push(key);
      const rooms = JSON.parse(text.split('\n').at(-1)!);
      answer = JSON.stringify({ digest_key: key,
        items: rooms.map((row: { room_id: string }) => ({ room_id: row.room_id, progress: '验收已完成，等待发布。' })) });
      return { inputId: 'input', accepted: true, disposition: null, mode: null, lastItemSeq: 1 };
    },
    listItems: async () => ({ items: [{ type: 'message', role: 'assistant', phase: 'final_answer',
      status: 'completed', turn_id: 'turn', content: [{ type: 'output_text', text: answer }] }], nextCursor: null }),
    retrieveTurn: async () => ({ turnId: 'turn', status: 'completed', error: null }),
    observe: async () => { throw new Error('摘要不订阅长连接'); },
    cancelActive: async () => { throw new Error('摘要不取消秘书'); },
    refreshSession: async () => { throw new Error('摘要不更新会话'); },
  };
});
afterEach(() => db.close());

test('北京时间四个时点与前一完整窗口', () => {
  for (const hour of [0, 6, 12, 18]) {
    const at = SLOT + hour * 60 * 60_000;
    expect(digestSlot(at)).toBe(at);
    expect(digestSlot(at + LIMITS.focusDigestSlotMs - 1)).toBe(at);
  }
});

test('重复 tick / 重启持久去重，读取只属于认证 owner', async () => {
  message('r1', 1);
  await Promise.all([tickFocusDigest(env, SLOT, client), tickFocusDigest(env, SLOT, client)]);
  expect(submitted).toHaveLength(1);
  const restart = { DB: d1 } as Env;
  await tickFocusDigest(restart, SLOT + 60_000, client);
  await tickFocusDigest(restart, SLOT + 120_000, client);
  expect(submitted).toHaveLength(1);
  expect(runState().status).toBe('done');
  const own = await focusDigestList(d1, await principal());
  expect(own.items).toHaveLength(1);
  expect(own.items[0]!.new_message_count).toBe(1);
  expect(own.items[0]!.window_end).toBe(String(SLOT));
  expect((await focusDigestList(d1, await principal('other'))).items).toHaveLength(0);
  await expect(focusDigestList(d1, await principal('secretary'))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
});

test('无新消息不调用 session，旧内容和时间保留', async () => {
  message('r1', 1);
  await tickFocusDigest(env, SLOT, client);
  await tickFocusDigest(env, SLOT + 60_000, client);
  const previous = await focusDigestList(d1, await principal());
  client.ensureSession = async () => { throw new Error('空窗口不得调用 session'); };
  await tickFocusDigest(env, SLOT + LIMITS.focusDigestSlotMs, client);
  expect(runState().status).toBe('skipped');
  expect(submitted).toHaveLength(1);
  expect(await focusDigestList(d1, await principal())).toEqual(previous);
});

test('每个 owner 最多保留最近 10 条，同一 slot 多群唯一', async () => {
  for (let index = 0; index < 12; index++) {
    const slot = SLOT + index * LIMITS.focusDigestSlotMs;
    message('r1', index + 1, slot - 1000);
    await tickFocusDigest(env, slot, client);
    await tickFocusDigest({ DB: d1 } as Env, slot + 60_000, client);
  }
  expect(scalar('SELECT COUNT(*) AS n FROM focus_digest').n).toBe(10);
  expect(scalar('SELECT MIN(slot_at) AS n FROM focus_digest').n).toBe(SLOT + 2 * LIMITS.focusDigestSlotMs);
});

test('候选至多 5 群，排除 direct、解散、非成员与 from_join 边界外内容', async () => {
  message('r1', 1);
  for (let index = 1; index <= 9; index++) {
    const id = `r${index + 1}`;
    room(id);
    message(id, index + 1);
  }
  db.exec(`UPDATE rooms SET kind = 'direct' WHERE room_id = 'r2';
    UPDATE rooms SET dissolved_at = 1 WHERE room_id = 'r3';
    UPDATE room_members SET status = 'removed' WHERE room_id = 'r4';
    UPDATE rooms SET member_history_policy = 'from_join' WHERE room_id = 'r5';
    UPDATE room_members SET joined_seq = 100 WHERE room_id = 'r5';`);
  message('r1', 99, SLOT - LIMITS.focusDigestLookbackMs - 1);
  message('r1', 100, SLOT - 500, 'other');
  db.exec("UPDATE room_members SET last_read_seq = 0 WHERE room_id = 'r1'");
  const candidates = await digestCandidates(d1, 'owner', SLOT - LIMITS.focusDigestSlotMs, SLOT);
  expect(candidates).toHaveLength(5);
  expect(candidates.map((row) => row.room_id)).toEqual(['r1', 'r10', 'r6', 'r7', 'r8']);
  expect(candidates[0]!.new_message_count).toBe(2);
});

test('关注评分只取最近 7 天本人发送/已读的消息，不按群总流量排序', async () => {
  room('read');
  room('unread');
  message('r1', 1, SLOT - 1000);
  for (let i = 2; i < 8; i++) message('read', i, SLOT - 1000, 'other');
  for (let i = 8; i < 20; i++) message('unread', i, SLOT - 1000, 'other');
  db.exec("UPDATE room_members SET last_read_seq = 0 WHERE room_id = 'unread'");
  message('unread', 99, SLOT - LIMITS.focusDigestLookbackMs - 1);
  const rooms = await digestCandidates(d1, 'owner', SLOT - LIMITS.focusDigestSlotMs, SLOT);
  expect(rooms.map((row) => row.room_id)).toEqual(['read', 'r1']);
});

test('active job 延后；摘要执行时禁止新秘书作业入队，结束后恢复', async () => {
  message('r1', 1);
  const insert = `INSERT INTO focus_jobs(job_id, owner_actor_id, secretary_actor_id, attempt_ref,
    submission_key, status, generation, event_from_seq, event_to_seq) VALUES ('job', 'owner', 'secretary', 'a', 's', 'queued', 1, 1, 1)`;
  db.exec(insert);
  await tickFocusDigest(env, SLOT, client);
  expect(runState().last_error).toBe('focus_digest_job_active');
  expect(submitted).toHaveLength(0);
  db.exec("UPDATE focus_jobs SET status = 'completed'");
  await tickFocusDigest(env, SLOT + LIMITS.focusDigestRetryMs, client);
  expect(submitted).toHaveLength(1);
  db.exec('DELETE FROM focus_jobs');
  expect(() => db.exec(insert)).toThrow('focus_digest_session_busy');
  expect(runState().status).toBe('running');
  db.exec(`INSERT INTO focus_candidates(candidate_id, owner_actor_id, source_kind, event_seq,
    room_id, message_id, source_key) VALUES ('candidate', 'owner', 'message', 1, 'r1', 'm1', 'm1')`);
  await expect(ensureJobs(env, { dispatch: false })).resolves.toEqual({ created: [] });
  expect(scalar("SELECT state, job_id FROM focus_candidates WHERE candidate_id = 'candidate'"))
    .toEqual({ state: 'pending', job_id: null });
  expect(scalar('SELECT COUNT(*) AS n FROM focus_jobs').n).toBe(0);
  await tickFocusDigest(env, SLOT + LIMITS.focusDigestRetryMs + 60_000, client);
  expect(() => db.exec(insert)).not.toThrow();
});

test('blocked 不阻止秘书创建或更新 active job，重观察只读并在 TTL 后完成', async () => {
  await blockedRun();
  db.exec('UPDATE focus_digest_runs SET input_id = NULL');
  secretaryJob();
  expect(() => db.exec("UPDATE focus_jobs SET status = 'running'")).not.toThrow();
  const listItems = client.listItems;
  const retrieveTurn = client.retrieveTurn;
  let observations = 0;
  let turns = 0;
  client.ensureSession = async () => { throw new Error('blocked 不得写 session'); };
  client.listItems = async (...args) => {
    observations++;
    expect(runState().status).toBe('blocked');
    return listItems(...args);
  };
  client.retrieveTurn = async (...args) => { turns++; return retrieveTurn(...args); };
  const retryAt = SLOT + LIMITS.focusDigestBlockedRetryMs;
  await tickFocusDigest(env, retryAt - 1, client);
  expect(observations).toBe(0);
  await tickFocusDigest(env, retryAt, client);
  expect(observations).toBe(1);
  expect(turns).toBe(1);
  expect(runState().status).toBe('done');
  expect(scalar('SELECT COUNT(*) AS n FROM focus_digest').n).toBe(1);
  expect(submitted).toHaveLength(1);
});

test('blocked 重观察不可用或无结果时更新 retry，秘书仍可建 job', async () => {
  await blockedRun();
  client.listItems = async () => { throw new FocusSwarmError('focus_swarm_unavailable'); };
  const retryAt = SLOT + LIMITS.focusDigestBlockedRetryMs;
  await tickFocusDigest(env, retryAt, client);
  expect(runState().status).toBe('blocked');
  expect(runState().last_error).toBe('focus_digest_observation_unavailable');
  expect(runState().retry_at).toBe(retryAt + LIMITS.focusDigestBlockedRetryMs);
  expect(runState().updated_at).toBe(retryAt);
  secretaryJob();
  db.exec("UPDATE focus_jobs SET status = 'waiting'");
  client.listItems = async () => ({ items: [], nextCursor: null });
  await tickFocusDigest(env, retryAt + LIMITS.focusDigestBlockedRetryMs, client);
  expect(runState().status).toBe('blocked');
  expect(runState().retry_at).toBe(retryAt + 2 * LIMITS.focusDigestBlockedRetryMs);
  expect(runState().updated_at).toBe(retryAt + LIMITS.focusDigestBlockedRetryMs);
  expect(submitted).toHaveLength(1);
});

test('blocked 按 slot_at 放弃，不被 updated_at/retry_at 延长，后续 slot 可执行', async () => {
  await blockedRun();
  const abandonAt = SLOT + LIMITS.focusDigestBlockedAbandonMs;
  db.prepare(`UPDATE focus_digest_runs SET updated_at = ?, retry_at = ?`).run(abandonAt - 1, abandonAt + 1);
  client.listItems = async () => { throw new Error('到期应先放弃，不查询远端'); };
  await tickFocusDigest(env, abandonAt, client);
  expect(runState().status).toBe('failed');
  expect(runState().last_error).toBe('focus_digest_outcome_abandoned');
  secretaryJob();
  db.exec("UPDATE focus_jobs SET status = 'completed'");
  const nextSlot = abandonAt + LIMITS.focusDigestSlotMs;
  message('r1', 2, nextSlot - 1000);
  await tickFocusDigest(env, nextSlot, client);
  expect(runState().status).toBe('running');
  expect(runState().slot_at).toBe(nextSlot);
  expect(submitted).toHaveLength(2);
  client.listItems = async () => ({ items: [{ type: 'message', role: 'assistant', phase: 'final_answer',
    status: 'completed', turn_id: 'turn', content: [{ type: 'output_text', text: answer }] }], nextCursor: null });
  await tickFocusDigest(env, nextSlot + 60_000, client);
  expect(runState().status).toBe('done');
});

test('暂停的 binding 仍会重观察 blocked 并最终按 slot 放弃', async () => {
  await blockedRun();
  db.exec("UPDATE focus_bindings SET status = 'paused', generation = generation + 1");
  const retryAt = SLOT + LIMITS.focusDigestBlockedRetryMs;
  await tickFocusDigest(env, retryAt, client);
  expect(runState().status).toBe('blocked');
  expect(runState().last_error).toBe('focus_digest_outcome_unknown');
  expect(runState().retry_at).toBe(retryAt + LIMITS.focusDigestBlockedRetryMs);
  await tickFocusDigest(env, SLOT + LIMITS.focusDigestBlockedAbandonMs, client);
  expect(runState().status).toBe('failed');
  expect(submitted).toHaveLength(1);
});

for (const status of ['running', 'blocked']) {
  for (const terminal of ['failed', 'done', 'skipped']) {
    test(`${status} finish 提交前变为 ${terminal} 时保留终态与错误，整个批次回滚`, async () => {
      await blockedRun();
      db.prepare('UPDATE focus_digest_runs SET status = ?').run(status);
      const retrieveTurn = client.retrieveTurn;
      client.retrieveTurn = async (...args) => {
        db.prepare('UPDATE focus_digest_runs SET status = ?, last_error = ?')
          .run(terminal, 'external_state_change');
        return retrieveTurn(...args);
      };
      const observeAt = SLOT + LIMITS.focusDigestBlockedRetryMs
        + (status === 'running' ? LIMITS.focusJobLeaseMs : 0);
      await tickFocusDigest(env, observeAt, client);
      expect(runState().status).toBe(terminal);
      expect(runState().last_error).toBe('external_state_change');
      expect(scalar('SELECT COUNT(*) AS n FROM focus_digest').n).toBe(0);
      expect(scalar("SELECT COUNT(*) AS n FROM events WHERE event_type = 'focus_updated'").n).toBe(0);
      expect(submitted).toHaveLength(1);
    });
  }
}

for (const branch of ['invalid', 'changed'] as const) {
  for (const terminal of ['done', 'failed']) {
    test(`${branch === 'invalid' ? '无效输出' : '来源变化'}确认前外部将 run 置为 ${terminal}，保留终态与 last_error`, async () => {
      message('r1', 1);
      await tickFocusDigest(env, SLOT, client);
      if (branch === 'invalid') {
        client.listItems = async () => ({ items: [{ type: 'message', role: 'assistant', phase: 'final_answer',
          status: 'completed', turn_id: 'turn',
          content: [{ type: 'output_text', text: `invalid focus_digest:owner:${SLOT}` }] }], nextCursor: null });
      }
      const retrieveTurn = client.retrieveTurn;
      client.retrieveTurn = async (...args) => {
        db.prepare('UPDATE focus_digest_runs SET status = ?, last_error = ?').run(terminal, 'external_state_change');
        if (branch === 'changed') db.exec("UPDATE rooms SET policy_revision = policy_revision + 1 WHERE room_id = 'r1'");
        return retrieveTurn(...args);
      };
      await tickFocusDigest(env, SLOT + 60_000, client);
      expect(runState().status).toBe(terminal);
      expect(runState().last_error).toBe('external_state_change');
      expect(scalar('SELECT COUNT(*) AS n FROM focus_digest').n).toBe(0);
      expect(scalar("SELECT COUNT(*) AS n FROM events WHERE event_type = 'focus_updated'").n).toBe(0);
      expect(submitted).toHaveLength(1);
    });
  }
}

for (const [terminal, error] of [
  ['failed', new Error('submit unavailable')],
  ['done', new FocusSwarmError('focus_swarm_unavailable', true)],
] as const) {
  test(`提交输入时外部将 run 置为 ${terminal} 后抛错，保留终态不写摘要`, async () => {
    message('r1', 1);
    let submitCalls = 0;
    client.submitInput = async () => {
      submitCalls++;
      db.prepare(`UPDATE focus_digest_runs SET status = ?, last_error = ?, retry_at = 1`)
        .run(terminal, 'external_state_change');
      throw error;
    };
    await tickFocusDigest(env, SLOT, client);
    expect(submitCalls).toBe(1);
    expect(runState().status).toBe(terminal);
    expect(runState().last_error).toBe('external_state_change');
    expect(runState().retry_at).toBe(1);
    expect(scalar('SELECT COUNT(*) AS n FROM focus_digest').n).toBe(0);
    expect(scalar("SELECT COUNT(*) AS n FROM events WHERE event_type = 'focus_updated'").n).toBe(0);
  });
}

test('focus_job_session_busy 触发器冲突保留 pending 并延后，不冒泡', async () => {
  message('r1', 1);
  // 注入锁竞争：模拟预检查后、获取 running 锁时触发真实错误分类。
  db.exec(`CREATE TRIGGER test_focus_job_busy BEFORE UPDATE OF status ON focus_digest_runs
    WHEN NEW.status = 'running' BEGIN SELECT RAISE(ABORT, 'focus_job_session_busy'); END;`);
  await expect(tickFocusDigest(env, SLOT, client)).resolves.toBeUndefined();
  expect(runState().status).toBe('pending');
  expect(runState().last_error).toBe('focus_digest_job_active');
  expect(runState().retry_at).toBe(SLOT + LIMITS.focusDigestRetryMs);
  expect(runState().attempt_count).toBe(0);
  expect(submitted).toHaveLength(0);
  db.exec('DROP TRIGGER test_focus_job_busy');
  await tickFocusDigest(env, SLOT + LIMITS.focusDigestRetryMs, client);
  expect(runState().status).toBe('running');
  expect(submitted).toHaveLength(1);
});

test('生成期间权限变化不落摘要，生成后失权也不返回旧摘要', async () => {
  message('r1', 1);
  await tickFocusDigest(env, SLOT, client);
  db.exec("UPDATE rooms SET policy_revision = policy_revision + 1 WHERE room_id = 'r1'");
  await tickFocusDigest(env, SLOT + 60_000, client);
  expect(runState().last_error).toBe('focus_digest_sources_changed');
  expect(scalar('SELECT COUNT(*) AS n FROM focus_digest').n).toBe(0);
  const slot = SLOT + LIMITS.focusDigestSlotMs;
  message('r1', 2, slot - 1000);
  await tickFocusDigest(env, slot, client);
  await tickFocusDigest(env, slot + 60_000, client);
  expect((await focusDigestList(d1, await principal())).items).toHaveLength(1);
  db.exec("UPDATE room_members SET member_generation = member_generation + 1 WHERE actor_id = 'owner'");
  expect((await focusDigestList(d1, await principal())).items).toHaveLength(0);
});

test('409 有限延后并复用提交键；不明网络结果仅阻塞摘要，不重复提交', async () => {
  message('r1', 1);
  const keys: string[] = [];
  client.submitInput = async (_session, _text, key) => {
    keys.push(key);
    throw new FocusSwarmError('focus_swarm_unavailable', true);
  };
  for (let i = 0; i <= LIMITS.focusDigestAttemptsMax; i++) {
    await tickFocusDigest(env, SLOT + i * LIMITS.focusDigestRetryMs, client);
  }
  expect(keys).toHaveLength(LIMITS.focusDigestAttemptsMax);
  expect(new Set(keys).size).toBe(1);
  expect(runState().status).toBe('failed');
  client.submitInput = async () => { throw new FocusSwarmError('focus_swarm_unavailable'); };
  message('r1', 2, SLOT + LIMITS.focusDigestSlotMs - 1000);
  await tickFocusDigest(env, SLOT + LIMITS.focusDigestSlotMs, client);
  expect(runState().status).toBe('blocked');
});

test('无回执重启/结果超时固定分类且不重复提交；错误输出不写摘要', async () => {
  message('r1', 1);
  await tickFocusDigest(env, SLOT, client);
  db.exec('UPDATE focus_digest_runs SET input_id = NULL');
  await tickFocusDigest({ DB: d1 } as Env, SLOT + 60_000, client);
  expect(runState().last_error).toBe('focus_digest_outcome_unknown');
  expect(runState().status).toBe('blocked');
  expect(submitted).toHaveLength(1);
  db.exec('DELETE FROM focus_digest_runs');
  await tickFocusDigest(env, SLOT, client);
  answer = JSON.stringify({ digest_key: submitted.at(-1), items: [
    { room_id: 'r1', progress: '行一\n行二' },
  ] });
  await tickFocusDigest(env, SLOT + 60_000, client);
  expect(runState().last_error).toBe('focus_digest_output_invalid');
  expect(runState().status).toBe('failed');
  expect(scalar('SELECT COUNT(*) AS n FROM focus_digest').n).toBe(0);
  db.exec('DELETE FROM focus_digest_runs');
  await tickFocusDigest(env, SLOT, client);
  client.listItems = async () => ({ items: [], nextCursor: null });
  await tickFocusDigest(env, SLOT + LIMITS.focusJobLeaseMs, client);
  expect(runState().last_error).toBe('focus_digest_output_timeout');
  expect(runState().status).toBe('blocked');
});

test('来源撤回隐藏旧摘要，不存原消息或跨 owner 通知', async () => {
  message('r1', 1);
  await tickFocusDigest(env, SLOT, client);
  await tickFocusDigest(env, SLOT + 60_000, client);
  expect(JSON.stringify(scalar('SELECT * FROM focus_digest'))).not.toContain('进度输入');
  expect(String(runState().sources_json)).not.toContain('进度输入');
  expect(scalar("SELECT COUNT(*) AS n FROM events WHERE scope_kind = 'actor' AND scope_id = 'owner' AND event_type = 'focus_updated'").n).toBe(1);
  expect(scalar("SELECT COUNT(*) AS n FROM events WHERE scope_id = 'other'").n).toBe(0);
  db.exec("UPDATE messages SET body = '', body_bytes = 0");
  expect((await focusDigestList(d1, await principal())).items).toHaveLength(0);
});

test('输出仅接收当前 slot 的单行短摘要，超长/重复房间拒绝', () => {
  expect(parseDigestAnswer('{"digest_key":"old","items":[]}', 'current')).toBeNull();
  expect(parseDigestAnswer(JSON.stringify({ digest_key: 'k', items: [
    { room_id: 'r', progress: '一\n二' },
  ] }), 'k')).toBeNull();
  expect(parseDigestAnswer(JSON.stringify({ digest_key: 'k', items: [
    { room_id: 'r', progress: '长'.repeat(LIMITS.focusDigestProgressChars + 1) },
  ] }), 'k')).toBeNull();
  expect(parseDigestAnswer(JSON.stringify({ digest_key: 'k', items: [
    { room_id: 'r', progress: '进展' }, { room_id: 'r', progress: '重复' },
  ] }), 'k')).toBeNull();
});
