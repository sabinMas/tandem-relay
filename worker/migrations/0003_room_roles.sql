-- Human room roles gain "manager" (can invite, remove members and pick the manager agent, but cannot
-- change owners or transfer the room), and rooms get an autonomy ceiling that only the owner sets.
-- SQLite cannot widen a CHECK in place, so room_members is rebuilt.
CREATE TABLE room_members_new (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'member', 'observer')),
  joined_at TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
INSERT INTO room_members_new (room_id, user_id, role, joined_at) SELECT room_id, user_id, role, joined_at FROM room_members;
DROP TABLE room_members;
ALTER TABLE room_members_new RENAME TO room_members;
CREATE INDEX room_members_user ON room_members(user_id);

ALTER TABLE rooms ADD COLUMN max_autonomy INTEGER NOT NULL DEFAULT 1 CHECK (max_autonomy BETWEEN 0 AND 3);
