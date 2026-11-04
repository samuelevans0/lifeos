-- Phase 4. Applied to live D1 2026-08-21. Additive; `records` untouched.
CREATE TABLE reminders_sent (
  key      TEXT    PRIMARY KEY,
  fire_at  INTEGER NOT NULL,
  sent_at  INTEGER NOT NULL
);
CREATE INDEX idx_reminders_sent_fire ON reminders_sent(fire_at);
