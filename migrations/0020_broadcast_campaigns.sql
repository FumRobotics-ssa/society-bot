CREATE TABLE broadcast_campaigns (
  id TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL,
  message TEXT NOT NULL,
  audience_json TEXT NOT NULL,
  audience_label TEXT NOT NULL,
  scheduled_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  cancelled_at INTEGER,
  completed_at INTEGER,
  summary_json TEXT
);
CREATE INDEX broadcast_campaigns_recent ON broadcast_campaigns(created_at DESC,id DESC);

ALTER TABLE outbox ADD COLUMN campaign_id TEXT REFERENCES broadcast_campaigns(id);
CREATE INDEX outbox_campaign ON outbox(campaign_id,status) WHERE campaign_id IS NOT NULL;
CREATE INDEX outbox_cancelled_retention ON outbox(created_at) WHERE status='cancelled';
CREATE INDEX outbox_campaign_due ON outbox(available_at) WHERE campaign_id IS NOT NULL AND status IN ('pending','processing');
CREATE INDEX outbox_ordinary_active ON outbox(created_at) WHERE campaign_id IS NULL AND status IN ('pending','processing');
CREATE INDEX orders_confirmed_user_event ON orders(user_id,event_id) WHERE status='approved';

CREATE TRIGGER skip_cancelled_broadcast_jobs BEFORE INSERT ON outbox
WHEN NEW.campaign_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM broadcast_campaigns WHERE id=NEW.campaign_id AND cancelled_at IS NOT NULL
)
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER settle_broadcast_campaign AFTER UPDATE OF status ON outbox
WHEN NEW.campaign_id IS NOT NULL AND NEW.status IN ('sent','failed','cancelled') AND OLD.status<>NEW.status
  AND NOT EXISTS (SELECT 1 FROM outbox WHERE campaign_id=NEW.campaign_id AND status IN ('pending','processing'))
BEGIN
  UPDATE broadcast_campaigns SET completed_at=unixepoch(), summary_json=(
    SELECT json_object(
      'sent', COUNT(*) FILTER (WHERE method='sendMessage' AND status='sent'),
      'failed', COUNT(*) FILTER (WHERE method='sendMessage' AND status='failed'),
      'cancelled', COUNT(*) FILTER (WHERE method='sendMessage' AND status='cancelled'),
      'pending', 0,
      'processing', 0,
      'failed_pages', COUNT(*) FILTER (WHERE method='__broadcast' AND status='failed'))
    FROM outbox WHERE campaign_id=NEW.campaign_id
  ) WHERE id=NEW.campaign_id AND completed_at IS NULL;
END;
