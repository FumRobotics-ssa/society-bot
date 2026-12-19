CREATE TABLE event_registration_forms (
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  fields_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE order_registration_answers (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  form_revision INTEGER NOT NULL,
  answers_json TEXT NOT NULL
);
