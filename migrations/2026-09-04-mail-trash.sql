-- Keep deleted mail recoverable. This is additive and idempotent so it is
-- safe for the live D1 database whether or not earlier Mail migrations have
-- already run.
INSERT INTO mail_folders (id, name, is_system, sort_order, created_at)
  SELECT 'trash', 'Trash', 1, 3, strftime('%s','now')
  WHERE NOT EXISTS (SELECT 1 FROM mail_folders WHERE id = 'trash');
