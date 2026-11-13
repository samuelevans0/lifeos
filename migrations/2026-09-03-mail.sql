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
  push_enabled  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE mail_push_subscriptions (
  id          TEXT    PRIMARY KEY,
  endpoint    TEXT    UNIQUE NOT NULL,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
