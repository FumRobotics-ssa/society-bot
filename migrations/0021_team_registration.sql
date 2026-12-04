ALTER TABLE events ADD COLUMN team_registration INTEGER NOT NULL DEFAULT 0 CHECK (team_registration IN (0,1));
ALTER TABLE events ADD COLUMN team_min_members INTEGER NOT NULL DEFAULT 1 CHECK (team_min_members BETWEEN 1 AND 3);
ALTER TABLE orders ADD COLUMN team_registration INTEGER NOT NULL DEFAULT 0 CHECK (team_registration IN (0,1));
ALTER TABLE orders ADD COLUMN receipt_prompt_id INTEGER;

CREATE TABLE team_registrations (
  id TEXT PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id),
  captain_id INTEGER NOT NULL REFERENCES users(id),
  order_id TEXT UNIQUE REFERENCES orders(id),
  name TEXT NOT NULL DEFAULT '',
  members_json TEXT NOT NULL CHECK (json_valid(members_json) AND json_array_length(members_json) BETWEEN 1 AND 3),
  members_ready INTEGER NOT NULL DEFAULT 0 CHECK (members_ready IN (0,1)),
  document_file_id TEXT NOT NULL DEFAULT '',
  document_name TEXT NOT NULL DEFAULT '',
  document_prompt_id INTEGER,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX team_open_draft ON team_registrations(event_id,captain_id) WHERE order_id IS NULL;
CREATE INDEX team_captain_drafts ON team_registrations(captain_id,updated_at) WHERE order_id IS NULL;
CREATE UNIQUE INDEX team_document_prompt ON team_registrations(captain_id,document_prompt_id) WHERE document_prompt_id IS NOT NULL;
CREATE UNIQUE INDEX team_receipt_prompt ON orders(user_id,receipt_prompt_id) WHERE receipt_prompt_id IS NOT NULL;
CREATE INDEX team_orders_captain ON orders(event_id,user_id,status,expires_at) WHERE team_registration=1;

CREATE TRIGGER team_order_insert BEFORE INSERT ON orders
WHEN NEW.team_registration=1 AND (NEW.status='approved' OR (NEW.status IN ('reserved','pending') AND NEW.expires_at>unixepoch()))
AND EXISTS (
  SELECT 1 FROM orders WHERE event_id=NEW.event_id AND user_id=NEW.user_id AND team_registration=1
    AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch()))
)
BEGIN
  SELECT RAISE(ABORT,'TEAM_EXISTS');
END;

CREATE TRIGGER team_order_restore BEFORE UPDATE OF status ON orders
WHEN NEW.team_registration=1 AND NEW.status='approved' AND OLD.status<>'approved' AND EXISTS (
  SELECT 1 FROM orders WHERE event_id=NEW.event_id AND user_id=NEW.user_id AND team_registration=1 AND id<>NEW.id
    AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch()))
)
BEGIN
  SELECT RAISE(ABORT,'TEAM_EXISTS');
END;

CREATE TRIGGER team_event_mode_lock BEFORE UPDATE OF team_registration,team_min_members ON events
WHEN (NEW.team_registration<>OLD.team_registration OR NEW.team_min_members<>OLD.team_min_members)
  AND EXISTS(SELECT 1 FROM orders WHERE event_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT,'TEAM_EVENT_LOCKED');
END;
