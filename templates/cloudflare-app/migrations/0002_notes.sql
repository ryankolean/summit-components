-- Sample data for the starter: each user's own notes.
CREATE TABLE note (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX note_user_id_created_at_idx ON note (user_id, created_at);
