-- See schema.sql's comment on idx_records_type.
CREATE INDEX IF NOT EXISTS idx_records_type ON records(type, deleted);
