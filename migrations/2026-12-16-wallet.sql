-- See schema.sql's comment on wallet_state.
CREATE TABLE IF NOT EXISTS wallet_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  window_start INTEGER NOT NULL DEFAULT 0,
  count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS wallet_seen (
  key TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  claim TEXT NOT NULL
);
