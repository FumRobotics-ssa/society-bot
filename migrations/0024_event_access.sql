CREATE TABLE event_access (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL CHECK(user_id>0),
  role TEXT NOT NULL CHECK(role IN ('manager','checkin')),
  expires_at INTEGER NOT NULL,
  granted_by INTEGER NOT NULL,
  PRIMARY KEY(event_id,user_id)
);
CREATE INDEX event_access_user ON event_access(user_id,expires_at);
