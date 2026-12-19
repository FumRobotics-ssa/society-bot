CREATE TABLE event_calls(
 event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),closes_at INTEGER NOT NULL,prompt TEXT NOT NULL
);
CREATE TABLE event_applications(
 id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL REFERENCES events(id),
 user_id INTEGER NOT NULL REFERENCES users(id),description TEXT NOT NULL,file_id TEXT,request_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN('submitted','accepted','rejected')),
 reviewed_by INTEGER,reviewed_at INTEGER,review_note TEXT NOT NULL DEFAULT '',
 UNIQUE(event_id,user_id)
);
