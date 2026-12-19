ALTER TABLE event_waitlist ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1 CHECK(quantity BETWEEN 1 AND 100);
DROP TRIGGER waitlist_queue_priority;
DROP TRIGGER waitlist_hold_insert;
DROP TRIGGER waitlist_hold_update;
DROP TRIGGER waitlist_capacity_update;
DROP TRIGGER waitlist_consume;
CREATE TRIGGER waitlist_queue_priority BEFORE INSERT ON orders
WHEN NEW.status IN ('approved','reserved','pending')
BEGIN
 SELECT CASE WHEN EXISTS(
   SELECT 1 FROM events e JOIN event_waitlist w ON w.id=(
     SELECT MIN(a.id) FROM event_waitlist a JOIN users u ON u.id=a.user_id WHERE a.event_id=e.id AND a.status='waiting' AND u.is_deleted=0
     AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.event_id=e.id AND o.user_id=a.user_id AND (o.status='approved' OR (o.status IN ('reserved','pending') AND o.expires_at>unixepoch())))
   )
   WHERE e.id=NEW.event_id AND w.user_id<>NEW.user_id
   AND NOT EXISTS(SELECT 1 FROM event_waitlist a WHERE a.event_id=e.id AND a.status='offered' AND a.offered_until>unixepoch())
   AND NEW.quantity+w.quantity+(SELECT COALESCE(SUM(quantity),0) FROM orders WHERE event_id=e.id AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch())))>e.capacity
 ) THEN RAISE(ABORT,'EVENT_FULL') END;
END;
CREATE TRIGGER waitlist_hold_insert BEFORE INSERT ON orders
WHEN NEW.status IN ('approved','reserved','pending')
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM event_waitlist w WHERE w.event_id=NEW.event_id AND w.status='offered'
   AND w.offered_until>unixepoch() AND w.user_id<>NEW.user_id
   AND NEW.quantity+w.quantity+(SELECT COALESCE(SUM(quantity),0) FROM orders WHERE event_id=NEW.event_id AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch())))>(SELECT capacity FROM events WHERE id=NEW.event_id))
 THEN RAISE(ABORT,'EVENT_FULL') END;
END;
CREATE TRIGGER waitlist_hold_update BEFORE UPDATE OF status,quantity,event_id ON orders
WHEN NEW.status IN ('approved','reserved','pending')
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM event_waitlist w WHERE w.event_id=NEW.event_id AND w.status='offered'
   AND w.offered_until>unixepoch() AND w.user_id<>NEW.user_id
   AND NEW.quantity+w.quantity+(SELECT COALESCE(SUM(quantity),0) FROM orders WHERE event_id=NEW.event_id AND id<>OLD.id AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch())))>(SELECT capacity FROM events WHERE id=NEW.event_id))
 THEN RAISE(ABORT,'EVENT_FULL') END;
END;
CREATE TRIGGER waitlist_capacity_update BEFORE UPDATE OF capacity ON events
WHEN NEW.capacity<OLD.capacity
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM event_waitlist w WHERE w.event_id=NEW.id AND w.status='offered' AND w.offered_until>unixepoch()
   AND NEW.capacity<w.quantity+(SELECT COALESCE(SUM(quantity),0) FROM orders WHERE event_id=NEW.id AND (status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch()))))
 THEN RAISE(ABORT,'CAPACITY_BELOW_RESERVED') END;
END;
CREATE TRIGGER waitlist_consume AFTER INSERT ON orders
WHEN NEW.status IN ('approved','reserved')
BEGIN
 UPDATE event_waitlist SET status='accepted' WHERE event_id=NEW.event_id AND user_id=NEW.user_id AND status IN ('waiting','offered');
END;
CREATE TRIGGER waitlist_consume_approval AFTER UPDATE OF status ON orders
WHEN NEW.status='approved' AND OLD.status<>'approved'
BEGIN
 UPDATE event_waitlist SET status='accepted' WHERE event_id=NEW.event_id AND user_id=NEW.user_id AND status IN ('waiting','offered');
END;
