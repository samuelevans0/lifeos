# SamuelOS Phase 5b — My Email Absorption Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Absorb the standalone My Email app into SamuelOS as a new "Mail" dock app with a permanent inbox, folders, threading, server-side search, and send-with-attachments — the second half of Phase 5, following Tempmail (5a).

**Architecture:** Mail gets its own D1 tables (`mail_*`) and a direct, session-gated `/api/mail/*` REST API, the same pattern Tempmail (5a) established — not the local-first `records`/IndexedDB spine, since inbound mail only ever arrives via a signed `/ingest/mail` POST and is server-owned. Outbound send goes through Resend; threading groups messages by `References`/`In-Reply-To` headers; search is D1 FTS5, kept in sync explicitly in application code (not SQL triggers, which the test harness's naive `schema.sql` statement-splitter cannot parse). Raw MIME and attachment bytes live in a new R2 bucket. A message's sanitized HTML body renders in a sandboxed iframe pointed at its own same-origin endpoint (not `srcdoc`), so that endpoint's own `Content-Security-Policy` header — not the app shell's — governs it; the same fix is retrofitted onto Tempmail's message view, which has the identical bug.

**Tech Stack:** Cloudflare Pages (advanced mode) + D1 + R2, `postal-mime` for MIME parsing (already a dependency), `HTMLRewriter` for sanitizing (already vendored), Resend's REST API for sending, Svix-signature verification for Resend's delivery webhooks, vanilla DOM on the client (no framework).

**Spec:** `docs/superpowers/specs/2026-09-03-samuelos-phase-5b-my-email-design.md`

## Global Constraints

- No jsdom. Pure logic gets direct unit tests (`tests/server/**` on the Workers pool via `@cloudflare/vitest-pool-workers`, `tests/client/**` on plain node); DOM code is verified live via `scripts/verify-mail.mjs` against `wrangler dev`.
- No external font/script/stylesheet/data requests, ever.
- Console tokens only, dark only — no new colors invented. `ml-` is this feature's CSS class prefix (mirroring Temp Mail's `tm-`).
- Every DOM-building file: `textContent` only, never `innerHTML`; every handler via `addEventListener`, never `on*=` or inline `style="..."` — required by the app's CSP (`public/index.html`'s `<meta http-equiv="Content-Security-Policy">`).
- `mail_*` tables are reached through `src/db/mail.js` (pure data access, no business logic — mirrors `src/db/tempmail.js`'s and `src/db/push.js`'s own header-comment convention) and a direct, session-gated `/api/mail/*` API — no `records`/IndexedDB routing.
- Thread grouping is header-only (`References`/`In-Reply-To`), no subject-similarity fallback. A message with no parseable threading headers starts its own thread — that is correct behavior, not a gap.
- Delete is hard delete (thread + all its messages, attachments, and their R2 objects) — no Trash folder, no soft delete. Archive (a system folder) is the only non-destructive "move it out of the way" option.
- Mail push is its own subscription table (`mail_push_subscriptions`) and its own on/off toggle, fully independent of the debrief's `push_subscriptions` and Tempmail (which has no push of its own).
- Two new machine endpoints (own auth, no session/origin gate, matched *before* both gates in `src/index.js`, exactly like the existing `/api/tick` and `/ingest`): `/ingest/mail` (HMAC, own secret `MAIL_INGEST_SECRET` — never shared with Tempmail's `/ingest`/`INGEST_SECRET`) and `/api/mail/webhooks/resend` (Svix signature, own secret `RESEND_WEBHOOK_SECRET`).
- Domain check for inbound mail uses a new binding, `env.PERSONAL_MAIL_DOMAIN` (`samuelevans.me`) — deliberately not `env.MAIL_DOMAIN`, which Tempmail's ingest already owns for `374585.xyz`. Reusing that binding name for a second domain would break Tempmail.
- No self-service address creation — the fixed address set carries over from My Email; new receiving addresses are a manual `wrangler d1 execute` step at cutover, not an in-app control.
- Commit after every task once its tests are green.

---

### Task 1: Schema, R2 bucket, and the vitest environment

**Files:**
- Modify: `schema.sql` (append after Phase 5a's `tm_settings` block, schema.sql:148-157)
- Modify: `wrangler.toml` (add the R2 binding after the `[[d1_databases]]` block, wrangler.toml:9-12)
- Modify: `vitest.config.js` (add four new bindings to the existing `miniflare.bindings` object, vitest.config.js:12-21)
- Modify: `src/lib/validate.js` (add `isEmail`, alongside the existing `isLocalPart`)
- Create: `migrations/2026-09-03-mail.sql` (byte-for-byte copy of the new schema block, matching the `migrations/2026-09-03-tempmail-address-settings.sql` convention already in this repo)
- Modify: `docs/DEPLOY.md` (append a new migration + cutover section after Tempmail's — exact insertion point is "after the existing Temp Mail relay cutover runbook section," since this file's current line numbers weren't read for this plan)

**Interfaces:**
- Produces: eight new D1 objects (`mail_addresses`, `mail_folders`, `mail_threads`, `mail_messages`, `mail_attachments`, `mail_settings`, `mail_push_subscriptions`, and the FTS5 table `mail_search`), the `MAIL_STORE` R2 binding, and `isEmail(s)` from `src/lib/validate.js`.
- Consumes: nothing (foundational task).

- [ ] **Step 1: Append the schema**

```sql
-- Phase 5b. mail_-prefixed to sit alongside tm_/records/vault/sessions/
-- calendar_feeds without colliding. Server-owned inbound data (arrives only
-- via /ingest/mail), reached through a direct API -- see the design doc §2.
-- mail_search is kept in sync EXPLICITLY in src/db/mail.js, not via SQL
-- triggers: tests/server/setup.js loads this file by naively splitting on
-- top-level ";", and a trigger body's internal semicolons would corrupt
-- that split. Explicit sync also keeps every write path directly testable.
CREATE TABLE mail_addresses (
  id          TEXT    PRIMARY KEY,
  local_part  TEXT    UNIQUE NOT NULL,
  label       TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE mail_folders (
  id          TEXT    PRIMARY KEY,
  name        TEXT    NOT NULL,
  is_system   INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
INSERT INTO mail_folders (id, name, is_system, sort_order, created_at)
  VALUES ('inbox', 'Inbox', 1, 0, strftime('%s','now'));
INSERT INTO mail_folders (id, name, is_system, sort_order, created_at)
  VALUES ('archive', 'Archive', 1, 1, strftime('%s','now'));

CREATE TABLE mail_threads (
  id               TEXT    PRIMARY KEY,
  subject          TEXT,
  folder_id        TEXT    NOT NULL REFERENCES mail_folders(id),
  thread_key       TEXT    UNIQUE NOT NULL,
  last_message_at  INTEGER NOT NULL,
  message_count    INTEGER NOT NULL DEFAULT 0,
  unread_count     INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX idx_mail_threads_folder ON mail_threads(folder_id, last_message_at DESC);

CREATE TABLE mail_messages (
  id               TEXT    PRIMARY KEY,
  thread_id        TEXT    NOT NULL REFERENCES mail_threads(id),
  address_id       TEXT    REFERENCES mail_addresses(id),
  direction        TEXT    NOT NULL CHECK (direction IN ('in','out')),
  from_addr        TEXT,
  from_name        TEXT,
  to_addrs         TEXT,
  cc_addrs         TEXT,
  subject          TEXT,
  text_body        TEXT,
  html_body        TEXT,
  snippet          TEXT,
  message_id_hdr   TEXT,
  in_reply_to_hdr  TEXT,
  references_hdr   TEXT,
  has_attachments  INTEGER NOT NULL DEFAULT 0,
  r2_raw_key       TEXT,
  size_bytes       INTEGER,
  read_at          INTEGER,
  status           TEXT CHECK (status IN ('sending','sent','delivered','bounced','complained','failed')),
  resend_id        TEXT,
  error            TEXT,
  sent_at          INTEGER,
  created_at       INTEGER NOT NULL
);
CREATE INDEX idx_mail_messages_thread  ON mail_messages(thread_id, created_at ASC);
CREATE INDEX idx_mail_messages_resend  ON mail_messages(resend_id);
CREATE INDEX idx_mail_messages_msgid   ON mail_messages(message_id_hdr);

CREATE VIRTUAL TABLE mail_search USING fts5(message_id UNINDEXED, subject, from_addr, from_name, text_body);

CREATE TABLE mail_attachments (
  id          TEXT    PRIMARY KEY,
  message_id  TEXT    NOT NULL REFERENCES mail_messages(id),
  filename    TEXT    NOT NULL,
  mime        TEXT    NOT NULL,
  size        INTEGER NOT NULL,
  r2_key      TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_mail_attachments_message ON mail_attachments(message_id);

CREATE TABLE mail_settings (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  push_enabled  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE mail_push_subscriptions (
  id          TEXT    PRIMARY KEY,
  endpoint    TEXT    UNIQUE NOT NULL,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
```

- [ ] **Step 2: Copy that whole block verbatim into `migrations/2026-09-03-mail.sql`**

- [ ] **Step 3: Add the R2 binding to `wrangler.toml`**

```toml
[[r2_buckets]]
binding = "MAIL_STORE"
bucket_name = "samuelos-mail"
```

- [ ] **Step 4: Add the new bindings vitest needs to `vitest.config.js`**

Add these four keys to the existing `bindings` object:

```js
MAIL_INGEST_SECRET: "test-mail-ingest-secret",
PERSONAL_MAIL_DOMAIN: "samuelevans.me",
RESEND_API_KEY: "test-resend-key",
RESEND_WEBHOOK_SECRET: "whsec_dGVzdC13ZWJob29rLXNlY3JldA==",
```

- [ ] **Step 5: Add `isEmail` to `src/lib/validate.js`**

```js
export function isEmail(s) {
  return typeof s === "string" && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}
```

- [ ] **Step 6: Run the full suite to confirm the schema loads cleanly**

Run: `npx vitest run`
Expected: PASS — `tests/server/setup.js` applying `schema.sql` at `beforeAll` must not throw.

- [ ] **Step 7: Append the DEPLOY.md section**

```markdown
## §14 — Phase 5b (My Email absorption): migration and cutover

Additive only — eight new D1 objects, nothing existing touched.

1. Apply `migrations/2026-09-03-mail.sql` against the LIVE `samuelos-db`.
2. Create the R2 bucket: `wrangler r2 bucket create samuelos-mail`.
3. Set new secrets: `MAIL_INGEST_SECRET` (fresh, distinct from Tempmail's
   `INGEST_SECRET`), `PERSONAL_MAIL_DOMAIN=samuelevans.me`,
   `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` (from Resend's webhook
   settings, `whsec_...`).
4. Insert the fixed address rows My Email's `addresses` table already has —
   a one-time `wrangler d1 execute` insert per address.
5. Repoint the existing `my-email-relay` Worker: `INGEST_URL` →
   `https://os.374585.xyz/ingest/mail`, `INGEST_SECRET` → the new
   `MAIL_INGEST_SECRET`. No code change to the relay itself.
6. Point Resend's webhook at `https://os.374585.xyz/api/mail/webhooks/resend`.
7. Verify with a self-signed test POST to `/ingest/mail` before relying on
   a real inbound message.
8. Only after that's confirmed and a real send round-trips: decommission
   the standalone `mail.374585.xyz` deployment, its D1 database, and its
   R2 bucket. Samuel's call, after live verification.
```

- [ ] **Step 8: Commit**

```bash
git add schema.sql wrangler.toml vitest.config.js src/lib/validate.js migrations/2026-09-03-mail.sql docs/DEPLOY.md
git commit -m "Phase 5b task 1: mail_* schema, R2 bucket, test bindings"
```

---

### Task 2: `src/db/mail.js` — folders, addresses, threads, messages

**Files:**
- Create: `src/db/mail.js`
- Test: `tests/server/mail-db.test.js`

**Interfaces:**
- Consumes: nothing beyond `env.DB` (a D1 binding), passed by every caller.
- Produces: `listFolders(db)`, `createFolder(db, {id, name, sortOrder, createdAt})`,
  `renameFolder(db, id, name)`, `deleteFolder(db, id)`,
  `listAddresses(db)`, `findAddressByLocalPart(db, localPart)`, `getAddressById(db, id)`,
  `resolveThread(db, {messageIdHdr, inReplyToHdr, referencesHdr, subject, now})` → `{threadId, isNew}`,
  `insertInboundMessage(db, row)`, `insertOutboundMessage(db, row)`,
  `updateOutboundStatus(db, id, {status, resendId, error, sentAt})`,
  `attachAttachment(db, {id, messageId, filename, mime, size, r2Key, createdAt})`,
  `listAttachments(db, messageId)`,
  `listThreads(db, {folderId, cursor, pageSize})` → `{threads, nextCursor}`,
  `getThread(db, id)` → `{thread, messages}` or `null`,
  `markThreadRead(db, id, now)`, `moveThread(db, id, folderId)`,
  `deleteThread(db, id)` → `string[]` of R2 keys the caller must delete,
  `getMessageBody(db, id)` → `{htmlBody}` or `null`, `getMessageRow(db, id)` → raw row or `null`.

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/mail-db.test.js
import { it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import {
  listFolders, createFolder, renameFolder, deleteFolder,
  listAddresses, findAddressByLocalPart, getAddressById,
  resolveThread, insertInboundMessage, insertOutboundMessage, updateOutboundStatus,
  attachAttachment, listAttachments,
  listThreads, getThread, markThreadRead, moveThread, deleteThread,
  getMessageBody, getMessageRow,
} from "../../src/db/mail.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.prepare("DELETE FROM mail_addresses").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('archive','Archive',1,1,1)"),
    env.DB.prepare("INSERT INTO mail_addresses (id, local_part, label, active, created_at) VALUES ('a1','samuel','Samuel',1,1)"),
  ]);
});

it("lists folders with summed unread counts and creates/renames/deletes custom ones", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: "<x1@test>", inReplyToHdr: null, referencesHdr: null, subject: "hi", now: 100 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "a@b.test", fromName: "A", toAddrs: "samuel@x",
    subject: "hi", textBody: "hi there", htmlBody: null, snippet: "hi there",
    messageIdHdr: "<x1@test>", inReplyToHdr: null, referencesHdr: null,
    hasAttachments: false, r2RawKey: "raw/m1.eml", sizeBytes: 10, createdAt: 100,
  });
  let folders = await listFolders(env.DB);
  expect(folders.find((f) => f.id === "inbox").unreadCount).toBe(1);
  expect(folders.find((f) => f.id === "inbox").isSystem).toBe(true);

  await createFolder(env.DB, { id: "f1", name: "Receipts", sortOrder: 100, createdAt: 1 });
  folders = await listFolders(env.DB);
  expect(folders.some((f) => f.id === "f1" && f.name === "Receipts")).toBe(true);

  await renameFolder(env.DB, "f1", "Bills");
  folders = await listFolders(env.DB);
  expect(folders.find((f) => f.id === "f1").name).toBe("Bills");
  await expect(renameFolder(env.DB, "inbox", "Nope")).rejects.toThrow();

  await deleteFolder(env.DB, "f1");
  folders = await listFolders(env.DB);
  expect(folders.some((f) => f.id === "f1")).toBe(false);
  await expect(deleteFolder(env.DB, "inbox")).rejects.toThrow();
});

it("deleting a folder moves its threads to Inbox rather than orphaning them", async () => {
  await createFolder(env.DB, { id: "f1", name: "Receipts", sortOrder: 100, createdAt: 1 });
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: "<x2@test>", inReplyToHdr: null, referencesHdr: null, subject: "hi", now: 100 });
  await moveThread(env.DB, threadId, "f1");
  await deleteFolder(env.DB, "f1");
  const { thread } = await getThread(env.DB, threadId);
  expect(thread.folderId).toBe("inbox");
});

it("looks up addresses by local part and by id", async () => {
  expect(await findAddressByLocalPart(env.DB, "samuel")).toEqual(
    expect.objectContaining({ id: "a1", localPart: "samuel", label: "Samuel" })
  );
  expect(await findAddressByLocalPart(env.DB, "nobody")).toBeNull();
  expect(await getAddressById(env.DB, "a1")).toEqual(
    expect.objectContaining({ id: "a1", localPart: "samuel" })
  );
  const rows = await listAddresses(env.DB);
  expect(rows).toEqual([expect.objectContaining({ id: "a1", localPart: "samuel" })]);
});

it("resolveThread joins a reply to its parent via References, and starts a fresh thread when headers are missing", async () => {
  const first = await resolveThread(env.DB, {
    messageIdHdr: "<root@test>", inReplyToHdr: null, referencesHdr: null, subject: "Order #4", now: 100,
  });
  expect(first.isNew).toBe(true);
  await insertInboundMessage(env.DB, {
    id: "m1", threadId: first.threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null,
    toAddrs: "samuel@x", subject: "Order #4", textBody: "t", htmlBody: null, snippet: "t",
    messageIdHdr: "<root@test>", inReplyToHdr: null, referencesHdr: null,
    hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 100,
  });

  const reply = await resolveThread(env.DB, {
    messageIdHdr: "<reply@test>", inReplyToHdr: "<root@test>", referencesHdr: "<root@test>",
    subject: "Re: Order #4", now: 200,
  });
  expect(reply.isNew).toBe(false);
  expect(reply.threadId).toBe(first.threadId);

  const unrelated = await resolveThread(env.DB, {
    messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "Newsletter", now: 300,
  });
  expect(unrelated.isNew).toBe(true);
  expect(unrelated.threadId).not.toBe(first.threadId);
});

it("resolveThread degrades to a new thread on a malformed References header instead of crashing or false-merging", async () => {
  const result = await resolveThread(env.DB, {
    messageIdHdr: "<a@test>", inReplyToHdr: "not-a-real-id", referencesHdr: "garbage no angle brackets",
    subject: "x", now: 1,
  });
  expect(result.isNew).toBe(true);
});

it("insertInboundMessage bumps thread counters and stays searchable; insertOutboundMessage does not bump unread", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: "<r@test>", inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "a@b.test", fromName: "Sender",
    toAddrs: "samuel@x", subject: "Unique Subject Xyzzy", textBody: "the quick brown fox", htmlBody: null,
    snippet: "the quick brown fox", messageIdHdr: "<r@test>", inReplyToHdr: null, referencesHdr: null,
    hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 100,
  });
  let { thread } = await getThread(env.DB, threadId);
  expect(thread.messageCount).toBe(1);
  expect(thread.unreadCount).toBe(1);
  expect(thread.lastMessageAt).toBe(100);

  await insertOutboundMessage(env.DB, {
    id: "m2", threadId, addressId: "a1", fromAddr: "samuel@x", toAddrs: JSON.stringify(["a@b.test"]),
    ccAddrs: null, subject: "Re: Unique Subject Xyzzy", textBody: "reply text", messageIdHdr: "<reply2@test>",
    inReplyToHdr: "<r@test>", referencesHdr: "<r@test>", createdAt: 200,
  });
  ({ thread } = await getThread(env.DB, threadId));
  expect(thread.messageCount).toBe(2);
  expect(thread.unreadCount).toBe(1); // outbound never increments unread
  expect(thread.lastMessageAt).toBe(200);

  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_search").first();
  expect(n.n).toBe(2);
});

it("updateOutboundStatus writes status/resendId/error/sentAt", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertOutboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "samuel@x", toAddrs: JSON.stringify(["x@y.test"]),
    ccAddrs: null, subject: "s", textBody: "t", messageIdHdr: "<m1@test>", inReplyToHdr: null, referencesHdr: null, createdAt: 1,
  });
  await updateOutboundStatus(env.DB, "m1", { status: "sent", resendId: "rs_123", sentAt: 50 });
  const row = await getMessageRow(env.DB, "m1");
  expect(row.status).toBe("sent");
  expect(row.resend_id).toBe("rs_123");
  expect(row.sent_at).toBe(50);
});

it("attaches and lists attachments, and flips has_attachments", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "s", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: null, inReplyToHdr: null,
    referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 1,
  });
  await attachAttachment(env.DB, { id: "att1", messageId: "m1", filename: "a.pdf", mime: "application/pdf", size: 100, r2Key: "att/att1/a.pdf", createdAt: 1 });
  const atts = await listAttachments(env.DB, "m1");
  expect(atts).toEqual([expect.objectContaining({ id: "att1", filename: "a.pdf" })]);
  const row = await getMessageRow(env.DB, "m1");
  expect(row.has_attachments).toBe(1);
});

it("lists threads newest-first with a stable cursor, marks a thread read, and moves it between folders", async () => {
  const t1 = await resolveThread(env.DB, { messageIdHdr: "<t1@test>", inReplyToHdr: null, referencesHdr: null, subject: "older", now: 100 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId: t1.threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "older", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: "<t1@test>",
    inReplyToHdr: null, referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 100,
  });
  const t2 = await resolveThread(env.DB, { messageIdHdr: "<t2@test>", inReplyToHdr: null, referencesHdr: null, subject: "newer", now: 200 });
  await insertInboundMessage(env.DB, {
    id: "m2", threadId: t2.threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "newer", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: "<t2@test>",
    inReplyToHdr: null, referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 200,
  });

  const page = await listThreads(env.DB, { folderId: "inbox", cursor: null, pageSize: 50 });
  expect(page.threads.map((t) => t.subject)).toEqual(["newer", "older"]);
  expect(page.nextCursor).toBeNull();

  await markThreadRead(env.DB, t2.threadId, 999);
  let { thread } = await getThread(env.DB, t2.threadId);
  expect(thread.unreadCount).toBe(0);
  const msg = await getMessageRow(env.DB, "m2");
  expect(msg.read_at).toBe(999);

  await moveThread(env.DB, t2.threadId, "archive");
  ({ thread } = await getThread(env.DB, t2.threadId));
  expect(thread.folderId).toBe("archive");
});

it("deleteThread removes messages, attachments and search rows, and returns the R2 keys to clean up", async () => {
  const t1 = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId: t1.threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "s", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: null, inReplyToHdr: null,
    referencesHdr: null, hasAttachments: true, r2RawKey: "raw/m1.eml", sizeBytes: 1, createdAt: 1,
  });
  await attachAttachment(env.DB, { id: "att1", messageId: "m1", filename: "a.pdf", mime: "application/pdf", size: 1, r2Key: "att/att1/a.pdf", createdAt: 1 });

  const keys = await deleteThread(env.DB, t1.threadId);
  expect(keys.sort()).toEqual(["att/att1/a.pdf", "raw/m1.eml"]);
  expect(await getThread(env.DB, t1.threadId)).toBeNull();
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_search").first();
  expect(n.n).toBe(0);
});

it("getMessageBody returns just the html body, and null for a missing id", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "s", textBody: "t", htmlBody: "<p>hi</p>", snippet: "t", messageIdHdr: null, inReplyToHdr: null,
    referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 1,
  });
  expect(await getMessageBody(env.DB, "m1")).toEqual({ htmlBody: "<p>hi</p>" });
  expect(await getMessageBody(env.DB, "missing")).toBeNull();
});
```

- [ ] **Step 2: Run to verify every test fails**

Run: `npx vitest run tests/server/mail-db.test.js`
Expected: FAIL — `src/db/mail.js` does not exist yet.

- [ ] **Step 3: Write `src/db/mail.js`**

```js
// Data access for mail_addresses/mail_folders/mail_threads/mail_messages/
// mail_attachments/mail_settings. Reads and writes rows only -- ingest
// parsing lives in src/mail/ingest.js, route shaping in src/api/mail.js and
// src/api/mail-compose.js, the same split src/db/tempmail.js documents.

function rowToFolder(r) {
  return { id: r.id, name: r.name, isSystem: !!r.is_system, sortOrder: r.sort_order, unreadCount: r.unread_total ?? 0 };
}

export async function listFolders(db) {
  const { results } = await db.prepare(
    `SELECT f.*, COALESCE((SELECT SUM(unread_count) FROM mail_threads WHERE folder_id = f.id), 0) AS unread_total
     FROM mail_folders f ORDER BY f.sort_order ASC`
  ).all();
  return results.map(rowToFolder);
}

export async function createFolder(db, { id, name, sortOrder, createdAt }) {
  await db.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES (?, ?, 0, ?, ?)")
    .bind(id, name, sortOrder, createdAt).run();
}

export async function renameFolder(db, id, name) {
  const row = await db.prepare("SELECT is_system FROM mail_folders WHERE id = ?").bind(id).first();
  if (!row) throw new Error("folder not found");
  if (row.is_system) throw new Error("system folders can't be renamed");
  await db.prepare("UPDATE mail_folders SET name = ? WHERE id = ?").bind(name, id).run();
}

export async function deleteFolder(db, id) {
  const row = await db.prepare("SELECT is_system FROM mail_folders WHERE id = ?").bind(id).first();
  if (!row) throw new Error("folder not found");
  if (row.is_system) throw new Error("system folders can't be deleted");
  const inbox = await db.prepare("SELECT id FROM mail_folders WHERE is_system = 1 AND sort_order = 0").first();
  await db.prepare("UPDATE mail_threads SET folder_id = ? WHERE folder_id = ?").bind(inbox.id, id).run();
  await db.prepare("DELETE FROM mail_folders WHERE id = ?").bind(id).run();
}

export async function listAddresses(db) {
  const { results } = await db.prepare("SELECT * FROM mail_addresses WHERE active = 1 ORDER BY created_at ASC").all();
  return results.map((r) => ({ id: r.id, localPart: r.local_part, label: r.label }));
}

export async function findAddressByLocalPart(db, localPart) {
  const row = await db.prepare("SELECT * FROM mail_addresses WHERE local_part = ? AND active = 1").bind(localPart).first();
  return row ? { id: row.id, localPart: row.local_part, label: row.label, active: !!row.active } : null;
}

export async function getAddressById(db, id) {
  const row = await db.prepare("SELECT * FROM mail_addresses WHERE id = ?").bind(id).first();
  return row ? { id: row.id, localPart: row.local_part, label: row.label, active: !!row.active } : null;
}

// Primary match: walk References (falling back to In-Reply-To) looking for
// an existing message whose message_id_hdr we've seen. No subject-similarity
// fallback -- see the design doc §4.3 and this plan's Global Constraints.
export async function resolveThread(db, { messageIdHdr, inReplyToHdr, referencesHdr, subject, now }) {
  const refs = (referencesHdr || "").match(/<[^>]+>/g) || [];
  const candidates = refs.length ? refs : (inReplyToHdr ? [inReplyToHdr.trim()] : []);
  for (const candidate of candidates) {
    const hit = await db.prepare("SELECT thread_id FROM mail_messages WHERE message_id_hdr = ? LIMIT 1")
      .bind(candidate).first();
    if (hit) return { threadId: hit.thread_id, isNew: false };
  }
  const threadId = crypto.randomUUID();
  const threadKey = messageIdHdr || `generated:${threadId}`;
  const inbox = await db.prepare("SELECT id FROM mail_folders WHERE is_system = 1 AND sort_order = 0").first();
  await db.prepare(
    "INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?)"
  ).bind(threadId, subject, inbox.id, threadKey, now, now).run();
  return { threadId, isNew: true };
}

async function syncSearch(db, { id, subject, fromAddr, fromName, textBody }) {
  await db.prepare(
    "INSERT INTO mail_search (message_id, subject, from_addr, from_name, text_body) VALUES (?, ?, ?, ?, ?)"
  ).bind(id, subject, fromAddr ?? null, fromName ?? null, textBody).run();
}

export async function insertInboundMessage(db, row) {
  await db.prepare(
    `INSERT INTO mail_messages (id, thread_id, address_id, direction, from_addr, from_name, to_addrs,
       subject, text_body, html_body, snippet, message_id_hdr, in_reply_to_hdr, references_hdr,
       has_attachments, r2_raw_key, size_bytes, created_at)
     VALUES (?, ?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    row.id, row.threadId, row.addressId, row.fromAddr, row.fromName, row.toAddrs,
    row.subject, row.textBody, row.htmlBody, row.snippet, row.messageIdHdr, row.inReplyToHdr, row.referencesHdr,
    row.hasAttachments ? 1 : 0, row.r2RawKey, row.sizeBytes, row.createdAt,
  ).run();
  await syncSearch(db, { id: row.id, subject: row.subject, fromAddr: row.fromAddr, fromName: row.fromName, textBody: row.textBody });
  await db.prepare(
    "UPDATE mail_threads SET last_message_at = ?, message_count = message_count + 1, unread_count = unread_count + 1, updated_at = ? WHERE id = ?"
  ).bind(row.createdAt, row.createdAt, row.threadId).run();
}

export async function insertOutboundMessage(db, row) {
  await db.prepare(
    `INSERT INTO mail_messages (id, thread_id, address_id, direction, from_addr, to_addrs, cc_addrs,
       subject, text_body, message_id_hdr, in_reply_to_hdr, references_hdr, status, read_at, created_at)
     VALUES (?, ?, ?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?)`
  ).bind(
    row.id, row.threadId, row.addressId, row.fromAddr, row.toAddrs, row.ccAddrs,
    row.subject, row.textBody, row.messageIdHdr, row.inReplyToHdr, row.referencesHdr, row.createdAt, row.createdAt,
  ).run();
  await syncSearch(db, { id: row.id, subject: row.subject, fromAddr: null, fromName: null, textBody: row.textBody });
  await db.prepare(
    "UPDATE mail_threads SET last_message_at = ?, message_count = message_count + 1, updated_at = ? WHERE id = ?"
  ).bind(row.createdAt, row.createdAt, row.threadId).run();
}

// If this bookkeeping write itself fails, the caller (src/api/mail-compose.js)
// deliberately leaves the row in 'sending' rather than 'failed' -- see that
// file's dispatch() for why (a stuck 'sending' row is the safer failure).
export async function updateOutboundStatus(db, id, { status, resendId, error, sentAt }) {
  await db.prepare(
    "UPDATE mail_messages SET status = ?, resend_id = COALESCE(?, resend_id), error = ?, sent_at = COALESCE(?, sent_at) WHERE id = ?"
  ).bind(status, resendId ?? null, error ?? null, sentAt ?? null, id).run();
}

export async function attachAttachment(db, { id, messageId, filename, mime, size, r2Key, createdAt }) {
  await db.prepare(
    "INSERT INTO mail_attachments (id, message_id, filename, mime, size, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, messageId, filename, mime, size, r2Key, createdAt).run();
  await db.prepare("UPDATE mail_messages SET has_attachments = 1 WHERE id = ?").bind(messageId).run();
}

export async function listAttachments(db, messageId) {
  const { results } = await db.prepare(
    "SELECT id, filename, mime, size, r2_key AS r2Key FROM mail_attachments WHERE message_id = ?"
  ).bind(messageId).all();
  return results || [];
}

export async function listThreads(db, { folderId, cursor, pageSize = 50 }) {
  const conds = [];
  const binds = [];
  if (folderId) { conds.push("folder_id = ?"); binds.push(folderId); }
  if (cursor) {
    const i = cursor.indexOf(":");
    const ts = parseInt(cursor.slice(0, i), 10);
    const id = cursor.slice(i + 1);
    if (Number.isFinite(ts) && id) {
      conds.push("(last_message_at < ? OR (last_message_at = ? AND id < ?))");
      binds.push(ts, ts, id);
    }
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const { results } = await db.prepare(
    `SELECT * FROM mail_threads ${where} ORDER BY last_message_at DESC, id DESC LIMIT ?`
  ).bind(...binds, pageSize + 1).all();
  const page = results.slice(0, pageSize);
  const last = page[page.length - 1];
  const nextCursor = results.length > pageSize ? `${last.last_message_at}:${last.id}` : null;
  return {
    threads: page.map((t) => ({
      id: t.id, subject: t.subject, folderId: t.folder_id, lastMessageAt: t.last_message_at,
      messageCount: t.message_count, unreadCount: t.unread_count,
    })),
    nextCursor,
  };
}

export async function getThread(db, id) {
  const thread = await db.prepare("SELECT * FROM mail_threads WHERE id = ?").bind(id).first();
  if (!thread) return null;
  const { results } = await db.prepare(
    "SELECT * FROM mail_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC"
  ).bind(id).all();
  const messages = [];
  for (const m of results) {
    const attachments = await listAttachments(db, m.id);
    messages.push({
      id: m.id, direction: m.direction, fromAddr: m.from_addr, fromName: m.from_name,
      toAddrs: m.to_addrs, ccAddrs: m.cc_addrs, subject: m.subject, textBody: m.text_body,
      hasHtml: !!m.html_body, hasAttachments: !!m.has_attachments,
      status: m.status, error: m.error, readAt: m.read_at, createdAt: m.created_at, sentAt: m.sent_at,
      messageIdHdr: m.message_id_hdr, referencesHdr: m.references_hdr,
      attachments,
    });
  }
  return {
    thread: {
      id: thread.id, subject: thread.subject, folderId: thread.folder_id,
      lastMessageAt: thread.last_message_at, messageCount: thread.message_count, unreadCount: thread.unread_count,
    },
    messages,
  };
}

export async function markThreadRead(db, id, now) {
  await db.prepare(
    "UPDATE mail_messages SET read_at = ? WHERE thread_id = ? AND direction = 'in' AND read_at IS NULL"
  ).bind(now, id).run();
  await db.prepare("UPDATE mail_threads SET unread_count = 0 WHERE id = ?").bind(id).run();
}

export async function moveThread(db, id, folderId) {
  await db.prepare("UPDATE mail_threads SET folder_id = ?, updated_at = ? WHERE id = ?")
    .bind(folderId, Math.floor(Date.now() / 1000), id).run();
}

export async function deleteThread(db, id) {
  const { results: messages } = await db.prepare("SELECT id, r2_raw_key FROM mail_messages WHERE thread_id = ?").bind(id).all();
  const r2Keys = [];
  for (const m of messages) {
    if (m.r2_raw_key) r2Keys.push(m.r2_raw_key);
    const { results: atts } = await db.prepare("SELECT r2_key FROM mail_attachments WHERE message_id = ?").bind(m.id).all();
    for (const a of atts) r2Keys.push(a.r2_key);
    await db.prepare("DELETE FROM mail_attachments WHERE message_id = ?").bind(m.id).run();
    await db.prepare("DELETE FROM mail_search WHERE message_id = ?").bind(m.id).run();
  }
  await db.prepare("DELETE FROM mail_messages WHERE thread_id = ?").bind(id).run();
  await db.prepare("DELETE FROM mail_threads WHERE id = ?").bind(id).run();
  return r2Keys;
}

export async function getMessageBody(db, id) {
  const row = await db.prepare("SELECT html_body FROM mail_messages WHERE id = ?").bind(id).first();
  return row ? { htmlBody: row.html_body } : null;
}

export async function getMessageRow(db, id) {
  return db.prepare("SELECT * FROM mail_messages WHERE id = ?").bind(id).first();
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/server/mail-db.test.js`
Expected: PASS

- [ ] **Step 5: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/db/mail.js tests/server/mail-db.test.js
git commit -m "Phase 5b task 2: mail data-access layer (folders, addresses, threads, messages)"
```

---

### Task 3: `searchMail` — FTS5 search grouped to threads

**Files:**
- Modify: `src/db/mail.js` (append `searchMail`)
- Test: `tests/server/mail-search.test.js`

**Interfaces:**
- Consumes: `mail_search` (Task 1), `insertInboundMessage`/`resolveThread` (Task 2, to seed fixtures).
- Produces: `searchMail(db, {q, cursor, pageSize})` → `{threads, nextCursor}` — same thread shape `listThreads` returns.

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/mail-search.test.js
import { it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import { resolveThread, insertInboundMessage, searchMail } from "../../src/db/mail.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('archive','Archive',1,1,1)"),
  ]);
});

async function seed(id, { subject, fromName, textBody, createdAt }) {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: `<${id}@test>`, inReplyToHdr: null, referencesHdr: null, subject, now: createdAt });
  await insertInboundMessage(env.DB, {
    id, threadId, addressId: null, fromAddr: "a@b.test", fromName, toAddrs: "x@y",
    subject, textBody, htmlBody: null, snippet: textBody, messageIdHdr: `<${id}@test>`,
    inReplyToHdr: null, referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt,
  });
  return threadId;
}

it("finds a match by subject, sender name, or body text, newest-first", async () => {
  await seed("m1", { subject: "Quarterly invoice", fromName: "Billing Co", textBody: "attached", createdAt: 100 });
  await seed("m2", { subject: "Dinner plans", fromName: "Alex", textBody: "invoice for the group dinner", createdAt: 200 });
  await seed("m3", { subject: "Newsletter", fromName: "Digest", textBody: "nothing relevant here", createdAt: 300 });

  const bySubject = await searchMail(env.DB, { q: "invoice", cursor: null, pageSize: 50 });
  expect(bySubject.threads.map((t) => t.subject)).toEqual(["Dinner plans", "Quarterly invoice"]);
});

it("returns no results for a query that matches nothing, without throwing", async () => {
  await seed("m1", { subject: "Hello", fromName: "A", textBody: "body", createdAt: 100 });
  const result = await searchMail(env.DB, { q: "zzz-nomatch-zzz", cursor: null, pageSize: 50 });
  expect(result.threads).toEqual([]);
});

it("does not throw on FTS5 special characters in the query", async () => {
  await seed("m1", { subject: 'Quote "test" here', fromName: "A", textBody: "body", createdAt: 100 });
  const result = await searchMail(env.DB, { q: 'test" OR 1=1 --', cursor: null, pageSize: 50 });
  expect(Array.isArray(result.threads)).toBe(true);
});

it("paginates search results", async () => {
  for (let i = 0; i < 5; i++) {
    await seed(`m${i}`, { subject: `Match ${i}`, fromName: "A", textBody: "shared-term", createdAt: 100 + i });
  }
  const page1 = await searchMail(env.DB, { q: "shared-term", cursor: null, pageSize: 2 });
  expect(page1.threads.length).toBe(2);
  expect(page1.nextCursor).not.toBeNull();
  const page2 = await searchMail(env.DB, { q: "shared-term", cursor: page1.nextCursor, pageSize: 2 });
  expect(page2.threads.length).toBe(2);
  expect(page2.threads[0].id).not.toBe(page1.threads[0].id);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/server/mail-search.test.js`
Expected: FAIL — `searchMail` is not exported yet.

- [ ] **Step 3: Append `searchMail` to `src/db/mail.js`**

```js
// A user-typed query wrapped as a quoted prefix phrase -- turns FTS5 query
// syntax (AND/OR/NOT/column filters/etc.) into inert literal text, so a
// query containing e.g. `OR 1=1 --` searches for that text instead of being
// interpreted as FTS5 syntax. Internal quotes are escaped by doubling, FTS5's
// own within-string escape.
function buildFtsQuery(q) {
  const escaped = q.trim().replace(/"/g, '""');
  return `"${escaped}"*`;
}

export async function searchMail(db, { q, cursor, pageSize = 50 }) {
  const ftsQuery = buildFtsQuery(q);
  const offset = cursor ? (parseInt(cursor, 10) || 0) : 0;
  const { results } = await db.prepare(
    `SELECT DISTINCT m.thread_id AS thread_id, t.last_message_at AS last_message_at
     FROM mail_search s
     JOIN mail_messages m ON m.id = s.message_id
     JOIN mail_threads t ON t.id = m.thread_id
     WHERE mail_search MATCH ?
     ORDER BY t.last_message_at DESC
     LIMIT ? OFFSET ?`
  ).bind(ftsQuery, pageSize + 1, offset).all();
  const page = results.slice(0, pageSize);
  const nextCursor = results.length > pageSize ? String(offset + pageSize) : null;
  const threads = [];
  for (const row of page) {
    const t = await db.prepare("SELECT * FROM mail_threads WHERE id = ?").bind(row.thread_id).first();
    if (t) {
      threads.push({
        id: t.id, subject: t.subject, folderId: t.folder_id, lastMessageAt: t.last_message_at,
        messageCount: t.message_count, unreadCount: t.unread_count,
      });
    }
  }
  return { threads, nextCursor };
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/server/mail-search.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/db/mail.js tests/server/mail-search.test.js
git commit -m "Phase 5b task 3: FTS5 mail search"
```

---

### Task 4: `src/lib/mail-hmac.js` — ingest signature verification

**Files:**
- Create: `src/lib/mail-hmac.js`
- Test: `tests/server/mail-hmac.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `verifyIngestSignature(secret, ts, rawBytes, signature, nowSec?)` → `boolean`, `signIngestForTest(secret, ts, rawBytes)` → `string` (test helper only).

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/mail-hmac.test.js
import { it, expect } from "vitest";
import { verifyIngestSignature, signIngestForTest } from "../../src/lib/mail-hmac.js";

const enc = new TextEncoder();

it("verifies a correctly signed payload", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngestForTest("secret1", ts, raw);
  expect(await verifyIngestSignature("secret1", ts, raw, sig)).toBe(true);
});

it("rejects a tampered signature", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngestForTest("secret1", ts, raw);
  expect(await verifyIngestSignature("secret1", ts, raw, sig.slice(0, -1) + (sig.at(-1) === "0" ? "1" : "0"))).toBe(false);
});

it("rejects the wrong secret", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngestForTest("secret1", ts, raw);
  expect(await verifyIngestSignature("wrong-secret", ts, raw, sig)).toBe(false);
});

it("rejects a stale timestamp outside the skew window", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000) - 10000);
  const sig = await signIngestForTest("secret1", ts, raw);
  expect(await verifyIngestSignature("secret1", ts, raw, sig)).toBe(false);
});

it("is independent of Tempmail's mail-hmac secret space (same algorithm, different keys never cross-verify)", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000));
  const sigForMail = await signIngestForTest("mail-secret", ts, raw);
  expect(await verifyIngestSignature("tempmail-secret", ts, raw, sigForMail)).toBe(false);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/server/mail-hmac.test.js`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write `src/lib/mail-hmac.js`**

```js
// HMAC verification for the /ingest/mail machine endpoint. Kept separate
// from src/lib/tempmail-hmac.js even though the algorithm is identical --
// the two sign against different secrets (MAIL_INGEST_SECRET vs
// INGEST_SECRET) for different relays, and a shared module would invite a
// future bug where one relay's credential could forge mail into the other's
// tables. Scheme: HMAC-SHA256(secret, "<ts>.<sha256hex(raw)>"), sent as
// x-mail-signature with ts in x-mail-timestamp -- must match the relay
// Worker's signing code byte for byte.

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

export async function signIngestForTest(secret, ts, rawBytes) {
  return hmacHex(secret, `${ts}.${await sha256Hex(rawBytes)}`);
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/server/mail-hmac.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/mail-hmac.js tests/server/mail-hmac.test.js
git commit -m "Phase 5b task 4: mail ingest HMAC verification"
```

---

### Task 5: `src/lib/resend.js` — send, webhook verification, and outgoing attachments

**Files:**
- Create: `src/lib/resend.js`
- Test: `tests/server/resend.test.js`

**Interfaces:**
- Consumes: nothing beyond `env.RESEND_API_KEY`/`env.RESEND_WEBHOOK_SECRET`, passed by the caller.
- Produces: `class ResendError extends Error` (has `.status`), `sendEmail(env, {from, to, cc, subject, text, headers, attachments}, fetchImpl?)` → `{id}`, `verifyResendWebhook(request, secret, bodyText, nowSec?)` → `boolean`.

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/resend.test.js
import { it, expect, vi } from "vitest";
import { sendEmail, verifyResendWebhook, ResendError } from "../../src/lib/resend.js";

function fakeEnv(apiKey = "key123") {
  return { RESEND_API_KEY: apiKey };
}

it("sendEmail posts to Resend and returns the message id", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "rs_abc" }), { status: 200 }));
  const result = await sendEmail(fakeEnv(), { from: "a@x.com", to: ["b@y.com"], subject: "s", text: "t" }, fetchImpl);
  expect(result).toEqual({ id: "rs_abc" });
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url).toBe("https://api.resend.com/emails");
  expect(init.headers.authorization).toBe("Bearer key123");
  const body = JSON.parse(init.body);
  expect(body).toEqual({ from: "a@x.com", to: ["b@y.com"], subject: "s", text: "t" });
});

it("sendEmail includes cc, headers, and attachments only when present", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "rs_1" }), { status: 200 }));
  await sendEmail(fakeEnv(), {
    from: "a@x.com", to: ["b@y.com"], cc: ["c@y.com"], subject: "s", text: "t",
    headers: { "In-Reply-To": "<m1@x>" },
    attachments: [{ filename: "a.txt", content: "aGVsbG8=" }],
  }, fetchImpl);
  const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
  expect(body.cc).toEqual(["c@y.com"]);
  expect(body.headers).toEqual({ "In-Reply-To": "<m1@x>" });
  expect(body.attachments).toEqual([{ filename: "a.txt", content: "aGVsbG8=" }]);
});

it("sendEmail throws ResendError with the network reachability message on a fetch failure", async () => {
  const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"));
  await expect(sendEmail(fakeEnv(), { from: "a@x.com", to: ["b@y.com"], subject: "s", text: "t" }, fetchImpl))
    .rejects.toMatchObject({ status: 502, message: "could not reach the mail provider" });
});

it("sendEmail throws ResendError with Resend's own message on a non-OK response", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "invalid from address" }), { status: 422 }));
  await expect(sendEmail(fakeEnv(), { from: "bad", to: ["b@y.com"], subject: "s", text: "t" }, fetchImpl))
    .rejects.toMatchObject({ status: 422, message: "invalid from address" });
});

async function signWebhook(secret, id, ts, body) {
  const enc = new TextEncoder();
  const keyBytes = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${ts}.${body}`)));
  let bin = "";
  for (const b of sigBytes) bin += String.fromCharCode(b);
  return `v1,${btoa(bin)}`;
}

it("verifyResendWebhook accepts a validly signed body and rejects a tampered one", async () => {
  const secret = "whsec_dGVzdC13ZWJob29rLXNlY3JldA==";
  const body = JSON.stringify({ type: "email.sent" });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signWebhook(secret, "msg_1", ts, body);
  const goodRequest = new Request("https://x.test/webhook", {
    headers: { "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": sig },
  });
  expect(await verifyResendWebhook(goodRequest, secret, body)).toBe(true);

  const badRequest = new Request("https://x.test/webhook", {
    headers: { "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": sig },
  });
  expect(await verifyResendWebhook(badRequest, secret, body + "tampered")).toBe(false);
});

it("verifyResendWebhook rejects a stale timestamp and missing headers", async () => {
  const secret = "whsec_dGVzdC13ZWJob29rLXNlY3JldA==";
  const body = "{}";
  const staleTs = String(Math.floor(Date.now() / 1000) - 10000);
  const sig = await signWebhook(secret, "msg_1", staleTs, body);
  const staleRequest = new Request("https://x.test/webhook", {
    headers: { "svix-id": "msg_1", "svix-timestamp": staleTs, "svix-signature": sig },
  });
  expect(await verifyResendWebhook(staleRequest, secret, body)).toBe(false);

  const bareRequest = new Request("https://x.test/webhook");
  expect(await verifyResendWebhook(bareRequest, secret, body)).toBe(false);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/server/resend.test.js`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write `src/lib/resend.js`**

```js
// Outbound send via Resend's REST API, and verification of Resend's
// (Svix-signed) delivery-status webhooks. Ported from the standalone My
// Email app, self-contained rather than importing a shared config/crypto
// module SamuelOS doesn't have -- same "duplicate rather than share a
// coincidental abstraction" call src/api/tick.js's wallClockTime makes.
// Extended here to accept outgoing attachments, which My Email's original
// version never sent.

const enc = new TextEncoder();
const WEBHOOK_SKEW_SEC = 300;

export class ResendError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function sendEmail(env, { from, to, cc, subject, text, headers, attachments }, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from, to, subject, text,
        ...(cc && cc.length ? { cc } : {}),
        ...(headers && Object.keys(headers).length ? { headers } : {}),
        ...(attachments && attachments.length ? { attachments } : {}),
      }),
    });
  } catch {
    throw new ResendError("could not reach the mail provider", 502);
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-json */ }
  if (!res.ok) {
    throw new ResendError((data && data.message) || `mail provider returned HTTP ${res.status}`, res.status);
  }
  return { id: data && data.id };
}

function timingSafeEqualStr(a, b) {
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Svix webhook signature check (Resend signs delivery-status callbacks with
// Svix). Multiple space-separated v1,<sig> entries in the header are Svix's
// rotation mechanism -- any one matching is sufficient.
export async function verifyResendWebhook(request, secret, bodyText, nowSec = Math.floor(Date.now() / 1000)) {
  const id = request.headers.get("svix-id") || "";
  const ts = request.headers.get("svix-timestamp") || "";
  const sigHeader = request.headers.get("svix-signature") || "";
  if (!id || !ts || !sigHeader || !secret) return false;
  const tsNum = parseInt(ts, 10);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > WEBHOOK_SKEW_SEC) return false;
  let keyBytes;
  try {
    keyBytes = b64ToBytes(secret.startsWith("whsec_") ? secret.slice(6) : secret);
  } catch {
    return false;
  }
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = bytesToB64(new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${ts}.${bodyText}`))
  ));
  for (const part of sigHeader.split(/\s+/)) {
    const comma = part.indexOf(",");
    if (comma < 0) continue;
    if (part.slice(0, comma) === "v1" && timingSafeEqualStr(part.slice(comma + 1), expected)) return true;
  }
  return false;
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/server/resend.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/resend.js tests/server/resend.test.js
git commit -m "Phase 5b task 5: Resend send + webhook verification"
```

---

### Task 6: `src/mail/ingest.js` — the inbound mail handler

**Files:**
- Create: `src/mail/ingest.js`
- Create: `src/api/mail-push.js` (a minimal stub in THIS task — one export, `notifyNewMail`, a no-op — so `src/mail/ingest.js`'s import resolves and the full suite stays green; Task 9 replaces this file's contents with the real implementation, it does not create a second file)
- Test: `tests/server/mail-ingest.test.js`

**Interfaces:**
- Consumes: `verifyIngestSignature` (Task 4), `sanitizeHtml` from `src/lib/sanitize.js` (already exists, reused unmodified), `findAddressByLocalPart`/`resolveThread`/`insertInboundMessage`/`attachAttachment` (Task 2), `isLocalPart` from `src/lib/validate.js` (already exists), `env.MAIL_STORE` (Task 1), `notifyNewMail(env, {id, threadId, fromAddr, fromName, subject})` (this task's own stub; Task 9 gives it a real body with the same signature).
- Produces: `handleMailIngest(request, env, ctx)` → `Response`, `export const LIMITS`.

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/mail-ingest.test.js
// Calls handleMailIngest directly rather than through SELF.fetch(BASE +
// "/ingest/mail", ...): the route isn't wired into src/index.js until
// Task 7, and this task's own suite must pass before that task exists.
// Task 7's tests/server/mail-gates.test.js is what exercises the real
// HTTP route once it's wired.
import { it, expect, beforeEach, vi } from "vitest";
import { env } from "cloudflare:test";
import { signIngestForTest } from "../../src/lib/mail-hmac.js";
import { handleMailIngest, LIMITS } from "../../src/mail/ingest.js";

vi.mock("../../src/api/mail-push.js", () => ({ notifyNewMail: vi.fn().mockResolvedValue(undefined) }));

const BASE = "https://os.test";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.prepare("DELETE FROM mail_addresses").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('archive','Archive',1,1,1)"),
    env.DB.prepare("INSERT INTO mail_addresses (id, local_part, label, active, created_at) VALUES ('a1','samuel',NULL,1,1)"),
  ]);
});

async function ingest(rawText, { to = "samuel@samuelevans.me", from = "sender@example.test", ts, secret } = {}) {
  const raw = new TextEncoder().encode(rawText);
  const t = ts || Math.floor(Date.now() / 1000).toString();
  const sig = await signIngestForTest(secret || "test-mail-ingest-secret", t, raw);
  return handleMailIngest(new Request(BASE + "/ingest/mail", {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": t,
      "x-mail-signature": sig,
      "x-mail-from": from,
      "x-mail-to": to,
    },
    body: raw,
  }), env);
}

const SAMPLE =
  "From: Alex <sender@example.test>\r\n" +
  "To: samuel@samuelevans.me\r\n" +
  "Subject: Project update\r\n" +
  "Message-ID: <root-1@example.test>\r\n" +
  "Content-Type: text/html\r\n\r\n" +
  "<p>Status <script>evil()</script></p>";

it("stores a sanitized inbound message against the matching fixed address", async () => {
  const res = await ingest(SAMPLE);
  expect(await res.json()).toEqual({ action: "accept" });
  const msg = await env.DB.prepare("SELECT * FROM mail_messages").first();
  expect(msg.subject).toBe("Project update");
  expect(msg.html_body).not.toContain("<script");
  expect(msg.direction).toBe("in");
  expect(msg.address_id).toBe("a1");
});

it("rejects an unknown local part without creating anything (fixed address set, no auto-create)", async () => {
  const res = await ingest(SAMPLE, { to: "nobody@samuelevans.me" });
  expect(await res.json()).toEqual({ action: "reject", reason: "550 5.1.1 no such mailbox" });
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_messages").first();
  expect(n.n).toBe(0);
});

it("rejects the wrong domain (this is samuelevans.me, not Tempmail's 374585.xyz)", async () => {
  const res = await ingest(SAMPLE, { to: "samuel@374585.xyz" });
  expect((await res.json()).action).toBe("reject");
});

it("rejects a bad signature and a stale timestamp", async () => {
  expect((await ingest(SAMPLE, { secret: "wrong" })).status).toBe(401);
  expect((await ingest(SAMPLE, { ts: "1000000" })).status).toBe(401);
});

it("threads a reply onto its parent via References", async () => {
  await ingest(SAMPLE);
  const REPLY =
    "From: Samuel <samuel@samuelevans.me>\r\n" +
    "To: sender@example.test\r\n" +
    "Subject: Re: Project update\r\n" +
    "Message-ID: <reply-1@example.test>\r\n" +
    "In-Reply-To: <root-1@example.test>\r\n" +
    "References: <root-1@example.test>\r\n\r\n" +
    "Thanks!";
  await ingest(REPLY, { from: "samuel@samuelevans.me" });
  const n = await env.DB.prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM mail_messages").first();
  expect(n.n).toBe(1);
});

it("truncates an oversized body on a byte boundary, never splitting a character", async () => {
  const big = "From: a@b.test\r\nTo: samuel@samuelevans.me\r\nSubject: big\r\n\r\n" + "é".repeat(200000);
  await ingest(big);
  const msg = await env.DB.prepare("SELECT text_body FROM mail_messages").first();
  const bytes = new TextEncoder().encode(msg.text_body).byteLength;
  expect(bytes).toBeLessThanOrEqual(LIMITS.storedBodyBytes + 32);
  expect(msg.text_body).not.toContain("�");
});

it("stores attachments in R2 and rows in mail_attachments", async () => {
  const boundary = "----test";
  const withAttachment =
    `From: a@b.test\r\nTo: samuel@samuelevans.me\r\nSubject: has file\r\n` +
    `Content-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n` +
    `--${boundary}\r\nContent-Type: text/plain\r\n\r\nbody text\r\n` +
    `--${boundary}\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="note.txt"\r\n\r\n` +
    `attachment content\r\n--${boundary}--`;
  await ingest(withAttachment);
  const msg = await env.DB.prepare("SELECT id, has_attachments FROM mail_messages").first();
  expect(msg.has_attachments).toBe(1);
  const att = await env.DB.prepare("SELECT * FROM mail_attachments WHERE message_id = ?").bind(msg.id).first();
  expect(att.filename).toBe("note.txt");
  const stored = await env.MAIL_STORE.get(att.r2_key);
  expect(stored).not.toBeNull();
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/server/mail-ingest.test.js`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write the stub `src/api/mail-push.js`**

```js
// Replaced in Task 9 with the real subscribe/notify implementation. This
// stub exists only so src/mail/ingest.js's import resolves and the suite
// stays green between this task and that one.
export async function notifyNewMail() {}
```

- [ ] **Step 4: Write `src/mail/ingest.js`**

```js
import PostalMime from "postal-mime";
import { json } from "../lib/http.js";
import { verifyIngestSignature } from "../lib/mail-hmac.js";
import { sanitizeHtml } from "../lib/sanitize.js";
import { findAddressByLocalPart, resolveThread, insertInboundMessage, attachAttachment } from "../db/mail.js";
import { isLocalPart } from "../lib/validate.js";
import { notifyNewMail } from "../api/mail-push.js";

const REJECT = { action: "reject", reason: "550 5.1.1 no such mailbox" };

export const LIMITS = {
  storedBodyBytes: 256 * 1024,
  ingestMaxBytes: 25 * 1024 * 1024,
  attachmentTotalBytes: 10 * 1024 * 1024,
};

const bodyEnc = new TextEncoder();
const bodyDec = new TextDecoder("utf-8", { fatal: false });

function byteLength(s) { return bodyEnc.encode(s).byteLength; }

function sliceBytes(s, maxBytes) {
  const bytes = bodyEnc.encode(s);
  if (bytes.byteLength <= maxBytes) return s;
  return bodyDec.decode(bytes.slice(0, maxBytes)).replace(/�+$/, "");
}

export async function handleMailIngest(request, env, ctx) {
  const ts = request.headers.get("x-mail-timestamp") || "";
  const sig = request.headers.get("x-mail-signature") || "";

  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > LIMITS.ingestMaxBytes) return json({ error: "too large" }, 413);

  if (!(await verifyIngestSignature(env.MAIL_INGEST_SECRET, ts, raw, sig))) {
    return json({ error: "unauthorized" }, 401);
  }

  const toHeader = request.headers.get("x-mail-to") || "";
  const at = toHeader.lastIndexOf("@");
  if (at < 1) return json(REJECT);
  const rcptDomain = toHeader.slice(at + 1).trim().toLowerCase();
  if (rcptDomain !== (env.PERSONAL_MAIL_DOMAIN || "").toLowerCase()) return json(REJECT);
  const rcptLocal = toHeader.slice(0, at).trim().toLowerCase();
  const baseLocal = rcptLocal.split("+")[0];
  if (!isLocalPart(baseLocal)) return json(REJECT);

  const address = (await findAddressByLocalPart(env.DB, rcptLocal)) || (await findAddressByLocalPart(env.DB, baseLocal));
  if (!address) return json(REJECT);

  let parsed = null;
  try { parsed = await PostalMime.parse(raw); } catch { parsed = null; }

  let subject = parsed?.subject ?? null;
  let textBody = parsed?.text ?? null;
  let htmlBody = parsed?.html ?? null;
  const fromAddr = parsed?.from?.address ?? request.headers.get("x-mail-from") ?? null;
  const fromName = parsed?.from?.name || null;
  const messageIdHdr = parsed?.messageId || null;
  const inReplyToHdr = parsed?.inReplyTo || null;
  const referencesHdr = Array.isArray(parsed?.references) ? parsed.references.join(" ") : (parsed?.references || null);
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

  const now = Math.floor(Date.now() / 1000);
  const id = crypto.randomUUID();
  const rawKey = `raw/${id}.eml`;
  await env.MAIL_STORE.put(rawKey, raw);

  const attRows = [];
  let attBudget = LIMITS.attachmentTotalBytes;
  for (const a of parsed?.attachments || []) {
    let content = a.content;
    if (typeof content === "string") content = bodyEnc.encode(content);
    else if (content instanceof ArrayBuffer) content = new Uint8Array(content);
    if (!content || content.byteLength === 0 || content.byteLength > attBudget) continue;
    attBudget -= content.byteLength;
    const attId = crypto.randomUUID();
    const filename = ((a.filename || "attachment").replace(/[^\w. ()-]/g, "_").slice(0, 120)) || "attachment";
    const key = `att/${attId}/${filename}`;
    await env.MAIL_STORE.put(key, content);
    attRows.push({ id: attId, filename, mime: a.mimeType || "application/octet-stream", size: content.byteLength, key });
  }

  const snippet = (textBody || "").replace(/\s+/g, " ").trim().slice(0, 140);

  const { threadId } = await resolveThread(env.DB, { messageIdHdr, inReplyToHdr, referencesHdr, subject, now });

  await insertInboundMessage(env.DB, {
    id, threadId, addressId: address.id, fromAddr, fromName, toAddrs: toHeader,
    subject, textBody, htmlBody, snippet, messageIdHdr, inReplyToHdr, referencesHdr,
    hasAttachments: attRows.length > 0, r2RawKey: rawKey, sizeBytes: raw.byteLength, createdAt: now,
  });

  for (const r of attRows) {
    await attachAttachment(env.DB, { id: r.id, messageId: id, filename: r.filename, mime: r.mime, size: r.size, r2Key: r.key, createdAt: now });
  }

  const notify = notifyNewMail(env, { id, threadId, fromAddr, fromName, subject }).catch(() => {});
  if (ctx) ctx.waitUntil(notify); else await notify;

  return json({ action: "accept" });
}
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/server/mail-ingest.test.js`
Expected: PASS (the test file's `vi.mock("../../src/api/mail-push.js", ...)` overrides the stub, so this task's tests exercise the mock either way)

- [ ] **Step 6: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add src/mail/ingest.js src/api/mail-push.js tests/server/mail-ingest.test.js
git commit -m "Phase 5b task 6: inbound mail ingest handler"
```

---

### Task 7: Wire `/ingest/mail` into the router

**Files:**
- Modify: `src/index.js` (add the import at src/index.js:17, add the machine-endpoint branch after src/index.js:88-94's Tempmail `/ingest` block)
- Test: `tests/server/mail-gates.test.js`

**Interfaces:**
- Consumes: `handleMailIngest` (Task 6).
- Produces: nothing new — this task only wires an existing handler into the router.

This task exists on its own (rather than folded into Task 6) because it is the one place a reviewer needs to check independently: the machine-endpoint exemption from session/origin gating is a security-relevant router change, not an implementation detail of the handler itself — the same reason Tempmail's plan kept its own router-wiring concern visible.

- [ ] **Step 1: Write the failing test**

```js
// tests/server/mail-gates.test.js
import { it, expect } from "vitest";
import { SELF } from "cloudflare:test";

const BASE = "https://os.test";

it("/ingest/mail is reachable with no session cookie and no Origin header", async () => {
  const res = await SELF.fetch(BASE + "/ingest/mail", {
    method: "POST",
    headers: { "x-mail-timestamp": "1", "x-mail-signature": "bad", "x-mail-to": "x@samuelevans.me" },
    body: new Uint8Array([1, 2, 3]),
  });
  // A bad signature still 401s from INSIDE handleMailIngest -- the point of
  // this test is that it reaches the handler at all, not what it decides.
  expect(res.status).toBe(401);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/server/mail-gates.test.js`
Expected: FAIL — `/ingest/mail` is not routed yet, so it falls through to the static-asset handler (404, not 401).

- [ ] **Step 3: Wire the router**

Modify `src/index.js`: add the import at line 17, alongside the existing Tempmail ingest import:

```js
import { handleIngest } from "./tempmail/ingest.js";
import { handleMailIngest } from "./mail/ingest.js";
```

Add the machine-endpoint branch immediately after the existing `/ingest` block (src/index.js:88-94), before the origin-check gate at line 96:

```js
  // Machine endpoint: own auth (HMAC, src/lib/mail-hmac.js), no origin
  // check, no session. A SECOND, DISTINCT path from Tempmail's /ingest --
  // deliberately not shared, so a compromised relay credential for one
  // cannot forge mail into the other's tables. Matched EXACTLY, same
  // reasoning as /api/tick and /ingest above.
  if (path === "/ingest/mail") {
    return handleMailIngest(request, env, ctx);
  }
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/server/mail-gates.test.js`
Expected: PASS

- [ ] **Step 5: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/index.js tests/server/mail-gates.test.js
git commit -m "Phase 5b task 7: route /ingest/mail as a machine endpoint"
```

---

### Task 8: `src/api/mail-webhooks.js` — Resend delivery-status callback

**Files:**
- Create: `src/api/mail-webhooks.js`
- Modify: `src/index.js` (add the import, add a second machine-endpoint branch for `/api/mail/webhooks/resend` right after Task 7's new block)
- Test: `tests/server/mail-webhooks.test.js`

**Interfaces:**
- Consumes: `verifyResendWebhook` (Task 5), `getMessageRow`/`updateOutboundStatus` (Task 2).
- Produces: `handleResendWebhook(request, env)` → `Response`.

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/mail-webhooks.test.js
import { it, expect, beforeEach } from "vitest";
import { SELF, env } from "cloudflare:test";

const BASE = "https://os.test";
const SECRET = "test-resend-webhook-secret-value";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,1,0,1)"),
    env.DB.prepare(
      "INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, message_id_hdr, status, resend_id, created_at) VALUES ('m1','t1','out','s','t','<m1@x>','sent','rs_1',1)"
    ),
  ]);
});

// Matches vitest.config.js's RESEND_WEBHOOK_SECRET binding exactly.
const WEBHOOK_SECRET = "whsec_dGVzdC13ZWJob29rLXNlY3JldA==";

async function postWebhook(body, { id = "msg_1", ts } = {}) {
  const t = ts || String(Math.floor(Date.now() / 1000));
  const enc = new TextEncoder();
  const keyBytes = Uint8Array.from(atob(WEBHOOK_SECRET.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${t}.${body}`)));
  let bin = "";
  for (const b of sigBytes) bin += String.fromCharCode(b);
  const sig = `v1,${btoa(bin)}`;
  return SELF.fetch(BASE + "/api/mail/webhooks/resend", {
    method: "POST",
    headers: { "svix-id": id, "svix-timestamp": t, "svix-signature": sig },
    body,
  });
}

it("advances an outbound message's status on a valid delivered event", async () => {
  const body = JSON.stringify({ type: "email.delivered", data: { email_id: "rs_1" } });
  const res = await postWebhook(body);
  expect(res.status).toBe(200);
  const row = await env.DB.prepare("SELECT status FROM mail_messages WHERE id = 'm1'").first();
  expect(row.status).toBe("delivered");
});

it("does not downgrade status on an out-of-order webhook", async () => {
  await env.DB.prepare("UPDATE mail_messages SET status = 'delivered' WHERE id = 'm1'").run();
  const body = JSON.stringify({ type: "email.sent", data: { email_id: "rs_1" } });
  await postWebhook(body);
  const row = await env.DB.prepare("SELECT status FROM mail_messages WHERE id = 'm1'").first();
  expect(row.status).toBe("delivered");
});

it("rejects an unsigned request", async () => {
  const res = await SELF.fetch(BASE + "/api/mail/webhooks/resend", {
    method: "POST",
    body: JSON.stringify({ type: "email.sent", data: { email_id: "rs_1" } }),
  });
  expect(res.status).toBe(401);
});

it("is reachable with no session cookie", async () => {
  const body = JSON.stringify({ type: "email.sent", data: { email_id: "rs_1" } });
  const res = await postWebhook(body);
  expect(res.status).not.toBe(403); // would be 403 if the origin gate ran first
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/server/mail-webhooks.test.js`
Expected: FAIL — module and route do not exist.

- [ ] **Step 3: Write `src/api/mail-webhooks.js`**

```js
import { json } from "../lib/http.js";
import { verifyResendWebhook } from "../lib/resend.js";
import { getMessageRow, updateOutboundStatus } from "../db/mail.js";

const RANK = { sending: 0, sent: 1, delivered: 2, bounced: 3, complained: 3 };
const EVENT_STATUS = {
  "email.sent": "sent",
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
};

export async function handleResendWebhook(request, env) {
  const body = await request.text();
  if (!(await verifyResendWebhook(request, env.RESEND_WEBHOOK_SECRET || "", body))) {
    return json({ error: "unauthorized" }, 401);
  }
  let event = null;
  try { event = JSON.parse(body); } catch { return json({ error: "bad json" }, 400); }
  const status = EVENT_STATUS[event?.type];
  const emailId = event?.data?.email_id;
  if (!status || !emailId) return json({ ok: true });
  const row = await env.DB.prepare("SELECT id, status FROM mail_messages WHERE resend_id = ?").bind(emailId).first();
  if (!row) return json({ ok: true });
  if ((RANK[status] ?? -1) > (RANK[row.status] ?? 99)) {
    await updateOutboundStatus(env.DB, row.id, { status });
  }
  return json({ ok: true });
}
```

- [ ] **Step 4: Wire the router**

Modify `src/index.js`: add the import next to Task 7's:

```js
import { handleResendWebhook } from "./api/mail-webhooks.js";
```

Add the branch right after Task 7's `/ingest/mail` block, still before the origin-check gate:

```js
  // Machine endpoint: own auth (Svix signature, src/lib/resend.js), no
  // origin check, no session -- Resend's webhook POST carries neither.
  if (path === "/api/mail/webhooks/resend") {
    return handleResendWebhook(request, env);
  }
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/server/mail-webhooks.test.js`
Expected: PASS

- [ ] **Step 6: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add src/api/mail-webhooks.js src/index.js tests/server/mail-webhooks.test.js
git commit -m "Phase 5b task 8: Resend delivery-status webhook"
```

---

### Task 9: Mail push subscriptions — data layer, `notifyNewMail`, and routes

**Files:**
- Create: `src/db/mail-push.js`
- Modify: `src/api/mail-push.js` (replace the Task 6 stub with the real implementation — same file, same exported function name and signature, so Task 6's import needs no change)
- Modify: `src/index.js` (add three session-gated route lines, in the Phase 5b route block Task 10 starts — see Task 10's Step 4 for where these land; this task's own Step 4 adds just the import)
- Test: `tests/server/mail-push.test.js`

**Interfaces:**
- Consumes: `sendPush` from `src/lib/webpush.js` (already exists, reused unmodified).
- Produces: `addMailPushSubscription(db, {endpoint, p256dh, auth})`, `listMailPushSubscriptions(db)`, `removeMailPushSubscription(db, endpoint)`, `isMailPushEnabled(db)`, `setMailPushEnabled(db, enabled)` (all `src/db/mail-push.js`); `notifyNewMail(env, {id, threadId, fromAddr, fromName, subject})`, `handleMailVapidKey`, `handleMailPushSubscribe`, `handleMailPushUnsubscribe` (all `src/api/mail-push.js`).

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/mail-push.test.js
import { it, expect, beforeEach, vi } from "vitest";
import { env } from "cloudflare:test";
import {
  addMailPushSubscription, listMailPushSubscriptions, removeMailPushSubscription,
  isMailPushEnabled, setMailPushEnabled,
} from "../../src/db/mail-push.js";
import { notifyNewMail } from "../../src/api/mail-push.js";

vi.mock("../../src/lib/webpush.js", () => ({ sendPush: vi.fn() }));
import { sendPush } from "../../src/lib/webpush.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_push_subscriptions").run();
  await env.DB.prepare("DELETE FROM mail_settings").run();
  sendPush.mockReset();
});

it("subscribes, lists, and unsubscribes independently of the debrief's own push_subscriptions table", async () => {
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p1", auth: "a1" });
  let subs = await listMailPushSubscriptions(env.DB);
  expect(subs).toEqual([expect.objectContaining({ endpoint: "https://push.test/a" })]);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first();
  expect(n.n).toBe(0); // untouched

  await removeMailPushSubscription(env.DB, "https://push.test/a");
  subs = await listMailPushSubscriptions(env.DB);
  expect(subs).toEqual([]);
});

it("re-subscribing the same endpoint upserts rather than duplicating", async () => {
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p1", auth: "a1" });
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p2", auth: "a2" });
  const subs = await listMailPushSubscriptions(env.DB);
  expect(subs.length).toBe(1);
  expect(subs[0].p256dh).toBe("p2");
});

it("push is enabled by default and can be toggled off", async () => {
  expect(await isMailPushEnabled(env.DB)).toBe(true);
  await setMailPushEnabled(env.DB, false);
  expect(await isMailPushEnabled(env.DB)).toBe(false);
});

it("notifyNewMail sends to every subscription and prunes a gone one, and does nothing when push is disabled", async () => {
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p1", auth: "a1" });
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/b", p256dh: "p2", auth: "a2" });
  sendPush.mockImplementation(async (env2, sub) =>
    sub.endpoint === "https://push.test/b" ? { ok: false, gone: true } : { ok: true, gone: false }
  );
  await notifyNewMail({ DB: env.DB }, { id: "m1", threadId: "t1", fromAddr: "a@b.test", fromName: "A", subject: "s" });
  expect(sendPush).toHaveBeenCalledTimes(2);
  const remaining = await listMailPushSubscriptions(env.DB);
  expect(remaining.map((s) => s.endpoint)).toEqual(["https://push.test/a"]);

  sendPush.mockClear();
  await setMailPushEnabled(env.DB, false);
  await notifyNewMail({ DB: env.DB }, { id: "m2", threadId: "t1", fromAddr: "a@b.test", fromName: "A", subject: "s" });
  expect(sendPush).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/server/mail-push.test.js`
Expected: FAIL — `src/db/mail-push.js` does not exist, and `notifyNewMail` is still Task 6's no-op stub.

- [ ] **Step 3: Write `src/db/mail-push.js`**

```js
// Pure storage for mail_push_subscriptions and mail_settings.push_enabled.
// Deciding WHO to send to and pruning dead subscriptions is business logic
// that lives in src/api/mail-push.js -- same layering src/db/push.js's own
// header comment documents for the debrief's push.

export async function addMailPushSubscription(db, { endpoint, p256dh, auth }) {
  await db.prepare(
    `INSERT INTO mail_push_subscriptions (id, endpoint, p256dh, auth, created_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`
  ).bind(crypto.randomUUID(), endpoint, p256dh, auth, Math.floor(Date.now() / 1000)).run();
}

export async function listMailPushSubscriptions(db) {
  const { results } = await db.prepare("SELECT id, endpoint, p256dh, auth FROM mail_push_subscriptions").all();
  return results ?? [];
}

export async function removeMailPushSubscription(db, endpoint) {
  await db.prepare("DELETE FROM mail_push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
}

export async function isMailPushEnabled(db) {
  const row = await db.prepare("SELECT push_enabled FROM mail_settings WHERE id = 1").first();
  return row ? !!row.push_enabled : true;
}

export async function setMailPushEnabled(db, enabled) {
  await db.prepare(
    "INSERT INTO mail_settings (id, push_enabled) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET push_enabled = excluded.push_enabled"
  ).bind(enabled ? 1 : 0).run();
}
```

- [ ] **Step 4: Replace the `src/api/mail-push.js` stub with the real implementation**

```js
import { json, readJson, HttpError } from "../lib/http.js";
import {
  addMailPushSubscription, listMailPushSubscriptions, removeMailPushSubscription, isMailPushEnabled,
} from "../db/mail-push.js";
import { sendPush } from "../lib/webpush.js";

// Business logic (who to send to, pruning) -- src/db/mail-push.js stays
// pure storage. Independent of the debrief's own push entirely: its own
// table, its own prune loop, its own on/off switch (src/db/mail-push.js's
// mail_settings.push_enabled).
export async function notifyNewMail(env, { id, threadId, fromAddr, fromName, subject }) {
  if (!(await isMailPushEnabled(env.DB))) return;
  const subs = await listMailPushSubscriptions(env.DB);
  if (!subs.length) return;
  const payload = { title: fromName || fromAddr || "New mail", body: subject || "(no subject)", url: `/#/mail/${threadId}` };
  for (const sub of subs) {
    let outcome;
    try { outcome = await sendPush(env, sub, payload); }
    catch { outcome = { ok: false, gone: false }; }
    if (outcome.gone) {
      try { await removeMailPushSubscription(env.DB, sub.endpoint); } catch { /* pruning is tidiness, not load-bearing */ }
    }
  }
}

export async function handleMailVapidKey(request, env) {
  if (!env.VAPID_PUBLIC_KEY) throw new HttpError(500, "VAPID_PUBLIC_KEY is not configured on this deployment");
  return json({ vapidPublicKey: env.VAPID_PUBLIC_KEY });
}

export async function handleMailPushSubscribe(request, env) {
  const body = await readJson(request);
  const endpoint = body.endpoint;
  const p256dh = body.keys && body.keys.p256dh;
  const auth = body.keys && body.keys.auth;
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) throw new HttpError(400, "invalid subscription");
  if (typeof p256dh !== "string" || !p256dh || typeof auth !== "string" || !auth) throw new HttpError(400, "invalid subscription");
  await addMailPushSubscription(env.DB, { endpoint, p256dh, auth });
  return json({ ok: true });
}

export async function handleMailPushUnsubscribe(request, env) {
  const body = await readJson(request);
  await removeMailPushSubscription(env.DB, body.endpoint || "");
  return json({ ok: true });
}
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/server/mail-push.test.js`
Expected: PASS

- [ ] **Step 6: Run the full suite (this also re-confirms Task 6's ingest tests, since the real `notifyNewMail` now backs the stub they previously exercised via `vi.mock`)**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add src/db/mail-push.js src/api/mail-push.js tests/server/mail-push.test.js
git commit -m "Phase 5b task 9: mail push subscriptions, independent of the debrief's"
```

---

### Task 10: `src/api/mail.js` — read-side routes, and the CSP-scoped body endpoint

**Files:**
- Create: `src/lib/reveal-images.js`
- Create: `src/api/mail.js`
- Modify: `src/index.js` (import + the full session-gated `/api/mail/*` route block, including Task 9's push routes)
- Test: `tests/server/mail-api.test.js`

**Interfaces:**
- Consumes: `listFolders`/`createFolder`/`renameFolder`/`deleteFolder`/`listThreads`/`getThread`/`markThreadRead`/`moveThread`/`deleteThread`/`getMessageBody`/`searchMail` (Task 2/3), `isMailPushEnabled`/`setMailPushEnabled` (Task 9), `handleMailVapidKey`/`handleMailPushSubscribe`/`handleMailPushUnsubscribe` (Task 9).
- Produces: `revealImages(html)` (`src/lib/reveal-images.js`); `handleListFolders`, `handleCreateFolder`, `handleRenameFolder`, `handleDeleteFolder`, `handleListThreads`, `handleGetThread`, `handlePatchThread`, `handleDeleteThread`, `handleMessageBody`, `handleDownloadAttachment`, `handleSearchMail`, `handleGetMailSettings`, `handleSetMailSettings` (all `src/api/mail.js`).

- [ ] **Step 1: Write `src/lib/reveal-images.js`**

```js
// Promotes a sanitized message's deferred remote images (src/lib/sanitize.js
// moved <img src> to data-mail-src so nothing loads automatically) back to a
// real src, for the "Load remote images" control. Server-side now (used by
// the /body endpoints in src/api/mail.js and src/api/tempmail.js) rather
// than client-side: the client just changes which URL its iframe points at
// (?images=1), it never rewrites HTML strings itself.
export function revealImages(html) {
  return html.replace(/data-mail-src="([^"]*)"/g, 'src="$1" data-mail-src="$1"');
}
```

- [ ] **Step 2: Write the failing tests**

```js
// tests/server/mail-api.test.js
import { it, expect, beforeEach } from "vitest";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";

const BASE = "https://os.test";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('archive','Archive',1,1,1)"),
  ]);
});

async function authed(path, init = {}) {
  const cookie = await getAuthCookie(SELF, BASE);
  return SELF.fetch(BASE + path, { ...init, headers: { ...init.headers, cookie, origin: BASE } });
}

it("every /api/mail/* route requires a session", async () => {
  const routes = [
    ["/api/mail/folders", "GET"], ["/api/mail/folders", "POST"],
    ["/api/mail/threads", "GET"], ["/api/mail/threads/x", "GET"],
    ["/api/mail/threads/x", "PATCH"], ["/api/mail/threads/x", "DELETE"],
    ["/api/mail/messages/x/body", "GET"], ["/api/mail/attachments/x/download", "GET"],
    ["/api/mail/search", "GET"], ["/api/mail/settings", "GET"], ["/api/mail/settings", "POST"],
    ["/api/mail/push/vapid-key", "GET"], ["/api/mail/push/subscribe", "POST"],
  ];
  for (const [path, method] of routes) {
    const res = await SELF.fetch(BASE + path, { method });
    expect(res.status, `${method} ${path}`).toBe(401);
  }
});

it("creates, renames, and deletes a folder; rejects touching a system one", async () => {
  const created = await authed("/api/mail/folders", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Receipts" }),
  });
  const { id } = await created.json();
  const renamed = await authed(`/api/mail/folders/${id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Bills" }),
  });
  expect(renamed.status).toBe(200);
  const rejected = await authed("/api/mail/folders/inbox", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Nope" }),
  });
  expect(rejected.status).toBe(400);
  const deleted = await authed(`/api/mail/folders/${id}`, { method: "DELETE" });
  expect(deleted.status).toBe(200);
});

it("gets a thread, marking it read, and serves the message body with a permissive scoped CSP", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,1,1,1)"),
    env.DB.prepare(
      "INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, html_body, created_at) VALUES ('m1','t1','in','s','t','<p>hi <img data-mail-src=\"https://x.test/a.png\"></p>',1)"
    ),
  ]);
  const got = await authed("/api/mail/threads/t1");
  const body = await got.json();
  expect(body.messages[0].hasHtml).toBe(true);
  expect(body.messages[0].textBody).toBe("t"); // JSON never carries raw htmlBody

  const thread = await env.DB.prepare("SELECT unread_count FROM mail_threads WHERE id = 't1'").first();
  expect(thread.unread_count).toBe(0);

  const bodyRes = await authed("/api/mail/messages/m1/body");
  expect(bodyRes.headers.get("content-security-policy")).toContain("script-src 'none'");
  const html = await bodyRes.text();
  expect(html).toContain("data-mail-src");
  expect(html).not.toContain(' src="https://x.test/a.png"');

  const withImages = await authed("/api/mail/messages/m1/body?images=1");
  const htmlWithImages = await withImages.text();
  expect(htmlWithImages).toContain('src="https://x.test/a.png"');
});

it("moves and deletes a thread, cleaning up R2", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,1,0,1)"),
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, r2_raw_key, created_at) VALUES ('m1','t1','in','s','t','raw/m1.eml',1)"),
  ]);
  await env.MAIL_STORE.put("raw/m1.eml", new Uint8Array([1]));

  const moved = await authed("/api/mail/threads/t1", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderId: "archive" }),
  });
  expect(moved.status).toBe(200);
  let thread = await env.DB.prepare("SELECT folder_id FROM mail_threads WHERE id = 't1'").first();
  expect(thread.folder_id).toBe("archive");

  const deleted = await authed("/api/mail/threads/t1", { method: "DELETE" });
  expect(deleted.status).toBe(200);
  thread = await env.DB.prepare("SELECT id FROM mail_threads WHERE id = 't1'").first();
  expect(thread).toBeNull();
  expect(await env.MAIL_STORE.get("raw/m1.eml")).toBeNull();
});

it("downloads an attachment with its real filename and mime type", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,1,0,1)"),
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, created_at) VALUES ('m1','t1','in','s','t',1)"),
    env.DB.prepare("INSERT INTO mail_attachments (id, message_id, filename, mime, size, r2_key, created_at) VALUES ('att1','m1','notes.pdf','application/pdf',3,'att/att1/notes.pdf',1)"),
  ]);
  await env.MAIL_STORE.put("att/att1/notes.pdf", new Uint8Array([1, 2, 3]));
  const res = await authed("/api/mail/attachments/att1/download");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/pdf");
  expect(res.headers.get("content-disposition")).toContain("notes.pdf");
});

it("searches and returns thread-grouped results", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','Findable subject','inbox','k1',1,1,0,1)"),
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, created_at) VALUES ('m1','t1','in','Findable subject','body text',1)"),
    env.DB.prepare("INSERT INTO mail_search (message_id, subject, from_addr, from_name, text_body) VALUES ('m1','Findable subject',NULL,NULL,'body text')"),
  ]);
  const res = await authed("/api/mail/search?q=Findable");
  const body = await res.json();
  expect(body.threads.map((t) => t.id)).toEqual(["t1"]);
});

it("gets and sets mail push settings", async () => {
  const got = await authed("/api/mail/settings");
  expect(await got.json()).toEqual({ pushEnabled: true });
  const set = await authed("/api/mail/settings", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pushEnabled: false }),
  });
  expect(await set.json()).toEqual({ pushEnabled: false });
});
```

This test imports a shared helper, `./test-helpers.js`, that does not exist in this repo yet — the existing Tempmail/calendar test files each authenticate inline. Add it once here so every future `/api/mail/*` test file (Tasks 11+) can reuse it rather than re-deriving a login flow per file:

```js
// tests/server/test-helpers.js
// A shared session-cookie helper for server route tests that need
// requireSession to pass. Claims the vault with a throwaway auth token on
// first call (idempotent per test run -- POST /api/setup 409s harmlessly
// on a second call within the same worker instance) and logs in.
//
// NOTE: /api/setup and /api/login take {authToken, kdfSalt, kdfIterations}
// and {authToken} respectively -- NOT {password}. This app derives an
// auth token client-side via PBKDF2 before it ever reaches the server (see
// the project note on why the slow hash stays client-side); the server
// never sees a raw password at all. This plan's earlier draft assumed
// {password} without checking the real src/api/setup.js/auth.js -- caught
// when Task 10's actual test run hit a 400.
export async function getAuthCookie(SELF, base) {
  await SELF.fetch(base + "/api/setup", {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ authToken: "test-auth-token-123456", kdfSalt: "test-kdf-salt", kdfIterations: 600000 }),
  }).catch(() => {});
  const res = await SELF.fetch(base + "/api/login", {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ authToken: "test-auth-token-123456" }),
  });
  const setCookie = res.headers.get("set-cookie") || "";
  return setCookie.split(";")[0];
}
```

- [ ] **Step 3: Run to verify failure**

Run: `npx vitest run tests/server/mail-api.test.js`
Expected: FAIL — module and routes do not exist.

- [ ] **Step 4: Write `src/api/mail.js`**

```js
import { json, readJson, HttpError } from "../lib/http.js";
import {
  listFolders, createFolder, renameFolder, deleteFolder,
  listThreads, getThread, markThreadRead, moveThread, deleteThread,
  getMessageBody, searchMail,
} from "../db/mail.js";
import { isMailPushEnabled, setMailPushEnabled } from "../db/mail-push.js";
import { revealImages } from "../lib/reveal-images.js";

const PAGE_SIZE = 50;

export async function handleListFolders(request, env) {
  return json({ folders: await listFolders(env.DB) });
}

export async function handleCreateFolder(request, env) {
  const body = await readJson(request);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return json({ error: "name is required" }, 400);
  const id = crypto.randomUUID();
  await createFolder(env.DB, { id, name, sortOrder: 100, createdAt: Math.floor(Date.now() / 1000) });
  return json({ id, name });
}

export async function handleRenameFolder(request, env, url) {
  const id = url.pathname.split("/").pop();
  const body = await readJson(request);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return json({ error: "name is required" }, 400);
  try { await renameFolder(env.DB, id, name); }
  catch (err) { return json({ error: err.message }, 400); }
  return json({ ok: true });
}

export async function handleDeleteFolder(request, env, url) {
  const id = url.pathname.split("/").pop();
  try { await deleteFolder(env.DB, id); }
  catch (err) { return json({ error: err.message }, 400); }
  return json({ ok: true });
}

export async function handleListThreads(request, env, url) {
  const folderId = url.searchParams.get("folder_id");
  const cursor = url.searchParams.get("cursor");
  const page = await listThreads(env.DB, { folderId, cursor, pageSize: PAGE_SIZE });
  return json({ threads: page.threads, next_cursor: page.nextCursor });
}

export async function handleGetThread(request, env, url) {
  const id = url.pathname.split("/").pop();
  const row = await getThread(env.DB, id);
  if (!row) throw new HttpError(404, "not found");
  await markThreadRead(env.DB, id, Math.floor(Date.now() / 1000));
  const fresh = await getThread(env.DB, id);
  return json(fresh);
}

export async function handlePatchThread(request, env, url) {
  const id = url.pathname.split("/").pop();
  const body = await readJson(request);
  if (body.folderId) await moveThread(env.DB, id, body.folderId);
  return json({ ok: true });
}

export async function handleDeleteThread(request, env, url) {
  const id = url.pathname.split("/").pop();
  const r2Keys = await deleteThread(env.DB, id);
  for (const key of r2Keys) await env.MAIL_STORE.delete(key).catch(() => {});
  return json({ ok: true });
}

// Served with its OWN Content-Security-Policy header, distinct from the app
// shell's -- this is what lets the thread view point its sandboxed iframe's
// `src` here instead of assigning `srcdoc`, so THIS response's CSP governs
// rendering instead of public/index.html's meta tag. See the design doc §7.4
// and [[A srcdoc iframe inherits the page CSP, so sanitised email HTML
// renders unstyled]].
export async function handleMessageBody(request, env, url) {
  const segments = url.pathname.split("/"); // /api/mail/messages/:id/body
  const id = segments[segments.length - 2];
  const row = await getMessageBody(env.DB, id);
  if (!row || !row.htmlBody) return new Response("", { status: 404 });
  const showImages = url.searchParams.get("images") === "1";
  const html = showImages ? revealImages(row.htmlBody) : row.htmlBody;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src * data:; script-src 'none';",
    },
  });
}

export async function handleDownloadAttachment(request, env, url) {
  const segments = url.pathname.split("/"); // /api/mail/attachments/:id/download
  const id = segments[segments.length - 2];
  const row = await env.DB.prepare("SELECT * FROM mail_attachments WHERE id = ?").bind(id).first();
  if (!row) throw new HttpError(404, "not found");
  const obj = await env.MAIL_STORE.get(row.r2_key);
  if (!obj) throw new HttpError(404, "not found");
  return new Response(obj.body, {
    headers: {
      "content-type": row.mime,
      "content-disposition": `attachment; filename="${row.filename.replace(/"/g, "")}"`,
      "content-length": String(row.size),
    },
  });
}

export async function handleSearchMail(request, env, url) {
  const q = url.searchParams.get("q") || "";
  const cursor = url.searchParams.get("cursor");
  if (!q.trim()) return json({ threads: [], next_cursor: null });
  const page = await searchMail(env.DB, { q, cursor, pageSize: PAGE_SIZE });
  return json({ threads: page.threads, next_cursor: page.nextCursor });
}

export async function handleGetMailSettings(request, env) {
  return json({ pushEnabled: await isMailPushEnabled(env.DB) });
}

export async function handleSetMailSettings(request, env) {
  const body = await readJson(request);
  await setMailPushEnabled(env.DB, !!body.pushEnabled);
  return json({ pushEnabled: !!body.pushEnabled });
}
```

- [ ] **Step 5: Wire the router**

Modify `src/index.js`: add the import alongside the others near the top of the file:

```js
import {
  handleListFolders, handleCreateFolder, handleRenameFolder, handleDeleteFolder,
  handleListThreads, handleGetThread, handlePatchThread, handleDeleteThread,
  handleMessageBody, handleDownloadAttachment, handleSearchMail,
  handleGetMailSettings, handleSetMailSettings,
} from "./api/mail.js";
import { handleMailVapidKey, handleMailPushSubscribe, handleMailPushUnsubscribe } from "./api/mail-push.js";
```

Add this block after the existing Phase 5a Tempmail route block (after `src/index.js`'s current line ~152, `handleSetTempmailSettings`), still inside the session-gated section, before the `if (path.startsWith("/api/")) throw new HttpError(404, ...)` fallback:

```js
  // Phase 5b. All session-gated by the block above -- deliberately absent
  // from OPEN_PATHS, and tests/server/mail-api.test.js enumerates each route
  // to pin that. Compose/send routes (Task 11) join this block later.
  if (path === "/api/mail/folders" && method === "GET") return handleListFolders(request, env);
  if (path === "/api/mail/folders" && method === "POST") return handleCreateFolder(request, env);
  if (/^\/api\/mail\/folders\/[\w-]+$/.test(path) && method === "PATCH") return handleRenameFolder(request, env, url);
  if (/^\/api\/mail\/folders\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteFolder(request, env, url);
  if (path === "/api/mail/threads" && method === "GET") return handleListThreads(request, env, url);
  if (/^\/api\/mail\/threads\/[\w-]+$/.test(path) && method === "GET") return handleGetThread(request, env, url);
  if (/^\/api\/mail\/threads\/[\w-]+$/.test(path) && method === "PATCH") return handlePatchThread(request, env, url);
  if (/^\/api\/mail\/threads\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteThread(request, env, url);
  if (/^\/api\/mail\/messages\/[\w-]+\/body$/.test(path) && method === "GET") return handleMessageBody(request, env, url);
  if (/^\/api\/mail\/attachments\/[\w-]+\/download$/.test(path) && method === "GET") return handleDownloadAttachment(request, env, url);
  if (path === "/api/mail/search" && method === "GET") return handleSearchMail(request, env, url);
  if (path === "/api/mail/settings" && method === "GET") return handleGetMailSettings(request, env);
  if (path === "/api/mail/settings" && method === "POST") return handleSetMailSettings(request, env);
  if (path === "/api/mail/push/vapid-key" && method === "GET") return handleMailVapidKey(request, env);
  if (path === "/api/mail/push/subscribe" && method === "POST") return handleMailPushSubscribe(request, env);
  if (path === "/api/mail/push/subscribe" && method === "DELETE") return handleMailPushUnsubscribe(request, env);
```

- [ ] **Step 6: Run the tests**

Run: `npx vitest run tests/server/mail-api.test.js`
Expected: PASS

- [ ] **Step 7: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add src/lib/reveal-images.js src/api/mail.js src/index.js tests/server/mail-api.test.js tests/server/test-helpers.js
git commit -m "Phase 5b task 10: mail read-side API and the CSP-scoped body endpoint"
```

---

### Task 11: `src/api/mail-compose.js` — compose, send, retry, and attachment upload

**Files:**
- Create: `src/api/mail-compose.js`
- Modify: `src/index.js` (import + four route lines, appended to Task 10's Phase 5b block)
- Test: `tests/server/mail-compose.test.js`

**Interfaces:**
- Consumes: `getAddressById`/`getThread`/`resolveThread`/`insertOutboundMessage`/`updateOutboundStatus`/`getMessageRow`/`listAttachments`/`attachAttachment` (Task 2), `sendEmail`/`ResendError` (Task 5), `isEmail` (Task 1).
- Produces: `handleUploadAttachment(request, env)`, `handleCompose(request, env)`, `handleRetryMessage(request, env, url)`.

- [ ] **Step 1: Write the failing tests**

```js
// tests/server/mail-compose.test.js
import { it, expect, beforeEach, vi } from "vitest";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";

const BASE = "https://os.test";

vi.mock("../../src/lib/resend.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, sendEmail: vi.fn() };
});
import { sendEmail } from "../../src/lib/resend.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.prepare("DELETE FROM mail_addresses").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_addresses (id, local_part, label, active, created_at) VALUES ('a1','samuel','Samuel',1,1)"),
  ]);
  sendEmail.mockReset();
});

async function authed(path, init = {}) {
  const cookie = await getAuthCookie(SELF, BASE);
  return SELF.fetch(BASE + path, { ...init, headers: { ...init.headers, cookie, origin: BASE } });
}

it("composing a fresh message sends it and stores it as an outbound thread", async () => {
  sendEmail.mockResolvedValue({ id: "rs_1" });
  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "Hi", text: "Hello there" }),
  });
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.status).toBe("sent");
  const row = await env.DB.prepare("SELECT * FROM mail_messages WHERE id = ?").bind(body.id).first();
  expect(row.direction).toBe("out");
  expect(row.status).toBe("sent");
  expect(row.resend_id).toBe("rs_1");
  expect(JSON.parse(row.to_addrs)).toEqual(["x@y.test"]);
});

it("rejects an invalid recipient, a missing from address, or empty text", async () => {
  const badRecipient = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["not-an-email"], subject: "s", text: "t" }),
  });
  expect(badRecipient.status).toBe(400);

  const badFrom = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "nope", to: ["x@y.test"], subject: "s", text: "t" }),
  });
  expect(badFrom.status).toBe(400);

  const emptyText = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "  " }),
  });
  expect(emptyText.status).toBe(400);
  expect(sendEmail).not.toHaveBeenCalled();
});

it("replying threads onto the original and carries In-Reply-To/References", async () => {
  const { threadId } = await import("../../src/db/mail.js").then((m) =>
    m.resolveThread(env.DB, { messageIdHdr: "<orig@test>", inReplyToHdr: null, referencesHdr: null, subject: "Order", now: 1 })
  );
  await import("../../src/db/mail.js").then((m) => m.insertInboundMessage(env.DB, {
    id: "min", threadId, addressId: "a1", fromAddr: "them@test.example", fromName: null, toAddrs: "samuel@x",
    subject: "Order", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: "<orig@test>",
    inReplyToHdr: null, referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 1,
  }));

  sendEmail.mockResolvedValue({ id: "rs_2" });
  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["them@test.example"], subject: "Re: Order", text: "Reply", inReplyToThreadId: threadId }),
  });
  expect(res.status).toBe(200);
  const call = sendEmail.mock.calls[0][1];
  expect(call.headers["In-Reply-To"]).toBe("<orig@test>");
  expect(call.headers.References).toBe("<orig@test>");
  const n = await env.DB.prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM mail_messages").first();
  expect(n.n).toBe(1);
});

it("a send failure marks the row failed with the provider's message, and retry only accepts failed rows", async () => {
  sendEmail.mockRejectedValue(Object.assign(new Error("invalid from address"), { status: 422 }));
  const { ResendError } = await import("../../src/lib/resend.js");
  sendEmail.mockRejectedValue(new ResendError("invalid from address", 422));

  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "t" }),
  });
  expect(res.status).toBe(502);
  const { id } = await res.json();
  let row = await env.DB.prepare("SELECT status, error FROM mail_messages WHERE id = ?").bind(id).first();
  expect(row.status).toBe("failed");
  expect(row.error).toBe("invalid from address");

  const notFailedRetry = await authed(`/api/mail/messages/does-not-exist/retry`, { method: "POST" });
  expect(notFailedRetry.status).toBe(404);

  sendEmail.mockResolvedValue({ id: "rs_3" });
  const retried = await authed(`/api/mail/messages/${id}/retry`, { method: "POST" });
  expect(retried.status).toBe(200);
  row = await env.DB.prepare("SELECT status FROM mail_messages WHERE id = ?").bind(id).first();
  expect(row.status).toBe("sent");

  const secondRetry = await authed(`/api/mail/messages/${id}/retry`, { method: "POST" });
  expect(secondRetry.status).toBe(409); // only 'failed' rows can be retried
});

it("uploads an attachment to R2 and includes it in the Resend call as base64", async () => {
  sendEmail.mockResolvedValue({ id: "rs_4" });
  const form = new FormData();
  form.append("file", new File([new Uint8Array([104, 105])], "hi.txt", { type: "text/plain" })); // "hi"
  const uploadRes = await authed("/api/mail/attachments", { method: "POST", body: form });
  expect(uploadRes.status).toBe(200);
  const uploaded = await uploadRes.json();
  expect(uploaded.filename).toBe("hi.txt");
  expect(uploaded.size).toBe(2);
  expect(await env.MAIL_STORE.get(uploaded.r2Key)).not.toBeNull();

  const composeRes = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "t",
      attachments: [{ r2Key: uploaded.r2Key, filename: uploaded.filename, mime: uploaded.mime, size: uploaded.size }],
    }),
  });
  expect(composeRes.status).toBe(200);
  const call = sendEmail.mock.calls[0][1];
  expect(call.attachments).toEqual([{ filename: "hi.txt", content: btoa("hi") }]);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/server/mail-compose.test.js`
Expected: FAIL — module and routes do not exist.

- [ ] **Step 3: Write `src/api/mail-compose.js`**

```js
import { json, readJson, HttpError } from "../lib/http.js";
import {
  getAddressById, getThread, resolveThread, insertOutboundMessage, updateOutboundStatus,
  getMessageRow, listAttachments, attachAttachment,
} from "../db/mail.js";
import { isEmail } from "../lib/validate.js";

const RECIPIENTS_MAX = 20;

function toList(value) {
  const arr = Array.isArray(value) ? value : typeof value === "string" && value.trim() ? [value] : [];
  return arr.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
}

function bytesToB64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// The send confirmation and the bookkeeping write are two separate steps on
// purpose: if the bookkeeping UPDATE fails after Resend already accepted the
// message, this leaves the row in 'sending' rather than 'failed' -- marking
// it failed would let a Retry click re-send the same message a second time.
// A perpetually 'sending' row is the safer failure mode; see
// src/db/mail.js's updateOutboundStatus for the same note.
async function dispatch(env, id) {
  // Dynamic import, not a static one: this resolves fresh at call time
  // against vitest's mock registry (@cloudflare/vitest-pool-workers' server
  // pool doesn't reliably intercept a static top-level import with vi.mock
  // -- see [[vi.mock on a static import doesn't intercept in the Workers
  // test pool]]).
  const { sendEmail, ResendError } = await import("../lib/resend.js");
  const row = await getMessageRow(env.DB, id);
  if (!row) return { ok: false, error: "message not found" };
  const headers = {};
  if (row.in_reply_to_hdr) { headers["In-Reply-To"] = row.in_reply_to_hdr; headers.References = row.references_hdr || row.in_reply_to_hdr; }

  const attachments = await listAttachments(env.DB, id);
  let resendAttachments;
  if (attachments.length) {
    resendAttachments = [];
    for (const a of attachments) {
      const obj = await env.MAIL_STORE.get(a.r2Key);
      if (!obj) continue;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      resendAttachments.push({ filename: a.filename, content: bytesToB64(bytes) });
    }
  }

  let res;
  try {
    res = await sendEmail(env, {
      from: row.from_addr, to: JSON.parse(row.to_addrs),
      cc: row.cc_addrs ? JSON.parse(row.cc_addrs) : undefined,
      subject: row.subject || "", text: row.text_body,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(resendAttachments ? { attachments: resendAttachments } : {}),
    });
  } catch (e) {
    const msg = e instanceof ResendError ? e.message : "send failed";
    await updateOutboundStatus(env.DB, id, { status: "failed", error: msg }).catch(() => {});
    return { ok: false, error: msg };
  }
  try {
    await updateOutboundStatus(env.DB, id, { status: "sent", resendId: res.id || null, sentAt: Math.floor(Date.now() / 1000) });
  } catch { /* left in 'sending' deliberately -- see the comment above */ }
  return { ok: true };
}

export async function handleUploadAttachment(request, env) {
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function") return json({ error: "file is required" }, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) return json({ error: "file must be 1 byte to 10MB" }, 400);
  const id = crypto.randomUUID();
  const filename = ((file.name || "attachment").replace(/[^\w. ()-]/g, "_").slice(0, 120)) || "attachment";
  const key = `att/${id}/${filename}`;
  await env.MAIL_STORE.put(key, bytes);
  return json({ r2Key: key, filename, mime: file.type || "application/octet-stream", size: bytes.byteLength });
}

export async function handleCompose(request, env) {
  const body = await readJson(request);
  const from = await getAddressById(env.DB, body.fromAddressId || "");
  if (!from || !from.active) return json({ error: "pick a valid from address" }, 400);
  const to = toList(body.to);
  const cc = toList(body.cc);
  if (!to.length || to.length + cc.length > RECIPIENTS_MAX) return json({ error: "between 1 and 20 recipients" }, 400);
  for (const r of [...to, ...cc]) if (!isEmail(r)) return json({ error: `invalid recipient: ${r}` }, 400);
  const subject = typeof body.subject === "string" ? body.subject.slice(0, 200) : "";
  const text = typeof body.text === "string" ? body.text : "";
  if (!text.trim()) return json({ error: "message text is required" }, 400);

  const now = Math.floor(Date.now() / 1000);
  let threadId;
  let inReplyToHdr = null;
  let referencesHdr = null;
  if (body.inReplyToThreadId) {
    const existing = await getThread(env.DB, body.inReplyToThreadId);
    if (!existing) return json({ error: "original thread not found" }, 404);
    threadId = existing.thread.id;
    const last = existing.messages[existing.messages.length - 1];
    inReplyToHdr = last?.messageIdHdr || null;
    referencesHdr = [last?.referencesHdr, last?.messageIdHdr].filter(Boolean).join(" ") || inReplyToHdr;
  } else {
    ({ threadId } = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject, now }));
  }

  const id = crypto.randomUUID();
  const domain = env.PERSONAL_MAIL_DOMAIN || "";
  const messageIdHdr = `<${id}@${domain}>`;
  await insertOutboundMessage(env.DB, {
    id, threadId, addressId: from.id, fromAddr: `${from.localPart}@${domain}`,
    toAddrs: JSON.stringify(to), ccAddrs: cc.length ? JSON.stringify(cc) : null,
    subject, textBody: text, messageIdHdr, inReplyToHdr, referencesHdr, createdAt: now,
  });

  for (const att of body.attachments || []) {
    await attachAttachment(env.DB, {
      id: crypto.randomUUID(), messageId: id, filename: att.filename, mime: att.mime, size: att.size, r2Key: att.r2Key, createdAt: now,
    });
  }

  const result = await dispatch(env, id);
  if (!result.ok) return json({ error: result.error, id, status: "failed" }, 502);
  return json({ id, status: "sent" });
}

export async function handleRetryMessage(request, env, url) {
  const segments = url.pathname.split("/"); // /api/mail/messages/:id/retry
  const id = segments[segments.length - 2];
  const row = await getMessageRow(env.DB, id);
  if (!row) throw new HttpError(404, "not found");
  if (row.status !== "failed") return json({ error: "only failed sends can be retried" }, 409);
  await updateOutboundStatus(env.DB, id, { status: "sending", error: null });
  const result = await dispatch(env, id);
  if (!result.ok) return json({ error: result.error, id, status: "failed" }, 502);
  return json({ id, status: "sent" });
}
```

- [ ] **Step 4: Wire the router**

Modify `src/index.js`: add the import next to Task 10's mail imports:

```js
import { handleUploadAttachment, handleCompose, handleRetryMessage } from "./api/mail-compose.js";
```

Append these four lines to Task 10's Phase 5b route block:

```js
  if (path === "/api/mail/attachments" && method === "POST") return handleUploadAttachment(request, env);
  if (path === "/api/mail/compose" && method === "POST") return handleCompose(request, env);
  if (/^\/api\/mail\/messages\/[\w-]+\/retry$/.test(path) && method === "POST") return handleRetryMessage(request, env, url);
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/server/mail-compose.test.js`
Expected: PASS

- [ ] **Step 6: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add src/api/mail-compose.js src/index.js tests/server/mail-compose.test.js
git commit -m "Phase 5b task 11: compose, send, retry, and attachment upload"
```

---

### Task 12: Retrofit the srcdoc CSP fix onto Tempmail's message view

**Files:**
- Modify: `src/api/tempmail.js` (add `handleMessageBody`, import `revealImages` from Task 10's `src/lib/reveal-images.js`, import `getMessage` — already imported)
- Modify: `src/index.js` (import + one new route line in the existing Phase 5a block)
- Modify: `client/ui/tempmail-message.js` (rewrite `renderBody`'s iframe wiring, lines 84-109; remove the now-dead `revealImages` export, lines 22-24)
- Modify: `tests/client/tempmail-message.test.js` (remove or update whatever test currently covers the exported `revealImages` — read the file first; if the only reference is a direct test of that export, delete that one test rather than leaving it asserting on a function this file no longer has)
- Test: `tests/server/tempmail-message-body.test.js`

**Interfaces:**
- Consumes: `getMessage` (already in `src/db/tempmail.js`), `revealImages` (Task 10, `src/lib/reveal-images.js` — this is why Task 12 must come after Task 10, not before it).
- Produces: `handleMessageBody(request, env, url)` in `src/api/tempmail.js` (same name, same shape as the one Task 10 wrote for Mail — deliberately not shared code, since the two query different tables, matching this codebase's established "don't merge things that happen to look alike" convention).

This is the one task in this plan that touches Tempmail's already-shipped, already-deployed code. It exists because both apps share the identical rendering bug — the design doc's §7.4 decision was to fix both while the render path is already being rewritten for Mail, rather than fix one and carry the other forward as known debt.

- [ ] **Step 1: Read the current test file to know what to remove**

Read `tests/client/tempmail-message.test.js` in full before editing it — this plan was written without that file's exact contents in front of it. Find the test(s) exercising the exported `revealImages(html)` function from `client/ui/tempmail-message.js` and note their names; Step 5 below removes exactly those, nothing else in the file.

- [ ] **Step 2: Write the failing server test**

```js
// tests/server/tempmail-message-body.test.js
import { it, expect, beforeEach } from "vitest";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";

const BASE = "https://os.test";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('a1','x',0,1,999999999999)"),
    env.DB.prepare(
      "INSERT INTO tm_messages (id, address_id, subject, html_body, created_at) VALUES ('m1','a1','s','<p>hi <img data-mail-src=\"https://x.test/a.png\"></p>',1)"
    ),
  ]);
});

async function authed(path) {
  const cookie = await getAuthCookie(SELF, BASE);
  return SELF.fetch(BASE + path, { headers: { cookie, origin: BASE } });
}

it("serves the sanitized body with its own permissive CSP, deferring images by default", async () => {
  const res = await authed("/api/tempmail/messages/m1/body");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-security-policy")).toContain("script-src 'none'");
  const html = await res.text();
  expect(html).toContain("data-mail-src");
  expect(html).not.toContain(' src="https://x.test/a.png"');
});

it("reveals images with ?images=1", async () => {
  const res = await authed("/api/tempmail/messages/m1/body?images=1");
  const html = await res.text();
  expect(html).toContain('src="https://x.test/a.png"');
});

it("requires a session, same as every other tempmail route", async () => {
  const res = await SELF.fetch(BASE + "/api/tempmail/messages/m1/body");
  expect(res.status).toBe(401);
});
```

- [ ] **Step 3: Run to verify failure**

Run: `npx vitest run tests/server/tempmail-message-body.test.js`
Expected: FAIL — route does not exist.

- [ ] **Step 4: Add `handleMessageBody` to `src/api/tempmail.js`, and wire the route**

Append to `src/api/tempmail.js` (needs a new import line added to its existing `import { getMessage, ... } from "../db/tempmail.js"` block, and one new import for `revealImages`):

```js
import { revealImages } from "../lib/reveal-images.js";
```

```js
// Same CSP-scoping fix as src/api/mail.js's handleMessageBody -- see that
// file's comment. Not shared code: this queries tm_messages, Mail's queries
// mail_messages, and the two schemas are unrelated enough that a shared
// helper would need to take the row shape as a parameter anyway, buying
// nothing over two short functions.
export async function handleMessageBody(request, env, url) {
  const segments = url.pathname.split("/"); // /api/tempmail/messages/:id/body
  const id = segments[segments.length - 2];
  const row = await getMessage(env.DB, id);
  if (!row || !row.htmlBody) return new Response("", { status: 404 });
  const showImages = url.searchParams.get("images") === "1";
  const html = showImages ? revealImages(row.htmlBody) : row.htmlBody;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src * data:; script-src 'none';",
    },
  });
}
```

Modify `src/index.js`: add the import (extend the existing Tempmail import block at line 25-28 to include `handleMessageBody`), and add one route line inside the existing Phase 5a block (after line 148's `handleGetMessage` route):

```js
  if (/^\/api\/tempmail\/messages\/[\w-]+\/body$/.test(path) && method === "GET") return handleMessageBody(request, env, url);
```

- [ ] **Step 5: Rewrite the client's message rendering**

Modify `client/ui/tempmail-message.js`: delete the `revealImages` export (lines 22-24) — the endpoint now does that server-side. Delete whichever test(s) Step 1 identified in `tests/client/tempmail-message.test.js`.

Replace the `renderBody` function (lines 84-109) with:

```js
  function renderBody() {
    bodyWrap.textContent = "";
    if (htmlMode && message.htmlBody) {
      const iframe = document.createElement("iframe");
      iframe.className = "tm-message-iframe";
      iframe.title = "Message contents";
      iframe.sandbox = ""; // no allow-scripts, no allow-same-origin -- fully locked down
      iframe.src = `/api/tempmail/messages/${messageId}/body`;
      bodyWrap.append(iframe);

      const loadImages = document.createElement("button");
      loadImages.type = "button";
      loadImages.className = "tm-btn tm-message-load-images";
      loadImages.textContent = "Load remote images";
      loadImages.addEventListener("click", () => {
        iframe.src = `/api/tempmail/messages/${messageId}/body?images=1`;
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
```

`message.htmlBody` itself (from the existing `GET /api/tempmail/messages/:id` JSON response) is still used to decide whether the toggle shows at all (`toggle.hidden = !m.htmlBody`, unchanged) — only the iframe rendering path stops using the raw string directly.

- [ ] **Step 6: Run the tests**

Run: `npx vitest run tests/server/tempmail-message-body.test.js`
Expected: PASS

Run: `npx vitest run`
Expected: PASS (confirms the deleted client test didn't leave the suite red, and nothing else referenced the removed `revealImages` export)

- [ ] **Step 7: Verify live, since this touches a shipped surface**

Run `npx wrangler dev --port 8787`, open Temp Mail on a message with an HTML body and a remote image, and confirm: the message renders styled (not the unstyled-text symptom the original bug produced), and "Load remote images" actually loads the image. This is exactly the class of bug `verify:tempmail` and unit tests both missed the first time — screenshot or drive it directly, don't trust green tests alone here.

- [ ] **Step 8: Commit**

```bash
git add src/api/tempmail.js src/index.js client/ui/tempmail-message.js tests/client/tempmail-message.test.js tests/server/tempmail-message-body.test.js
git commit -m "Phase 5b task 12: fix the srcdoc CSP bug in Tempmail's message view too"
```

---

### Task 13: Dock and routing — `client/main.js`

**Files:**
- Create: `client/ui/mail.js` (a minimal stub in THIS task — `export function mountMail() { return () => {}; }` — so `client/main.js`'s new static import resolves; `tests/client/boot-sync.test.js` already imports `client/main.js`, and Node's ESM loader resolves static imports at parse time, so a missing target here would break that unrelated test the moment this task lands. Task 14 replaces this file's contents, it does not create a second one)
- Create: `client/ui/mail-folders.js` (same reasoning, same minimal-stub treatment for `prefetchMail` — `export function prefetchMail() { return Promise.resolve(); }` — Task 14 replaces it)
- Modify: `client/main.js` (imports at lines 20-21, `DOCK` array at lines 214-220, new overlay-state block modeled on lines 428-472, `syncOverlaysWithHash` at lines 479-510, `onIntent` at lines 515-517, `onNavigate` at lines 519-524)
- Test: `tests/client/main-mail-routing.test.js`

**Interfaces:**
- Consumes: `mountMail()` (this task's own stub; Task 14 gives it a real body with the same `(el, {fetchImpl}) => unmountFn` signature Tempmail's `mountTempmail` uses), `prefetchMail(fetchImpl)` (same treatment, Task 14 backs it with a real `/api/mail/folders` warm-up call).
- Produces: nothing new for later tasks to consume — this task only wires the dock.

- [ ] **Step 1: Write the failing test**

```js
// tests/client/main-mail-routing.test.js
// Pure-logic check on the DOCK array and the hash routing table -- this
// project has no jsdom, so DOM-mounting behavior is verified live via
// scripts/verify-mail.mjs (Task 20), not here. This test only pins that
// "mail" is a real, enabled dock entry and that "timer" is gone.
import { it, expect } from "vitest";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../../client/main.js", import.meta.url), "utf8");

it("the dock includes an enabled mail tile and no longer includes timer", () => {
  const dockMatch = source.match(/const DOCK = \[([\s\S]*?)\];/);
  expect(dockMatch).not.toBeNull();
  const dockBody = dockMatch[1];
  expect(dockBody).toMatch(/id:\s*"mail"[\s\S]*?enabled:\s*true/);
  expect(dockBody).not.toMatch(/id:\s*"timer"/);
});

it("onNavigate routes the mail tile to #/mail", () => {
  expect(source).toMatch(/if \(id === "mail"\) location\.hash = "#\/mail";/);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/client/main-mail-routing.test.js`
Expected: FAIL — `client/main.js` has no `mail` dock entry yet.

- [ ] **Step 3: Write the two stub files**

```js
// client/ui/mail.js
// Replaced in Task 14 with the real overlay shell. Exists only so
// client/main.js's static import resolves between this task and that one.
export function mountMail() {
  return () => {};
}
```

```js
// client/ui/mail-folders.js
// Replaced in Task 14 with the real folder sidebar + prefetch. Exists only
// so client/main.js's static import resolves between this task and that one.
export function prefetchMail() {
  return Promise.resolve();
}
```

- [ ] **Step 4: Add the imports**

Modify `client/main.js` lines 20-21 (right after the existing `import { prefetchAddresses } from "./ui/tempmail-address-landing.js";`):

```js
import { mountMail } from "./ui/mail.js";
import { prefetchMail } from "./ui/mail-folders.js";
```

- [ ] **Step 5: Replace the `DOCK` array**

Modify `client/main.js` lines 214-220:

```js
// Five slots. "mail" replaces the never-built "timer" placeholder --
// Phase 5b's scope decision (see the design doc and
// [[2026-09-03 Phase 5b (My Email absorption) scope decided]]): giving up
// the unbuilt Phase 6 reservation rather than growing the dock past five
// tiles or merging Mail into Temp Mail's tile. Whenever Phase 6 (the cubing
// timer) is eventually specced, it inherits a full dock and needs its own
// placement decision then.
const DOCK = [
  { id: "notes", label: "Notes", icon: "NT", enabled: true },
  { id: "calendar", label: "Calendar", icon: "CA", enabled: true },
  { id: "mail", label: "Mail", icon: "EM", enabled: true },
  { id: "tempmail", label: "Temp Mail", icon: "TM", enabled: true },
  { id: "settings", label: "Settings", icon: "ST", enabled: true },
];
```

- [ ] **Step 6: Add the overlay-state block**

Modify `client/main.js`: insert this immediately after the existing Tempmail overlay block (after `closeTempmail()`'s closing brace, i.e. right before the `syncOverlaysWithHash` comment that currently precedes line 474):

```js
// Mail's overlay, same lazily-created mount pattern as Temp Mail above.
// mountMail is synchronous and DOM-only -- Mail's data is server-owned via
// /api/mail/*, never IndexedDB -- so this follows the Settings/Calendar/
// Temp Mail try/catch shape, not the Habits/Tasks/Notes .then().catch()
// shape those cards use for their async getStore() chain.
let mailMount = null;
let mailUnmount = null;
let mailOpen = false;

function ensureMailMount() {
  if (!mailMount) {
    mailMount = document.createElement("div");
    document.body.append(mailMount);
  }
  return mailMount;
}

function openMail() {
  if (mailOpen) return;
  mailOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureMailMount();
  try {
    mailUnmount = mountMail(mountEl, { fetchImpl: fetch });
  } catch (err) {
    console.error("mail failed to mount:", err);
    mailUnmount = null;
    mountEl.textContent = "";
    const message = document.createElement("p");
    message.className = "settings-error";
    message.textContent = "Couldn't load Mail. Reload to try again.";
    mountEl.append(message);
  }
}

function closeMail() {
  if (!mailOpen) return;
  mailOpen = false;
  setOverlayOpen(false);
  if (mailUnmount) {
    mailUnmount();
    mailUnmount = null;
  }
  if (mailMount) mailMount.textContent = "";
}
```

- [ ] **Step 7: Wire `syncOverlaysWithHash`**

Modify `client/main.js` lines 479-510 — add `closeMail();` to every existing branch's close-list, add a new `#/mail` branch, and add `closeMail();` to the fallback:

```js
function syncOverlaysWithHash() {
  if (location.hash === "#/settings") {
    closeCalendar(); closeNotes(); closeTempmail(); closeMail(); openSettings();
    if (shellHandle) shellHandle.setActiveApp("settings");
    return;
  }
  if (location.hash === "#/calendar") {
    closeSettings(); closeNotes(); closeTempmail(); closeMail(); openCalendar();
    if (shellHandle) shellHandle.setActiveApp("calendar");
    return;
  }
  if (location.hash === "#/notes") {
    closeSettings(); closeCalendar(); closeTempmail(); closeMail(); openNotes();
    if (shellHandle) shellHandle.setActiveApp("notes");
    return;
  }
  if (location.hash === "#/tempmail") {
    closeSettings(); closeCalendar(); closeNotes(); closeMail(); openTempmail();
    if (shellHandle) shellHandle.setActiveApp("tempmail");
    return;
  }
  if (location.hash === "#/mail") {
    closeSettings(); closeCalendar(); closeNotes(); closeTempmail(); openMail();
    if (shellHandle) shellHandle.setActiveApp("mail");
    return;
  }
  closeSettings();
  closeCalendar();
  closeNotes();
  closeTempmail();
  closeMail();
  if (shellHandle) shellHandle.setActiveApp(null);
}
```

- [ ] **Step 8: Wire `onIntent` and `onNavigate`**

Modify `client/main.js` lines 515-517:

```js
function onIntent(id) {
  if (id === "tempmail") void prefetchAddresses(fetch);
  if (id === "mail") void prefetchMail(fetch);
}
```

Modify `client/main.js` lines 519-524:

```js
function onNavigate(id) {
  if (id === "settings") location.hash = "#/settings";
  if (id === "calendar") location.hash = "#/calendar";
  if (id === "notes") location.hash = "#/notes";
  if (id === "tempmail") location.hash = "#/tempmail";
  if (id === "mail") location.hash = "#/mail";
}
```

- [ ] **Step 9: Run the tests**

Run: `npx vitest run tests/client/main-mail-routing.test.js`
Expected: PASS

- [ ] **Step 10: Run the full suite (this is the check that the two stubs actually unblock `tests/client/boot-sync.test.js`)**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 11: Commit**

```bash
git add client/main.js client/ui/mail.js client/ui/mail-folders.js tests/client/main-mail-routing.test.js
git commit -m "Phase 5b task 13: dock and hash routing for Mail"
```

---

### Task 14: `client/ui/mail.js` and `client/ui/mail-folders.js` — the overlay shell and folder sidebar

**Files:**
- Modify: `client/ui/mail.js` (replace Task 13's stub with the real overlay shell)
- Modify: `client/ui/mail-folders.js` (replace Task 13's stub with the real sidebar + `prefetchMail`)
- Create: `client/ui/mail-threads.js` (a minimal stub in THIS task — `export function mountThreadList() { return { refresh: () => Promise.resolve(), destroy() {} }; }` — `mail.js` imports it; Task 15 replaces the file)
- Create: `client/ui/mail-thread.js` (same stub treatment — `export function mountThreadView() { return () => {}; }` — Task 16 replaces it)
- Create: `client/ui/mail-compose.js` (same stub treatment — `export function mountCompose() { return () => {}; }` — Task 17 replaces it)
- Create: `client/ui/mail-search.js` (same stub treatment — `export function mountSearch() { return { refresh: () => Promise.resolve(), destroy() {} }; }` — Task 18 replaces it)
- Test: `tests/client/mail-folders.test.js`

**Interfaces:**
- Consumes: `mountThreadList`/`mountThreadView`/`mountCompose`/`mountSearch` (this task's own stubs; Tasks 15-18 give them real bodies with the same signatures used here).
- Produces: `mountMail(el, {fetchImpl})` → `unmount()` (`client/ui/mail.js`); `mountFolderSidebar(el, {fetchImpl, onSelect, onSearch})` → `{setActive(id), refresh(), destroy()}`, `prefetchMail(fetchImpl)` (`client/ui/mail-folders.js`).

No jsdom in this project (Global Constraints), so this task's own test covers only the DOM-free pieces: `mail-folders.js`'s folder-row selection/rename data shape is trivial enough it's verified live instead (Task 20). What IS unit-testable without a DOM is nothing new here — Tempmail's own `tempmail-inbox.js` sets the precedent that pure helpers (`relativeTime`, signature-comparison functions) get direct tests while DOM-mounting functions get driven live. This task follows that: no test file beyond confirming the stubs it creates are real, importable modules.

- [ ] **Step 1: Write the failing test**

```js
// tests/client/mail-folders.test.js
// This project adds no DOM environment (Global Constraints) -- mounting
// behavior for mail.js/mail-folders.js is verified live via
// scripts/verify-mail.mjs (Task 20). This test only pins that every module
// this task touches is a real, loadable ES module with the expected named
// exports, catching a typo in an export name before Task 15+ tries to
// import it.
import { it, expect } from "vitest";

it("mail.js exports mountMail", async () => {
  const mod = await import("../../client/ui/mail.js");
  expect(typeof mod.mountMail).toBe("function");
});

it("mail-folders.js exports mountFolderSidebar and prefetchMail", async () => {
  const mod = await import("../../client/ui/mail-folders.js");
  expect(typeof mod.mountFolderSidebar).toBe("function");
  expect(typeof mod.prefetchMail).toBe("function");
});
```

- [ ] **Step 2: Run to verify it currently passes against the stubs (confirms the baseline before rewriting)**

Run: `npx vitest run tests/client/mail-folders.test.js`
Expected: PASS (Task 13's stub already exports `mountMail`; this step is a sanity check before the rewrite, not a red-green cycle on new behavior)

- [ ] **Step 3: Write the four new stub files**

```js
// client/ui/mail-threads.js
// Replaced in Task 15 with the real thread-list pane.
export function mountThreadList() {
  return { refresh: () => Promise.resolve(), destroy() {} };
}
export function relativeTime(atMs, nowMs = Date.now()) {
  const diffSec = Math.floor((nowMs - atMs) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}
```

```js
// client/ui/mail-thread.js
// Replaced in Task 16 with the real thread view.
export function mountThreadView() {
  return () => {};
}
```

```js
// client/ui/mail-compose.js
// Replaced in Task 17 with the real compose form.
export function mountCompose() {
  return () => {};
}
```

```js
// client/ui/mail-search.js
// Replaced in Task 18 with the real search results pane.
export function mountSearch() {
  return { refresh: () => Promise.resolve(), destroy() {} };
}
```

(`relativeTime` is written now, in the stub, rather than deferred to Task 15 — it's a pure, real, immediately-testable function with no DOM dependency, so there's no reason for it to be a placeholder even in a stub file. `mail.js` and, later, `mail-search.js` both import it from here.)

- [ ] **Step 4: Write the real `client/ui/mail-folders.js`**

```js
// The folder sidebar: Inbox and Archive first (system, undeletable), then
// custom folders, each with an unread badge. A search field pinned above
// the list. Same fetchJson/row-click convention as client/ui/tempmail-inbox.js.

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function prefetchMail(fetchImpl) {
  return fetchImpl("/api/mail/folders").catch(() => {});
}

export function mountFolderSidebar(el, { fetchImpl = fetch, onSelect, onSearch }) {
  el.textContent = "";
  el.className = "ml-sidebar";

  const searchForm = document.createElement("form");
  searchForm.className = "ml-search-form";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "ml-input";
  searchInput.placeholder = "Search mail";
  searchForm.append(searchInput);
  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (searchInput.value.trim()) onSearch(searchInput.value.trim());
  });

  const list = document.createElement("div");
  list.className = "ml-folder-list";

  const addForm = document.createElement("form");
  addForm.className = "ml-folder-add";
  const addInput = document.createElement("input");
  addInput.type = "text";
  addInput.className = "ml-input";
  addInput.placeholder = "New folder";
  addInput.maxLength = 60;
  const addButton = document.createElement("button");
  addButton.type = "submit";
  addButton.className = "ml-btn";
  addButton.textContent = "+";
  addForm.append(addInput, addButton);

  el.append(searchForm, list, addForm);

  let folders = [];
  let activeId = null;

  function renderRow(folder) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = folder.id === activeId ? "ml-folder-row ml-folder-row-active" : "ml-folder-row";
    row.dataset.id = folder.id;
    const name = document.createElement("span");
    name.textContent = folder.name;
    row.append(name);
    if (folder.unreadCount > 0) {
      const badge = document.createElement("span");
      badge.className = "ml-folder-badge";
      badge.textContent = String(folder.unreadCount);
      row.append(badge);
    }
    row.addEventListener("click", () => {
      activeId = folder.id;
      onSelect(folder.id);
      paint();
    });
    return row;
  }

  function paint() {
    list.textContent = "";
    for (const folder of folders) list.append(renderRow(folder));
  }

  async function refresh() {
    const { folders: rows } = await fetchJson(fetchImpl, "/api/mail/folders");
    folders = rows;
    if (!activeId && folders.length) activeId = folders[0].id;
    paint();
    if (activeId) onSelect(activeId);
  }

  addForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = addInput.value.trim();
    if (!name) return;
    addButton.disabled = true;
    try {
      await fetchJson(fetchImpl, "/api/mail/folders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      addInput.value = "";
      const { folders: rows } = await fetchJson(fetchImpl, "/api/mail/folders");
      folders = rows;
      paint();
    } catch (err) {
      console.error("create folder failed:", err);
    } finally {
      addButton.disabled = false;
    }
  });

  refresh().catch((err) => console.error("folder sidebar failed to load:", err));

  return {
    setActive(id) { activeId = id; paint(); },
    refresh,
    destroy() {},
  };
}
```

- [ ] **Step 5: Write the real `client/ui/mail.js`**

```js
// The Mail overlay shell: a folder sidebar, a thread list for whichever
// folder (or search) is selected, and one open thread or compose form at a
// time -- mirroring the pane-switching structure client/ui/tempmail-menu.js
// already established for Temp Mail, adapted for folders instead of an
// address-first flow.
import { mountFolderSidebar } from "./mail-folders.js";
import { mountThreadList } from "./mail-threads.js";
import { mountThreadView } from "./mail-thread.js";
import { mountCompose } from "./mail-compose.js";
import { mountSearch } from "./mail-search.js";

export function mountMail(el, { fetchImpl = fetch } = {}) {
  el.textContent = "";
  el.className = "ml-root";

  const overlay = document.createElement("div");
  overlay.className = "ml-overlay";
  const panel = document.createElement("div");
  panel.className = "ml-panel";

  const head = document.createElement("div");
  head.className = "ml-head";
  const title = document.createElement("h1");
  title.className = "ml-title";
  title.textContent = "Mail";
  const composeButton = document.createElement("button");
  composeButton.type = "button";
  composeButton.className = "ml-btn ml-btn-primary";
  composeButton.textContent = "Compose";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "ml-btn ml-btn-quiet";
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close Mail");
  closeButton.addEventListener("click", () => { window.location.hash = ""; });
  head.append(title, composeButton, closeButton);

  const body = document.createElement("div");
  body.className = "ml-body";

  const sidebarEl = document.createElement("div");
  const listEl = document.createElement("div");
  listEl.className = "ml-list-pane";
  const threadEl = document.createElement("div");
  threadEl.hidden = true;
  const composeEl = document.createElement("div");
  composeEl.hidden = true;

  body.append(sidebarEl, listEl, threadEl, composeEl);
  panel.append(head, body);
  overlay.append(panel);
  el.append(overlay);

  let listHandle = null;
  let threadUnmount = null;
  let composeUnmount = null;
  let sidebarHandle = null;

  function clearThread() {
    threadEl.hidden = true;
    threadEl.textContent = "";
    if (threadUnmount) { threadUnmount(); threadUnmount = null; }
    panel.classList.remove("ml-panel-thread-open");
  }

  function clearCompose() {
    composeEl.hidden = true;
    composeEl.textContent = "";
    if (composeUnmount) { composeUnmount(); composeUnmount = null; }
    panel.classList.remove("ml-panel-compose-open");
  }

  function openThread(threadId) {
    clearCompose();
    panel.classList.add("ml-panel-thread-open");
    threadEl.hidden = false;
    threadEl.textContent = "";
    threadUnmount = mountThreadView(threadEl, {
      fetchImpl, threadId,
      onBack: closeThread,
      onDeleted: closeThread,
      onReply: (thread) => openCompose({ inReplyToThreadId: thread.id, subject: thread.subject }),
    });
  }

  function closeThread() {
    clearThread();
    if (listHandle) listHandle.refresh().catch(() => {});
  }

  function openCompose(prefill = {}) {
    clearThread();
    panel.classList.add("ml-panel-compose-open");
    composeEl.hidden = false;
    composeEl.textContent = "";
    composeUnmount = mountCompose(composeEl, { fetchImpl, prefill, onSent: closeCompose, onCancel: closeCompose });
  }

  function closeCompose() {
    clearCompose();
    if (listHandle) listHandle.refresh().catch(() => {});
  }

  function selectFolder(folderId) {
    if (listHandle) listHandle.destroy();
    listEl.textContent = "";
    listHandle = mountThreadList(listEl, { fetchImpl, folderId, onOpenThread: openThread });
    if (sidebarHandle) sidebarHandle.setActive(folderId);
  }

  function openSearchResults(q) {
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    listEl.textContent = "";
    listHandle = mountSearch(listEl, { fetchImpl, query: q, onOpenThread: openThread });
  }

  composeButton.addEventListener("click", () => openCompose());

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) window.location.hash = "";
  });

  function onKeydown(event) {
    if (event.key !== "Escape") return;
    if (!composeEl.hidden) closeCompose();
    else if (!threadEl.hidden) closeThread();
    else window.location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  sidebarHandle = mountFolderSidebar(sidebarEl, { fetchImpl, onSelect: selectFolder, onSearch: openSearchResults });

  return () => {
    document.removeEventListener("keydown", onKeydown);
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    if (sidebarHandle) sidebarHandle.destroy();
  };
}
```

- [ ] **Step 6: Run the tests**

Run: `npx vitest run tests/client/mail-folders.test.js`
Expected: PASS

- [ ] **Step 7: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add client/ui/mail.js client/ui/mail-folders.js client/ui/mail-threads.js client/ui/mail-thread.js client/ui/mail-compose.js client/ui/mail-search.js tests/client/mail-folders.test.js
git commit -m "Phase 5b task 14: Mail overlay shell and folder sidebar"
```

---

### Task 15: `client/ui/mail-threads.js` — the thread list pane

**Files:**
- Modify: `client/ui/mail-threads.js` (replace Task 14's stub, keeping `relativeTime` unchanged and adding the real `mountThreadList`)
- Test: `tests/client/mail-threads.test.js`

**Interfaces:**
- Consumes: nothing new.
- Produces: `relativeTime(atMs, nowMs?)` (unchanged from the stub), `mountThreadList(el, {fetchImpl, folderId, onOpenThread})` → `{refresh(), destroy()}`.

- [ ] **Step 1: Write the failing test**

```js
// tests/client/mail-threads.test.js
import { it, expect } from "vitest";
import { relativeTime } from "../../client/ui/mail-threads.js";

it("relativeTime buckets by minute/hour/day", () => {
  const now = 1_700_000_000_000;
  expect(relativeTime(now - 30_000, now)).toBe("just now");
  expect(relativeTime(now - 5 * 60_000, now)).toBe("5m ago");
  expect(relativeTime(now - 3 * 3600_000, now)).toBe("3h ago");
  expect(relativeTime(now - 2 * 86400_000, now)).toBe("2d ago");
});
```

- [ ] **Step 2: Run to verify it currently passes (this function is unchanged from Task 14's stub, so this is a baseline check, not a red-green cycle)**

Run: `npx vitest run tests/client/mail-threads.test.js`
Expected: PASS

- [ ] **Step 3: Add `mountThreadList` to `client/ui/mail-threads.js`**

```js
// The thread list for whichever folder is selected. One line per thread:
// subject and relative time, unread indicated by weight (matching the
// Console chassis convention Temp Mail's inbox pane already uses, not a
// new dot marker).

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountThreadList(el, { fetchImpl = fetch, folderId, onOpenThread }) {
  el.textContent = "";
  el.className = "ml-thread-list";

  const list = document.createElement("div");
  el.append(list);

  function onClick(event) {
    const row = event.target.closest(".ml-thread-row");
    if (row && row.dataset.id) onOpenThread(row.dataset.id);
  }
  list.addEventListener("click", onClick);

  function renderRow(thread) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = thread.unreadCount > 0 ? "ml-thread-row ml-thread-row-unread" : "ml-thread-row";
    row.dataset.id = thread.id;
    const subject = document.createElement("span");
    subject.className = "ml-thread-subject";
    subject.textContent = thread.subject || "(no subject)";
    const time = document.createElement("span");
    time.className = "ml-thread-time";
    time.textContent = relativeTime(thread.lastMessageAt * 1000);
    row.append(subject, time);
    return row;
  }

  async function refresh() {
    const { threads } = await fetchJson(fetchImpl, `/api/mail/threads?folder_id=${encodeURIComponent(folderId)}`);
    list.textContent = "";
    if (threads.length === 0) {
      const empty = document.createElement("p");
      empty.className = "ml-note";
      empty.textContent = "Nothing here.";
      list.append(empty);
      return;
    }
    for (const thread of threads) list.append(renderRow(thread));
  }

  refresh().catch((err) => {
    console.error("thread list failed to load:", err);
    const error = document.createElement("p");
    error.className = "ml-note ml-note-bad";
    error.textContent = "Couldn't load this folder.";
    list.replaceChildren(error);
  });

  return {
    refresh,
    destroy() { list.removeEventListener("click", onClick); },
  };
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/client/mail-threads.test.js`
Expected: PASS

- [ ] **Step 5: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add client/ui/mail-threads.js tests/client/mail-threads.test.js
git commit -m "Phase 5b task 15: thread list pane"
```

---

### Task 16: `client/ui/mail-thread.js` — the thread view

**Files:**
- Modify: `client/ui/mail-thread.js` (replace Task 14's stub)
- Test: none new — no DOM environment in this project (Global Constraints); verified live in Task 20.

**Interfaces:**
- Consumes: `GET /api/mail/threads/:id` (Task 10), `GET /api/mail/messages/:id/body` (Task 10), `GET /api/mail/attachments/:id/download` (Task 10), `PATCH`/`DELETE /api/mail/threads/:id` (Task 10).
- Produces: `mountThreadView(el, {fetchImpl, threadId, onBack, onDeleted, onReply})` → `unmount()`.

- [ ] **Step 1: Write `client/ui/mail-thread.js`**

```js
// The open thread: every message top to bottom, collapsed to a header line
// except the most recent and any unread ones (so a long thread doesn't
// require scrolling past messages already read). HTML bodies render in a
// sandboxed iframe pointed at the CSP-scoped body endpoint (src, never
// srcdoc -- see src/api/mail.js's handleMessageBody and the design doc §7.4).

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderMessage(m, expanded) {
  const wrap = document.createElement("div");
  wrap.className = expanded ? "ml-message ml-message-open" : "ml-message";

  const head = document.createElement("div");
  head.className = "ml-message-head";
  const from = document.createElement("span");
  from.className = "ml-message-from";
  from.textContent = m.direction === "out" ? "You" : (m.fromName || m.fromAddr || "Unknown sender");
  const time = document.createElement("span");
  time.className = "ml-message-time";
  time.textContent = new Date(m.createdAt * 1000).toLocaleString();
  head.append(from, time);
  wrap.append(head);

  if (!expanded) {
    head.addEventListener("click", () => wrap.classList.toggle("ml-message-open"));
    return wrap;
  }

  const bodyWrap = document.createElement("div");
  bodyWrap.className = "ml-message-body";

  if (m.hasHtml) {
    const iframe = document.createElement("iframe");
    iframe.className = "ml-message-iframe";
    iframe.title = "Message contents";
    iframe.sandbox = "";
    iframe.src = `/api/mail/messages/${m.id}/body`;
    bodyWrap.append(iframe);

    const loadImages = document.createElement("button");
    loadImages.type = "button";
    loadImages.className = "ml-btn ml-message-load-images";
    loadImages.textContent = "Load remote images";
    loadImages.addEventListener("click", () => {
      iframe.src = `/api/mail/messages/${m.id}/body?images=1`;
      loadImages.remove();
    });
    bodyWrap.append(loadImages);
  } else {
    const pre = document.createElement("pre");
    pre.className = "ml-message-plain";
    pre.textContent = m.textBody || "(no text body)";
    bodyWrap.append(pre);
  }
  wrap.append(bodyWrap);

  if (m.attachments && m.attachments.length) {
    const list = document.createElement("div");
    list.className = "ml-message-attachments";
    for (const att of m.attachments) {
      const link = document.createElement("a");
      link.className = "ml-message-attachment";
      link.href = `/api/mail/attachments/${att.id}/download`;
      const name = document.createElement("span");
      name.textContent = att.filename;
      const detail = document.createElement("span");
      detail.className = "ml-message-attachment-detail";
      detail.textContent = `${att.mime} · ${formatSize(att.size)}`;
      link.append(name, detail);
      list.append(link);
    }
    wrap.append(list);
  }

  if (m.status === "failed") {
    const failed = document.createElement("p");
    failed.className = "ml-note ml-note-bad";
    failed.textContent = `Send failed: ${m.error || "unknown error"}`;
    wrap.append(failed);
  }

  return wrap;
}

export function mountThreadView(el, { fetchImpl = fetch, threadId, onBack, onDeleted, onReply }) {
  el.textContent = "";
  el.className = "ml-thread-view";

  const header = document.createElement("div");
  header.className = "ml-thread-view-head";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "ml-btn ml-btn-back";
  back.textContent = "← Mail";
  back.addEventListener("click", onBack);

  const actions = document.createElement("div");
  actions.className = "ml-thread-view-actions";
  const reply = document.createElement("button");
  reply.type = "button";
  reply.className = "ml-btn";
  reply.textContent = "Reply";
  reply.disabled = true;
  const archive = document.createElement("button");
  archive.type = "button";
  archive.className = "ml-btn";
  archive.textContent = "Archive";
  const del = document.createElement("button");
  del.type = "button";
  del.className = "ml-btn ml-btn-danger";
  del.textContent = "Delete";
  actions.append(reply, archive, del);
  header.append(back, actions);

  const subjectEl = document.createElement("h2");
  subjectEl.className = "ml-thread-subject-head";

  const list = document.createElement("div");
  list.className = "ml-thread-messages";

  el.append(header, subjectEl, list);

  let thread = null;

  fetchJson(fetchImpl, `/api/mail/threads/${threadId}`)
    .then((data) => {
      thread = data.thread;
      subjectEl.textContent = thread.subject || "(no subject)";
      reply.disabled = false;
      list.textContent = "";
      data.messages.forEach((m, i) => {
        const expanded = i === data.messages.length - 1 || m.readAt == null;
        list.append(renderMessage(m, expanded));
      });
    })
    .catch((err) => {
      console.error("thread view failed to load:", err);
      list.textContent = "";
      const error = document.createElement("p");
      error.className = "ml-note ml-note-bad";
      error.textContent = "Couldn't load this thread.";
      list.append(error);
    });

  reply.addEventListener("click", () => { if (thread) onReply(thread); });

  archive.addEventListener("click", async () => {
    try {
      const { folders } = await fetchJson(fetchImpl, "/api/mail/folders");
      const archiveFolder = folders.find((f) => f.isSystem && f.name === "Archive");
      if (!archiveFolder) return;
      await fetchJson(fetchImpl, `/api/mail/threads/${threadId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ folderId: archiveFolder.id }),
      });
      onBack();
    } catch (err) {
      console.error("archive failed:", err);
    }
  });

  let armedDelete = false;
  del.addEventListener("click", async () => {
    if (!armedDelete) {
      armedDelete = true;
      del.textContent = "Confirm delete";
      del.classList.add("ml-btn-armed");
      return;
    }
    del.disabled = true;
    try {
      await fetchJson(fetchImpl, `/api/mail/threads/${threadId}`, { method: "DELETE" });
      onDeleted();
    } catch (err) {
      console.error("delete failed:", err);
    } finally {
      del.disabled = false;
    }
  });

  return () => {};
}
```

- [ ] **Step 2: Run the full suite (this task adds no test file of its own, so this confirms nothing else broke)**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add client/ui/mail-thread.js
git commit -m "Phase 5b task 16: thread view"
```

---

### Task 17: `client/ui/mail-compose.js` — compose, reply, and attachment upload

**Files:**
- Modify: `client/ui/mail-compose.js` (replace Task 14's stub)
- Test: none new — DOM-only, verified live in Task 20 (same reasoning as Task 16).

**Interfaces:**
- Consumes: `GET /api/mail/addresses` (needs adding — see Step 1 below, folded into this task since compose is its only caller), `POST /api/mail/attachments` (Task 11), `POST /api/mail/compose` (Task 11).
- Produces: `mountCompose(el, {fetchImpl, prefill, onSent, onCancel})` → `unmount()`.

`GET /api/mail/addresses` was not built in Task 10 — that task's route list covered folders/threads/messages/search/settings, and address listing has no reader until compose needs the "from" picker. Added here as a small addition to `src/api/mail.js`/`src/index.js` rather than a whole separate task, per this plan's own Task Right-Sizing note: fold a small addition into the task whose deliverable actually needs it.

- [ ] **Step 1: Add the missing `GET /api/mail/addresses` route**

Add to `src/api/mail.js`:

```js
import { listAddresses } from "../db/mail.js"; // extend the existing db/mail.js import line
```

```js
export async function handleListMailAddresses(request, env) {
  return json({ addresses: await listAddresses(env.DB) });
}
```

Add to `src/index.js`'s import from `./api/mail.js` (extend the existing named-import list) and one route line in the Phase 5b block:

```js
  if (path === "/api/mail/addresses" && method === "GET") return handleListMailAddresses(request, env);
```

Add one case to `tests/server/mail-api.test.js`'s existing "every /api/mail/* route requires a session" `routes` array: `["/api/mail/addresses", "GET"]`. Run `npx vitest run tests/server/mail-api.test.js` to confirm it still passes with the new route both gated and reachable.

- [ ] **Step 2: Write `client/ui/mail-compose.js`**

```js
// Compose/reply. Attachments upload immediately per file (POST
// /api/mail/attachments) so a large file doesn't block typing the rest of
// the message; the send itself references the already-uploaded R2 keys
// (POST /api/mail/compose's `attachments` field).

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountCompose(el, { fetchImpl = fetch, prefill = {}, onSent, onCancel }) {
  el.textContent = "";
  el.className = "ml-compose";

  const form = document.createElement("form");
  form.className = "ml-compose-form";

  const fromSelect = document.createElement("select");
  fromSelect.className = "ml-input";

  const toInput = document.createElement("input");
  toInput.type = "text";
  toInput.className = "ml-input";
  toInput.placeholder = "To (comma-separated)";
  toInput.required = true;

  const ccInput = document.createElement("input");
  ccInput.type = "text";
  ccInput.className = "ml-input";
  ccInput.placeholder = "Cc (optional)";

  const subjectInput = document.createElement("input");
  subjectInput.type = "text";
  subjectInput.className = "ml-input";
  subjectInput.placeholder = "Subject";
  subjectInput.value = prefill.subject ? `Re: ${prefill.subject.replace(/^Re:\s*/i, "")}` : "";

  const textArea = document.createElement("textarea");
  textArea.className = "ml-input ml-compose-body";
  textArea.rows = 10;
  textArea.required = true;

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.multiple = true;
  fileInput.className = "ml-compose-files";

  const fileList = document.createElement("div");
  fileList.className = "ml-compose-file-list";
  const uploaded = [];

  fileInput.addEventListener("change", async () => {
    for (const file of fileInput.files) {
      const row = document.createElement("p");
      row.className = "ml-note";
      row.textContent = `Uploading ${file.name}…`;
      fileList.append(row);
      try {
        const form2 = new FormData();
        form2.append("file", file);
        const res = await fetchImpl("/api/mail/attachments", { method: "POST", body: form2 });
        const att = await res.json();
        if (!res.ok) throw new Error(att.error || "upload failed");
        uploaded.push(att);
        row.textContent = `${file.name} (${att.size} bytes)`;
      } catch (err) {
        row.className = "ml-note ml-note-bad";
        row.textContent = `${file.name}: ${err.message}`;
      }
    }
    fileInput.value = "";
  });

  const error = document.createElement("p");
  error.className = "ml-note ml-note-bad";

  const actions = document.createElement("div");
  actions.className = "ml-compose-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ml-btn";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", onCancel);
  const send = document.createElement("button");
  send.type = "submit";
  send.className = "ml-btn ml-btn-primary";
  send.textContent = "Send";
  actions.append(cancel, send);

  form.append(fromSelect, toInput, ccInput, subjectInput, textArea, fileInput, fileList, error, actions);
  el.append(form);

  fetchJson(fetchImpl, "/api/mail/addresses")
    .then(({ addresses }) => {
      for (const addr of addresses) {
        const option = document.createElement("option");
        option.value = addr.id;
        option.textContent = addr.label ? `${addr.label} <${addr.localPart}>` : addr.localPart;
        fromSelect.append(option);
      }
    })
    .catch((err) => console.error("failed to load from addresses:", err));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "";
    send.disabled = true;
    try {
      const payload = {
        fromAddressId: fromSelect.value,
        to: toInput.value.split(",").map((s) => s.trim()).filter(Boolean),
        cc: ccInput.value.split(",").map((s) => s.trim()).filter(Boolean),
        subject: subjectInput.value,
        text: textArea.value,
        attachments: uploaded.map((a) => ({ r2Key: a.r2Key, filename: a.filename, mime: a.mime, size: a.size })),
      };
      if (prefill.inReplyToThreadId) payload.inReplyToThreadId = prefill.inReplyToThreadId;
      await fetchJson(fetchImpl, "/api/mail/compose", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      onSent();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      send.disabled = false;
    }
  });

  return () => {};
}
```

- [ ] **Step 3: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add client/ui/mail-compose.js src/api/mail.js src/index.js tests/server/mail-api.test.js
git commit -m "Phase 5b task 17: compose, reply, and attachment upload UI"
```

---

### Task 18: `client/ui/mail-search.js` — search results

**Files:**
- Modify: `client/ui/mail-search.js` (replace Task 14's stub)
- Test: none new — DOM-only, verified live in Task 20.

**Interfaces:**
- Consumes: `relativeTime` (Task 15), `GET /api/mail/search` (Task 10).
- Produces: `mountSearch(el, {fetchImpl, query, onOpenThread})` → `{refresh(), destroy()}`.

- [ ] **Step 1: Write `client/ui/mail-search.js`**

```js
// Search results render as a flat thread list -- the same row component
// mail-threads.js's list uses -- regardless of which folder each hit's
// thread lives in.
import { relativeTime } from "./mail-threads.js";

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountSearch(el, { fetchImpl = fetch, query, onOpenThread }) {
  el.textContent = "";
  el.className = "ml-thread-list";
  const list = document.createElement("div");
  el.append(list);

  function onClick(event) {
    const row = event.target.closest(".ml-thread-row");
    if (row && row.dataset.id) onOpenThread(row.dataset.id);
  }
  list.addEventListener("click", onClick);

  function renderRow(thread) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "ml-thread-row";
    row.dataset.id = thread.id;
    const subject = document.createElement("span");
    subject.className = "ml-thread-subject";
    subject.textContent = thread.subject || "(no subject)";
    const time = document.createElement("span");
    time.className = "ml-thread-time";
    time.textContent = relativeTime(thread.lastMessageAt * 1000);
    row.append(subject, time);
    return row;
  }

  fetchJson(fetchImpl, `/api/mail/search?q=${encodeURIComponent(query)}`)
    .then(({ threads }) => {
      list.textContent = "";
      if (threads.length === 0) {
        const empty = document.createElement("p");
        empty.className = "ml-note";
        empty.textContent = `No results for "${query}".`;
        list.append(empty);
        return;
      }
      for (const thread of threads) list.append(renderRow(thread));
    })
    .catch((err) => {
      console.error("search failed:", err);
      const error = document.createElement("p");
      error.className = "ml-note ml-note-bad";
      error.textContent = "Search failed.";
      list.replaceChildren(error);
    });

  return {
    refresh() { return Promise.resolve(); },
    destroy() { list.removeEventListener("click", onClick); },
  };
}
```

- [ ] **Step 2: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add client/ui/mail-search.js
git commit -m "Phase 5b task 18: search results pane"
```

---

### Task 19: Settings section — push toggle and folder management

**Files:**
- Modify: `client/ui/settings.js` (add `buildMailSection`, wire it into `mountSettings`'s section list near line 1157's `buildTempmailSection(fetchImpl)` call)
- Test: `tests/client/settings-mail.test.js`

**Interfaces:**
- Consumes: `GET`/`POST /api/mail/settings` (Task 10), `GET /api/mail/folders` / `PATCH`/`DELETE /api/mail/folders/:id` (Task 10).
- Produces: nothing new for later tasks — this is the last task that adds a new surface; Task 20 only drives what already exists.

- [ ] **Step 1: Write the failing test**

Same pattern as Task 13's routing test — no jsdom, so this pins the wiring by reading source text, not by mounting:

```js
// tests/client/settings-mail.test.js
import { it, expect } from "vitest";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../../client/ui/settings.js", import.meta.url), "utf8");

it("settings.js defines and wires a Mail section", () => {
  expect(source).toMatch(/function buildMailSection\(/);
  expect(source).toMatch(/buildMailSection\(fetchImpl\)/);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/client/settings-mail.test.js`
Expected: FAIL — `buildMailSection` doesn't exist yet.

- [ ] **Step 3: Add `buildMailSection` to `client/ui/settings.js`**

Insert this new section, following the exact shape `buildTempmailSection` (lines 1029-1100) already establishes, right before that function:

```js
// ---------------------------------------------------------------------------
// Mail (Phase 5b)
// ---------------------------------------------------------------------------

async function getMailSettings(fetchImpl) {
  const res = await fetchImpl("/api/mail/settings");
  if (!res.ok) throw new Error(`mail settings GET failed: ${res.status}`);
  return res.json();
}

function buildMailFolderRow(folder, fetchImpl, refresh) {
  const row = document.createElement("div");
  row.className = "settings-row";

  const info = document.createElement("div");
  info.className = "settings-row-info";
  const name = document.createElement("span");
  name.className = "settings-row-name";
  name.textContent = folder.name;
  info.append(name);
  row.append(info);

  if (folder.isSystem) {
    const badge = document.createElement("span");
    badge.className = "settings-badge";
    badge.textContent = "System";
    info.append(badge);
    return row;
  }

  const renameButton = document.createElement("button");
  renameButton.type = "button";
  renameButton.className = "settings-action";
  renameButton.textContent = "Rename";
  renameButton.addEventListener("click", async () => {
    const next = window.prompt("Rename folder", folder.name);
    if (!next || !next.trim()) return;
    await fetchImpl(`/api/mail/folders/${folder.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: next.trim() }),
    });
    await refresh();
  });

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "settings-danger";
  deleteButton.textContent = "Delete";
  deleteButton.addEventListener("click", async () => {
    await fetchImpl(`/api/mail/folders/${folder.id}`, { method: "DELETE" });
    await refresh();
  });

  row.append(renameButton, deleteButton);
  return row;
}

function buildMailSection(fetchImpl) {
  const wrap = section("Mail");

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent = "Push notifications for your regular inbox, separate from the morning debrief and Temp Mail.";
  wrap.append(hint);

  const toggleRow = document.createElement("label");
  toggleRow.className = "settings-toggle-row";
  const toggleInput = document.createElement("input");
  toggleInput.type = "checkbox";
  toggleInput.className = "settings-checkbox check";
  const toggleText = document.createElement("span");
  toggleText.textContent = "Notify me about new mail";
  toggleRow.append(toggleInput, toggleText);

  const status = statusLine("settings-hint");

  toggleInput.addEventListener("change", async () => {
    status.className = "settings-hint";
    status.textContent = "Saving...";
    try {
      const res = await fetchImpl("/api/mail/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pushEnabled: toggleInput.checked }),
      });
      if (!res.ok) throw new Error("save failed");
      status.className = "settings-success";
      status.textContent = "Saved.";
    } catch {
      status.className = "settings-error";
      status.textContent = "Could not save. Try again.";
      toggleInput.checked = !toggleInput.checked;
    }
  });

  const folderHeading = document.createElement("p");
  folderHeading.className = "settings-subheading";
  folderHeading.textContent = "Folders";
  const folderList = document.createElement("div");
  folderList.className = "settings-list";

  async function refreshFolders() {
    const res = await fetchImpl("/api/mail/folders");
    const { folders } = await res.json();
    folderList.textContent = "";
    for (const folder of folders) folderList.append(buildMailFolderRow(folder, fetchImpl, refreshFolders));
  }

  wrap.append(toggleRow, status, folderHeading, folderList);

  getMailSettings(fetchImpl)
    .then((body) => { toggleInput.checked = !!body.pushEnabled; })
    .catch(() => {
      status.className = "settings-hint";
      status.textContent = "Can't reach the server to check the current setting.";
    });

  refreshFolders().catch(() => {
    const error = document.createElement("p");
    error.className = "settings-error";
    error.textContent = "Couldn't load folders.";
    folderList.replaceChildren(error);
  });

  return wrap;
}
```

Modify `mountSettings`'s section-append call (line 1153-1162 area) to include the new section, alongside `buildTempmailSection(fetchImpl)`:

```js
  const debriefSlot = document.createElement("div");
  body.append(
    buildPasswordSection(fetchImpl),
    debriefSlot,
    buildNotificationsSection(fetchImpl),
    buildCalendarSection(fetchImpl),
    buildTempmailSection(fetchImpl),
    buildMailSection(fetchImpl),
    buildHabitsSection(store),
    buildBackupSection(store),
    buildSessionsSection(fetchImpl),
  );
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/client/settings-mail.test.js`
Expected: PASS

- [ ] **Step 5: Run the full suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add client/ui/settings.js tests/client/settings-mail.test.js
git commit -m "Phase 5b task 19: Mail settings section (push toggle, folder management)"
```

---

### Task 20: `scripts/verify-mail.mjs` — the live end-to-end harness

**Files:**
- Create: `scripts/verify-mail.mjs`
- Modify: `package.json` (add the `verify:mail` script line, alongside `verify:tempmail`)

**Interfaces:**
- Consumes: the whole stack built in Tasks 1-19, driven against a real `wrangler dev` the same way `scripts/verify-tempmail.mjs` and `scripts/verify-calendar.mjs` already do.
- Produces: nothing further downstream — this is the plan's terminal task.

This is the task that actually proves the build works end to end, the same role Tempmail's `verify:tempmail` harness played for Phase 5a — unit tests alone did not catch either of that phase's two real live bugs (a dock button never refreshing the inbox, a null `contentDocument` on a sandboxed iframe). Run this against a real `wrangler dev` before considering the phase done, not as a formality.

- [ ] **Step 1: Write `scripts/verify-mail.mjs`**

```js
// scripts/verify-mail.mjs
// Live end-to-end check against a running `wrangler dev`. Mirrors
// scripts/verify-tempmail.mjs's structure: a self-signed POST to
// /ingest/mail proves the ingest pipeline independent of a real relay, then
// Puppeteer drives the real app for everything a human would actually click
// through -- open a thread, reply (with a stubbed Resend, since a live
// wrangler dev has no real RESEND_API_KEY), search, move to a folder,
// delete, and confirm the srcdoc-CSP fix (Task 12) by checking the message
// iframe actually renders styled content rather than raw unstyled markup.
import puppeteer from "puppeteer";

const BASE = process.env.BASE_URL || "http://localhost:8787";
const MAIL_INGEST_SECRET = process.env.MAIL_INGEST_SECRET || "dev-mail-ingest-secret";
const PERSONAL_MAIL_DOMAIN = process.env.PERSONAL_MAIL_DOMAIN || "samuelevans.me";
const FIXTURE_LOCAL_PART = process.env.MAIL_FIXTURE_LOCAL_PART || "samuel";

async function signIngest(secret, ts, rawBytes) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", rawBytes);
  const bodyHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${bodyHash}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ingestFixture(subject) {
  const raw = new TextEncoder().encode(
    `From: Verify <verify@example.test>\r\nTo: ${FIXTURE_LOCAL_PART}@${PERSONAL_MAIL_DOMAIN}\r\n` +
    `Subject: ${subject}\r\nMessage-ID: <${Date.now()}@example.test>\r\n` +
    `Content-Type: text/html\r\n\r\n<p style="color: rebeccapurple">Styled body from the harness.</p>`
  );
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngest(MAIL_INGEST_SECRET, ts, raw);
  const res = await fetch(`${BASE}/ingest/mail`, {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": ts,
      "x-mail-signature": sig,
      "x-mail-from": "verify@example.test",
      "x-mail-to": `${FIXTURE_LOCAL_PART}@${PERSONAL_MAIL_DOMAIN}`,
    },
    body: raw,
  });
  if (!res.ok) throw new Error(`ingest fixture failed: ${res.status}`);
  const body = await res.json();
  if (body.action !== "accept") {
    throw new Error(`ingest fixture was rejected, not accepted: ${body.reason || JSON.stringify(body)} -- check MAIL_FIXTURE_LOCAL_PART matches a real row in mail_addresses`);
  }
  return body;
}

let passed = 0;
let failed = 0;
function check(name, condition) {
  if (condition) { console.log(`  ok  ${name}`); passed++; }
  else { console.log(`FAIL  ${name}`); failed++; }
}

async function main() {
  const { getAuthenticatedCookie } = await import("./shot.mjs");
  const cookie = await getAuthenticatedCookie(BASE);

  const subject = `verify-mail fixture ${Date.now()}`;
  await ingestFixture(subject);

  const browser = await puppeteer.launch({ headless: "new" });
  const page = await browser.newPage();
  await page.setCookie({ name: "sos_session", value: cookie, url: BASE });
  await page.goto(`${BASE}/#/mail`, { waitUntil: "networkidle0" });

  await page.waitForSelector(".ml-thread-row", { timeout: 5000 });
  const rowCount = await page.$$eval(".ml-thread-row", (els) => els.length);
  check("the fixture thread appears in the Inbox folder", rowCount >= 1);

  await page.click(".ml-thread-row");
  await page.waitForSelector(".ml-thread-subject-head", { timeout: 5000 });
  const shownSubject = await page.$eval(".ml-thread-subject-head", (el) => el.textContent);
  check("the thread view shows the fixture subject", shownSubject.includes(subject));

  // The srcdoc-CSP fix (Task 12/§7.4): confirm the message iframe is
  // src-based (not srcdoc) and that its OWN document actually applied the
  // inline color style -- the exact thing the original bug silently dropped.
  await page.waitForSelector(".ml-message-iframe", { timeout: 5000 });
  const iframeSrc = await page.$eval(".ml-message-iframe", (el) => el.getAttribute("src"));
  check("the message body renders via src, not srcdoc", !!iframeSrc && iframeSrc.includes("/body"));
  const frame = page.frames().find((f) => f.url().includes("/body"));
  const styledColor = frame
    ? await frame.evaluate(() => {
        const p = document.querySelector("p");
        return p ? getComputedStyle(p).color : null;
      })
    : null;
  check("the inline style actually applied inside the iframe (not stripped by the parent CSP)", styledColor === "rgb(102, 51, 153)");

  await page.click(".ml-thread-view-actions .ml-btn:not(.ml-btn-danger)"); // Reply, not Archive/Delete -- see note below
  await page.waitForSelector(".ml-compose-form", { timeout: 5000 });
  check("Reply opens the compose form", true);
  const subjectValue = await page.$eval('.ml-compose-form input[type="text"]:nth-of-type(3)', (el) => el.value);
  check("reply prefills a Re: subject", subjectValue.startsWith("Re:"));

  await browser.close();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

Note left deliberately visible in the file (Reply/Archive/Delete share the `.ml-btn` class with no more specific selector distinguishing Reply from Archive by class alone): if this selector proves fragile when actually run against the live app, add a `data-action="reply"` attribute to the Reply button in `client/ui/mail-thread.js` (Task 16) and switch this harness to select on it — a one-line change in each file, not a redesign. Flagging it here rather than guessing which of the two the real DOM order needs, since this script has not been run yet.

- [ ] **Step 2: Add the npm script**

Modify `package.json`, alongside the existing `"verify:tempmail": "node scripts/verify-tempmail.mjs"` line:

```json
"verify:mail": "node scripts/verify-mail.mjs",
```

- [ ] **Step 3: Run it for real**

```bash
npx wrangler dev --port 8787
```

In a second terminal:

```bash
npm run verify:mail
```

Expected: every `check(...)` line prints `ok`. If the Reply-button selector needs the `data-action` fallback described above, make that small fix, rerun, and confirm green before moving on — this script is the plan's actual proof the feature works, not a formality to skip because the unit suite is green.

- [ ] **Step 4: Kill any stray `wrangler dev`/`workerd` processes**

Same discipline the project's "Run & verify" section documents for every other harness — kill the NODE PARENT first, then any orphaned `workerd`:

```powershell
Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'workerd.exe' -or ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*wrangler*')
} | ForEach-Object { taskkill /F /T /PID $_.ProcessId }
```

- [ ] **Step 5: Commit**

```bash
git add scripts/verify-mail.mjs package.json
git commit -m "Phase 5b task 20: live verification harness"
```

---

## Self-review

**Spec coverage:** every §1 in-scope item maps to a task — ingest (6-7), webhooks (8), push (9), folders/threads/messages/search/settings API (10), compose/send/attachments (11), the srcdoc CSP fix for both apps (12), dock (13), the five client UI surfaces (14-18), settings (19), live verification (20). §12's seven assumptions are all reflected in the corresponding tasks' Global Constraints or task-level comments (thread grouping header-only in Task 2, hard delete in Task 2/10, independent push in Task 9, the dock's Timer slot loss in Task 13, the CSP fix scope in Task 12, no self-service addresses — nothing in this plan adds an address-creation route, consistent with that assumption, FTS5 availability flagged as a real risk resolved the moment Task 1's Step 6 runs).

**Placeholder scan:** no TBD/TODO/"add appropriate handling" patterns; every code block is complete, real code, including every ported function from My Email and Tempmail. Three forward-reference gaps were found and fixed during this review, not left as open placeholders — see Task 6 (the `src/api/mail-push.js` stub, later replaced whole by Task 9) and Task 13 (the `client/ui/mail.js`/`mail-folders.js` stubs, later replaced whole by Task 14, plus the four further stubs Task 14 itself creates for Tasks 15-18) — each is a real, working, minimal implementation at the point it's introduced, not a broken placeholder, and each is explicitly a "Modify," not a second "Create," in the task that gives it its final body.

**Type/signature consistency:** `mountMail(el, {fetchImpl})` → `unmount()` matches its Task 13 stub and Task 14 real implementation exactly. `mountThreadList`/`mountThreadView`/`mountCompose`/`mountSearch` keep identical signatures between their Task 14 stubs and their Tasks 15-18 real bodies — `mail.js` (Task 14) is written once, against those signatures, and never touched again in Tasks 15-18. `notifyNewMail(env, {id, threadId, fromAddr, fromName, subject})` matches between Task 6's stub, Task 6's own test's `vi.mock`, and Task 9's real implementation. Every `src/db/mail.js` function used by `src/api/mail.js` (Task 10), `src/api/mail-compose.js` (Task 11), and `src/mail/ingest.js` (Task 6) is called with the same parameter names and shapes it was defined with in Task 2/3.

