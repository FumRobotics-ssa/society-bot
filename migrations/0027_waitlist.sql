CREATE TABLE event_waitlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','offered','accepted','expired','withdrawn')),
  offered_until INTEGER
);
CREATE UNIQUE INDEX waitlist_one_active_user ON event_waitlist(event_id,user_id) WHERE status IN ('waiting','offered');
CREATE UNIQUE INDEX waitlist_one_offer ON event_waitlist(event_id) WHERE status='offered';
CREATE TRIGGER waitlist_queue_priority BEFORE INSERT ON orders
WHEN NEW.status IN ('approved','reserved','pending')
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM events e WHERE e.id=NEW.event_id AND e.is_paid=0 AND e.team_registration=0 AND e.pricing_mode='fixed'
      AND NOT EXISTS(SELECT 1 FROM event_waitlist a WHERE a.event_id=e.id AND a.status='offered' AND a.offered_until>unixepoch())
      AND NEW.user_id<>(
        SELECT w.user_id FROM event_waitlist w JOIN users u ON u.id=w.user_id
        WHERE w.event_id=e.id AND w.status='waiting' AND u.is_deleted=0
          AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.event_id=e.id AND o.user_id=w.user_id AND (o.status='approved' OR (o.status IN ('reserved','pending') AND o.expires_at>unixepoch())))
        ORDER BY w.id LIMIT 1)
      AND NEW.quantity+1+(SELECT COALESCE(SUM(quantity),0) FROM orders
        WHERE event_id=e.id AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch())))>e.capacity
  ) THEN RAISE(ABORT,'EVENT_FULL') END;
END;
CREATE TRIGGER waitlist_hold_insert BEFORE INSERT ON orders
WHEN NEW.status IN ('approved','reserved','pending')
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM event_waitlist w WHERE w.event_id=NEW.event_id AND w.status='offered'
      AND w.offered_until>unixepoch() AND w.user_id<>NEW.user_id
      AND NEW.quantity+1+(SELECT COALESCE(SUM(quantity),0) FROM orders
        WHERE event_id=NEW.event_id AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch())))
      >(SELECT capacity FROM events WHERE id=NEW.event_id)
  ) THEN RAISE(ABORT,'EVENT_FULL') END;
END;
CREATE TRIGGER waitlist_capacity_update BEFORE UPDATE OF capacity ON events
WHEN NEW.capacity<OLD.capacity AND EXISTS(SELECT 1 FROM event_waitlist WHERE event_id=NEW.id AND status='offered' AND offered_until>unixepoch())
BEGIN
  SELECT CASE WHEN NEW.capacity<1+(SELECT COALESCE(SUM(quantity),0) FROM orders
    WHERE event_id=NEW.id AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch())))
  THEN RAISE(ABORT,'CAPACITY_BELOW_RESERVED') END;
END;
CREATE TRIGGER waitlist_consume AFTER INSERT ON orders
WHEN NEW.status='approved'
BEGIN
  UPDATE event_waitlist SET status='accepted' WHERE event_id=NEW.event_id AND user_id=NEW.user_id AND status IN ('waiting','offered');
END;
CREATE TRIGGER waitlist_hold_update BEFORE UPDATE OF status,quantity,event_id ON orders
WHEN NEW.status IN ('approved','reserved','pending')
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM event_waitlist w WHERE w.event_id=NEW.event_id AND w.status='offered'
      AND w.offered_until>unixepoch() AND w.user_id<>NEW.user_id
      AND NEW.quantity+1+(SELECT COALESCE(SUM(quantity),0) FROM orders
        WHERE event_id=NEW.event_id AND id<>OLD.id AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch())))
      >(SELECT capacity FROM events WHERE id=NEW.event_id)
  ) THEN RAISE(ABORT,'EVENT_FULL') END;
END;
