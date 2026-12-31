ALTER TABLE mail_folders ADD COLUMN parent_id TEXT REFERENCES mail_folders(id) ON DELETE SET NULL;
