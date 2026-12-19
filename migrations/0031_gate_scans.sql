CREATE TABLE gate_scans(
 id TEXT PRIMARY KEY,event_id INTEGER NOT NULL REFERENCES events(id),ticket_id TEXT NOT NULL REFERENCES tickets(id),
 actor_id INTEGER NOT NULL,gate TEXT NOT NULL,observed_at INTEGER NOT NULL,received_at INTEGER NOT NULL DEFAULT (unixepoch()),
 result TEXT NOT NULL CHECK(result IN('accepted','duplicate','invalid'))
);
CREATE INDEX gate_scans_event ON gate_scans(event_id,received_at);
