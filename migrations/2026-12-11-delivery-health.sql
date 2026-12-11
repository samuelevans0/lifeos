-- See schema.sql's comment on reminder_run_at and reminder_result.
ALTER TABLE debrief_state ADD COLUMN reminder_run_at INTEGER;
ALTER TABLE debrief_state ADD COLUMN reminder_result TEXT;
