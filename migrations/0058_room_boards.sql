-- 群看板是群资源；个人 Focus 表与权限保持不变。
CREATE TABLE room_boards (
  room_id TEXT PRIMARY KEY REFERENCES rooms(room_id),
  enabled_at INTEGER NOT NULL,
  message_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE room_board_items (
  item_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(room_id),
  title TEXT NOT NULL,
  column_key TEXT NOT NULL,
  todos_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(todos_json)),
  progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  summary TEXT NOT NULL DEFAULT '',
  next_step TEXT NOT NULL DEFAULT '',
  waiting_on TEXT,
  due_at INTEGER,
  due_text TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_room_board_items_room_column_updated
  ON room_board_items(room_id, column_key, updated_at);
CREATE TABLE room_board_evidence (
  item_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (item_id, message_id)
);
CREATE INDEX idx_room_board_evidence_room_message ON room_board_evidence(room_id, message_id);

DROP TABLE actor_room_monitors;

INSERT INTO room_boards(room_id, enabled_at, message_count, created_at, updated_at)
SELECT r.room_id, MAX(m.created_at), COUNT(*), MAX(m.created_at), MAX(m.created_at)
FROM rooms r JOIN messages m ON m.room_id = r.room_id
WHERE r.kind = 'group'
GROUP BY r.room_id HAVING COUNT(*) >= 10;

-- 内部房间秘书队列；会话归属于房间作业，不关联个人 Focus 绑定。
CREATE TABLE room_board_jobs (
  job_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES room_boards(room_id),
  source_actor_id TEXT NOT NULL REFERENCES actors(actor_id),
  member_generation INTEGER NOT NULL,
  policy_revision INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'submitted', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  attempt_ref TEXT NOT NULL UNIQUE,
  submission_key TEXT NOT NULL UNIQUE,
  provisioning_key TEXT NOT NULL UNIQUE,
  session_id TEXT,
  root_session_id TEXT,
  turn_id TEXT,
  input_id TEXT,
  lease_until INTEGER,
  retry_at INTEGER NOT NULL,
  last_error TEXT,
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  event_from_seq INTEGER NOT NULL,
  event_to_seq INTEGER NOT NULL,
  -- 派发后冻结 event_to_seq；新消息只推进待处理水位。
  pending_to_seq INTEGER NOT NULL CHECK (pending_to_seq >= event_to_seq),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_room_board_jobs_one_active ON room_board_jobs(room_id)
  WHERE status IN ('queued', 'submitted', 'running', 'waiting');
CREATE INDEX idx_room_board_jobs_due ON room_board_jobs(status, retry_at, lease_until);
CREATE INDEX idx_room_board_jobs_room_window ON room_board_jobs(room_id, event_to_seq);
-- 同一代次的远端幂等键和授权引用不可变，轮换必须提升 generation。
CREATE TRIGGER room_board_jobs_attempt_immutable BEFORE UPDATE ON room_board_jobs
WHEN NEW.generation = OLD.generation AND
  (NEW.attempt_ref <> OLD.attempt_ref OR NEW.submission_key <> OLD.submission_key OR NEW.provisioning_key <> OLD.provisioning_key)
BEGIN SELECT RAISE(ABORT, 'room_board_attempt_immutable'); END;

-- 迁移回填的群只生成一个当前窗口；不重放停机期间的所有历史窗口。
INSERT INTO room_board_jobs(job_id, room_id, source_actor_id, member_generation, policy_revision,
  status, attempt_ref, submission_key, provisioning_key, retry_at,
  event_from_seq, event_to_seq, pending_to_seq, created_at, updated_at)
SELECT 'rbj_' || lower(hex(randomblob(16))), b.room_id, r.owner_id, u.member_generation, r.policy_revision,
  'queued', 'rba_' || lower(hex(randomblob(16))), lower(hex(randomblob(24))), lower(hex(randomblob(24))), 0,
  0, MAX(m.created_seq), MAX(m.created_seq), b.created_at, b.updated_at
FROM room_boards b JOIN rooms r ON r.room_id = b.room_id
JOIN room_members u ON u.room_id = r.room_id AND u.actor_id = r.owner_id AND u.status = 'active'
JOIN messages m ON m.room_id = b.room_id
WHERE r.kind = 'group' AND r.dissolved_at IS NULL GROUP BY b.room_id;
