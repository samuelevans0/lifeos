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
-- The every-minute tick, the debrief and mail push all read one type
-- (`reminder`) with `WHERE type = ? AND deleted = 0`. Without this index each
-- of those calls scanned every record: 1.8M D1 rows read a day in 2026-12,
-- growing with the table, against an account-wide 5M/day free-tier cap.
CREATE INDEX idx_records_type ON records(type, deleted);

CREATE TABLE sessions (
  token       TEXT    PRIMARY KEY,
  device_id   TEXT    NOT NULL,
  label       TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  last_seen_at INTEGER,
  user_agent  TEXT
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
  last_cleared_day TEXT,
  last_result     TEXT,
  last_tick_at    INTEGER, -- heartbeat: written unconditionally on every
                            -- authenticated tick, separate from last_result
                            -- (which changes far less often). Proves a live
                            -- pinger is reaching the endpoint at all --
                            -- without it, a dead pinger and "nothing was
                            -- due today" are indistinguishable from outside.
  reminder_run_at INTEGER,  -- when the last reminder pass finished without error
  reminder_result TEXT      -- last reminder delivery: "sent:a/b", "partial:a/b", "failed:0/b"
);

-- UNUSED since 2026-11-25, when the calendar was removed. Kept so this file
-- still matches the live database; nothing reads or writes it now.
--
-- Phase 3. Plaintext columns, NOT a record, for the same reason debrief_state
-- exists: the Worker itself has to read this to fetch the feed, and
-- records.body is opaque to the server everywhere except src/debrief.js. A
-- record here would break that discipline outright.
--
-- Keyed by id rather than CHECK (id = 1) even though the API allows only one
-- feed today. A singleton constraint would have to be migrated away on a live
-- database the day a second feed is wanted; a spare primary key costs nothing.
CREATE TABLE calendar_feeds (
  id               TEXT    PRIMARY KEY,
  url              TEXT    NOT NULL,
  label            TEXT    NOT NULL DEFAULT 'Subscribed',
  etag             TEXT,
  last_modified    TEXT,
  events_json      TEXT    NOT NULL DEFAULT '[]',
  unsupported_json TEXT    NOT NULL DEFAULT '[]',
  expanded_from    TEXT,
  expanded_to      TEXT,
  event_count      INTEGER NOT NULL DEFAULT 0,
  skipped_count    INTEGER NOT NULL DEFAULT 0,
  -- Two timestamps, not one. "No events this week" and "404ing since Tuesday"
  -- are indistinguishable from the dashboard otherwise, which is the same
  -- failure the debrief's last_tick_at heartbeat exists to prevent.
  last_attempt_at  INTEGER,
  last_success_at  INTEGER,
  last_error       TEXT,
  created_at       INTEGER NOT NULL
);

-- Phase 4. Dedup for reminders. Without it a reminder re-fires on every tick
-- for the whole length of the grace window, which is ten of them.
--
-- One TEXT primary key rather than three columns, because every access is an
-- exact-match lookup and never a range scan over any one part of the key.
--
-- fire_at is when the reminder was DUE and sent_at is when a tick handled it.
-- They differ for a reminder the grace window suppressed, which is recorded
-- here as handled WITHOUT being delivered.
CREATE TABLE reminders_sent (
  key      TEXT    PRIMARY KEY,
  fire_at  INTEGER NOT NULL,
  sent_at  INTEGER NOT NULL
);
-- Pruning scans by age, so it gets the index rather than the primary key.
CREATE INDEX idx_reminders_sent_fire ON reminders_sent(fire_at);

-- Phase 5a. tm_-prefixed to sit alongside records/vault/sessions/
-- calendar_feeds without colliding. Server-owned data (arrives only via
-- /ingest), never synced through records/IndexedDB -- see the design doc §2.
CREATE TABLE tm_addresses (
  id           TEXT    PRIMARY KEY,
  local_part   TEXT    UNIQUE NOT NULL,
  label        TEXT,
  description  TEXT,
  auto_created INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  -- Unix seconds. When the sweep passes this moment, this address AND
  -- every message in it are deleted together -- see sweepTempmail below.
  -- Set at creation to created_at + (requested or default) hours, and
  -- freely rewritable afterward via PATCH /api/tempmail/addresses/:id.
  -- NULL means this address is kept until its owner burns it manually.
  expires_at   INTEGER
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

-- Phase 5b. mail_-prefixed to sit alongside tm_/records/vault/sessions/
-- calendar_feeds without colliding. Server-owned inbound data (arrives only
-- via /ingest/mail), reached through a direct API -- see the design doc §2.
-- mail_search is kept in sync EXPLICITLY in src/db/mail.js, not via SQL
-- triggers: tests/server/setup.js loads this file by naively splitting on
-- top-level ";", and a trigger body's internal semicolons would corrupt
-- that split. Explicit sync also keeps every write path directly testable.
CREATE TABLE mail_addresses (
  id          TEXT    PRIMARY KEY,
  local_part  TEXT    UNIQUE NOT NULL,
  label       TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE mail_folders (
  id          TEXT    PRIMARY KEY,
  parent_id   TEXT    REFERENCES mail_folders(id) ON DELETE SET NULL,
  name        TEXT    NOT NULL,
  is_system   INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
INSERT INTO mail_folders (id, name, is_system, sort_order, created_at)
  VALUES ('inbox', 'Inbox', 1, 0, strftime('%s','now'));
INSERT INTO mail_folders (id, name, is_system, sort_order, created_at)
  VALUES ('sent', 'Sent', 1, 1, strftime('%s','now'));
INSERT INTO mail_folders (id, name, is_system, sort_order, created_at)
  VALUES ('archive', 'Archive', 1, 2, strftime('%s','now'));
INSERT INTO mail_folders (id, name, is_system, sort_order, created_at)
  VALUES ('trash', 'Trash', 1, 3, strftime('%s','now'));

CREATE TABLE mail_threads (
  id               TEXT    PRIMARY KEY,
  subject          TEXT,
  folder_id        TEXT    NOT NULL REFERENCES mail_folders(id),
  thread_key       TEXT    UNIQUE NOT NULL,
  last_message_at  INTEGER NOT NULL,
  message_count    INTEGER NOT NULL DEFAULT 0,
  unread_count     INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX idx_mail_threads_folder ON mail_threads(folder_id, last_message_at DESC);

CREATE TABLE mail_messages (
  id               TEXT    PRIMARY KEY,
  thread_id        TEXT    NOT NULL REFERENCES mail_threads(id),
  address_id       TEXT    REFERENCES mail_addresses(id),
  direction        TEXT    NOT NULL CHECK (direction IN ('in','out')),
  from_addr        TEXT,
  from_name        TEXT,
  to_addrs         TEXT,
  cc_addrs         TEXT,
  bcc_addrs        TEXT,
  subject          TEXT,
  text_body        TEXT,
  html_body        TEXT,
  snippet          TEXT,
  message_id_hdr   TEXT,
  in_reply_to_hdr  TEXT,
  references_hdr   TEXT,
  has_attachments  INTEGER NOT NULL DEFAULT 0,
  r2_raw_key       TEXT,
  size_bytes       INTEGER,
  read_at          INTEGER,
  status           TEXT CHECK (status IN ('sending','sent','delivered','bounced','complained','failed')),
  resend_id        TEXT,
  error            TEXT,
  sent_at          INTEGER,
  scheduled_at     INTEGER,
  created_at       INTEGER NOT NULL
);
CREATE INDEX idx_mail_messages_thread     ON mail_messages(thread_id, created_at ASC);
CREATE INDEX idx_mail_messages_resend     ON mail_messages(resend_id);
CREATE INDEX idx_mail_messages_msgid      ON mail_messages(message_id_hdr);
CREATE INDEX idx_mail_messages_scheduled  ON mail_messages(scheduled_at) WHERE scheduled_at IS NOT NULL;
CREATE INDEX idx_mail_messages_out        ON mail_messages(created_at) WHERE direction = 'out';

CREATE VIRTUAL TABLE mail_search USING fts5(message_id UNINDEXED, subject, from_addr, from_name, text_body);

CREATE TABLE mail_attachments (
  id          TEXT    PRIMARY KEY,
  message_id  TEXT    NOT NULL REFERENCES mail_messages(id),
  filename    TEXT    NOT NULL,
  mime        TEXT    NOT NULL,
  size        INTEGER NOT NULL,
  r2_key      TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_mail_attachments_message ON mail_attachments(message_id);

CREATE TABLE mail_settings (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  badge_enabled INTEGER NOT NULL DEFAULT 0,
  reminder_enabled INTEGER NOT NULL DEFAULT 1,
  push_enabled  INTEGER NOT NULL DEFAULT 1,
  ai_send_enabled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE mail_push_subscriptions (
  id          TEXT    PRIMARY KEY,
  endpoint    TEXT    UNIQUE NOT NULL,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);

-- Connected Gmail and Outlook accounts. Provider tokens are AES-GCM sealed
-- with MAIL_OAUTH_ENC_KEY; the key is never stored in D1.
CREATE TABLE mail_connected_accounts (
  id                 TEXT PRIMARY KEY,
  provider           TEXT NOT NULL CHECK (provider IN ('gmail','outlook')),
  provider_user_id   TEXT NOT NULL,
  email              TEXT NOT NULL,
  refresh_token      TEXT NOT NULL,
  access_token       TEXT,
  access_expires_at  INTEGER,
  status             TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','reauthorize')),
  last_error         TEXT,
  last_synced_at     INTEGER,
  last_history_id    TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  UNIQUE(provider, provider_user_id)
);

CREATE TABLE mail_oauth_states (
  state_hash    TEXT PRIMARY KEY,
  provider      TEXT NOT NULL CHECK (provider IN ('gmail','outlook')),
  code_verifier TEXT NOT NULL,
  expires_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tm_burned_addresses (
  local_part TEXT PRIMARY KEY
);

CREATE TRIGGER IF NOT EXISTS tm_remember_burned_address
AFTER DELETE ON tm_addresses
BEGIN
  INSERT OR IGNORE INTO tm_burned_addresses (local_part) VALUES (OLD.local_part);
END;

-- Wrong-password count per client IP, so /api/login cannot be guessed at
-- without limit (src/api/auth.js). Rows older than the window are cleared on
-- the next failure.
CREATE TABLE login_failures (
  ip TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

-- Apple Pay purchases from an iPhone automation (src/api/wallet.js). The one
-- key is kept as its SHA-256; window_start and count cap its use per hour.
CREATE TABLE wallet_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  window_start INTEGER NOT NULL DEFAULT 0,
  count INTEGER NOT NULL DEFAULT 0
);

-- Purchases reported in the last minute, so one reported twice is kept once.
CREATE TABLE wallet_seen (
  key TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  claim TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mail_deleted_send_times (
  message_id TEXT PRIMARY KEY,
  sent_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_deleted_send_times ON mail_deleted_send_times(sent_at);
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

CREATE TABLE IF NOT EXISTS life_accounts (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, claim TEXT, approved INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL, invite TEXT UNIQUE, enabled INTEGER NOT NULL DEFAULT 0, progress TEXT
);
CREATE TABLE IF NOT EXISTS life_friends (
 a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY(a,b), CHECK(a<b)
);
-- The owner row is created by the Worker from OWNER_ACCOUNT / OWNER_NAME on
-- first use. Friend rows come from the approval flow.
CREATE TABLE IF NOT EXISTS mail_send_approvals (
  confirmation_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
