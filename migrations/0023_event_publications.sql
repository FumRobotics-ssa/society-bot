CREATE TABLE event_publications (
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE CHECK(length(slug)=32 AND slug NOT GLOB '*[^0-9a-f]*'),
  published INTEGER NOT NULL CHECK(published IN (0,1)),
  summary TEXT NOT NULL CHECK(length(summary)<=1000)
);
