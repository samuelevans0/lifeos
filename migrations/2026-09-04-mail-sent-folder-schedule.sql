-- Adds the Sent system folder (new outbound threads were always landing in
-- Inbox alongside received mail -- resolveThread had no Sent to route them
-- to) and a scheduled_at column for scheduled send. D1 does not allow an
-- explicit transaction in a migration file; both statement groups below are
-- safe to run un-transacted (an INSERT and an ADD COLUMN, nothing that
-- spans a partial-failure window).
INSERT INTO mail_folders (id, name, is_system, sort_order, created_at)
  SELECT 'sent', 'Sent', 1, 1, strftime('%s','now')
  WHERE NOT EXISTS (SELECT 1 FROM mail_folders WHERE id = 'sent');
UPDATE mail_folders SET sort_order = 2 WHERE id = 'archive';

ALTER TABLE mail_messages ADD COLUMN scheduled_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_mail_messages_scheduled ON mail_messages(scheduled_at) WHERE scheduled_at IS NOT NULL;
