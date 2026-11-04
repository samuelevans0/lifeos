import { env } from "cloudflare:test";
import { beforeAll } from "vitest";
import sql from "../../schema.sql?raw";

// Line comments are stripped BEFORE splitting on ";". Without this, a
// semicolon inside a prose comment -- ordinary English punctuation -- becomes
// a fake statement boundary, and the leading half of the split is
// comments-only, which D1 rejects with "SQL code did not contain a
// statement". That fails EVERY server test at once, from a change to a
// comment, with an error that names neither the file nor the line.
// Safe here because no string literal in schema.sql contains "--".
beforeAll(async () => {
  const stripped = sql
    .split("\n")
    .map((line) => {
      const at = line.indexOf("--");
      return at === -1 ? line : line.slice(0, at);
    })
    .join("\n");

  const trigger = stripped.match(/CREATE TRIGGER[\s\S]*?END;/)?.[0];
  const tables = trigger ? stripped.replace(trigger, "") : stripped;
  for (const stmt of tables.split(";")) {
    const trimmed = stmt.trim();
    if (trimmed) await env.DB.prepare(trimmed).run();
  }
  if (trigger) await env.DB.prepare(trigger).run();
});
