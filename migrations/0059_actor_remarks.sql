-- 私有备注与标签：owner 对 target 的单向数据，target 永远不可见。
--
-- - 三张表都以 owner_actor_id 为第一过滤列；读取必须由 Bearer principal
--   推导 owner，不接受调用方传入 owner。
-- - 不写 actors、actor_profiles、contact_relations 或消息；不建立好友关系，
--   不改变拉黑、邀请与房间授权。
-- - 不写 events/outbox/inbox，不推进 pending_count、head_seq、last_read_seq。
-- - 迁移只新增表/索引，不触碰现有行；旧代码不读这些表，回滚应用时保留安全。

CREATE TABLE actor_remarks (
  owner_actor_id TEXT NOT NULL REFERENCES actors(actor_id),
  target_actor_id TEXT NOT NULL REFERENCES actors(actor_id),
  remark TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_actor_id, target_actor_id),
  CHECK (owner_actor_id <> target_actor_id),
  CHECK (length(remark) <= 64)
);

CREATE INDEX idx_actor_remarks_owner_updated
  ON actor_remarks(owner_actor_id, updated_at DESC, target_actor_id);

-- owner 自定义标签字典；同一 owner 下名称唯一。
CREATE TABLE actor_tags (
  tag_id TEXT PRIMARY KEY,
  owner_actor_id TEXT NOT NULL REFERENCES actors(actor_id),
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (owner_actor_id, name),
  CHECK (length(trim(name)) BETWEEN 1 AND 16)
);

CREATE INDEX idx_actor_tags_owner_name
  ON actor_tags(owner_actor_id, name);

-- 标签与目标的多对多链接；删除标签时由 FK 级联清理链接。
CREATE TABLE actor_tag_links (
  owner_actor_id TEXT NOT NULL REFERENCES actors(actor_id),
  tag_id TEXT NOT NULL REFERENCES actor_tags(tag_id) ON DELETE CASCADE,
  target_actor_id TEXT NOT NULL REFERENCES actors(actor_id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_actor_id, tag_id, target_actor_id)
);

CREATE INDEX idx_actor_tag_links_owner_target
  ON actor_tag_links(owner_actor_id, target_actor_id);
CREATE INDEX idx_actor_tag_links_tag
  ON actor_tag_links(tag_id);
