CREATE TABLE IF NOT EXISTS habit_shares (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  invite TEXT UNIQUE,
  guest TEXT UNIQUE,
  created INTEGER NOT NULL,
  host_summary TEXT,
  guest_summary TEXT,
  guest_at INTEGER NOT NULL DEFAULT 0
);
