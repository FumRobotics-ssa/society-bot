CREATE TABLE event_registration_backups (
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  enabled_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER queue_event_registration_backup_on_insert
AFTER INSERT ON orders
WHEN NEW.status='approved'
  AND EXISTS (SELECT 1 FROM event_registration_backups WHERE event_id=NEW.event_id)
BEGIN
  INSERT INTO outbox(id,method,payload,dedupe_key)
  VALUES ('event-registration-backup:' || NEW.id,'sendDocument',json_object('event_id',NEW.event_id),
    'event-registration-backup:' || NEW.id)
  ON CONFLICT(dedupe_key) DO NOTHING;
END;

CREATE TRIGGER queue_event_registration_backup_on_approval
AFTER UPDATE OF status ON orders
WHEN NEW.status='approved' AND OLD.status<>'approved'
  AND EXISTS (SELECT 1 FROM event_registration_backups WHERE event_id=NEW.event_id)
BEGIN
  INSERT INTO outbox(id,method,payload,dedupe_key)
  VALUES ('event-registration-backup:' || NEW.id,'sendDocument',json_object('event_id',NEW.event_id),
    'event-registration-backup:' || NEW.id)
  ON CONFLICT(dedupe_key) DO NOTHING;
END;
