CREATE TABLE IF NOT EXISTS mail_deleted_send_times (
  message_id TEXT PRIMARY KEY,
  sent_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_deleted_send_times ON mail_deleted_send_times(sent_at);
