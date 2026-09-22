-- AI-originated sending stays opt-in even when the MCP connector has a
-- mail.write OAuth grant. Existing owners get the safe default (off).
ALTER TABLE mail_settings ADD COLUMN ai_send_enabled INTEGER NOT NULL DEFAULT 0;
