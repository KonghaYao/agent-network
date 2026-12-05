-- 0006 adds the file_refs foreign keys promised by 0003/0005. They live in a
-- later migration because a fresh database applies 0002 before those tables
-- exist; existing installations apply 0002 then 0006.

ALTER TABLE message_attachments
  ADD CONSTRAINT message_attachments_file_ref_fkey
  FOREIGN KEY (file_ref_id) REFERENCES file_refs (id);
CREATE INDEX message_attachments_file_ref_idx ON message_attachments (file_ref_id);

ALTER TABLE tasks
  ADD CONSTRAINT tasks_result_file_ref_fkey
  FOREIGN KEY (result_file_ref_id) REFERENCES file_refs (id);
CREATE INDEX tasks_result_file_ref_idx
  ON tasks (result_file_ref_id)
  WHERE result_file_ref_id IS NOT NULL;
