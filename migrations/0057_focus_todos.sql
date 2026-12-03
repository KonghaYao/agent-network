-- 移除最近关注及其与秘书作业的互斥闸门。
DROP TRIGGER focus_digest_session_lock;
DROP TRIGGER focus_digest_session_lock_update;
DROP TRIGGER focus_job_digest_lock;
DROP TABLE focus_digest;
DROP TABLE focus_digest_runs;

ALTER TABLE focus_items ADD COLUMN todos_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(todos_json));
-- 旧模型百分比不代表清单完成度，迁移时统一归零。
UPDATE focus_items SET progress = 0;
