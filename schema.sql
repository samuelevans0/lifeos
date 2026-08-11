CREATE TABLE vault (
  id                        INTEGER PRIMARY KEY CHECK (id = 1),
  kdf_salt                  BLOB    NOT NULL,
  kdf_iterations            INTEGER NOT NULL,
  auth_hash                 BLOB    NOT NULL,
  auth_salt                 BLOB    NOT NULL,
  recovery_auth_hash        BLOB    NOT NULL,
  wrapped_dek_pw            BLOB    NOT NULL,
  wrapped_dek_pw_iv         BLOB    NOT NULL,
  recovery_salt             BLOB    NOT NULL,
  wrapped_dek_recovery      BLOB    NOT NULL,
  wrapped_dek_recovery_iv   BLOB    NOT NULL,
  verifier                  BLOB    NOT NULL,
  verifier_iv               BLOB    NOT NULL,
  created_at                INTEGER NOT NULL
);

CREATE TABLE records (
  id          TEXT    PRIMARY KEY,
  type        TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL,
  device_id   TEXT    NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0,
  iv          BLOB    NOT NULL,
  ciphertext  BLOB    NOT NULL
);

CREATE INDEX idx_records_updated ON records(updated_at);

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
  debrief_time    TEXT    NOT NULL DEFAULT '09:00',   -- PLAINTEXT, see note
  debrief_enabled INTEGER NOT NULL DEFAULT 1,          -- PLAINTEXT, see note
  timezone        TEXT    NOT NULL DEFAULT 'America/New_York',
  last_sent_at    INTEGER,
  last_result     TEXT
);
