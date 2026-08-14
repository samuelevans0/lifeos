CREATE TABLE vault (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash   TEXT    NOT NULL,
  password_salt   TEXT    NOT NULL,
  kdf_salt        TEXT    NOT NULL,
  kdf_iterations  INTEGER NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE TABLE records (
  id          TEXT    PRIMARY KEY,   -- client-generated UUIDv7
  type        TEXT    NOT NULL,      -- task | habit | habit_entry | habit_pause | project | settings
  updated_at  INTEGER NOT NULL,      -- ms epoch, client clock
  device_id   TEXT    NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0,
  body        TEXT    NOT NULL       -- JSON. OPAQUE to the server except src/debrief.js
);
-- Compound, and deliberately not a bare (updated_at). The sync cursor is the
-- pair (updated_at, id) -- see src/db/records.js's since():
--   WHERE updated_at > ? OR (updated_at = ? AND id > ?)
--   ORDER BY updated_at ASC, id ASC
-- so this index satisfies both the seek and the sort. Without it SQLite still
-- returns correct rows (ORDER BY guarantees that regardless of indexes) but
-- must sort each tie group -- exactly the case the compound cursor exists for,
-- since a backup restore stamps every row it writes with one Date.now().
-- Replaces the old single-column idx_records_updated rather than joining it:
-- updated_at is this index's leftmost column, so every query the old one
-- served is served here too, and carrying both would cost writes for nothing.
CREATE INDEX idx_records_updated_id ON records(updated_at, id);

CREATE TABLE sessions (
  token       TEXT    PRIMARY KEY,
  device_id   TEXT    NOT NULL,
  label       TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE push_subscriptions (
  id          TEXT    PRIMARY KEY,
  endpoint    TEXT    NOT NULL UNIQUE,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE debrief_state (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  debrief_time    TEXT    NOT NULL DEFAULT '09:00',
  debrief_enabled INTEGER NOT NULL DEFAULT 1,
  timezone        TEXT    NOT NULL DEFAULT 'America/New_York',
  last_sent_at    INTEGER,
  last_result     TEXT,
  last_tick_at    INTEGER  -- heartbeat: written unconditionally on every
                            -- authenticated tick, separate from last_result
                            -- (which changes far less often). Proves a live
                            -- pinger is reaching the endpoint at all --
                            -- without it, a dead pinger and "nothing was
                            -- due today" are indistinguishable from outside.
);
