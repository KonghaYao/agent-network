-- 投递 claim 拆分为 interactive / standard 两条 lane，避免长任务饿死人类消息。
--
-- - 来源消息的发送者 actor 为 human → interactive；其他（Agent、系统或缺失
--   发送者）→ standard。人类消息进入独立 lane 后可立即 claim，不再等待
--   standard 长任务释放。
-- - 每个 Agent 在每个 lane 仍最多一条 claimed；同 lane 串行，不同 lane 可并存。
-- - 旧索引只按 recipient_id 去重，重建为 (recipient_id, claim_lane)；仍是只约束
--   claimed 的部分唯一索引，pending/completed/failed/cancelled 不受影响。
-- - 存量回填只读 messages/actors，不改 state、attempt、claim_id、时间戳或
--   pending_count；迁移不写 events/outbox，也不产生用户可见消息。
-- - 应用回滚时旧代码只读既有列，新增列与默认值保留即可，不需要先 drop 索引。

ALTER TABLE deliveries
  ADD COLUMN claim_lane TEXT NOT NULL DEFAULT 'standard'
  CHECK (claim_lane IN ('standard', 'interactive'));

UPDATE deliveries
   SET claim_lane = 'interactive'
 WHERE EXISTS (
   SELECT 1
     FROM messages m
     JOIN actors a ON a.actor_id = m.sender_id
    WHERE m.message_id = deliveries.message_id
      AND a.kind = 'human'
 );

DROP INDEX idx_deliveries_one_claimed;

CREATE UNIQUE INDEX idx_deliveries_one_claimed
  ON deliveries(recipient_id, claim_lane)
  WHERE state = 'claimed';
