-- 秘书提交的卡片进度：0 表示未开始/不展示，人类只读。
-- 只加列，不新增表或索引；已有卡默认 0。
ALTER TABLE focus_items ADD COLUMN progress INTEGER NOT NULL DEFAULT 0
  CHECK (progress BETWEEN 0 AND 100);
