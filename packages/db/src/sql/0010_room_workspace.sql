-- 0010 Room workspace: one ACD space per room, isolated from project libraries.
--
-- ACD grants are space-wide. A shared organization workspace would make every
-- chat attachment visible to every granted member, so each room owns exactly
-- one space and its grants are reconciled against active room memberships.

ALTER TABLE rooms
  ADD CONSTRAINT rooms_id_organization_key UNIQUE (id, organization_id);

ALTER TABLE file_spaces
  ADD COLUMN room_id uuid;

ALTER TABLE file_spaces
  DROP CONSTRAINT file_spaces_purpose_check;

ALTER TABLE file_spaces
  ADD CONSTRAINT file_spaces_purpose_check
  CHECK (purpose IN ('library', 'workspace', 'room'));

-- A room space belongs to exactly one room and no project; a library belongs
-- to exactly one project and no room. The organization reference is composite
-- so a room space can never cross organizations.
ALTER TABLE file_spaces
  ADD CONSTRAINT file_spaces_room_purpose_check
  CHECK ((purpose = 'room') = (room_id IS NOT NULL));

ALTER TABLE file_spaces
  ADD CONSTRAINT file_spaces_room_organization_fkey
  FOREIGN KEY (room_id, organization_id)
  REFERENCES rooms (id, organization_id);

ALTER TABLE file_spaces
  ADD CONSTRAINT file_spaces_room_template_check
  CHECK (purpose <> 'room' OR cardinality(template) = 0);

CREATE UNIQUE INDEX file_spaces_room_key
  ON file_spaces (room_id)
  WHERE purpose = 'room';
