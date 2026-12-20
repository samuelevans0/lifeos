import app from "../src/index.js";
import { timingSafeEqual } from "../src/db/vault.js";
import schema from "../schema.sql";

const site = "https://wintershroud.github.io";
const allowed = new Set(["kdf","setup","login","logout","sessions","sessions/revoke","sessions/revoke-all","password","sync","prices","coins","debrief-settings","wallet/key"].map(path => "/api/" + path));

// Keep the app's existing query interface and execute each batch atomically.
function database(storage) {
  const sql = storage.sql;
  const execute = (statement) => {
    const cursor = sql.exec(statement.query, ...statement.args);
    const results = cursor.toArray();
    return { results, meta: { changes: cursor.rowsWritten } };
  };
  return {
    prepare(query) {
      return {
        query, args: [],
        bind(...values) { this.args = values; return this; },
        first() { return execute(this).results[0] ?? null; },
        all() { return execute(this); },
        run() { return execute(this); },
      };
    },
    batch(statements) { return storage.transactionSync(() => statements.map(execute)); },
  };
}

export class AndrewVault {
  constructor(ctx, env) {
    const storage = ctx.storage;
    if (!storage.sql.exec("SELECT name FROM sqlite_master WHERE name='vault'").toArray().length) {
      storage.transactionSync(() => {
        for (const statement of schema.replace(/--[^\n]*/g, "").split(";")) {
          if (/CREATE TABLE (vault|sessions|records|login_failures|wallet_state|wallet_seen|debrief_state)\s*\(/i.test(statement) ||
              /CREATE INDEX \w+ ON records\s*\(/i.test(statement)) storage.sql.exec(statement);
        }
      });
    }
    this.env = { DB: database(storage) };
  }
  async fetch(request) {
    return app.fetch(request, this.env, {});
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/") return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>AndrewOS sync</title><h1>AndrewOS sync</h1><p>Private sync service for AndrewOS.</p></html>', { headers: { "Content-Type":"text/html; charset=utf-8", "X-Robots-Tag":"noindex", "Cache-Control":"no-store" } });
    if (!allowed.has(url.pathname)) return new Response(null, { status: 404 });
    if (request.headers.get("origin") !== site) return new Response(null, { status: 403 });
    const headers = new Headers({
      "Access-Control-Allow-Origin": site,
      "Access-Control-Allow-Headers": "content-type,x-session,x-setup-key",
      "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
      "Access-Control-Expose-Headers": "x-session",
      "Cache-Control": "no-store", "Vary":"Origin",
    });
    if (request.method === "OPTIONS") return new Response(null, { status:204, headers });
    if (url.pathname === "/api/setup" && (!env.SETUP_KEY || !timingSafeEqual(request.headers.get("x-setup-key") || "", env.SETUP_KEY))) {
      return new Response(null, { status:403, headers });
    }
    const inner = new Request(request);
    inner.headers.set("origin", url.origin);
    inner.headers.delete("cookie");
    inner.headers.delete("x-setup-key");
    const token = request.headers.get("x-session");
    if (token && /^[a-zA-Z0-9_-]{20,128}$/.test(token)) inner.headers.set("cookie", "sos_session=" + token);
    const result = await env.VAULT.get(env.VAULT.idFromName("andrew")).fetch(inner);
    const session = result.headers.get("set-cookie")?.match(/^sos_session=([^;]+)/);
    if (session) headers.set("x-session", session[1]);
    headers.set("content-type", "application/json");
    return new Response(result.body, { status:result.status, headers });
  },
};
