CREATE TABLE IF NOT EXISTS tm_burned_addresses (
  local_part TEXT PRIMARY KEY
);

CREATE TRIGGER IF NOT EXISTS tm_remember_burned_address
AFTER DELETE ON tm_addresses
BEGIN
  INSERT OR IGNORE INTO tm_burned_addresses (local_part) VALUES (OLD.local_part);
END;
