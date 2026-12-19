CREATE TABLE event_certificates (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  token TEXT NOT NULL UNIQUE,
  holder_name TEXT NOT NULL,
  event_name TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  issued_at INTEGER NOT NULL DEFAULT (unixepoch()),
  revoked_at INTEGER,
  PRIMARY KEY(event_id,user_id)
);
