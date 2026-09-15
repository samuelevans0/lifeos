-- A sent daily debrief can be dismissed when its reminders are all clear or
-- when its day ends. Store the civil day already dismissed so the minute tick
-- retries a failed push but never sends the same close command indefinitely.
ALTER TABLE debrief_state ADD COLUMN last_cleared_day TEXT;
