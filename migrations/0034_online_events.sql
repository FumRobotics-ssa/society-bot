ALTER TABLE events ADD COLUMN attendance_mode TEXT NOT NULL DEFAULT 'in_person'
  CHECK (attendance_mode IN ('in_person','online') AND (attendance_mode='in_person' OR place_id IS NULL));

ALTER TABLE events ADD COLUMN meeting_url TEXT NOT NULL DEFAULT ''
  CHECK (meeting_url='' OR (attendance_mode='online' AND substr(meeting_url,1,8)='https://' AND length(meeting_url)<=2000));
