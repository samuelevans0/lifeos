-- Cursor for background Gmail inbox notifications. Existing connections
-- establish a baseline on their next tick; old mail is never pushed in bulk.
ALTER TABLE mail_connected_accounts ADD COLUMN last_history_id TEXT;
