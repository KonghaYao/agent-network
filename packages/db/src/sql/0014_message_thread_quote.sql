-- 0014 Message thread root/hop.
--
-- V1 keeps an explicit reply chain: an Agent reply continues the parent's
-- thread (`root_id = parent.root_id ?? parent.id`, `hop = parent.hop + 1`),
-- while a human reply starts a new round (`root_id = null`, `hop = 0`). The
-- quote itself is projected at read time from `reply_to_message_id`, so no
-- body copy is stored and a recall is visible immediately.

ALTER TABLE messages
  ADD COLUMN root_id uuid,
  ADD COLUMN hop integer NOT NULL DEFAULT 0;

ALTER TABLE messages
  ADD CONSTRAINT messages_root_same_room_fkey
    FOREIGN KEY (room_id, root_id) REFERENCES messages (room_id, id),
  ADD CONSTRAINT messages_hop_check CHECK (hop >= 0);

-- Thread lookups read one root's messages in room order.
CREATE INDEX messages_root_room_seq_idx
  ON messages (room_id, root_id, room_seq)
  WHERE root_id IS NOT NULL;
