# SamuelOS Phase 5a — Tempmail Absorption Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn on SamuelOS's disabled "Temp Mail" dock tile, backed by a real
port of the standalone Tempmail app (throwaway email addresses at
`@374585.xyz`, inbox, sanitized message view, 30-day retention).

**Architecture:** Server-owned data (addresses/messages arrive only via a
signed `/ingest` POST from the existing relay Worker) gets its own D1 tables
and a direct, session-gated REST API — deliberately NOT routed through
SamuelOS's local-first `records`/IndexedDB/sync spine, because nothing about
temp mail is client-created or needs offline merge. The retention sweep rides
the existing `/api/tick` cron pinger instead of Tempmail's old
traffic-piggyback hack.

**Tech Stack:** Cloudflare Pages (advanced mode) + D1, `postal-mime` for MIME
parsing, `HTMLRewriter` (Workers-native, no dependency) for HTML sanitizing,
vanilla DOM on the client (no framework, matching the rest of SamuelOS).

**Spec:** `docs/superpowers/specs/2026-09-01-samuelos-phase-5-tempmail-design.md`

## Global Constraints

- No jsdom, no DOM test environment — pure logic gets direct unit tests
  (`tests/server/**` on the Workers pool, `tests/client/**` on plain node);
  DOM code is verified live via `scripts/verify-tempmail.mjs` against
  `wrangler dev`.
- No external font/script/stylesheet/data requests, ever. Message HTML
  renders in a sandboxed iframe with remote images deferred behind
  `data-mail-src`, never auto-loaded.
- Console tokens only (`--bg #101312`, `--panel #181c1a`, `--line #2a302c`,
  `--ink #d6dbd2`, `--dim #7d857c`, `--ok #8fd460`, `--bad #ff6b57`,
  `--warn #ffb454`, `--accent #7fd4c1`) — dark only, no new colors invented.
- Every DOM-building file: `textContent` only, never `innerHTML`; every
  handler via `addEventListener`, never `on*=` or an inline `style="..."`
  attribute — required by the app's CSP.
- `/api/tempmail/*` routes need no `requireSession`/`checkOrigin` calls of
  their own — `src/index.js` already gates the whole `/api/*` namespace
  centrally (same as `src/api/calendar.js`). `/ingest` is the opposite: it
  must NOT go through either gate — it's a machine endpoint authenticated by
  its own HMAC check, reached before both gates in the router, same as
  `/api/tick`.
- Retention default 30 days, cap 365. The 500-address cap applies only to
  auto-created addresses (the race-safe guarded INSERT), never to a manually
  minted one.
- Commit after every task once its tests are green.

---

### Task 1: D1 schema and the `src/db/tempmail.js` data module

**Files:**
- Modify: `schema.sql` (append `tm_addresses`, `tm_messages`, `tm_settings`)
- Modify: `docs/DEPLOY.md` (append the migration, run against the **live**
  database — remember `d1 execute` by name fails with
  `Invalid uuid [code: 7400]` against a placeholder `database_id`)
- Create: `src/db/tempmail.js`
- Test: `tests/server/tempmail-db.test.js`

**Interfaces:**
- Produces: `listAddresses(db)`, `createAddress(db, {id, localPart, label, createdAt})`,
  `relabelAddress(db, id, label)`, `deleteAddress(db, id)`,
  `findAddressByLocalPart(db, localPart)`, `resolveOrCreateAddress(db, {localPart, now, maxAddresses})`
  (wraps the guarded-insert race pattern), `listInbox(db, {addressId, cursor, pageSize})`,
  `getMessage(db, id)`, `markRead(db, id, atMs)`, `markUnread(db, id)`,
  `deleteMessage(db, id)`, `insertMessage(db, row)` (the ingest write path,
  `ON CONFLICT(ingest_signature) DO NOTHING`), `getTmSettings(db)`,
  `setRetentionDays(db, days)`, `sweepTempmail(db, now)`.

- [ ] **Step 1: Append the three tables to `schema.sql`**

```sql
-- Phase 5a. tm_-prefixed to sit alongside records/vault/sessions/
-- calendar_feeds without colliding. Server-owned data (arrives only via
-- /ingest), never synced through records/IndexedDB -- see the design doc §2.
CREATE TABLE tm_addresses (
  id           TEXT    PRIMARY KEY,
  local_part   TEXT    UNIQUE NOT NULL,
  label        TEXT,
  auto_created INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);

CREATE TABLE tm_messages (
  id                 TEXT    PRIMARY KEY,
  address_id         TEXT    NOT NULL REFERENCES tm_addresses(id),
  from_addr          TEXT,
  from_name          TEXT,
  to_addr            TEXT,
  subject            TEXT,
  text_body          TEXT,
  html_body          TEXT,
  snippet            TEXT,
  attachments_json   TEXT,
  size_bytes         INTEGER,
  read_at            INTEGER,
  -- Dedupes a relay retry (same ts+body -> same signature); see
  -- src/tempmail/ingest.js. NULL for any row not created through /ingest
  -- (test fixtures only) -- SQLite treats every NULL as distinct.
  ingest_signature   TEXT    UNIQUE,
  created_at         INTEGER NOT NULL
);
CREATE INDEX idx_tm_messages_created ON tm_messages(created_at DESC, id DESC);
CREATE INDEX idx_tm_messages_address ON tm_messages(address_id);

CREATE TABLE tm_settings (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  retention_days  INTEGER NOT NULL DEFAULT 30,
  -- Heartbeat, same reasoning as debrief_state.last_tick_at: gates the
  -- sweep to once a day off a cron that ticks every minute.
  last_sweep_at   INTEGER
);
```

- [ ] **Step 2: Write the failing test for the data module**

```js
// tests/server/tempmail-db.test.js
import { it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import {
  listAddresses, createAddress, relabelAddress, deleteAddress,
  resolveOrCreateAddress, listInbox, getMessage, markRead, markUnread,
  deleteMessage, insertMessage, getTmSettings, setRetentionDays, sweepTempmail,
} from "../../src/db/tempmail.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
  await env.DB.prepare("DELETE FROM tm_settings").run();
});

it("creates, relabels and lists addresses with message/unread counts", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "shop", label: null, createdAt: 1 });
  await insertMessage(env.DB, {
    id: "m1", addressId: "a1", fromAddr: null, fromName: null, toAddr: null,
    subject: "hi", textBody: null, htmlBody: null, snippet: "hi",
    attachmentsJson: null, sizeBytes: 10, ingestSignature: "sig1", createdAt: 100,
  });
  await relabelAddress(env.DB, "a1", "Shop stuff");
  const rows = await listAddresses(env.DB);
  expect(rows).toEqual([expect.objectContaining({
    id: "a1", localPart: "shop", label: "Shop stuff",
    messageCount: 1, unreadCount: 1,
  })]);
});

it("deletes an address and cascades its messages", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "gone", label: null, createdAt: 1 });
  await insertMessage(env.DB, {
    id: "m1", addressId: "a1", fromAddr: null, fromName: null, toAddr: null,
    subject: "x", textBody: null, htmlBody: null, snippet: "x",
    attachmentsJson: null, sizeBytes: 1, ingestSignature: "sig2", createdAt: 1,
  });
  await deleteAddress(env.DB, "a1");
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(0);
});

it("resolveOrCreateAddress reuses an existing address and creates a new one under the cap", async () => {
  const existing = await resolveOrCreateAddress(env.DB, { localPart: "known", now: 1, maxAddresses: 500 });
  const again = await resolveOrCreateAddress(env.DB, { localPart: "known", now: 2, maxAddresses: 500 });
  expect(again.id).toBe(existing.id);

  const fresh = await resolveOrCreateAddress(env.DB, { localPart: "brand-new", now: 3, maxAddresses: 500 });
  expect(fresh).not.toBeNull();
  const row = await env.DB.prepare("SELECT auto_created FROM tm_addresses WHERE local_part = 'brand-new'").first();
  expect(row.auto_created).toBe(1);
});

it("resolveOrCreateAddress returns null once the cap is reached, but keeps serving existing ones", async () => {
  await createAddress(env.DB, { id: "known", localPart: "known", label: null, createdAt: 1 });
  const stmts = [];
  for (let i = 0; i < 499; i++) {
    stmts.push(env.DB.prepare(
      "INSERT INTO tm_addresses (id, local_part, auto_created, created_at) VALUES (?, ?, 1, 1)"
    ).bind(`f${i}`, `filler${i}`));
  }
  await env.DB.batch(stmts);

  const blocked = await resolveOrCreateAddress(env.DB, { localPart: "brand-new", now: 1, maxAddresses: 500 });
  expect(blocked).toBeNull();

  const allowed = await resolveOrCreateAddress(env.DB, { localPart: "known", now: 1, maxAddresses: 500 });
  expect(allowed.id).toBe("known");
});

it("insertMessage dedupes on ingest_signature (a relay retry is a no-op)", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1 });
  const row = {
    id: "m1", addressId: "a1", fromAddr: null, fromName: null, toAddr: null,
    subject: "s", textBody: null, htmlBody: null, snippet: "s",
    attachmentsJson: null, sizeBytes: 1, ingestSignature: "dup-sig", createdAt: 1,
  };
  await insertMessage(env.DB, row);
  await insertMessage(env.DB, { ...row, id: "m2", subject: "different" });
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(1);
});

it("paginates the inbox newest-first with a stable keyset cursor", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1 });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m1','a1','older','o',100)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m2','a1','newer','n',200)"),
  ]);
  const page = await listInbox(env.DB, { addressId: null, cursor: null, pageSize: 50 });
  expect(page.messages.map((m) => m.subject)).toEqual(["newer", "older"]);
  expect(page.nextCursor).toBeNull();
});

it("marks a message read on getMessage and can be marked unread again", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1 });
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','a1','s',1)").run();
  let row = await getMessage(env.DB, "m1");
  expect(row.readAt).toBeNull();
  await markRead(env.DB, "m1", 999);
  row = await getMessage(env.DB, "m1");
  expect(row.readAt).toBe(999);
  await markUnread(env.DB, "m1");
  row = await getMessage(env.DB, "m1");
  expect(row.readAt).toBeNull();
});

it("deleteMessage removes exactly one row", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1 });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','a1','a',1)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m2','a1','b',2)"),
  ]);
  await deleteMessage(env.DB, "m1");
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(1);
});

it("getTmSettings defaults to 30 days when no row exists, and setRetentionDays upserts", async () => {
  expect(await getTmSettings(env.DB)).toEqual({ retentionDays: 30, lastSweepAt: null });
  await setRetentionDays(env.DB, 10);
  expect((await getTmSettings(env.DB)).retentionDays).toBe(10);
});

it("sweepTempmail deletes messages past the retention window and orphaned auto-created addresses only", async () => {
  const NOW = 1_000_000_000;
  const DAY = 86400;
  await setRetentionDays(env.DB, 1);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at) VALUES ('auto','auto',1,1)"),
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at) VALUES ('minted','minted',0,1)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('old','auto','old',?)").bind(NOW - 2 * DAY),
  ]);
  await sweepTempmail(env.DB, NOW);
  const messages = await env.DB.prepare("SELECT id FROM tm_messages").all();
  expect(messages.results).toEqual([]);
  const addresses = await env.DB.prepare("SELECT id FROM tm_addresses ORDER BY id").all();
  expect(addresses.results.map((r) => r.id)).toEqual(["minted"]);
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run --project server tempmail-db`
Expected: FAIL — `Cannot find module '../../src/db/tempmail.js'`

- [ ] **Step 4: Implement `src/db/tempmail.js`**

```js
// Data access for tm_addresses/tm_messages/tm_settings. Reads and writes
// rows only -- ingest parsing lives in src/tempmail/ingest.js, route shaping
// in src/api/tempmail.js, the same split src/db/calendar.js keeps against
// src/api/calendar.js.

const PAGE_SIZE_DEFAULT = 50;

function rowToAddress(row) {
  return {
    id: row.id, localPart: row.local_part, label: row.label,
    autoCreated: !!row.auto_created, createdAt: row.created_at,
    messageCount: row.message_count ?? 0, unreadCount: row.unread_count ?? 0,
  };
}

export async function listAddresses(db) {
  const { results } = await db.prepare(
    `SELECT a.*,
       (SELECT COUNT(*) FROM tm_messages WHERE address_id = a.id) AS message_count,
       (SELECT COUNT(*) FROM tm_messages WHERE address_id = a.id AND read_at IS NULL) AS unread_count
     FROM tm_addresses a ORDER BY a.created_at DESC`
  ).all();
  return results.map(rowToAddress);
}

export async function createAddress(db, { id, localPart, label, createdAt }) {
  await db.prepare(
    "INSERT INTO tm_addresses (id, local_part, label, auto_created, created_at) VALUES (?, ?, ?, 0, ?)"
  ).bind(id, localPart, label, createdAt).run();
}

export async function relabelAddress(db, id, label) {
  await db.prepare("UPDATE tm_addresses SET label = ? WHERE id = ?").bind(label, id).run();
}

export async function deleteAddress(db, id) {
  await db.prepare("DELETE FROM tm_messages WHERE address_id = ?").bind(id).run();
  await db.prepare("DELETE FROM tm_addresses WHERE id = ?").bind(id).run();
}

export async function findAddressByLocalPart(db, localPart) {
  return db.prepare("SELECT * FROM tm_addresses WHERE local_part = ?").bind(localPart).first();
}

// The count check and the write are ONE statement, so there is no window
// for a second delivery to a brand-new local part to land in between --
// see the design doc §4.1 and Tempmail's original src/ingest.js, ported
// verbatim. Exported so a test can drive it directly, proving the actual
// production SQL is self-guarding rather than a hand-copied stand-in.
export const GUARDED_INSERT_SQL =
  "INSERT INTO tm_addresses (id, local_part, label, auto_created, created_at) " +
  "SELECT ?, ?, NULL, 1, ? WHERE (SELECT COUNT(*) FROM tm_addresses) < ? " +
  "ON CONFLICT(local_part) DO NOTHING";

export async function resolveOrCreateAddress(db, { localPart, now, maxAddresses }) {
  const existing = await findAddressByLocalPart(db, localPart);
  if (existing) return existing;

  await db.prepare(GUARDED_INSERT_SQL)
    .bind(crypto.randomUUID(), localPart, now, maxAddresses).run();

  // Re-select rather than trusting the insert: if the WHERE guard blocked it
  // (cap reached) or ON CONFLICT no-opped (another delivery won the race),
  // this simply finds nothing either way.
  return findAddressByLocalPart(db, localPart);
}

function rowToMessageSummary(row) {
  return {
    id: row.id, addressId: row.address_id, fromAddr: row.from_addr, fromName: row.from_name,
    subject: row.subject, snippet: row.snippet,
    hasAttachments: !!row.attachments_json, read: row.read_at != null, createdAt: row.created_at,
  };
}

export async function listInbox(db, { addressId, cursor, pageSize = PAGE_SIZE_DEFAULT }) {
  const conds = [];
  const binds = [];
  if (addressId) { conds.push("address_id = ?"); binds.push(addressId); }
  if (cursor) {
    const i = cursor.indexOf(":");
    const ts = parseInt(cursor.slice(0, i), 10);
    const id = cursor.slice(i + 1);
    if (Number.isFinite(ts) && id) {
      conds.push("(created_at < ? OR (created_at = ? AND id < ?))");
      binds.push(ts, ts, id);
    }
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const { results } = await db.prepare(
    `SELECT * FROM tm_messages ${where} ORDER BY created_at DESC, id DESC LIMIT ?`
  ).bind(...binds, pageSize + 1).all();
  const page = results.slice(0, pageSize);
  const last = page[page.length - 1];
  const nextCursor = results.length > pageSize ? `${last.created_at}:${last.id}` : null;
  return { messages: page.map(rowToMessageSummary), nextCursor };
}

export async function getMessage(db, id) {
  const row = await db.prepare("SELECT * FROM tm_messages WHERE id = ?").bind(id).first();
  if (!row) return null;
  let attachments = [];
  try { attachments = row.attachments_json ? JSON.parse(row.attachments_json) : []; } catch { attachments = []; }
  return {
    ...rowToMessageSummary(row), toAddr: row.to_addr,
    textBody: row.text_body, htmlBody: row.html_body,
    readAt: row.read_at, attachments,
  };
}

export async function markRead(db, id, atMs) {
  await db.prepare("UPDATE tm_messages SET read_at = ? WHERE id = ? AND read_at IS NULL").bind(atMs, id).run();
}

export async function markUnread(db, id) {
  await db.prepare("UPDATE tm_messages SET read_at = NULL WHERE id = ?").bind(id).run();
}

export async function deleteMessage(db, id) {
  await db.prepare("DELETE FROM tm_messages WHERE id = ?").bind(id).run();
}

export async function insertMessage(db, row) {
  await db.prepare(
    `INSERT INTO tm_messages (id, address_id, from_addr, from_name, to_addr, subject,
       text_body, html_body, snippet, attachments_json, size_bytes, ingest_signature, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(ingest_signature) DO NOTHING`
  ).bind(
    row.id, row.addressId, row.fromAddr, row.fromName, row.toAddr, row.subject,
    row.textBody, row.htmlBody, row.snippet, row.attachmentsJson, row.sizeBytes,
    row.ingestSignature, row.createdAt,
  ).run();
}

export async function getTmSettings(db) {
  const row = await db.prepare("SELECT retention_days, last_sweep_at FROM tm_settings WHERE id = 1").first();
  return { retentionDays: row?.retention_days ?? 30, lastSweepAt: row?.last_sweep_at ?? null };
}

export async function setRetentionDays(db, days) {
  await db.prepare(
    "INSERT INTO tm_settings (id, retention_days) VALUES (1, ?) " +
    "ON CONFLICT(id) DO UPDATE SET retention_days = excluded.retention_days"
  ).bind(days).run();
}

export async function recordSweep(db, atMs) {
  await db.prepare(
    "INSERT INTO tm_settings (id, retention_days, last_sweep_at) VALUES (1, 30, ?) " +
    "ON CONFLICT(id) DO UPDATE SET last_sweep_at = excluded.last_sweep_at"
  ).bind(atMs).run();
}

// `now` is unix SECONDS, matching tm_messages.created_at's unit (set by
// src/tempmail/ingest.js as Math.floor(Date.now() / 1000)) -- callers
// (src/api/tick.js) must pass seconds, not milliseconds.
export async function sweepTempmail(db, now) {
  const { retentionDays } = await getTmSettings(db);
  const cutoff = now - retentionDays * 86400;
  await db.prepare("DELETE FROM tm_messages WHERE created_at < ?").bind(cutoff).run();
  await db.prepare(
    "DELETE FROM tm_addresses WHERE auto_created = 1 " +
    "AND id NOT IN (SELECT DISTINCT address_id FROM tm_messages)"
  ).run();
  await recordSweep(db, now);
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run --project server tempmail-db`
Expected: PASS (all 10 cases)

- [ ] **Step 6: Add the migration note to `docs/DEPLOY.md`**

Append a numbered step matching the existing calendar_feeds migration entry:
run `npx wrangler d1 execute samuelos-db --remote --file=schema.sql` is
**not** safe on a live database with existing tables (it re-runs every
`CREATE TABLE`, which is fine since they're all `IF NOT EXISTS`-free but
additive-only here) — instead hand-paste just the three `CREATE TABLE` /
`CREATE INDEX` statements from Step 1 into
`npx wrangler d1 execute samuelos-db --remote --command="..."`, one at a
time, the same way `calendar_feeds` was added.

- [ ] **Step 7: Commit**

```bash
git add schema.sql src/db/tempmail.js tests/server/tempmail-db.test.js docs/DEPLOY.md
git commit -m "feat: tm_addresses/tm_messages/tm_settings tables and data module"
```

---

### Task 2: Ingest signature verification and the HTML sanitizer

**Files:**
- Create: `src/lib/tempmail-hmac.js`
- Create: `src/lib/sanitize.js`
- Test: `tests/server/tempmail-hmac.test.js`
- Test: `tests/server/sanitize.test.js`

**Interfaces:**
- Produces: `verifyIngestSignature(secret, ts, rawBytes, signature, nowSec?)`
  → `boolean`; `sanitizeHtml(html)` → `Promise<string>`.

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/tempmail-hmac.test.js
import { it, expect } from "vitest";
import { verifyIngestSignature, signIngestForTest } from "../../src/lib/tempmail-hmac.js";

const SECRET = "test-ingest-secret";

it("accepts a correctly signed request within the skew window", async () => {
  const now = Math.floor(Date.now() / 1000);
  const raw = new TextEncoder().encode("hello");
  const sig = await signIngestForTest(SECRET, String(now), raw);
  expect(await verifyIngestSignature(SECRET, String(now), raw, sig, now)).toBe(true);
});

it("rejects a tampered signature", async () => {
  const now = Math.floor(Date.now() / 1000);
  const raw = new TextEncoder().encode("hello");
  expect(await verifyIngestSignature(SECRET, String(now), raw, "0".repeat(64), now)).toBe(false);
});

it("rejects a timestamp outside the 300s skew window", async () => {
  const now = Math.floor(Date.now() / 1000);
  const raw = new TextEncoder().encode("hello");
  const staleTs = String(now - 400);
  const sig = await signIngestForTest(SECRET, staleTs, raw);
  expect(await verifyIngestSignature(SECRET, staleTs, raw, sig, now)).toBe(false);
});

it("rejects a non-numeric timestamp", async () => {
  const raw = new TextEncoder().encode("hello");
  const sig = await signIngestForTest(SECRET, "not-a-number", raw);
  expect(await verifyIngestSignature(SECRET, "not-a-number", raw, sig)).toBe(false);
});
```

```js
// tests/server/sanitize.test.js
import { it, expect } from "vitest";
import { sanitizeHtml } from "../../src/lib/sanitize.js";

it("strips script/iframe/object/embed/form/link/base/meta tags entirely", async () => {
  const out = await sanitizeHtml("<p>hi</p><script>evil()</script><iframe src=x></iframe>");
  expect(out).not.toContain("<script");
  expect(out).not.toContain("<iframe");
  expect(out).toContain("<p>hi</p>");
});

it("strips every on* attribute", async () => {
  const out = await sanitizeHtml('<img src="x" onerror="evil()">');
  expect(out).not.toContain("onerror");
});

it("neutralizes javascript: and vbscript: hrefs but keeps safe ones, and forces target/rel on every anchor", async () => {
  const out = await sanitizeHtml('<a href="javascript:evil()">bad</a><a href="https://ok.test">good</a>');
  expect(out).not.toContain("javascript:evil");
  expect(out).toContain('target="_blank"');
  expect(out).toContain('rel="noopener noreferrer"');
});

it("defers img src into data-mail-src instead of loading it", async () => {
  const out = await sanitizeHtml('<img src="https://track.test/pixel.gif">');
  // A leading space distinguishes a real standalone `src="..."` attribute
  // from the substring that trivially appears inside `data-mail-src="..."`
  // -- `.not.toContain('src="...')` alone would pass or fail regardless of
  // whether the original src was actually removed, since "data-mail-src="
  // itself contains the bare substring `src="`.
  expect(out).not.toContain(' src="https://track.test');
  expect(out).toContain('data-mail-src="https://track.test/pixel.gif"');
});

it("strips url()/@import from style blocks and style attributes", async () => {
  const out = await sanitizeHtml('<style>body{background:url(evil.png)}</style><p style="background:url(x)">hi</p>');
  expect(out).not.toContain("url(evil.png)");
  expect(out).not.toContain("url(x)");
});
```

- [ ] **Step 2: Run to verify both fail**

Run: `npx vitest run --project server tempmail-hmac sanitize`
Expected: FAIL — modules don't exist yet

- [ ] **Step 3: Implement `src/lib/tempmail-hmac.js`**

```js
// HMAC verification for the /ingest machine endpoint. Kept separate from
// src/lib/hmac.js (which verifies /api/tick) rather than generalized -- the
// two schemes sign different things and merging them buys nothing but a
// shared indirection. Scheme (must match the relay Worker's
// relay/worker.js byte for byte): HMAC-SHA256(secret, "<ts>.<sha256hex(raw)>")
// sent as x-mail-signature, with ts in x-mail-timestamp.

const enc = new TextEncoder();

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Length folded into the diff, not short-circuited, so a signature of the
// wrong length can't leak the real one's length through timing.
function timingSafeEqualStr(a, b) {
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

const MAX_SKEW_SEC = 300;

export async function verifyIngestSignature(secret, ts, rawBytes, signature, nowSec = Math.floor(Date.now() / 1000)) {
  const tsNum = parseInt(ts, 10);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > MAX_SKEW_SEC) return false;
  const expected = await hmacHex(secret, `${ts}.${await sha256Hex(rawBytes)}`);
  return timingSafeEqualStr(signature, expected);
}

// Test-only helper mirroring the relay Worker's own signing code, so the
// test suite proves against the real algorithm rather than a hand-copied
// stand-in that could silently drift.
export async function signIngestForTest(secret, ts, rawBytes) {
  return hmacHex(secret, `${ts}.${await sha256Hex(rawBytes)}`);
}
```

- [ ] **Step 4: Implement `src/lib/sanitize.js`** (ported verbatim from Tempmail; the
  only change is the added `imgHandler` deferred-load behavior already used
  by both Tempmail and My Email — confirmed identical to Tempmail's original)

```js
// Strict allowlist-flavored HTML sanitizer for received email, built on
// HTMLRewriter (Workers-native, no dependency). Rendering additionally
// happens inside a sandboxed iframe on the client; this is the first of two
// layers.

const REMOVE_TAGS = ["script", "iframe", "object", "embed", "form", "link", "base", "meta"];

function stripCss(css) {
  return css
    .replace(/@import[^;]*(;|$)/gi, "")
    .replace(/url\s*\(\s*[^)]*\)/gi, "url()")
    .replace(/<\/style/gi, "");
}

class StyleTextHandler {
  constructor() { this.buffer = ""; }
  text(chunk) {
    this.buffer += chunk.text;
    if (chunk.lastInTextNode) {
      chunk.replace(stripCss(this.buffer), { html: true });
      this.buffer = "";
    } else {
      chunk.remove();
    }
  }
}

const globalElementHandler = {
  element(el) {
    const doomed = [];
    for (const [name] of el.attributes) {
      if (name.toLowerCase().startsWith("on")) doomed.push(name);
    }
    for (const name of doomed) el.removeAttribute(name);
    el.removeAttribute("background");
    const style = el.getAttribute("style");
    if (style && /url\s*\(|@import/i.test(style)) el.setAttribute("style", stripCss(style));
  },
};

const anchorHandler = {
  element(el) {
    const href = el.getAttribute("href") || "";
    if (/^\s*(javascript|vbscript|data):/i.test(href)) el.removeAttribute("href");
    el.setAttribute("target", "_blank");
    el.setAttribute("rel", "noopener noreferrer");
  },
};

const imgHandler = {
  element(el) {
    const src = el.getAttribute("src");
    if (src) {
      el.setAttribute("data-mail-src", src);
      el.removeAttribute("src");
    }
    el.removeAttribute("srcset");
  },
};

export async function sanitizeHtml(html) {
  let rewriter = new HTMLRewriter();
  for (const tag of REMOVE_TAGS) rewriter = rewriter.on(tag, { element(el) { el.remove(); } });
  rewriter = rewriter
    .on("*", globalElementHandler)
    .on("a", anchorHandler)
    .on("img", imgHandler)
    .on("style", new StyleTextHandler());

  const res = rewriter.transform(
    new Response(html, { headers: { "content-type": "text/html;charset=utf-8" } })
  );
  return res.text();
}
```

- [ ] **Step 5: Run to verify both pass**

Run: `npx vitest run --project server tempmail-hmac sanitize`
Expected: PASS (4 + 5 cases)

- [ ] **Step 6: Commit**

```bash
git add src/lib/tempmail-hmac.js src/lib/sanitize.js tests/server/tempmail-hmac.test.js tests/server/sanitize.test.js
git commit -m "feat: ingest HMAC verification and HTML sanitizer"
```

---

### Task 3: The ingest handler (`src/tempmail/ingest.js`)

**Files:**
- Modify: `package.json` (add `"postal-mime": "^2.7.5"` under `dependencies`)
- Create: `src/tempmail/ingest.js`
- Test: `tests/server/tempmail-ingest.test.js`

**Interfaces:**
- Consumes: `verifyIngestSignature` (Task 2), `sanitizeHtml` (Task 2),
  `resolveOrCreateAddress`/`insertMessage` (Task 1).
- Produces: `handleIngest(request, env)` → `Response` (called by the router
  in Task 4). `LIMITS` object (`storedBodyBytes`, `ingestMaxBytes`,
  `maxAddresses`).

- [ ] **Step 1: `npm install` the new dependency**

Run: `npm install`
Expected: `postal-mime` appears in `node_modules` and `package-lock.json` updates.

- [ ] **Step 2: Write the failing tests** (ported from Tempmail's
  `test/ingest.test.js`, retargeted at `tm_addresses`/`tm_messages` and this
  app's env bindings)

```js
// tests/server/tempmail-ingest.test.js
import { it, expect, beforeEach } from "vitest";
import { SELF, env } from "cloudflare:test";
import { signIngestForTest } from "../../src/lib/tempmail-hmac.js";
import { LIMITS } from "../../src/tempmail/ingest.js";

const BASE = "https://os.test";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
});

async function ingest(rawText, { to = "netflix@374585.xyz", from = "no-reply@netflix.test", ts, secret } = {}) {
  const raw = new TextEncoder().encode(rawText);
  const t = ts || Math.floor(Date.now() / 1000).toString();
  const sig = await signIngestForTest(secret || "test-ingest-secret", t, raw);
  return SELF.fetch(BASE + "/ingest", {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": t,
      "x-mail-signature": sig,
      "x-mail-from": from,
      "x-mail-to": to,
    },
    body: raw,
  });
}

const SAMPLE =
  "From: Netflix <no-reply@netflix.test>\r\n" +
  "To: netflix@374585.xyz\r\n" +
  "Subject: Your code is 449128\r\n" +
  "Content-Type: text/html\r\n\r\n" +
  "<p>Code 449128 <script>evil()</script></p>";

it("creates the address on first delivery and stores the sanitized message", async () => {
  const res = await ingest(SAMPLE);
  expect(await res.json()).toEqual({ action: "accept" });
  const addr = await env.DB.prepare("SELECT * FROM tm_addresses WHERE local_part = 'netflix'").first();
  expect(addr.auto_created).toBe(1);
  const msg = await env.DB.prepare("SELECT * FROM tm_messages").first();
  expect(msg.subject).toBe("Your code is 449128");
  expect(msg.html_body).not.toContain("<script");
  expect(msg.snippet).toContain("449128");
});

it("reuses an existing address instead of duplicating it", async () => {
  const now = Math.floor(Date.now() / 1000);
  await ingest(SAMPLE, { ts: String(now) });
  await ingest(SAMPLE, { ts: String(now + 1) });
  const { results } = await env.DB.prepare("SELECT id FROM tm_addresses").all();
  expect(results.length).toBe(1);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(2);
});

it("folds plus-addressing onto the base local part", async () => {
  await ingest(SAMPLE, { to: "netflix+signup@374585.xyz" });
  const { results } = await env.DB.prepare("SELECT local_part FROM tm_addresses").all();
  expect(results.map((r) => r.local_part)).toEqual(["netflix"]);
});

it("rejects a wrong domain, a bad signature and a stale timestamp", async () => {
  expect(await (await ingest(SAMPLE, { to: "x@elsewhere.test" })).json())
    .toEqual({ action: "reject", reason: "550 5.1.1 no such mailbox" });
  expect((await ingest(SAMPLE, { secret: "wrong" })).status).toBe(401);
  expect((await ingest(SAMPLE, { ts: "1000000" })).status).toBe(401);
});

it("rejects a malformed local part without creating a row", async () => {
  const res = await ingest(SAMPLE, { to: "a..b@374585.xyz" });
  expect((await res.json()).action).toBe("reject");
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first();
  expect(n.n).toBe(0);
});

it("stops creating new addresses at the cap but keeps serving existing ones", async () => {
  await env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at) VALUES ('a1','known',0,1)").run();
  const stmts = [];
  for (let i = 0; i < 499; i++) {
    stmts.push(env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at) VALUES (?, ?, 1, 1)")
      .bind(`f${i}`, `filler${i}`));
  }
  await env.DB.batch(stmts);
  const blocked = await ingest(SAMPLE, { to: "brand-new@374585.xyz" });
  expect((await blocked.json()).action).toBe("reject");
  const allowed = await ingest(SAMPLE, { to: "known@374585.xyz" });
  expect(await allowed.json()).toEqual({ action: "accept" });
});

it("truncates an oversized body on a byte boundary, never splitting a character", async () => {
  const big = "From: a@b.test\r\nSubject: big\r\n\r\n" + "é".repeat(200000);
  await ingest(big, { to: "big@374585.xyz" });
  const msg = await env.DB.prepare("SELECT text_body FROM tm_messages").first();
  const bytes = new TextEncoder().encode(msg.text_body).byteLength;
  expect(bytes).toBeLessThanOrEqual(LIMITS.storedBodyBytes + 32);
  expect(msg.text_body).toContain("[truncated]");
  expect(msg.text_body).not.toContain("�");
});

it("dedupes a relay retry via ingest_signature", async () => {
  const now = String(Math.floor(Date.now() / 1000));
  await ingest(SAMPLE, { ts: now, to: "retry@374585.xyz" });
  const res2 = await ingest(SAMPLE, { ts: now, to: "retry@374585.xyz" });
  expect(await res2.json()).toEqual({ action: "accept" });
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(1);
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `npx vitest run --project server tempmail-ingest`
Expected: FAIL — `src/tempmail/ingest.js` doesn't exist

- [ ] **Step 4: Implement `src/tempmail/ingest.js`**

```js
import PostalMime from "postal-mime";
import { json } from "../lib/http.js";
import { verifyIngestSignature } from "../lib/tempmail-hmac.js";
import { sanitizeHtml } from "../lib/sanitize.js";
import { resolveOrCreateAddress, insertMessage } from "../db/tempmail.js";

const REJECT = { action: "reject", reason: "550 5.1.1 no such mailbox" };

export const LIMITS = {
  storedBodyBytes: 256 * 1024,
  ingestMaxBytes: 25 * 1024 * 1024,
  maxAddresses: 500,
};

const bodyEnc = new TextEncoder();
const bodyDec = new TextDecoder("utf-8", { fatal: false });

function byteLength(s) { return bodyEnc.encode(s).byteLength; }

function sliceBytes(s, maxBytes) {
  const bytes = bodyEnc.encode(s);
  if (bytes.byteLength <= maxBytes) return s;
  return bodyDec.decode(bytes.slice(0, maxBytes)).replace(/�+$/, "");
}

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function htmlToSnippetText(html) {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, name) => NAMED_ENTITIES[name.toLowerCase()]);
}

function isLocalPart(s) {
  if (typeof s !== "string" || s.length < 1 || s.length > 64) return false;
  if (s.includes("..")) return false;
  return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(s) || /^[a-z0-9]$/.test(s);
}

export async function handleIngest(request, env) {
  const ts = request.headers.get("x-mail-timestamp") || "";
  const sig = request.headers.get("x-mail-signature") || "";

  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > LIMITS.ingestMaxBytes) return json({ error: "too large" }, 413);

  if (!(await verifyIngestSignature(env.INGEST_SECRET, ts, raw, sig))) {
    return json({ error: "unauthorized" }, 401);
  }

  const toHeader = request.headers.get("x-mail-to") || "";
  const at = toHeader.lastIndexOf("@");
  if (at < 1) return json(REJECT);
  const rcptDomain = toHeader.slice(at + 1).trim().toLowerCase();
  if (rcptDomain !== (env.MAIL_DOMAIN || "").toLowerCase()) return json(REJECT);
  const baseLocal = toHeader.slice(0, at).trim().toLowerCase().split("+")[0];
  if (!isLocalPart(baseLocal)) return json(REJECT);

  const now = Math.floor(Date.now() / 1000);
  const address = await resolveOrCreateAddress(env.DB, {
    localPart: baseLocal, now, maxAddresses: LIMITS.maxAddresses,
  });
  if (!address) return json(REJECT);

  let parsed = null;
  try { parsed = await PostalMime.parse(raw); } catch { parsed = null; }

  let subject = parsed?.subject ?? null;
  let textBody = parsed?.text ?? null;
  let htmlBody = parsed?.html ?? null;
  const fromAddr = parsed?.from?.address ?? request.headers.get("x-mail-from") ?? null;
  const fromName = parsed?.from?.name || null;
  if (!subject && !textBody && !htmlBody) {
    subject = "(unparseable message)";
    textBody = sliceBytes(bodyDec.decode(raw), LIMITS.storedBodyBytes);
  }

  if (htmlBody) htmlBody = await sanitizeHtml(htmlBody);

  let budget = LIMITS.storedBodyBytes;
  let truncated = false;
  if (textBody && byteLength(textBody) > budget) { textBody = sliceBytes(textBody, budget); truncated = true; }
  budget -= textBody ? byteLength(textBody) : 0;
  if (htmlBody && byteLength(htmlBody) > budget) {
    htmlBody = budget > 0 ? sliceBytes(htmlBody, budget) : null;
    truncated = true;
  }
  if (truncated) textBody = (textBody || "") + "\n[truncated]";

  const atts = (parsed?.attachments || []).map((a) => ({
    filename: ((a.filename || "attachment").replace(/[^\w. ()-]/g, "_").slice(0, 120)) || "attachment",
    mime: a.mimeType || "application/octet-stream",
    size: a.content ? (a.content.byteLength ?? a.content.length ?? 0) : 0,
  }));

  const snippetSource = textBody || (htmlBody ? htmlToSnippetText(htmlBody) : "");
  const snippet = snippetSource.replace(/\s+/g, " ").trim().slice(0, 140);

  await insertMessage(env.DB, {
    id: crypto.randomUUID(), addressId: address.id, fromAddr, fromName, toAddr: toHeader,
    subject, textBody, htmlBody, snippet,
    attachmentsJson: atts.length ? JSON.stringify(atts) : null,
    sizeBytes: raw.byteLength, ingestSignature: sig, createdAt: now,
  });

  return json({ action: "accept" });
}
```

- [ ] **Step 5: Add `INGEST_SECRET`/`MAIL_DOMAIN` test bindings**

Modify `vitest.config.js`'s `miniflare.bindings` (server project) to add:

```js
INGEST_SECRET: "test-ingest-secret",
MAIL_DOMAIN: "374585.xyz",
```

- [ ] **Step 6: Wire a temporary direct test route so `SELF.fetch("/ingest")` resolves**

This is superseded by Task 4's real router wiring — skip ahead and do Task 4's
Step 1 (the `/ingest` branch in `src/index.js`) before running this task's
tests. Note that dependency here explicitly: Task 3's tests will not pass
until Task 4's routing exists, which is why Task 4 is next, not later.

- [ ] **Step 7: Commit** (after Task 4 makes the tests pass — see Task 4 Step 5)

```bash
git add package.json package-lock.json src/tempmail/ingest.js tests/server/tempmail-ingest.test.js vitest.config.js
git commit -m "feat: ingest handler -- parse, sanitize, dedupe, store"
```

---

### Task 4: Wire `/ingest` as a machine endpoint in `src/index.js`

**Files:**
- Modify: `src/index.js:43-113` (the `route()` function)
- Test: `tests/server/gates.test.js` (extend the `machine endpoints` describe block)

**Interfaces:**
- Consumes: `handleIngest` (Task 3).

- [ ] **Step 1: Write the failing gate test**

```js
// Append inside the existing `describe("machine endpoints", ...)` block in
// tests/server/gates.test.js:
it("/ingest's own auth rejects an unsigned request -- not the origin/session gates", async () => {
  const res = await call("/ingest", { method: "POST" });
  expect(res.status).toBe(401);
  const body = await res.json();
  expect(body.error).toBe("unauthorized");
});

it("does NOT treat /ingested as the machine endpoint -- exact match, not prefix", async () => {
  const res = await call("/ingested", { method: "POST" });
  // Not the ingest handler's answer: this path is gated normally, and with
  // no origin header on a non-GET request the origin gate stops it first.
  expect(res.status).toBe(403);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run --project server gates`
Expected: FAIL — `/ingest` currently falls through to `/api/`-only routing
and 404s, not 401s.

- [ ] **Step 3: Wire the route**

In `src/index.js`, add one import:

```js
import { handleIngest } from "./tempmail/ingest.js";
```

Then, inside `route()`, right after the existing `/api/tick` branch:

```js
  if (path === "/api/tick") {
    return handleTick(request, env, ctx);
  }

  // Machine endpoint: own auth (HMAC, src/lib/tempmail-hmac.js), no origin
  // check, no session -- the relay Worker sends no Origin header and
  // carries no cookie. Matched EXACTLY, not as a prefix, for the same
  // reason /api/tick is (tests/server/gates.test.js pins both).
  if (path === "/ingest") {
    return handleIngest(request, env);
  }
```

- [ ] **Step 4: Run the gate test and Task 3's ingest test together**

Run: `npx vitest run --project server gates tempmail-ingest`
Expected: PASS (all cases in both files)

- [ ] **Step 5: Commit Task 3 and Task 4 together** (Task 3 was left uncommitted on purpose, since its tests only pass once this routing exists)

```bash
git add package.json package-lock.json src/tempmail/ingest.js src/index.js vitest.config.js tests/server/tempmail-ingest.test.js tests/server/gates.test.js
git commit -m "feat: wire /ingest as a machine endpoint ahead of the origin/session gates"
```

---

### Task 5: The `/api/tempmail/*` REST API

**Files:**
- Create: `src/api/tempmail.js`
- Modify: `src/index.js` (wire the ten routes)
- Test: `tests/server/tempmail-api.test.js`

**Interfaces:**
- Consumes: every export from `src/db/tempmail.js` (Task 1).
- Produces: `handleListAddresses`, `handleCreateAddress`, `handleRelabelAddress`,
  `handleDeleteAddress`, `handleInbox`, `handleGetMessage`, `handleDeleteMessage`,
  `handleMarkUnread`, `handleGetTempmailSettings`, `handleSetTempmailSettings`
  — each `(request, env, url?) => Response`, matching the calling convention
  every other `src/api/*.js` handler in this codebase already uses.

- [ ] **Step 1: Write the failing tests** (ported from Tempmail's
  `test/addresses.test.js` + `test/inbox.test.js`, retargeted at SamuelOS's
  session cookie instead of Tempmail's own, since `/api/tempmail/*` rides
  the central gate in `src/index.js` — no per-route auth call needed)

```js
// tests/server/tempmail-api.test.js
import { it, expect, beforeAll, beforeEach } from "vitest";
import { SELF, env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";

const BASE = "https://os.test";
const TOKEN = "a".repeat(64);

async function call(path, init = {}) {
  const ctx = createExecutionContext();
  const res = await SELF.fetch(`${BASE}${path}`, init);
  await waitOnExecutionContext(ctx);
  return res;
}

let cookie;
beforeAll(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  const res = await call("/api/setup", {
    method: "POST", headers: { origin: BASE, "content-type": "application/json" },
    body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });
  cookie = res.headers.get("set-cookie").split(";")[0];
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
  await env.DB.prepare("DELETE FROM tm_settings").run();
});

function req(path, init = {}) {
  return call(path, {
    ...init,
    headers: { origin: BASE, "content-type": "application/json", cookie, ...(init.headers || {}) },
  });
}

it("refuses every /api/tempmail/* route without a session", async () => {
  expect((await call("/api/tempmail/addresses")).status).toBe(401);
  expect((await call("/api/tempmail/inbox")).status).toBe(401);
  expect((await call("/api/tempmail/settings")).status).toBe(401);
});

it("mints an address with the apex domain", async () => {
  const res = await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "Netflix", label: "streaming" }) });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ localPart: "netflix", email: "netflix@374585.xyz" });
});

it("rejects an invalid local part and a duplicate", async () => {
  expect((await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "a..b" }) })).status).toBe(400);
  await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "dup" }) });
  expect((await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "dup" }) })).status).toBe(409);
});

it("lists addresses with message/unread counts", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "shop" }) })).json();
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1', ?, 'hi', 100)").bind(made.id).run();
  const { addresses } = await (await req("/api/tempmail/addresses")).json();
  expect(addresses[0]).toMatchObject({ localPart: "shop", messageCount: 1, unreadCount: 1 });
});

it("relabels an address", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "relab" }) })).json();
  expect((await req(`/api/tempmail/addresses/${made.id}`, { method: "PATCH", body: JSON.stringify({ label: "New label" }) })).status).toBe(200);
  const { addresses } = await (await req("/api/tempmail/addresses")).json();
  expect(addresses[0].label).toBe("New label");
});

it("deletes an address and cascades its messages", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "gone" }) })).json();
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1', ?, 'x', 1)").bind(made.id).run();
  expect((await req(`/api/tempmail/addresses/${made.id}`, { method: "DELETE" })).status).toBe(200);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(0);
});

it("lists the inbox newest first and marks read on open", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "inbox" }) })).json();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m1',?,'older','o',100)").bind(made.id),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m2',?,'newer','n',200)").bind(made.id),
  ]);
  const { messages } = await (await req("/api/tempmail/inbox")).json();
  expect(messages.map((m) => m.subject)).toEqual(["newer", "older"]);
  expect(messages[0].read).toBe(false);

  const { message } = await (await req("/api/tempmail/messages/m1")).json();
  expect(message.read).toBe(true);
});

it("marks a message unread again and deletes it", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "u" }) })).json();
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1',?,'s',1)").bind(made.id).run();
  await req("/api/tempmail/messages/m1"); // marks read
  expect((await req("/api/tempmail/messages/m1/unread", { method: "POST" })).status).toBe(200);
  const row = await env.DB.prepare("SELECT read_at FROM tm_messages WHERE id = 'm1'").first();
  expect(row.read_at).toBeNull();
  expect((await req("/api/tempmail/messages/m1", { method: "DELETE" })).status).toBe(200);
});

it("gets and sets the retention setting, rejecting an out-of-range value", async () => {
  expect(await (await req("/api/tempmail/settings")).json()).toEqual({ retentionDays: 30 });
  expect((await req("/api/tempmail/settings", { method: "POST", body: JSON.stringify({ retentionDays: 0 }) })).status).toBe(400);
  expect((await req("/api/tempmail/settings", { method: "POST", body: JSON.stringify({ retentionDays: 10 }) })).status).toBe(200);
  expect(await (await req("/api/tempmail/settings")).json()).toEqual({ retentionDays: 10 });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run --project server tempmail-api`
Expected: FAIL — `/api/tempmail/*` 404s (no route exists yet)

- [ ] **Step 3: Implement `src/api/tempmail.js`**

```js
// The Temp Mail REST API. No checkOrigin/requireSession calls here on
// purpose -- src/index.js gates the whole /api/* namespace centrally, the
// same pattern src/api/calendar.js documents and follows.
import { json, readJson, HttpError } from "../lib/http.js";
import { isLocalPart } from "../lib/validate.js";
import {
  listAddresses, createAddress, relabelAddress, deleteAddress, findAddressByLocalPart,
  listInbox, getMessage, markRead, markUnread, deleteMessage,
  getTmSettings, setRetentionDays,
} from "../db/tempmail.js";

const PAGE_SIZE = 50;
const RETENTION_MAX = 365;

function addressJson(row, domain) {
  return { ...row, email: `${row.localPart}@${domain}` };
}

export async function handleListAddresses(request, env) {
  const domain = (env.MAIL_DOMAIN || "").toLowerCase();
  const rows = await listAddresses(env.DB);
  return json({ addresses: rows.map((r) => addressJson(r, domain)) });
}

export async function handleCreateAddress(request, env) {
  const domain = (env.MAIL_DOMAIN || "").toLowerCase();
  const body = await readJson(request);
  const local = typeof body.localPart === "string" ? body.localPart.trim().toLowerCase() : "";
  if (!isLocalPart(local)) return json({ error: "invalid address name" }, 400);
  const label = typeof body.label === "string" ? body.label.slice(0, 80) : null;
  if (await findAddressByLocalPart(env.DB, local)) return json({ error: "address already exists" }, 409);
  const id = crypto.randomUUID();
  await createAddress(env.DB, { id, localPart: local, label, createdAt: Math.floor(Date.now() / 1000) });
  return json({ id, localPart: local, email: `${local}@${domain}` });
}

export async function handleRelabelAddress(request, env, url) {
  const id = url.pathname.split("/").pop();
  const body = await readJson(request);
  if (body.label !== undefined) {
    await relabelAddress(env.DB, id, body.label === null ? null : String(body.label).slice(0, 80));
  }
  return json({ ok: true });
}

export async function handleDeleteAddress(request, env, url) {
  const id = url.pathname.split("/").pop();
  await deleteAddress(env.DB, id);
  return json({ ok: true });
}

export async function handleInbox(request, env, url) {
  const addressId = url.searchParams.get("address_id");
  const cursor = url.searchParams.get("cursor");
  const page = await listInbox(env.DB, { addressId, cursor, pageSize: PAGE_SIZE });
  return json({ messages: page.messages, next_cursor: page.nextCursor });
}

export async function handleGetMessage(request, env, url) {
  const id = url.pathname.split("/").pop();
  const row = await getMessage(env.DB, id);
  if (!row) throw new HttpError(404, "not found");
  if (row.readAt == null) await markRead(env.DB, id, Math.floor(Date.now() / 1000));
  const fresh = await getMessage(env.DB, id);
  return json({ message: { ...fresh, read: true }, attachments: fresh.attachments });
}

export async function handleDeleteMessage(request, env, url) {
  // /api/tempmail/messages/:id -- the id is the last segment.
  const id = url.pathname.split("/").pop();
  const existing = await getMessage(env.DB, id);
  if (!existing) throw new HttpError(404, "not found");
  await deleteMessage(env.DB, id);
  return json({ ok: true });
}

export async function handleMarkUnread(request, env, url) {
  // /api/tempmail/messages/:id/unread -- the id is the second-to-last
  // segment (the last is the literal "unread").
  const segments = url.pathname.split("/");
  const id = segments[segments.length - 2];
  await markUnread(env.DB, id);
  return json({ ok: true });
}

export async function handleGetTempmailSettings(request, env) {
  const { retentionDays } = await getTmSettings(env.DB);
  return json({ retentionDays });
}

export async function handleSetTempmailSettings(request, env) {
  const body = await readJson(request);
  const days = Number(body.retentionDays);
  if (!Number.isInteger(days) || days < 1 || days > RETENTION_MAX) {
    return json({ error: `retention must be between 1 and ${RETENTION_MAX} days` }, 400);
  }
  await setRetentionDays(env.DB, days);
  return json({ retentionDays: days });
}
```

- [ ] **Step 4: Add `src/lib/validate.js`** (small, ported from Tempmail —
  not worth its own task)

```js
export function isLocalPart(s) {
  if (typeof s !== "string" || s.length < 1 || s.length > 64) return false;
  if (s.includes("..")) return false;
  return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(s) || /^[a-z0-9]$/.test(s);
}
```

- [ ] **Step 5: Wire the ten routes into `src/index.js`**

Add the import and, after the existing `/api/calendar-feed/refresh` line:

```js
import {
  handleListAddresses, handleCreateAddress, handleRelabelAddress, handleDeleteAddress,
  handleInbox, handleGetMessage, handleDeleteMessage, handleMarkUnread,
  handleGetTempmailSettings, handleSetTempmailSettings,
} from "./api/tempmail.js";
```

```js
  // Phase 5a. All ten session-gated by the block above -- deliberately
  // absent from OPEN_PATHS, and tests/server/tempmail-api.test.js enumerates
  // each route to pin that.
  if (path === "/api/tempmail/addresses" && method === "GET") return handleListAddresses(request, env);
  if (path === "/api/tempmail/addresses" && method === "POST") return handleCreateAddress(request, env);
  if (/^\/api\/tempmail\/addresses\/[\w-]+$/.test(path) && method === "PATCH") return handleRelabelAddress(request, env, url);
  if (/^\/api\/tempmail\/addresses\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteAddress(request, env, url);
  if (path === "/api/tempmail/inbox" && method === "GET") return handleInbox(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+$/.test(path) && method === "GET") return handleGetMessage(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteMessage(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+\/unread$/.test(path) && method === "POST") return handleMarkUnread(request, env, url);
  if (path === "/api/tempmail/settings" && method === "GET") return handleGetTempmailSettings(request, env);
  if (path === "/api/tempmail/settings" && method === "POST") return handleSetTempmailSettings(request, env);
```

- [ ] **Step 6: Run the full server suite**

Run: `npx vitest run --project server`
Expected: PASS, no regressions in any prior test file

- [ ] **Step 7: Commit**

```bash
git add src/api/tempmail.js src/lib/validate.js src/index.js tests/server/tempmail-api.test.js
git commit -m "feat: /api/tempmail REST API for addresses, inbox and settings"
```

---

### Task 6: Retention sweep on `/api/tick`

**Files:**
- Modify: `src/api/tick.js`
- Test: `tests/server/tick.test.js` (extend)

**Interfaces:**
- Consumes: `sweepTempmail`, `getTmSettings` (Task 1).

- [ ] **Step 1: Confirm the existing test helpers in `tests/server/tick.test.js`**

Already read: the file's own `tick({ secret, tsSec, ... })` helper POSTs a
correctly HMAC-signed body to `/api/tick` via its local `call()` wrapper,
which itself calls `waitOnExecutionContext(ctx)` (from `cloudflare:test`) —
that already resolves every `ctx.waitUntil(...)` promise `handleTick`
registers before `call()` returns, so no separate "await the background
work" step is needed. The new tests below reuse `tick()` exactly as
`refreshStaleFeed`'s own tests in this file already do — no new helper.

- [ ] **Step 2: Write the failing test**

```js
// Append to tests/server/tick.test.js:
it("sweeps temp mail once per stale day", async () => {
  await env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at) VALUES ('a1','old',1,1)").run();
  const staleCutoff = Math.floor(Date.now() / 1000) - 40 * 86400;
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','a1','old',?)").bind(staleCutoff).run();

  await tick();

  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(0);
  const settings = await env.DB.prepare("SELECT last_sweep_at FROM tm_settings WHERE id = 1").first();
  expect(settings.last_sweep_at).not.toBeNull();
});

it("skips the sweep when last_sweep_at is recent", async () => {
  const recentMs = Date.now() - 60 * 1000;
  await env.DB.prepare("INSERT INTO tm_settings (id, retention_days, last_sweep_at) VALUES (1, 30, ?)").bind(recentMs).run();
  await env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at) VALUES ('a1','x',1,1)").run();
  const staleCutoff = Math.floor(Date.now() / 1000) - 40 * 86400;
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','a1','old',?)").bind(staleCutoff).run();

  await tick();

  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(1); // untouched -- swept within the last 24h already
});
```

Both tests need no `beforeEach` addition beyond what's already in the file —
add `await env.DB.prepare("DELETE FROM tm_messages").run(); await env.DB.prepare("DELETE FROM tm_addresses").run(); await env.DB.prepare("DELETE FROM tm_settings").run();`
to the file's existing `beforeEach` block alongside its other table resets.

- [ ] **Step 3: Run to verify it fails**

Run: `npx vitest run --project server tick`
Expected: FAIL — nothing sweeps yet

- [ ] **Step 4: Implement the sweep step in `src/api/tick.js`**

```js
// Add the import:
import { sweepTempmail, getTmSettings } from "../db/tempmail.js";

// Add alongside refreshStaleFeed/runReminders (same failure-isolation shape --
// a sweep bug must never stop the 9 AM push):
const SWEEP_STALE_MS = 24 * 60 * 60 * 1000;

async function sweepTempmailIfStale(env, now) {
  try {
    const { lastSweepAt } = await getTmSettings(env.DB);
    if (lastSweepAt && now.getTime() - lastSweepAt < SWEEP_STALE_MS) return;
    await sweepTempmail(env.DB, Math.floor(now.getTime() / 1000));
  } catch (err) {
    console.error("tempmail sweep failed during tick:", errMsg(err));
  }
}
```

Then in `handleTick`, alongside the existing two opportunistic steps:

```js
  ctx.waitUntil(refreshStaleFeed(env));
  ctx.waitUntil(runReminders(env, now));
  ctx.waitUntil(sweepTempmailIfStale(env, now));
```

- [ ] **Step 5: Run to verify it passes**

Run: `npx vitest run --project server tick`
Expected: PASS

- [ ] **Step 6: Run the full server suite**

Run: `npx vitest run --project server`
Expected: PASS, no regressions

- [ ] **Step 7: Commit**

```bash
git add src/api/tick.js tests/server/tick.test.js
git commit -m "feat: retention sweep rides the /api/tick cron instead of a traffic-piggyback"
```

---

### Task 6b: Per-address expiry, replacing the global retention window

**Added 2026-09-01, after Tasks 1, 5 and 6 had already shipped and passed
review.** Samuel asked for per-address wipe timing instead of one daily
cleanup: every address gets its own expiry, defaulting to 24 hours from
creation, individually adjustable, and when it expires the WHOLE address is
deleted (cascading its messages) — not just old messages inside it. Nothing
about Tempmail has deployed live yet, so this rewrites the relevant pieces
of Tasks 1/5/6 in place rather than layering a migration on top of them.
Full rationale: the design doc's 2026-09-01 amendment (§3, §5, §6, §7).

**Files:**
- Modify: `schema.sql` (edit the `tm_addresses`/`tm_settings` blocks Task 1 added)
- Modify: `src/db/tempmail.js` (Task 1's module)
- Modify: `tests/server/tempmail-db.test.js` (Task 1's tests)
- Modify: `src/tempmail/ingest.js` (Task 3's handler)
- Modify: `src/api/tempmail.js` (Task 5's routes)
- Modify: `tests/server/tempmail-api.test.js` (Task 5's tests)
- Modify: `src/api/tick.js` (Task 6/6-fix's sweep step)
- Modify: `tests/server/tick.test.js` (Task 6's tests)

**Interfaces:**
- Changes: `createAddress(db, {id, localPart, label, createdAt, expiresAt})`
  (was: no `expiresAt`), `resolveOrCreateAddress(db, {localPart, now,
  maxAddresses, expiryHours})` (was: no `expiryHours`), `getTmSettings(db)` →
  `{ defaultExpiryHours, lastSweepAt }` (was: `{ retentionDays, lastSweepAt
  }`), `sweepTempmail(db, now)` (unchanged signature, entirely different
  body).
- Adds: `setAddressExpiry(db, id, expiresAt)`, `setDefaultExpiryHours(db,
  hours)` (replaces `setRetentionDays`).
- Removes: `setRetentionDays` (renamed, not kept alongside).

- [ ] **Step 1: Edit the schema in place**

In `schema.sql`, replace the `tm_addresses` and `tm_settings` blocks Task 1
added:

```sql
CREATE TABLE tm_addresses (
  id           TEXT    PRIMARY KEY,
  local_part   TEXT    UNIQUE NOT NULL,
  label        TEXT,
  auto_created INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  -- Unix seconds. When the sweep passes this moment, this address AND
  -- every message in it are deleted together -- see sweepTempmail below.
  -- Set at creation to created_at + (requested or default) hours, and
  -- freely rewritable afterward via PATCH /api/tempmail/addresses/:id.
  expires_at   INTEGER NOT NULL
);

CREATE TABLE tm_messages (
  id                 TEXT    PRIMARY KEY,
  address_id         TEXT    NOT NULL REFERENCES tm_addresses(id),
  from_addr          TEXT,
  from_name          TEXT,
  to_addr            TEXT,
  subject            TEXT,
  text_body          TEXT,
  html_body          TEXT,
  snippet            TEXT,
  attachments_json   TEXT,
  size_bytes         INTEGER,
  read_at            INTEGER,
  ingest_signature   TEXT    UNIQUE,
  created_at         INTEGER NOT NULL
);
CREATE INDEX idx_tm_messages_created ON tm_messages(created_at DESC, id DESC);
CREATE INDEX idx_tm_messages_address ON tm_messages(address_id);

CREATE TABLE tm_settings (
  id                     INTEGER PRIMARY KEY CHECK (id = 1),
  -- Hours a NEW address gets when its creator doesn't request a custom
  -- value. Changing this never touches an address that already exists --
  -- each one owns its own expires_at from the moment it's created.
  default_expiry_hours   INTEGER NOT NULL DEFAULT 24,
  last_sweep_at          INTEGER  -- heartbeat only now; see Step 4 below
);
```

(`tm_messages` is unchanged — reproduced above only so the file reads as one
coherent block; do not touch it beyond confirming it still matches.)

- [ ] **Step 2: Rewrite the failing/changed tests in `tests/server/tempmail-db.test.js`**

Replace the settings and sweep tests:

```js
it("getTmSettings defaults to 24 hours when no row exists, and setDefaultExpiryHours upserts", async () => {
  expect(await getTmSettings(env.DB)).toEqual({ defaultExpiryHours: 24, lastSweepAt: null });
  await setDefaultExpiryHours(env.DB, 6);
  expect((await getTmSettings(env.DB)).defaultExpiryHours).toBe(6);
});

it("createAddress and resolveOrCreateAddress both store and return expiresAt", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "manual", label: null, createdAt: 1000, expiresAt: 1000 + 3600 });
  const rows = await listAddresses(env.DB);
  expect(rows[0].expiresAt).toBe(1000 + 3600);

  const auto = await resolveOrCreateAddress(env.DB, { localPart: "auto", now: 2000, maxAddresses: 500, expiryHours: 2 });
  expect(auto.expiresAt).toBe(2000 + 2 * 3600);
});

it("setAddressExpiry re-arms an existing address's timer", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1000, expiresAt: 1000 + 3600 });
  await setAddressExpiry(env.DB, "a1", 5000);
  const rows = await listAddresses(env.DB);
  expect(rows[0].expiresAt).toBe(5000);
});

it("sweepTempmail deletes an expired address and cascades its messages, but leaves an unexpired one (and its messages) alone", async () => {
  const NOW = 1_000_000_000;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('expired','expired',1,1,?)").bind(NOW - 10),
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('alive','alive',0,1,?)").bind(NOW + 10000),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','expired','old',1)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m2','alive','keep',1)"),
  ]);
  await sweepTempmail(env.DB, NOW);
  const addresses = await env.DB.prepare("SELECT id FROM tm_addresses").all();
  expect(addresses.results.map((r) => r.id)).toEqual(["alive"]);
  const messages = await env.DB.prepare("SELECT id FROM tm_messages").all();
  expect(messages.results.map((r) => r.id)).toEqual(["m2"]);
});

it("sweepTempmail treats auto-created and hand-minted addresses identically -- auto_created no longer matters to it", async () => {
  const NOW = 1_000_000_000;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('auto-expired','a',1,1,?)").bind(NOW - 10),
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('manual-expired','m',0,1,?)").bind(NOW - 10),
  ]);
  await sweepTempmail(env.DB, NOW);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first();
  expect(n.n).toBe(0);
});
```

Remove the old `"getTmSettings defaults to 30 days..."` and
`"sweepTempmail deletes messages past the retention window..."` tests Task 1
wrote — they test behavior that no longer exists. Update every other test in
this file that calls `createAddress`/`resolveOrCreateAddress` without an
`expiresAt`/`expiryHours` argument to pass one (any value is fine for tests
that aren't specifically about expiry, e.g. `expiresAt: 999999999999` far in
the future so the row is never swept mid-test).

- [ ] **Step 3: Rewrite `src/db/tempmail.js`**

```js
function rowToAddress(row) {
  return {
    id: row.id, localPart: row.local_part, label: row.label,
    autoCreated: !!row.auto_created, createdAt: row.created_at,
    expiresAt: row.expires_at,
    messageCount: row.message_count ?? 0, unreadCount: row.unread_count ?? 0,
  };
}
```

```js
export async function createAddress(db, { id, localPart, label, createdAt, expiresAt }) {
  await db.prepare(
    "INSERT INTO tm_addresses (id, local_part, label, auto_created, created_at, expires_at) VALUES (?, ?, ?, 0, ?, ?)"
  ).bind(id, localPart, label, createdAt, expiresAt).run();
}
```

```js
export async function setAddressExpiry(db, id, expiresAt) {
  await db.prepare("UPDATE tm_addresses SET expires_at = ? WHERE id = ?").bind(expiresAt, id).run();
}
```

`GUARDED_INSERT_SQL` needs an `expires_at` column added to its INSERT list —
the guard logic itself (the `WHERE (SELECT COUNT...) < ?` clause and `ON
CONFLICT`) is unchanged. Six columns
(`id, local_part, label, auto_created, created_at, expires_at`), with
`label` a literal `NULL` and `auto_created` a literal `1`, leaves four bound
values from the row itself (`id, local_part, created_at, expires_at`) plus
the guard's own `maxAddresses` bind — five `?` placeholders total, in that
order:

```js
export const GUARDED_INSERT_SQL =
  "INSERT INTO tm_addresses (id, local_part, label, auto_created, created_at, expires_at) " +
  "SELECT ?, ?, NULL, 1, ?, ? WHERE (SELECT COUNT(*) FROM tm_addresses) < ? " +
  "ON CONFLICT(local_part) DO NOTHING";
```

(Bind order for this statement: `id, localPart, createdAt, expiresAt,
maxAddresses` — matching `resolveOrCreateAddress`'s `.bind(...)` call
below exactly.)

```js
export async function resolveOrCreateAddress(db, { localPart, now, maxAddresses, expiryHours }) {
  const existing = await findAddressByLocalPart(db, localPart);
  if (existing) return existing;

  const expiresAt = now + expiryHours * 3600;
  await db.prepare(GUARDED_INSERT_SQL)
    .bind(crypto.randomUUID(), localPart, now, expiresAt, maxAddresses).run();

  return findAddressByLocalPart(db, localPart);
}
```

```js
export async function getTmSettings(db) {
  const row = await db.prepare("SELECT default_expiry_hours, last_sweep_at FROM tm_settings WHERE id = 1").first();
  return { defaultExpiryHours: row?.default_expiry_hours ?? 24, lastSweepAt: row?.last_sweep_at ?? null };
}

export async function setDefaultExpiryHours(db, hours) {
  await db.prepare(
    "INSERT INTO tm_settings (id, default_expiry_hours) VALUES (1, ?) " +
    "ON CONFLICT(id) DO UPDATE SET default_expiry_hours = excluded.default_expiry_hours"
  ).bind(hours).run();
}

// Parameter named `at`, not `atMs` -- every timestamp in this module is
// unix SECONDS (this exact naming mistake was caught and fixed once
// already in Task 1's review; do not reintroduce it here).
export async function recordSweep(db, at) {
  await db.prepare(
    "INSERT INTO tm_settings (id, default_expiry_hours, last_sweep_at) VALUES (1, 24, ?) " +
    "ON CONFLICT(id) DO UPDATE SET last_sweep_at = excluded.last_sweep_at"
  ).bind(at).run();
}

// Every address carries its own expiry now, so this is one DELETE per
// table instead of a message-age cutoff plus a separate orphan-address
// cleanup -- the auto_created flag no longer affects the sweep at all.
export async function sweepTempmail(db, now) {
  await db.prepare(
    "DELETE FROM tm_messages WHERE address_id IN " +
    "(SELECT id FROM tm_addresses WHERE expires_at < ?)"
  ).bind(now).run();
  await db.prepare("DELETE FROM tm_addresses WHERE expires_at < ?").bind(now).run();
  await recordSweep(db, now);
}
```

`listAddresses`, `findAddressByLocalPart`, `listInbox`, `getMessage`,
`markRead`, `markUnread`, `deleteAddress`, `deleteMessage` are unchanged —
do not touch them beyond the `rowToAddress` update above, which
`listAddresses` and `findAddressByLocalPart` already call through.

- [ ] **Step 4: Update `src/tempmail/ingest.js`**

`handleIngest`'s call to `resolveOrCreateAddress` needs an `expiryHours` —
read it from settings once per request, right before the call:

```js
// Replace the existing resolveOrCreateAddress call site with:
const { defaultExpiryHours } = await getTmSettings(env.DB);
const address = await resolveOrCreateAddress(env.DB, {
  localPart: baseLocal, now, maxAddresses: LIMITS.maxAddresses, expiryHours: defaultExpiryHours,
});
```

Add `getTmSettings` to this file's existing import from `../db/tempmail.js`.
No test changes needed in `tests/server/tempmail-ingest.test.js` — none of
its assertions inspect `expires_at`, and the new settings row defaults to 24
hours automatically via `getTmSettings`'s own default, so every existing
test still passes unmodified.

- [ ] **Step 5: Update `src/api/tempmail.js`**

```js
// handleCreateAddress: accept an optional expiryHours in the body.
export async function handleCreateAddress(request, env) {
  const domain = (env.MAIL_DOMAIN || "").toLowerCase();
  const body = await readJson(request);
  const local = typeof body.localPart === "string" ? body.localPart.trim().toLowerCase() : "";
  if (!isLocalPart(local)) return json({ error: "invalid address name" }, 400);
  const label = typeof body.label === "string" ? body.label.slice(0, 80) : null;
  if (await findAddressByLocalPart(env.DB, local)) return json({ error: "address already exists" }, 409);

  const now = Math.floor(Date.now() / 1000);
  let hours = Number(body.expiryHours);
  if (!Number.isFinite(hours) || hours <= 0) {
    hours = (await getTmSettings(env.DB)).defaultExpiryHours;
  }
  const expiresAt = now + hours * 3600;

  const id = crypto.randomUUID();
  await createAddress(env.DB, { id, localPart: local, label, createdAt: now, expiresAt });
  return json({ id, localPart: local, email: `${local}@${domain}`, expiresAt });
}
```

```js
// handleRelabelAddress: also accept expiresAt (an absolute unix-seconds
// timestamp the client computes -- e.g. "extend 24h" sends now + 24*3600).
export async function handleRelabelAddress(request, env, url) {
  const id = url.pathname.split("/").pop();
  const body = await readJson(request);
  if (body.label !== undefined) {
    await relabelAddress(env.DB, id, body.label === null ? null : String(body.label).slice(0, 80));
  }
  if (body.expiresAt !== undefined) {
    const expiresAt = Number(body.expiresAt);
    if (!Number.isFinite(expiresAt)) return json({ error: "invalid expiresAt" }, 400);
    await setAddressExpiry(env.DB, id, expiresAt);
  }
  return json({ ok: true });
}
```

```js
// Settings routes, renamed:
export async function handleGetTempmailSettings(request, env) {
  const { defaultExpiryHours } = await getTmSettings(env.DB);
  return json({ defaultExpiryHours });
}

export async function handleSetTempmailSettings(request, env) {
  const body = await readJson(request);
  const hours = Number(body.defaultExpiryHours);
  if (!Number.isInteger(hours) || hours < 1 || hours > EXPIRY_HOURS_MAX) {
    return json({ error: `default expiry must be between 1 and ${EXPIRY_HOURS_MAX} hours` }, 400);
  }
  await setDefaultExpiryHours(env.DB, hours);
  return json({ defaultExpiryHours: hours });
}
```

Replace the module's `RETENTION_MAX = 365` constant with `EXPIRY_HOURS_MAX =
720` (30 days in hours), and update the import line at the top of the file
to pull in `setAddressExpiry`/`setDefaultExpiryHours` in place of
`setRetentionDays`, plus `getTmSettings` (already imported).

Update `tests/server/tempmail-api.test.js`: replace the
`"gets and sets the retention setting..."` test with:

```js
it("gets and sets the default expiry hours, rejecting an out-of-range value", async () => {
  expect(await (await req("/api/tempmail/settings")).json()).toEqual({ defaultExpiryHours: 24 });
  expect((await req("/api/tempmail/settings", { method: "POST", body: JSON.stringify({ defaultExpiryHours: 0 }) })).status).toBe(400);
  expect((await req("/api/tempmail/settings", { method: "POST", body: JSON.stringify({ defaultExpiryHours: 6 }) })).status).toBe(200);
  expect(await (await req("/api/tempmail/settings")).json()).toEqual({ defaultExpiryHours: 6 });
});

it("mints an address with a custom expiry, and can re-arm it later", async () => {
  const now = Math.floor(Date.now() / 1000);
  const made = await (await req("/api/tempmail/addresses", {
    method: "POST", body: JSON.stringify({ localPart: "custom", expiryHours: 2 }),
  })).json();
  expect(made.expiresAt).toBeGreaterThanOrEqual(now + 2 * 3600 - 5);
  expect(made.expiresAt).toBeLessThanOrEqual(now + 2 * 3600 + 5);

  const newExpiry = now + 5000;
  expect((await req(`/api/tempmail/addresses/${made.id}`, {
    method: "PATCH", body: JSON.stringify({ expiresAt: newExpiry }),
  })).status).toBe(200);
  const { addresses } = await (await req("/api/tempmail/addresses")).json();
  expect(addresses.find((a) => a.id === made.id).expiresAt).toBe(newExpiry);
});
```

- [ ] **Step 6: Remove the staleness gate in `src/api/tick.js`, run every tick**

Per the design doc's §6 amendment: per-address expiry wants reasonably
precise timing, so the once-a-day gate is gone. Replace
`sweepTempmailIfStale` with an unconditional call:

```js
// Remove sweepTempmailIfStale and SWEEP_STALE_MS entirely. Replace the
// ctx.waitUntil(sweepTempmailIfStale(env, now)) call with:
ctx.waitUntil(sweepTempmailOnTick(env, now));
```

```js
// New, replacing the old gated function -- same try/catch-and-log shape as
// refreshStaleFeed/runReminders, just no staleness check.
async function sweepTempmailOnTick(env, now) {
  try {
    await sweepTempmail(env.DB, Math.floor(now.getTime() / 1000));
  } catch (err) {
    console.error("tempmail sweep failed during tick:", errMsg(err));
  }
}
```

Update `tests/server/tick.test.js`: replace the two sweep tests (`"sweeps
temp mail once per stale day"` and `"skips the sweep when last_sweep_at is
recent"`) with:

```js
it("sweeps an expired temp-mail address on every tick, without needing to wait a day", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('a1','old',1,1,?)").bind(nowSec - 10).run();
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','a1','old',1)").run();

  await tick();

  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first();
  expect(n.n).toBe(0);
});

it("leaves an unexpired temp-mail address untouched", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('a1','fresh',1,1,?)").bind(nowSec + 10000).run();

  await tick();

  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first();
  expect(n.n).toBe(1);
});
```

- [ ] **Step 7: Run the full server suite**

Run: `npx vitest run --project server`
Expected: PASS, no regressions in any other test file (calendar, debrief,
auth, sync, etc. are untouched by this task)

- [ ] **Step 8: Commit**

```bash
git add schema.sql src/db/tempmail.js tests/server/tempmail-db.test.js \
        src/tempmail/ingest.js src/api/tempmail.js tests/server/tempmail-api.test.js \
        src/api/tick.js tests/server/tick.test.js
git commit -m "feat: replace global retention with per-address expiry, adjustable, sweeps every tick"
```

---

### Task 7: Dock wiring — the empty Temp Mail overlay

**Files:**
- Modify: `client/main.js`
- Test: manual (screenshot-verified in Task 13; this task has no unit test
  of its own, matching how Task 12 in Phase 1 — the shell/dock scaffold —
  shipped with none)

**Interfaces:**
- Produces: `openTempmail()`/`closeTempmail()` wired the same way as
  `openNotes()`/`closeNotes()`. `client/ui/tempmail.js`'s eventual
  `mountTempmail(el, { fetchImpl }) → unmount` is the contract Task 10 fills
  in; this task stubs it so the dock tile and routing work end to end before
  any real UI exists.

- [ ] **Step 1: Flip the dock tile on**

In `client/main.js`, change:

```js
{ id: "tempmail", label: "Temp Mail", icon: "TM", enabled: false, phase: 5 },
```

to:

```js
{ id: "tempmail", label: "Temp Mail", icon: "TM", enabled: true },
```

- [ ] **Step 2: Add the overlay mount/unmount pair, same shape as Notes**

```js
import { mountTempmail } from "./ui/tempmail.js";

let tempmailMount = null;
let tempmailUnmount = null;
let tempmailOpen = false;

function ensureTempmailMount() {
  if (!tempmailMount) {
    tempmailMount = document.createElement("div");
    document.body.append(tempmailMount);
  }
  return tempmailMount;
}

function openTempmail() {
  if (tempmailOpen) return;
  tempmailOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureTempmailMount();
  try {
    tempmailUnmount = mountTempmail(mountEl, { fetchImpl: fetch });
  } catch (err) {
    console.error("tempmail failed to mount:", err);
    tempmailUnmount = null;
    mountEl.textContent = "";
    const message = document.createElement("p");
    message.className = "settings-error";
    message.textContent = "Couldn't load Temp Mail. Reload to try again.";
    mountEl.append(message);
  }
}

function closeTempmail() {
  if (!tempmailOpen) return;
  tempmailOpen = false;
  setOverlayOpen(false);
  if (tempmailUnmount) {
    tempmailUnmount();
    tempmailUnmount = null;
  }
  if (tempmailMount) tempmailMount.textContent = "";
}
```

(`mountTempmail` is synchronous and DOM-only — no `getStore()`/IndexedDB
involved, per the design doc §2 — so this follows the Settings/Calendar
`try/catch` shape rather than the Habits/Tasks/Notes `.then().catch()` shape
those cards use for their async `getStore()` chain.)

- [ ] **Step 3: Wire into `syncOverlaysWithHash()` and `onNavigate()`**

```js
  // inside syncOverlaysWithHash(), alongside the #/notes branch:
  if (location.hash === "#/tempmail") {
    closeSettings(); closeCalendar(); closeNotes(); openTempmail();
    if (shellHandle) shellHandle.setActiveApp("tempmail");
    return;
  }
```

```js
  // in the final fall-through branch:
  closeSettings();
  closeCalendar();
  closeNotes();
  closeTempmail();
```

```js
  // inside onNavigate():
  if (id === "tempmail") location.hash = "#/tempmail";
```

- [ ] **Step 4: Create a stub `client/ui/tempmail.js`** (real content in
  Task 10 — this exists now only so `client/main.js` imports something real)

```js
// Stub -- replaced in full by Task 10. Exists now so client/main.js's
// import resolves and the dock tile/hash routing can be verified before
// the real address/inbox/message panes are built.
export function mountTempmail(el, { fetchImpl = fetch } = {}) {
  el.textContent = "";
  const p = document.createElement("p");
  p.textContent = "Temp Mail (under construction)";
  el.append(p);
  return () => {};
}
```

- [ ] **Step 5: Manual check**

Run: `npm run build && npx wrangler dev --port 8787`, open the app, click
the Temp Mail dock tile.
Expected: the overlay opens showing the stub text, the dock highlights the
tile, closing (Escape/scrim/URL hash clear) works exactly like Notes does.

- [ ] **Step 6: Commit**

```bash
git add client/main.js client/ui/tempmail.js
git commit -m "feat: wire the Temp Mail dock tile and overlay routing (stub content)"
```

---

### Task 8: Address pane (`client/ui/tempmail-addresses.js`)

**Amended 2026-09-01** for per-address expiry (see the design doc's §3/§5/§7.1
amendment): each address shows a countdown to its own `expiresAt`, an
"extend" control that re-arms it, and the mint form gains an optional hours
field.

**Files:**
- Create: `client/ui/tempmail-addresses.js`
- Test: `tests/client/tempmail-addresses.test.js`

**Interfaces:**
- Consumes: nothing beyond `fetchImpl` (network only, no store).
- Produces: `mountAddressPane(el, { fetchImpl, onSelect, selectedId }) →
  { refresh, destroy }`. `onSelect(addressId)` is called when the owner taps
  an address; Task 10's orchestrator wires it to switch the inbox pane.
  Every address object from the API now carries `expiresAt` (unix seconds).

This file's DOM-building logic is not itself unit-testable (no jsdom, per
this codebase's convention) — the test file covers only its two pure helper
functions, matching how every other `client/ui/*.js` file in this codebase
splits "pure data shaping" (tested directly) from "DOM building" (verified
live in Task 13).

- [ ] **Step 1: Write the failing test for the pure helpers**

```js
// tests/client/tempmail-addresses.test.js
import { it, expect } from "vitest";
import { addressDisplayName, sortAddressesNewestFirst, formatExpiry } from "../../client/ui/tempmail-addresses.js";

it("prefers the label over the raw local part", () => {
  expect(addressDisplayName({ localPart: "netflix", label: "Streaming" })).toBe("Streaming");
  expect(addressDisplayName({ localPart: "netflix", label: null })).toBe("netflix");
});

it("sorts newest-created first", () => {
  const rows = [{ id: "a", createdAt: 1 }, { id: "b", createdAt: 3 }, { id: "c", createdAt: 2 }];
  expect(sortAddressesNewestFirst(rows).map((r) => r.id)).toEqual(["b", "c", "a"]);
});

it("formats a countdown in the largest sensible unit, and flags urgency", () => {
  const nowSec = 1_700_000_000;
  expect(formatExpiry(nowSec + 2 * 86400, nowSec)).toEqual({ text: "expires in 2d", urgent: false });
  expect(formatExpiry(nowSec + 5 * 3600, nowSec)).toEqual({ text: "expires in 5h", urgent: false });
  expect(formatExpiry(nowSec + 45 * 60, nowSec)).toEqual({ text: "expires in 45m", urgent: true });
  expect(formatExpiry(nowSec + 30, nowSec)).toEqual({ text: "expires in 1m", urgent: true });
});

it("formats an already-expired address distinctly rather than a negative countdown", () => {
  const nowSec = 1_700_000_000;
  expect(formatExpiry(nowSec - 10, nowSec)).toEqual({ text: "expired", urgent: true });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run --project client tempmail-addresses`
Expected: FAIL — module doesn't exist

- [ ] **Step 3: Implement `client/ui/tempmail-addresses.js`**

```js
// The address pane: tear-off address tabs (the Console table's signature
// detail for Temp Mail), a "+" to mint a named address, tap-to-select, tap-
// to-delete with a two-step confirm (same pattern as calendar's Settings
// section "Remove" button). No store/IndexedDB involvement -- this talks
// straight to /api/tempmail/addresses (design doc §2).

export function addressDisplayName(addr) {
  return addr.label || addr.localPart;
}

export function sortAddressesNewestFirst(addresses) {
  return [...addresses].sort((a, b) => b.createdAt - a.createdAt);
}

// Largest sensible unit, matching a countdown a person reads at a glance
// rather than a precise duration. "urgent" (under an hour left, or already
// expired) drives the --warn/--bad coloring in app.css -- reusing the
// Console chassis's existing status language rather than inventing a
// fourth color, per the design doc's §7.1 amendment.
export function formatExpiry(expiresAt, nowSec = Math.floor(Date.now() / 1000)) {
  const remaining = expiresAt - nowSec;
  if (remaining <= 0) return { text: "expired", urgent: true };
  const days = Math.floor(remaining / 86400);
  if (days >= 1) return { text: `expires in ${days}d`, urgent: false };
  const hours = Math.floor(remaining / 3600);
  if (hours >= 1) return { text: `expires in ${hours}h`, urgent: false };
  const minutes = Math.max(1, Math.floor(remaining / 60));
  return { text: `expires in ${minutes}m`, urgent: true };
}

// Extending re-arms the timer from now, in hours -- a fixed, obvious
// increment rather than a free-text field for the common "give it more
// time" gesture. A precise custom expiry isn't exposed in the UI (the API
// accepts any expiresAt value, per the design doc §5, but the address pane
// only ever sends this one shape) -- YAGNI until Samuel asks for finer
// control than "extend by a day."
const EXTEND_HOURS = 24;

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountAddressPane(el, { fetchImpl = fetch, onSelect, selectedId = null } = {}) {
  el.textContent = "";
  el.className = "tm-address-pane";

  const list = document.createElement("div");
  list.className = "tm-address-list";

  const addRow = document.createElement("form");
  addRow.className = "tm-address-add";
  const addInput = document.createElement("input");
  addInput.type = "text";
  addInput.className = "tm-address-add-input";
  addInput.placeholder = "new-address";
  addInput.autocomplete = "off";
  addInput.spellcheck = false;
  const addHoursInput = document.createElement("input");
  addHoursInput.type = "number";
  addHoursInput.min = "1";
  addHoursInput.max = "720";
  addHoursInput.className = "tm-address-add-hours";
  addHoursInput.placeholder = "24h";
  addHoursInput.setAttribute("aria-label", "Expires after this many hours (defaults to the account setting)");
  const addButton = document.createElement("button");
  addButton.type = "submit";
  addButton.className = "tm-address-add-button";
  addButton.textContent = "+";
  addButton.setAttribute("aria-label", "Mint a new temp address");
  const addError = document.createElement("p");
  addError.className = "tm-address-error";
  addRow.append(addInput, addHoursInput, addButton);

  el.append(list, addRow, addError);

  let current = selectedId;
  let armedDeleteId = null;

  function renderRow(addr) {
    const tab = document.createElement("div");
    tab.className = "tm-address-tab";
    if (addr.id === current) tab.classList.add("tm-address-tab-active");

    const main = document.createElement("button");
    main.type = "button";
    main.className = "tm-address-tab-main";
    const name = document.createElement("span");
    name.className = "tm-address-tab-name";
    name.textContent = addressDisplayName(addr);
    main.append(name);
    if (addr.unreadCount > 0) {
      const badge = document.createElement("span");
      badge.className = "tm-address-tab-badge";
      badge.textContent = String(addr.unreadCount);
      main.append(badge);
    }
    main.addEventListener("click", () => {
      current = addr.id;
      onSelect(addr.id);
      refresh();
    });

    const expiry = formatExpiry(addr.expiresAt);
    const expiryLine = document.createElement("span");
    expiryLine.className = "tm-address-tab-expiry" + (expiry.urgent ? " tm-address-tab-expiry-urgent" : "");
    expiryLine.textContent = expiry.text;
    main.append(expiryLine);

    const extend = document.createElement("button");
    extend.type = "button";
    extend.className = "tm-address-tab-extend";
    extend.textContent = `+${EXTEND_HOURS}h`;
    extend.setAttribute("aria-label", `Extend ${addressDisplayName(addr)} by ${EXTEND_HOURS} hours`);
    extend.addEventListener("click", async (e) => {
      e.stopPropagation();
      extend.disabled = true;
      try {
        const nowSec = Math.floor(Date.now() / 1000);
        await fetchJson(fetchImpl, `/api/tempmail/addresses/${addr.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expiresAt: nowSec + EXTEND_HOURS * 3600 }),
        });
        await refresh();
      } finally {
        extend.disabled = false;
      }
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "tm-address-tab-delete";
    del.textContent = armedDeleteId === addr.id ? "Sure?" : "×";
    del.setAttribute("aria-label", `Delete ${addressDisplayName(addr)}`);
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (armedDeleteId !== addr.id) {
        armedDeleteId = addr.id;
        refresh();
        return;
      }
      await fetchJson(fetchImpl, `/api/tempmail/addresses/${addr.id}`, { method: "DELETE" });
      if (current === addr.id) { current = null; onSelect(null); }
      armedDeleteId = null;
      await refresh();
    });

    tab.append(main, extend, del);
    return tab;
  }

  async function refresh() {
    const { addresses } = await fetchJson(fetchImpl, "/api/tempmail/addresses");
    const sorted = sortAddressesNewestFirst(addresses);
    list.textContent = "";
    if (sorted.length === 0) {
      const empty = document.createElement("p");
      empty.className = "tm-address-empty";
      empty.textContent = "No addresses yet. Mint one, or wait for mail to arrive.";
      list.append(empty);
    } else {
      for (const addr of sorted) list.append(renderRow(addr));
    }
    return sorted;
  }

  addRow.addEventListener("submit", async (e) => {
    e.preventDefault();
    addError.textContent = "";
    addButton.disabled = true;
    try {
      const local = addInput.value.trim().toLowerCase();
      const body = { localPart: local };
      if (addHoursInput.value) body.expiryHours = Number(addHoursInput.value);
      const made = await fetchJson(fetchImpl, "/api/tempmail/addresses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      addInput.value = "";
      addHoursInput.value = "";
      current = made.id;
      onSelect(made.id);
      await refresh();
    } catch (err) {
      addError.textContent = err.message;
    } finally {
      addButton.disabled = false;
    }
  });

  refresh().catch((err) => {
    list.textContent = "";
    const error = document.createElement("p");
    error.className = "tm-address-error";
    error.textContent = "Couldn't load addresses. Reload to try again.";
    list.append(error);
    console.error("address pane failed to load:", err);
  });

  return { refresh, destroy() {} };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run --project client tempmail-addresses`
Expected: PASS (4 cases)

- [ ] **Step 5: Commit**

```bash
git add client/ui/tempmail-addresses.js tests/client/tempmail-addresses.test.js
git commit -m "feat: Temp Mail address pane (tear-off tabs, mint, delete, expiry countdown/extend)"
```

---

### Task 9: Inbox pane and message view

**Files:**
- Create: `client/ui/tempmail-inbox.js`
- Create: `client/ui/tempmail-message.js`
- Test: `tests/client/tempmail-inbox.test.js`
- Test: `tests/client/tempmail-message.test.js`

**Interfaces:**
- Consumes: nothing beyond `fetchImpl`.
- Produces: `mountInboxPane(el, { fetchImpl, addressId, onOpenMessage }) →
  { refresh, destroy }`; `mountMessageView(el, { fetchImpl, messageId, onBack,
  onDeleted }) → destroy`. Also exports `revealImages(html) → html` (pure
  string transform, testable without a DOM) from `tempmail-message.js`.

- [ ] **Step 1: Write the failing test for the pure helpers**

```js
// tests/client/tempmail-inbox.test.js
import { it, expect } from "vitest";
import { relativeTime } from "../../client/ui/tempmail-inbox.js";

it("formats a recent timestamp as relative time", () => {
  const now = 1_700_000_000_000;
  expect(relativeTime(now - 30 * 1000, now)).toBe("just now");
  expect(relativeTime(now - 5 * 60 * 1000, now)).toBe("5m ago");
  expect(relativeTime(now - 3 * 60 * 60 * 1000, now)).toBe("3h ago");
  expect(relativeTime(now - 2 * 86400 * 1000, now)).toBe("2d ago");
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run --project client tempmail-inbox`
Expected: FAIL — module doesn't exist

- [ ] **Step 3: Implement `client/ui/tempmail-inbox.js`**

```js
// The inbox pane for whichever address is selected (or every address, when
// none is). Sender/subject/snippet/relative-time rows; unread indicated by
// font weight, matching the Console chassis's status language rather than
// inventing a fourth marker.

export function relativeTime(atMs, nowMs = Date.now()) {
  const diffSec = Math.floor((nowMs - atMs) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountInboxPane(el, { fetchImpl = fetch, addressId = null, onOpenMessage } = {}) {
  el.textContent = "";
  el.className = "tm-inbox-pane";

  const list = document.createElement("div");
  list.className = "tm-inbox-list";
  el.append(list);

  function renderRow(msg) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "tm-inbox-row";
    if (!msg.read) row.classList.add("tm-inbox-row-unread");

    const sender = document.createElement("span");
    sender.className = "tm-inbox-sender";
    sender.textContent = msg.fromName || msg.fromAddr || "Unknown sender";

    const subject = document.createElement("span");
    subject.className = "tm-inbox-subject";
    subject.textContent = msg.subject || "(no subject)";

    const snippet = document.createElement("span");
    snippet.className = "tm-inbox-snippet";
    snippet.textContent = msg.snippet || "";

    const time = document.createElement("span");
    time.className = "tm-inbox-time";
    time.textContent = relativeTime(msg.createdAt * 1000);

    row.append(sender, subject, snippet, time);
    row.addEventListener("click", () => onOpenMessage(msg.id));
    return row;
  }

  async function refresh(newAddressId = addressId) {
    addressId = newAddressId;
    const query = addressId ? `?address_id=${encodeURIComponent(addressId)}` : "";
    const { messages } = await fetchJson(fetchImpl, `/api/tempmail/inbox${query}`);
    list.textContent = "";
    if (messages.length === 0) {
      const empty = document.createElement("p");
      empty.className = "tm-inbox-empty";
      empty.textContent = "Nothing here yet.";
      list.append(empty);
    } else {
      for (const msg of messages) list.append(renderRow(msg));
    }
  }

  refresh().catch((err) => {
    list.textContent = "";
    const error = document.createElement("p");
    error.className = "tm-inbox-error";
    error.textContent = "Couldn't load the inbox. Reload to try again.";
    list.append(error);
    console.error("inbox pane failed to load:", err);
  });

  return { refresh, destroy() {} };
}
```

- [ ] **Step 4: Implement `client/ui/tempmail-message.js`**

```js
// The message view: sandboxed iframe for HTML bodies (deferred remote
// images via data-mail-src, never auto-loaded -- src/lib/sanitize.js
// already stripped src into that attribute server-side; this is the client
// half, matching My Email's message view), monospace plain-text toggle,
// attachment metadata list (no download link -- nothing is stored).

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

// Rewrites every data-mail-src="..." into src="..." IN THE HTML STRING
// itself, before it ever reaches the iframe -- deliberately not by reaching
// into iframe.contentDocument after mount. A sandbox="" iframe (no
// allow-same-origin) gets an OPAQUE origin for its srcdoc document per the
// HTML sandboxing spec -- that opaque origin is exactly what
// allow-same-origin exists to grant back, and this iframe never sets it.
// So iframe.contentDocument is null in every standards-compliant browser
// (Chrome/Firefox/Safari all implement this), and calling
// .querySelectorAll on it would throw. Rewriting the string and
// reassigning iframe.srcdoc sidesteps the cross-origin boundary entirely
// instead of fighting it -- the browser just renders a new document, this
// time with real src attributes the sandboxed frame is free to fetch on
// its own (a locked-down document loading its own images is not a
// same-origin-access question at all).
export function revealImages(html) {
  return html.replace(/data-mail-src="([^"]*)"/g, 'src="$1" data-mail-src="$1"');
}
```

Add the covering test to a new `tests/client/tempmail-message.test.js`:

```js
// tests/client/tempmail-message.test.js
import { it, expect } from "vitest";
import { revealImages } from "../../client/ui/tempmail-message.js";

it("adds a real src alongside data-mail-src, without dropping the marker attribute", () => {
  const html = '<p>hi</p><img data-mail-src="https://track.test/pixel.gif">';
  const out = revealImages(html);
  expect(out).toContain('src="https://track.test/pixel.gif" data-mail-src="https://track.test/pixel.gif"');
});

it("handles multiple images independently", () => {
  const html = '<img data-mail-src="https://a.test/1.png"><img data-mail-src="https://b.test/2.png">';
  const out = revealImages(html);
  expect(out).toContain('src="https://a.test/1.png"');
  expect(out).toContain('src="https://b.test/2.png"');
});

it("leaves html with no deferred images untouched", () => {
  const html = "<p>no images here</p>";
  expect(revealImages(html)).toBe(html);
});
```

Continuing in `client/ui/tempmail-message.js`:

```js
export function mountMessageView(el, { fetchImpl = fetch, messageId, onBack, onDeleted }) {
  el.textContent = "";
  el.className = "tm-message-view";

  const header = document.createElement("div");
  header.className = "tm-message-header";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "tm-message-back";
  back.textContent = "Back";
  back.addEventListener("click", onBack);
  const del = document.createElement("button");
  del.type = "button";
  del.className = "tm-message-delete";
  del.textContent = "Delete";
  header.append(back, del);

  const meta = document.createElement("div");
  meta.className = "tm-message-meta";

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "tm-message-toggle";
  toggle.textContent = "Plain text";
  toggle.hidden = true;

  const bodyWrap = document.createElement("div");
  bodyWrap.className = "tm-message-body";

  const attachmentsList = document.createElement("div");
  attachmentsList.className = "tm-message-attachments";

  el.append(header, meta, toggle, bodyWrap, attachmentsList);

  let htmlMode = true;
  let message = null;

  function renderBody() {
    bodyWrap.textContent = "";
    if (htmlMode && message.htmlBody) {
      const iframe = document.createElement("iframe");
      iframe.className = "tm-message-iframe";
      iframe.sandbox = ""; // no allow-scripts, no allow-same-origin -- fully locked down
      iframe.srcdoc = message.htmlBody;
      bodyWrap.append(iframe);

      const loadImages = document.createElement("button");
      loadImages.type = "button";
      loadImages.className = "tm-message-load-images";
      loadImages.textContent = "Load remote images";
      loadImages.addEventListener("click", () => {
        // Reassigns the whole document rather than reaching into the
        // sandboxed frame -- see revealImages()'s comment for why that's
        // not just a style choice.
        iframe.srcdoc = revealImages(message.htmlBody);
        loadImages.remove();
      });
      bodyWrap.append(loadImages);
    } else {
      const pre = document.createElement("pre");
      pre.className = "tm-message-plain";
      pre.textContent = message.textBody || "(no text body)";
      bodyWrap.append(pre);
    }
  }

  toggle.addEventListener("click", () => {
    htmlMode = !htmlMode;
    toggle.textContent = htmlMode ? "Plain text" : "Rendered";
    renderBody();
  });

  let armedDelete = false;
  del.addEventListener("click", async () => {
    if (!armedDelete) {
      armedDelete = true;
      del.textContent = "Sure?";
      return;
    }
    await fetchJson(fetchImpl, `/api/tempmail/messages/${messageId}`, { method: "DELETE" });
    onDeleted();
  });

  fetchJson(fetchImpl, `/api/tempmail/messages/${messageId}`)
    .then(({ message: m, attachments }) => {
      message = m;
      const from = document.createElement("p");
      from.className = "tm-message-from";
      from.textContent = `${m.fromName || m.fromAddr || "Unknown sender"} <${m.fromAddr || "?"}>`;
      const subject = document.createElement("p");
      subject.className = "tm-message-subject";
      subject.textContent = m.subject || "(no subject)";
      meta.append(from, subject);

      toggle.hidden = !m.htmlBody;
      renderBody();

      attachmentsList.textContent = "";
      for (const att of attachments) {
        const row = document.createElement("p");
        row.className = "tm-message-attachment";
        row.textContent = `${att.filename} (${att.mime}, ${att.size} bytes)`;
        attachmentsList.append(row);
      }
    })
    .catch((err) => {
      meta.textContent = "";
      const error = document.createElement("p");
      error.className = "tm-message-error";
      error.textContent = "Couldn't load this message.";
      meta.append(error);
      console.error("message view failed to load:", err);
    });

  return () => {};
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `npx vitest run --project client tempmail-inbox tempmail-message`
Expected: PASS (4 cases in tempmail-inbox, 3 in tempmail-message)

- [ ] **Step 6: Commit**

```bash
git add client/ui/tempmail-inbox.js client/ui/tempmail-message.js tests/client/tempmail-inbox.test.js tests/client/tempmail-message.test.js
git commit -m "feat: Temp Mail inbox pane and sandboxed message view"
```

---

### Task 10: The orchestrator — `client/ui/tempmail.js` for real

**Files:**
- Modify: `client/ui/tempmail.js` (replace Task 7's stub)

**Interfaces:**
- Consumes: `mountAddressPane` (Task 8), `mountInboxPane`/`mountMessageView`
  (Task 9).
- Produces: `mountTempmail(el, { fetchImpl }) → unmount` — the real contract
  `client/main.js`'s `openTempmail()` already calls.

- [ ] **Step 1: Implement the overlay chrome and pane-switching**

```js
// The Temp Mail dock overlay. Two-pane on desktop (addresses left, inbox
// right), single-pane-with-back on mobile -- the same split Notes already
// established (client/ui/notes.js) rather than inventing a second pattern.
// A third state, the open message, replaces the inbox pane on mobile and
// sits as a third column on desktop -- matching My Email's message-view
// layout, per the design doc §7.1.
import { mountAddressPane } from "./tempmail-addresses.js";
import { mountInboxPane } from "./tempmail-inbox.js";
import { mountMessageView } from "./tempmail-message.js";

export function mountTempmail(el, { fetchImpl = fetch } = {}) {
  el.textContent = "";

  const overlay = document.createElement("div");
  overlay.className = "tm-overlay";

  const panel = document.createElement("div");
  panel.className = "tm-panel";

  const head = document.createElement("div");
  head.className = "tm-head";
  const title = document.createElement("h1");
  title.className = "tm-title";
  title.textContent = "Temp Mail";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "tm-close";
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close Temp Mail");
  closeButton.addEventListener("click", () => { window.location.hash = ""; });
  head.append(title, closeButton);

  const body = document.createElement("div");
  body.className = "tm-body";

  const addressEl = document.createElement("div");
  addressEl.className = "tm-body-addresses";
  const inboxEl = document.createElement("div");
  inboxEl.className = "tm-body-inbox";
  const messageEl = document.createElement("div");
  messageEl.className = "tm-body-message";
  messageEl.hidden = true;

  body.append(addressEl, inboxEl, messageEl);
  panel.append(head, body);
  overlay.append(panel);

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) window.location.hash = "";
  });
  function onKeydown(event) {
    if (event.key !== "Escape") return;
    window.location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  el.append(overlay);

  let selectedAddressId = null;
  let inboxHandle = null;
  let messageDestroy = null;

  function showInbox() {
    messageEl.hidden = true;
    messageEl.textContent = "";
    if (messageDestroy) { messageDestroy(); messageDestroy = null; }
    inboxEl.hidden = false;
    panel.classList.remove("tm-panel-message-open");
  }

  function openMessage(messageId) {
    panel.classList.add("tm-panel-message-open");
    messageEl.hidden = false;
    messageEl.textContent = "";
    messageDestroy = mountMessageView(messageEl, {
      fetchImpl, messageId,
      onBack: showInbox,
      onDeleted: () => { showInbox(); inboxHandle.refresh(selectedAddressId); },
    });
  }

  function selectAddress(addressId) {
    selectedAddressId = addressId;
    showInbox();
    inboxEl.textContent = "";
    inboxHandle = mountInboxPane(inboxEl, {
      fetchImpl, addressId, onOpenMessage: openMessage,
    });
  }

  mountAddressPane(addressEl, { fetchImpl, onSelect: selectAddress, selectedId: null });
  inboxHandle = mountInboxPane(inboxEl, { fetchImpl, addressId: null, onOpenMessage: openMessage });

  return () => document.removeEventListener("keydown", onKeydown);
}
```

- [ ] **Step 2: Manual verification**

Run: `npm run build && npx wrangler dev --port 8787`, open the Temp Mail
dock tile. Mint an address, confirm it appears in the address pane and the
inbox pane updates to show its (empty) inbox.

- [ ] **Step 3: Commit**

```bash
git add client/ui/tempmail.js
git commit -m "feat: wire the Temp Mail address/inbox/message panes together"
```

---

### Task 11: CSS — tabs, inbox, message view, settings section

**Files:**
- Modify: `public/app.css`

**Interfaces:** none (pure styling; every class name below was already
introduced by Tasks 7-10 and Task 12).

**Amended 2026-09-01, after Task 10 shipped:** Task 10's review found that
`mountAddressPane`/`mountInboxPane`/`mountMessageView` (Tasks 8/9) each set
`el.className = "..."` on the wrapper element they mount into, which
overwrites whatever class Task 10 assigned to that same element moments
earlier (`tm-body-addresses`, `tm-body-inbox`, `tm-body-message` never
survive in the live DOM — only `tm-address-pane`, `tm-inbox-pane`,
`tm-message-view`, set by the mount functions themselves, do). `.tm-panel`
and `.tm-panel-message-open` ARE real — `panel` itself is never passed to
any mount function, only its children are. The CSS below targets the
classes that actually survive; do not use `.tm-body-addresses`,
`.tm-body-inbox`, or `.tm-body-message` anywhere.

- [ ] **Step 1: Add the overlay/panel rules**, matching Settings/Calendar's
  existing `.settings-overlay`/`.settings-panel` shape exactly (same scrim,
  same panel max-width/max-height, same close-button placement) so Temp Mail
  doesn't invent a second overlay chrome:

```css
.tm-overlay { /* identical structure to .settings-overlay -- copy its rules verbatim, renaming the class */ }
.tm-panel { /* identical structure to .settings-panel */ }
.tm-head { /* identical structure to .settings-head */ }
.tm-title { /* identical structure to .settings-title */ }
.tm-close { /* identical structure to .settings-close */ }
.tm-body {
  display: grid;
  grid-template-columns: 220px 1fr;
  gap: 0;
  height: 100%;
  overflow: hidden;
}
```

- [ ] **Step 2: Address pane — the tear-off tab signature detail**

```css
.tm-address-pane {
  border-right: 1px solid var(--line);
  overflow-y: auto;
  padding: 8px;
}
.tm-address-list { display: flex; flex-direction: column; gap: 2px; }
.tm-address-tab {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--panel);
  border: 1px solid var(--line);
  /* The torn-edge signature detail: a jagged bottom via a repeating
     linear-gradient clip, cheaper than an SVG mask and themeable with pure
     CSS variables. */
  clip-path: polygon(
    0% 0%, 100% 0%, 100% 92%,
    96% 100%, 92% 92%, 88% 100%, 84% 92%, 80% 100%, 76% 92%, 72% 100%,
    68% 92%, 64% 100%, 60% 92%, 56% 100%, 52% 92%, 48% 100%, 44% 92%,
    40% 100%, 36% 92%, 32% 100%, 28% 92%, 24% 100%, 20% 92%, 16% 100%,
    12% 92%, 8% 100%, 4% 92%, 0% 100%
  );
  padding: 8px 10px 12px;
}
.tm-address-tab-active { border-color: var(--accent); }
.tm-address-tab-main {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: none;
  border: none;
  color: var(--ink);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.tm-address-tab-badge {
  background: var(--accent);
  color: var(--bg);
  border-radius: 999px;
  padding: 0 6px;
  font-size: 0.75rem;
}
.tm-address-tab-delete {
  background: none;
  border: none;
  color: var(--dim);
  cursor: pointer;
}
.tm-address-tab-delete:hover { color: var(--bad); }
.tm-address-tab-expiry {
  color: var(--dim);
  font-size: 0.75rem;
  white-space: nowrap;
}
/* Reuses the chassis's existing --warn/--bad status language rather than a
   new color -- an address with under an hour left, or already expired,
   reads the same "pay attention" as anywhere else in the app. */
.tm-address-tab-expiry-urgent { color: var(--warn); }
.tm-address-tab-extend {
  background: none;
  border: 1px solid var(--line);
  color: var(--dim);
  font-size: 0.75rem;
  padding: 1px 6px;
  cursor: pointer;
}
.tm-address-tab-extend:hover { border-color: var(--accent); color: var(--ink); }
.tm-address-add { display: flex; gap: 4px; margin-top: 8px; }
.tm-address-add-input {
  flex: 1;
  background: var(--bg);
  border: 1px solid var(--line);
  color: var(--ink);
  padding: 6px 8px;
}
.tm-address-add-hours {
  width: 56px;
  background: var(--bg);
  border: 1px solid var(--line);
  color: var(--ink);
  padding: 6px 4px;
}
.tm-address-add-button {
  background: var(--panel);
  border: 1px solid var(--line);
  color: var(--ink);
  cursor: pointer;
}
.tm-address-error, .tm-address-empty { color: var(--dim); font-size: 0.85rem; }
```

- [ ] **Step 3: Inbox and message-view rules**

```css
.tm-inbox-pane { overflow-y: auto; padding: 8px; }
.tm-inbox-row {
  display: grid;
  grid-template-columns: 120px 1fr auto;
  gap: 8px;
  width: 100%;
  background: none;
  border: none;
  border-bottom: 1px solid var(--line);
  color: var(--ink);
  text-align: left;
  padding: 8px 4px;
  cursor: pointer;
  font-family: inherit;
}
.tm-inbox-row-unread { font-weight: 600; }
.tm-inbox-sender, .tm-inbox-subject { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tm-inbox-snippet { color: var(--dim); grid-column: 1 / -1; font-size: 0.85rem; }
.tm-inbox-time { color: var(--dim); font-size: 0.8rem; white-space: nowrap; }
.tm-inbox-empty, .tm-inbox-error { color: var(--dim); padding: 12px; }

/* .tm-message-view is the message wrapper's OWN class, set by
   mountMessageView itself (client/ui/tempmail-message.js) -- not a
   separate .tm-body-message wrapper class, which never survives (see this
   task's amendment note above). Absolute-overlays the inbox/address panes
   when a message is open; client/main.js toggles messageEl.hidden and
   panel.classList's tm-panel-message-open independently of this rule. */
.tm-message-view { position: absolute; inset: 0; background: var(--bg); overflow-y: auto; }
.tm-message-header { display: flex; justify-content: space-between; padding: 8px; border-bottom: 1px solid var(--line); }
.tm-message-back, .tm-message-delete, .tm-message-toggle, .tm-message-load-images {
  background: var(--panel);
  border: 1px solid var(--line);
  color: var(--ink);
  cursor: pointer;
  padding: 4px 10px;
}
.tm-message-meta { padding: 8px; }
.tm-message-from { color: var(--dim); }
.tm-message-subject { font-weight: 600; }
.tm-message-iframe { width: 100%; min-height: 300px; border: none; background: white; }
.tm-message-plain { white-space: pre-wrap; font-family: monospace; padding: 8px; }
.tm-message-attachment { color: var(--dim); font-size: 0.85rem; padding: 2px 8px; }
```

- [ ] **Step 4: Mobile layout — single pane, back button, matching Notes' breakpoint**

```css
@media (max-width: 640px) {
  .tm-body { grid-template-columns: 1fr; }
  .tm-address-pane, .tm-inbox-pane { display: none; }
  .tm-panel:not(.tm-panel-message-open) .tm-address-pane,
  .tm-panel:not(.tm-panel-message-open) .tm-inbox-pane { display: block; }
}
```

- [ ] **Step 5: Manual visual check**

Run: `npx wrangler dev --port 8787`, `node scripts/shot.mjs "/#/tempmail" tempmail-desktop.png`
and `node scripts/shot.mjs "/#/tempmail" tempmail-mobile.png --width=390 --height=844`.
Expected: tear-off tabs render distinctly (not just plain list rows), no
layout overflow at either width, colors match the Console token set (no
invented colors).

- [ ] **Step 6: Commit**

```bash
git add public/app.css
git commit -m "style: Temp Mail overlay -- tear-off address tabs, inbox, message view"
```

---

### Task 12: Settings section for the default expiry

**Amended 2026-09-01**: this is no longer a global retention window —
per-address expiry (Task 6b) means this section only sets the DEFAULT hours
a brand-new address gets when its creator doesn't pick a custom value.
Changing it never touches an address that already exists.

**Files:**
- Modify: `client/ui/settings.js`

**Interfaces:**
- Consumes: `GET`/`POST /api/tempmail/settings` (Task 5, returns/accepts
  `{ defaultExpiryHours }`).

- [ ] **Step 1: Add `buildTempmailSection`**, matching `buildCalendarSection`'s
  exact shape (form + status line + fetchImpl calls) already in this file:

```js
// ---------------------------------------------------------------------------
// Temp Mail default expiry (Phase 5a)
// ---------------------------------------------------------------------------

async function getTempmailSettings(fetchImpl) {
  const res = await fetchImpl("/api/tempmail/settings");
  if (!res.ok) throw new Error(`tempmail settings GET failed: ${res.status}`);
  return res.json();
}

function buildTempmailSection(fetchImpl) {
  const wrap = section("Temp Mail");

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent =
    "How long a brand-new temp address lasts before it's wiped, unless you " +
    "give it a different number when you make it. Changing this never " +
    "affects an address that already exists -- extend or delete those from " +
    "the Temp Mail app itself.";
  wrap.append(hint);

  const form = document.createElement("form");
  form.className = "settings-form";

  const hoursField = field("Default expiry (hours)");
  const hoursInput = document.createElement("input");
  hoursInput.type = "number";
  hoursInput.min = "1";
  hoursInput.max = "720";
  hoursInput.className = "settings-input";
  hoursField.append(hoursInput);

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "settings-submit";
  submit.textContent = "Save";

  const status = statusLine("settings-hint");

  form.append(hoursField, submit, status);
  wrap.append(form);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    status.className = "settings-hint";
    status.textContent = "";
    try {
      const res = await fetchImpl("/api/tempmail/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaultExpiryHours: Number(hoursInput.value) }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Could not save.");
      hoursInput.value = body.defaultExpiryHours;
      status.className = "settings-success";
      status.textContent = "Saved.";
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  getTempmailSettings(fetchImpl)
    .then((body) => { hoursInput.value = body.defaultExpiryHours; })
    .catch(() => {
      status.className = "settings-hint";
      status.textContent = "Can't reach the server to check the current setting.";
    });

  return wrap;
}
```

- [ ] **Step 2: Wire it into `mountSettings`'s body**

```js
    body.append(
      buildPasswordSection(fetchImpl),
      buildDebriefSection(fetchImpl, store, debriefInitial),
      buildNotificationsSection(fetchImpl),
      buildCalendarSection(fetchImpl),
      buildTempmailSection(fetchImpl),
      buildHabitsSection(store),
      buildBackupSection(store),
      buildSessionsSection(fetchImpl),
    );
```

- [ ] **Step 3: Manual check**

Run: `npx wrangler dev --port 8787`, open Settings, confirm the Temp Mail
section shows the current default-expiry-hours value, saving a new one
round-trips, and minting an address afterward (Task 8) without a custom
hours value picks up the new default.

- [ ] **Step 4: Commit**

```bash
git add client/ui/settings.js
git commit -m "feat: Temp Mail default-expiry-hours section in Settings"
```

---

### Task 13: Live verification harness

**Files:**
- Create: `scripts/verify-tempmail.mjs`

**Interfaces:**
- Consumes: `scripts/shot.mjs`'s authenticated-session pattern (setup/login,
  cookie extraction) — reused, not reimplemented — plus a self-signed
  `/ingest` POST built the same way `scripts/shot.mjs` builds its auth token
  (importing `signIngestForTest`-equivalent logic directly via Node's
  `globalThis.crypto`, matching the ingest test helper's algorithm).

- [ ] **Step 1: Implement the harness**

```js
// scripts/verify-tempmail.mjs
// Live end-to-end check against a running `wrangler dev`. Mirrors
// scripts/verify-calendar.mjs's structure: Puppeteer drives the real app,
// with one addition -- a raw fetch() POST to /ingest, signed the same way
// the relay Worker signs it, to prove the ingest pipeline independent of a
// real inbound email (the same technique My Email's hub already documents
// for isolating ingest from delivery).
import puppeteer from "puppeteer";

const BASE = process.env.BASE_URL || "http://localhost:8787";
const INGEST_SECRET = process.env.INGEST_SECRET || "dev-ingest-secret";

async function signIngest(secret, ts, rawBytes) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", rawBytes);
  const bodyHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${bodyHash}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ingestFixture(localPart) {
  const raw = new TextEncoder().encode(
    `From: Verify <verify@example.test>\r\nSubject: verify-tempmail fixture\r\n\r\nHello from the harness.`
  );
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngest(INGEST_SECRET, ts, raw);
  const res = await fetch(`${BASE}/ingest`, {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": ts,
      "x-mail-signature": sig,
      "x-mail-from": "verify@example.test",
      "x-mail-to": `${localPart}@374585.xyz`,
    },
    body: raw,
  });
  if (!res.ok) throw new Error(`ingest fixture failed: ${res.status}`);
  return res.json();
}

let passed = 0;
let failed = 0;
function check(name, condition) {
  if (condition) { console.log(`  ok  ${name}`); passed++; }
  else { console.log(`FAIL  ${name}`); failed++; }
}

async function main() {
  // Requires an already-authenticated cookie -- reuses the setup/login
  // helper from scripts/shot.mjs rather than reimplementing session auth.
  const { getAuthenticatedCookie } = await import("./shot.mjs");
  const cookie = await getAuthenticatedCookie(BASE);

  const localPart = `verify${Date.now()}`;
  await ingestFixture(localPart);

  const browser = await puppeteer.launch({ headless: "new" });
  const page = await browser.newPage();
  await page.setCookie({ name: "sos_session", value: cookie, url: BASE });
  await page.goto(`${BASE}/#/tempmail`, { waitUntil: "networkidle0" });

  await page.waitForSelector(".tm-address-tab", { timeout: 5000 });
  const tabCount = await page.$$eval(".tm-address-tab", (els) => els.length);
  check("the auto-created address from the ingest fixture appears", tabCount >= 1);

  await page.click(".tm-address-tab-main");
  await page.waitForSelector(".tm-inbox-row", { timeout: 5000 });
  const unreadBefore = await page.$eval(".tm-inbox-row", (el) => el.classList.contains("tm-inbox-row-unread"));
  check("the fixture message appears unread in the inbox", unreadBefore);

  await page.click(".tm-inbox-row");
  await page.waitForSelector(".tm-message-subject", { timeout: 5000 });
  const subject = await page.$eval(".tm-message-subject", (el) => el.textContent);
  check("the message view shows the fixture subject", subject.includes("verify-tempmail fixture"));

  await page.click(".tm-message-back");
  await page.waitForSelector(".tm-inbox-row", { timeout: 5000 });
  const unreadAfter = await page.$eval(".tm-inbox-row", (el) => el.classList.contains("tm-inbox-row-unread"));
  check("re-opening the inbox shows the message now read", !unreadAfter);

  await page.click(".tm-inbox-row");
  await page.waitForSelector(".tm-message-delete", { timeout: 5000 });
  await page.click(".tm-message-delete"); // arms
  await page.click(".tm-message-delete"); // confirms
  await page.waitForSelector(".tm-inbox-empty", { timeout: 5000 }).catch(() => {});
  const rowCountAfterDelete = await page.$$eval(".tm-inbox-row", (els) => els.length);
  check("deleting the message removes it from the inbox", rowCountAfterDelete === 0);

  await browser.close();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

If `scripts/shot.mjs` does not currently export a reusable
`getAuthenticatedCookie` helper, extract one from its existing inline
setup/login logic as part of this step — do not duplicate that logic here.

- [ ] **Step 2: Add the npm script**

In `package.json`'s `scripts`:

```json
"verify:tempmail": "node scripts/verify-tempmail.mjs",
```

- [ ] **Step 3: Run it against a live `wrangler dev`**

Run: `npx wrangler dev --port 8787` (separate terminal), then
`npm run verify:tempmail`
Expected: `5 passed, 0 failed`

- [ ] **Step 4: Commit**

```bash
git add scripts/verify-tempmail.mjs package.json
git commit -m "test: live verification harness for Temp Mail (ingest, inbox, message, delete)"
```

---

### Task 14: Deploy documentation — relay repoint steps

**Files:**
- Modify: `docs/DEPLOY.md`

**Interfaces:** none — documentation only.

- [ ] **Step 1: Append a "Temp Mail cutover" section**, following the exact
  numbered-runbook style the rest of `DEPLOY.md` already uses:

```markdown
## N. Temp Mail cutover (Phase 5a)

1. Set a fresh `INGEST_SECRET` as a SamuelOS secret:
   `npx wrangler pages secret put INGEST_SECRET --project-name samuelos`
2. Set `MAIL_DOMAIN=374585.xyz` as a SamuelOS secret (or plain var, matching
   how `PUBLIC_ORIGIN` is set) alongside it.
3. In the Cloudflare dashboard, open the `tempmail-relay` Worker's settings
   and update two variables: `INGEST_URL` -> `https://os.374585.xyz/ingest`
   (no trailing slash) and `INGEST_SECRET` -> the value from step 1. Deploy
   the Worker for the change to take effect (a saved variable is not live
   until Deploy is clicked -- the same gotcha already on file for My Email's
   relay).
4. Verify before relying on a real inbound message: run
   `npm run verify:tempmail` against the LIVE deployment
   (`BASE_URL=https://os.374585.xyz INGEST_SECRET=<value from step 1> npm run verify:tempmail`).
5. Send a real test email to any `@374585.xyz` address and confirm it
   appears in the Temp Mail dock app within a few seconds.
6. Only after step 5 succeeds: decommission the standalone
   `tempmail.374585.xyz` Pages project and its D1 database. This is
   Samuel's call, not an automated step -- do not do this as part of a
   build.
```

- [ ] **Step 2: Commit**

```bash
git add docs/DEPLOY.md
git commit -m "docs: Temp Mail relay cutover runbook"
```

---

## Final check before calling Phase 5a done

Run the full suite one more time end to end:

```bash
npx vitest run
```

Expected: every prior test file plus every file this plan added, all green,
with the printed total higher than the pre-Phase-5a baseline (825, per the
last SamuelOS session log) by roughly 35-45 new cases across
`tempmail-db`, `tempmail-hmac`, `sanitize`, `tempmail-ingest`,
`tempmail-api`, the two new `tick.test.js` cases, and the two
`tempmail-addresses`/`tempmail-inbox` client-side helper files.

Then run `npm run verify:tempmail` against `wrangler dev` one last time
before considering this ready to deploy.
