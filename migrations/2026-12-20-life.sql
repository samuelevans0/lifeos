CREATE TABLE IF NOT EXISTS life_accounts (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, claim TEXT, approved INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL, invite TEXT UNIQUE, enabled INTEGER NOT NULL DEFAULT 0, progress TEXT
);
CREATE TABLE IF NOT EXISTS life_friends (
 a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY(a,b), CHECK(a<b)
);
INSERT OR IGNORE INTO life_accounts(id,name,approved,created) VALUES ('samuel','Samuel',1,0),('andrew','Andrew',1,0);
INSERT OR IGNORE INTO life_friends(a,b)
 SELECT 'andrew','samuel' WHERE EXISTS(SELECT 1 FROM habit_shares WHERE guest IS NOT NULL AND lower(trim(name))='andrew');
