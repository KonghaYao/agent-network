-- 最近关注：正文只在请求内读取，不复制到摘要/运行记录。
CREATE TABLE focus_digest (
  digest_id TEXT PRIMARY KEY,
  owner_actor_id TEXT NOT NULL REFERENCES actors(actor_id),
  slot_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  window_end INTEGER NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(room_id),
  room_name TEXT NOT NULL,
  new_message_count INTEGER NOT NULL CHECK (new_message_count > 0),
  progress TEXT NOT NULL,
  source_from_seq INTEGER NOT NULL,
  source_to_seq INTEGER NOT NULL,
  policy_revision INTEGER NOT NULL,
  member_generation INTEGER NOT NULL,
  UNIQUE (owner_actor_id, slot_at, room_id)
);
CREATE INDEX idx_focus_digest_owner ON focus_digest(owner_actor_id, created_at DESC);

-- 独立轻量运行记录：slot 即使无消息/失败也持久去重；不进入秘书状态机。
-- 每个 owner 仅一行，旧 slot 不回补；摘要保留策略不会删除该水位。
CREATE TABLE focus_digest_runs (
  owner_actor_id TEXT PRIMARY KEY REFERENCES actors(actor_id),
  slot_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'skipped', 'failed', 'blocked')),
  generation INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL,
  input_id TEXT,
  -- 仅存房间/计数/权限版本，不存摘录；防止生成过程中权限变化后复用旧内容。
  sources_json TEXT NOT NULL DEFAULT '[]',
  last_error TEXT,
  updated_at INTEGER NOT NULL
);

-- 仅 running 与秘书作业互斥；blocked 只暂停摘要自身，重观察不写远端 session。
CREATE TRIGGER focus_digest_session_lock BEFORE INSERT ON focus_jobs
WHEN NEW.status IN ('queued', 'submitted', 'running', 'waiting')
 AND EXISTS (SELECT 1 FROM focus_digest_runs WHERE owner_actor_id = NEW.owner_actor_id AND status = 'running')
BEGIN
  SELECT RAISE(ABORT, 'focus_digest_session_busy');
END;
CREATE TRIGGER focus_digest_session_lock_update BEFORE UPDATE OF status ON focus_jobs
WHEN NEW.status IN ('queued', 'submitted', 'running', 'waiting')
 AND EXISTS (SELECT 1 FROM focus_digest_runs WHERE owner_actor_id = NEW.owner_actor_id AND status = 'running')
BEGIN
  SELECT RAISE(ABORT, 'focus_digest_session_busy');
END;
CREATE TRIGGER focus_job_digest_lock BEFORE UPDATE OF status ON focus_digest_runs
WHEN NEW.status = 'running'
 AND EXISTS (SELECT 1 FROM focus_jobs WHERE owner_actor_id = NEW.owner_actor_id AND status IN ('queued', 'submitted', 'running', 'waiting'))
BEGIN
  SELECT RAISE(ABORT, 'focus_job_session_busy');
END;
