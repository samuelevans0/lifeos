-- Phase 5a (Temp Mail). Additive; records/vault/sessions/calendar_feeds/
-- reminders_sent are not touched.
--
-- This is a byte-for-byte copy of schema.sql's Phase 5a block (tm_addresses/
-- tm_messages/tm_settings), not a --file=schema.sql re-run: schema.sql
-- CREATE TABLEs the whole app (vault, records, sessions, ... ) with no
-- IF NOT EXISTS, so re-running the whole file against a database that
-- already has those tables collides. If schema.sql's tm_addresses/
-- tm_messages/tm_settings ever change, copy the change here too -- there is
-- no automated check that these stay in sync, the same manual-sync
-- obligation §13's migrations/2026-08-21-reminders.sql already carries.
CREATE TABLE tm_addresses (
  id           TEXT    PRIMARY KEY,
  local_part   TEXT    UNIQUE NOT NULL,
  label        TEXT,
  auto_created INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  -- Unix seconds. When the sweep passes this moment, this address AND
  -- every message in it are deleted together -- see sweepTempmail below.
  -- Set at creation to created_at + (requested or default) hours, and
  -- freely rewritable afterward via PATCH /api/tempmail/addresses/:id.
  expires_at   INTEGER NOT NULL
);

CREATE TABLE tm_messages (
  id                 TEXT    PRIMARY KEY,
  address_id         TEXT    NOT NULL REFERENCES tm_addresses(id),
  from_addr          TEXT,
  from_name          TEXT,
  to_addr            TEXT,
  subject            TEXT,
  text_body          TEXT,
  html_body          TEXT,
  snippet            TEXT,
  attachments_json   TEXT,
  size_bytes         INTEGER,
  read_at            INTEGER,
  -- Dedupes a relay retry (same ts+body -> same signature); see
  -- src/tempmail/ingest.js. NULL for any row not created through /ingest
  -- (test fixtures only) -- SQLite treats every NULL as distinct.
  ingest_signature   TEXT    UNIQUE,
  created_at         INTEGER NOT NULL
);
CREATE INDEX idx_tm_messages_created ON tm_messages(created_at DESC, id DESC);
CREATE INDEX idx_tm_messages_address ON tm_messages(address_id);

CREATE TABLE tm_settings (
  id                     INTEGER PRIMARY KEY CHECK (id = 1),
  -- Hours a NEW address gets when its creator doesn't request a custom
  -- value. Changing this never touches an address that already exists --
  -- each one owns its own expires_at from the moment it's created.
  default_expiry_hours   INTEGER NOT NULL DEFAULT 24,
  last_sweep_at          INTEGER  -- heartbeat only now; see sweepTempmail in
                                   -- src/db/tempmail.js, called from the tick
                                   -- handler in src/api/tick.js
);
