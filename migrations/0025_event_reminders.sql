CREATE TABLE event_reminders (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sent_for_start TEXT,
  PRIMARY KEY(event_id,user_id)
);
