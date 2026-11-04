-- D1 does not allow an explicit transaction in a migration file. Adding a
-- field is safe in place; manual-burn addresses use the app's far-future
-- marker so the existing NOT NULL expires_at constraint remains untouched.
ALTER TABLE tm_addresses ADD COLUMN description TEXT;
