CREATE INDEX IF NOT EXISTS idx_mail_messages_out ON mail_messages(created_at) WHERE direction = 'out';
