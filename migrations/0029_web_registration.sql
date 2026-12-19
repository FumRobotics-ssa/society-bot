CREATE TABLE web_registration_codes (
 token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),event_id INTEGER NOT NULL REFERENCES events(id),expires_at INTEGER NOT NULL
);
CREATE TABLE web_registration_sessions (
 token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),event_id INTEGER NOT NULL REFERENCES events(id),expires_at INTEGER NOT NULL
);
