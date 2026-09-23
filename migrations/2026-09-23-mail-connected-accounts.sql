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
