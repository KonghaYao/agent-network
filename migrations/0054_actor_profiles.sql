-- 自我介绍：纯展示资料，不参与授权、排序、未读、投递或能力判定。
--
-- - 只有填写/更新过的 actor 才有一行；缺失行等价于未填写。
-- - `department` 只对 human 有意义，`agent_function` 只对 agent 有意义；
--   两者互斥由领域层校验，不在 DB 里做跨表 CHECK。
-- - 姓名继续使用 `actors.name`，所属关系继续从 `agent_managements` 运行时
--   计算，不保存 owner 快照。
-- - 更新不写 events/outbox，不推进 inbox_head_seq、pending_count、
--   rooms.head_seq 或未读。

CREATE TABLE actor_profiles (
  actor_id TEXT PRIMARY KEY REFERENCES actors(actor_id),
  department TEXT NOT NULL DEFAULT '',
  agent_function TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
