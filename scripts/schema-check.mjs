// Fails when the live D1 database is missing a table, column or index that
// schema.sql declares, so a deploy cannot ship code ahead of its migration.
// Usage: node scripts/schema-check.mjs [database-name ...]
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (ship provides both).
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";

const QUERY = `SELECT m.type AS kind, m.name AS name, p.name AS col
  FROM sqlite_master m LEFT JOIN pragma_table_info(m.name) p ON m.type = 'table'
  WHERE m.type IN ('table','index') AND m.name NOT LIKE 'sqlite%' AND m.name NOT LIKE '\\_cf%' ESCAPE '\\'
    AND m.name NOT LIKE 'mail_search\\_%' ESCAPE '\\'`;

const key = (r) => (r.kind === "table" ? `column ${r.name}.${r.col}` : `index ${r.name}`);

const local = new DatabaseSync(":memory:");
local.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
const want = new Set(local.prepare(QUERY).all().map(key));

const databases = process.argv.slice(2);
if (!databases.length) databases.push("samuelos-db");
let missing = 0;
for (const db of databases) {
  // Run outside the repo: its wrangler.toml points the binding at a local id.
  const out = execFileSync("npx", ["-y", "wrangler@4", "d1", "execute", db, "--remote", "--json", "--command", QUERY],
    { cwd: tmpdir(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const have = new Set(JSON.parse(out)[0].results.map(key));
  const gaps = [...want].filter((k) => !have.has(k));
  for (const g of gaps) console.error(`${db}: missing ${g} (apply the migration in migrations/)`);
  missing += gaps.length;
  if (!gaps.length) console.log(`${db}: matches schema.sql (${want.size} columns and indexes)`);
}
process.exit(missing ? 1 : 0);
