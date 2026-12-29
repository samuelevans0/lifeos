CREATE TABLE IF NOT EXISTS mail_send_approvals (
  confirmation_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
