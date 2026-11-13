# SamuelOS Phase 5b — My Email absorption

Status: design, 2026-09-03. Follows Phase 1 (spine), Phase 1.1, Phase 3
(Calendar), Phase 4 (calendar polish), Phase 5/reminders, the Notes app, and
Phase 5a (Tempmail), all deployed and in daily use.

**Second and final half of the original "Phase 5."** [My Email](../../../../My%20Email)
was deliberately deferred past Tempmail (5a) as the smaller, receive-only
port; that spec said My Email "gets its own spec later, once this one has
shipped and proven the ingest/relay-repointing pattern." It has — this
document is that spec.

Unlike 5a, this is **not a flat lift-at-parity port.** Brainstormed
2026-09-03: Samuel expanded scope past My Email's current flat inbox on all
three questions asked. Full rationale for each call:
[[2026-09-03 Phase 5b (My Email absorption) scope decided]].

Fills the dock with a new "Mail" tile, replacing the still-unbuilt,
never-specced Timer placeholder (`{ id: "timer", ... enabled: false, phase:
6 }` in `client/main.js`) rather than growing the dock past five tiles.

---

## 1. Scope

**In:**

- A dock app at `#/mail`: folder sidebar (Inbox, Archive, custom folders),
  threaded message list per folder, thread view with sanitized HTML
  rendering, compose/reply with file-attachment sending, server-side search.
- A machine `/ingest/mail` endpoint, HMAC-authenticated (own secret, own
  path — distinct from Tempmail's `/ingest`), that My Email's existing
  `my-email-relay` Worker is repointed at.
- A machine `/api/mail/webhooks/resend` endpoint, Svix-verified, for Resend
  delivery-status callbacks (sent/delivered/bounced/complained).
- Seven new D1 tables (`mail_addresses`, `mail_folders`, `mail_threads`,
  `mail_messages`, `mail_attachments`, `mail_settings`,
  `mail_push_subscriptions`) plus an FTS5 virtual table (`mail_search`) in
  `samuelos-db` — same rationale as Tempmail's `tm_` tables (§2): direct
  API, not `records`/IndexedDB.
- An R2 bucket binding (new to SamuelOS — Tempmail never needed file
  storage) for raw `.eml` bodies and attachment bytes, both directions.
- Its own push-notification toggle, independent of the 9 AM debrief's.
- A Settings section for folder management and the push toggle.

**Out, deliberately:**

- Any change to Tempmail or its tables — untouched by this phase, beyond
  the shared `src/lib/sanitize.js` and `src/lib/webpush.js` files both
  already use unmodified (§9).
- IMAP, forwarding to a third client, or multi-provider OAuth ingestion —
  already researched and rejected in
  [[Third-party mailbox ingestion for Gmail, Hotmail and Proton]]; this
  phase only replaces the *existing* forward-to-`my-email-relay` pipeline
  with SamuelOS's own ingest.
- DMARC / domain deliverability warm-up — a live-domain follow-up, not
  blocking this build.
- A Trash folder or soft-delete grace period. Delete stays a direct, hard
  delete of the message/thread, same as today's My Email; Archive is the
  "get it out of my way but don't destroy it" option.
- Multiple named mailboxes beyond the fixed address set My Email already
  enforces — no self-service alias creation UI in this phase.

---

## 2. Why this does not go through `records`

Same reasoning as Tempmail's absorption
([[2026-09-01 Tempmail absorbed as direct-API tables, not through the local-first spine]]),
and it applies just as cleanly here even though this phase adds a genuine
write path (compose) that Tempmail never had:

- **Inbound messages are never created by the client** — they arrive at
  `/ingest/mail` from the relay Worker, exactly like Tempmail. There is no
  offline-write case for receiving.
- **Outbound messages are a single-owner write, not a multi-device
  merge.** Compose creates one row that a server-side dispatch either sends
  or fails — there is nothing for last-write-wins to resolve, because
  nothing else can concurrently edit the same outbox row. LWW/tombstones
  solve "two devices edited the same record while offline," which cannot
  happen here: a message is dispatched once, from wherever it was composed.
- **Read/unread and folder state are mutations on server-owned rows**, not
  new client-created records — conceptually identical to Tempmail's
  mark-read, just against permanent instead of ephemeral data.

So Mail gets its own tables and a direct, session-gated API under
`/api/mail/*`, same shape as `/api/tempmail/*` and `calendar_feeds`.

---

## 3. Data model

```sql
CREATE TABLE mail_addresses (
  id           TEXT    PRIMARY KEY,
  local_part   TEXT    UNIQUE NOT NULL,
  label        TEXT,
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL
);

CREATE TABLE mail_folders (
  id           TEXT    PRIMARY KEY,
  name         TEXT    NOT NULL,
  is_system    INTEGER NOT NULL DEFAULT 0,  -- 1 for Inbox/Archive: undeletable, unrenamable
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);
-- Seeded at migration time: Inbox (is_system=1, sort_order=0),
-- Archive (is_system=1, sort_order=1).

CREATE TABLE mail_threads (
  id               TEXT    PRIMARY KEY,
  subject          TEXT,
  folder_id        TEXT    NOT NULL REFERENCES mail_folders(id),
  thread_key       TEXT    UNIQUE NOT NULL,  -- root Message-ID this thread is keyed on; see §4.3
  last_message_at  INTEGER NOT NULL,
  message_count    INTEGER NOT NULL DEFAULT 0,
  unread_count     INTEGER NOT NULL DEFAULT 0,  -- denormalized so the thread list needs no join+count per row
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
  -- outbound-only, NULL when direction='in':
  status           TEXT CHECK (status IN ('sending','sent','delivered','bounced','complained','failed')),
  resend_id        TEXT,
  error            TEXT,
  sent_at          INTEGER,
  created_at       INTEGER NOT NULL
);
CREATE INDEX idx_mail_messages_thread  ON mail_messages(thread_id, created_at ASC);
CREATE INDEX idx_mail_messages_resend  ON mail_messages(resend_id);

CREATE VIRTUAL TABLE mail_search USING fts5(
  subject, from_addr, from_name, text_body,
  content='mail_messages', content_rowid='rowid'
);
CREATE TRIGGER mail_messages_ai AFTER INSERT ON mail_messages BEGIN
  INSERT INTO mail_search(rowid, subject, from_addr, from_name, text_body)
  VALUES (new.rowid, new.subject, new.from_addr, new.from_name, new.text_body);
END;
CREATE TRIGGER mail_messages_ad AFTER DELETE ON mail_messages BEGIN
  INSERT INTO mail_search(mail_search, rowid, subject, from_addr, from_name, text_body)
  VALUES ('delete', old.rowid, old.subject, old.from_addr, old.from_name, old.text_body);
END;
CREATE TRIGGER mail_messages_au AFTER UPDATE ON mail_messages BEGIN
  INSERT INTO mail_search(mail_search, rowid, subject, from_addr, from_name, text_body)
  VALUES ('delete', old.rowid, old.subject, old.from_addr, old.from_name, old.text_body);
  INSERT INTO mail_search(rowid, subject, from_addr, from_name, text_body)
  VALUES (new.rowid, new.subject, new.from_addr, new.from_name, new.text_body);
END;

CREATE TABLE mail_attachments (
  id           TEXT    PRIMARY KEY,
  message_id   TEXT    NOT NULL REFERENCES mail_messages(id),
  filename     TEXT    NOT NULL,
  mime         TEXT    NOT NULL,
  size         INTEGER NOT NULL,
  r2_key       TEXT    NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_mail_attachments_message ON mail_attachments(message_id);

CREATE TABLE mail_settings (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  push_enabled  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE mail_push_subscriptions (
  id           TEXT    PRIMARY KEY,
  endpoint     TEXT    UNIQUE NOT NULL,
  p256dh       TEXT    NOT NULL,
  auth         TEXT    NOT NULL,
  created_at   INTEGER NOT NULL
);
```

`mail_`-prefixed, following the `tm_` convention already documented in
`schema.sql`'s own comment. Table names deliberately avoid My Email's raw
`addresses`/`attachments`/`push_subscriptions` — the last of those **would**
collide with SamuelOS's existing debrief `push_subscriptions` table, which
has a different column set (no scoping column) and is staying exactly as
it is (§6).

**Why a separate `mail_push_subscriptions` rather than reusing SamuelOS's
existing one:** the existing table is unscoped — every subscribed browser
gets every push with no opt-out per feature. Samuel's brainstorm decision
was an independent toggle for mail notifications, which the shared table
cannot express without adding a scoping column and touching the debrief's
existing, working code path. A second table costs one more `subscribe`/
`unsubscribe` pair of routes and reuses the same `webpush.js` crypto
unchanged (§9) — cheaper than retrofitting scoping onto code Phase 5b has
no other reason to touch.

**Why one `mail_messages` table for both directions**, unlike My Email's
split `inbox_messages`/`outbox_messages`: a thread view needs to render
sent and received messages interleaved in chronological order. A shared
table with a `direction` column and nullable outbound-only fields
(`status`/`resend_id`/`error`/`sent_at`) renders a thread with one indexed
query instead of a UNION; the CHECK constraint keeps the status vocabulary
identical to My Email's existing state machine.

---

## 4. Ingest and the relay

### 4.1 `/ingest/mail` — a second machine endpoint, sibling to Tempmail's

`src/index.js`'s machine-endpoint branch currently has exactly two entries,
`/api/tick` and `/ingest` (Tempmail's), both matched before the origin and
session gates. This phase adds a third, matched the same way:

```js
if (path === "/ingest/mail") {
  return handleMailIngest(request, env, ctx);
}
```

**A distinct path, not a shared `/ingest`**, because My Email's ingest
scheme and Tempmail's are the same algorithm
(`HMAC-SHA256(secret, "<ts>.<sha256hex(raw)>")`, same header names
`x-mail-timestamp`/`x-mail-signature`) but must use different secrets — a
shared path keyed to one secret would let a compromised Tempmail relay
credential forge mail into the permanent inbox, or vice versa. New secret
`MAIL_INGEST_SECRET`, new module `src/lib/mail-hmac.js` — kept separate
from `tempmail-hmac.js` for the same reason that file gives for not merging
with `hmac.js`: the two schemes sign different things, and merging buys
nothing but a shared indirection.

`handleMailIngest` ports My Email's `src/ingest.js` (124 lines) into
`src/mail/ingest.js`: parse with `postal-mime` (already a dependency —
Tempmail's ingest uses it too), sanitize any HTML body with
**SamuelOS's existing `src/lib/sanitize.js` directly, unmodified** — it's
logic-identical to My Email's own copy (§9) — upload the raw `.eml` and any
attachment bytes to the new R2 bucket, resolve or reject the target
`mail_addresses` row, run thread grouping (§4.3), insert the message
(+ attachment rows), then `ctx.waitUntil()` a push fan-out if
`mail_settings.push_enabled`.

**Domain check:** My Email serves `samuelevans.me`, not `374585.xyz`
(Tempmail's domain) — the two ingest paths check different `MAIL_DOMAIN`-
equivalent values, resolving the deferred item Tempmail's own spec flagged
("a later My Email phase will need /ingest to also accept
samuelevans.me — deliberately not built now").

### 4.2 Repointing the relay

My Email's existing `my-email-relay` Worker needs no code change — same
pattern as Tempmail's cutover:

1. Mint a fresh `MAIL_INGEST_SECRET`, set as a SamuelOS secret.
2. Provision the new R2 bucket (dashboard or `wrangler r2 bucket create`)
   and bind it in `wrangler.toml` (e.g. `MAIL_STORE`).
3. Update `my-email-relay`'s `INGEST_URL` → `https://os.374585.xyz/ingest/mail`
   and `INGEST_SECRET` to the new value.
4. Verify with a self-signed test POST before relying on a real inbound
   message — same discipline as Tempmail's cutover.
5. Only after that's confirmed working, and outbound send is verified too:
   decommission the standalone `mail.374585.xyz` Pages deployment and its
   D1 database and R2 bucket. Samuel's call, after live verification, not
   part of the build.

### 4.3 Thread grouping

Primary match: parse the incoming message's `References` header (falling
back to `In-Reply-To` if `References` is absent) for the earliest
Message-ID in the chain, and look up an existing `mail_messages` row with
that `message_id_hdr`. Found → join that row's `thread_id`. Not found →
start a new thread, keyed on the message's own `Message-ID` header
(`thread_key`).

**Deliberately no subject/participant-similarity fallback** for messages
with missing or malformed threading headers — a heuristic like that
produces false merges (two unrelated messages that happen to share a
stripped subject) more often than it saves real ones, and every mail
provider Samuel actually receives from sets these headers correctly on
replies. A message that arrives with no parseable `References`/
`In-Reply-To` — a fresh message, not a reply — correctly starts its own
thread; that is not an edge case; that is correct. Compose-side replies
(§5) always set `In-Reply-To`/`References` from the thread being replied
to, so every reply generated inside this app threads correctly by
construction.

---

## 5. API

All session-gated (`requireSession`), all under `/api/mail/`:

| Route | Purpose |
|---|---|
| `GET /api/mail/folders` | List folders with per-folder unread counts. |
| `POST /api/mail/folders` | Create a custom folder. |
| `PATCH /api/mail/folders/:id` | Rename (system folders reject with 400). |
| `DELETE /api/mail/folders/:id` | Delete a custom folder (system folders reject with 400); threads inside move to Inbox. |
| `GET /api/mail/threads?folder_id=&cursor=` | Cursor-paginated (last_message_at, id) thread list, 50/page. |
| `GET /api/mail/threads/:id` | Full thread: all messages in order, with attachment metadata. Marks the thread's unread messages read. |
| `GET /api/mail/messages/:id/body` | Sanitized HTML body for one message, served with its own permissive CSP header (§7.4) — this is the URL the thread view's sandboxed iframe points its `src` at, not `srcdoc`. |
| `PATCH /api/mail/threads/:id` | Move folder (`folder_id`) and/or set read state. |
| `DELETE /api/mail/threads/:id` | Hard delete — the thread and every message/attachment in it, including R2 objects. |
| `GET /api/mail/search?q=&cursor=` | FTS5 query across subject/from/body, cursor-paginated, returns thread-grouped hits. |
| `POST /api/mail/compose` | Body: `{ fromAddressId, to, cc?, subject, text, inReplyToThreadId?, attachmentIds? }`. Creates the outbound `mail_messages` row (status `sending`), attaches any pre-uploaded attachments, dispatches to Resend. |
| `POST /api/mail/messages/:id/retry` | Only accepts rows in `status='failed'` (409 otherwise) — re-dispatch, same semantics as My Email's outbox retry. |
| `POST /api/mail/attachments` | Multipart upload; stores to R2 and returns `{ id }` for the compose body to reference — files upload before compose is submitted, same as most webmail compose flows. |
| `GET /api/mail/settings` | `{ pushEnabled }`. |
| `POST /api/mail/settings` | Set `pushEnabled`. |
| `GET /api/mail/push/vapid-key` | Public VAPID key for this app's own subscription (separate from the debrief's). |
| `POST /api/mail/push/subscribe` | Upsert on unique `endpoint`. |
| `DELETE /api/mail/push/subscribe` | Remove. |

**Machine endpoint (own auth, not session-gated), matched before both
gates like `/ingest/mail`:**

| Route | Purpose |
|---|---|
| `POST /api/mail/webhooks/resend` | Delivery-status callback. Svix-verified (`verifyResendWebhook`, ported verbatim from My Email's `src/lib/resend.js`), maps `event.type` through the same sent/delivered/bounced/complained table, applies the status only if it ranks higher than the row's current one — an out-of-order webhook downgrade is a no-op, exact logic from My Email's `src/api/webhooks.js`. |

`src/db/mail.js` holds D1 access (threads, messages, folders, search
query, attachment refs); `src/api/mail.js` the session-gated routes;
`src/api/mail-webhooks.js` the Resend callback, wired into `src/index.js`'s
machine-endpoint branch next to `/ingest/mail`.

---

## 6. Push

Ported unchanged: `src/lib/webpush.js` is already vendored in SamuelOS
(byte-identical to My Email's copy, confirmed — only the default VAPID
subject differs, and that's an env value not code). `src/db/mail.js` gets
its own `addMailPushSubscription`/`listMailPushSubscriptions`/
`removeMailPushSubscription` against `mail_push_subscriptions`, mirroring
`src/db/push.js`'s existing shape for the debrief rather than extending it.

`notifyNewMail(env, message)` fans out to every `mail_push_subscriptions`
row via the same `sendPush()`, called from `handleMailIngest` — pruning
404/410 ("gone") subscriptions on the same `outcome.gone` pattern
`src/api/tick.js` already uses for the debrief's own push (confirmed in
that file: a gone response triggers a best-effort prune there today), kept
independent per-table rather than sharing the debrief's prune code path.

The debrief's existing `push_subscriptions` table, `src/db/push.js`, and
`src/api/push.js` are untouched.

---

## 7. Interface

Console tokens, dark only, no external requests — same discipline as every
other SamuelOS surface.

### 7.1 Dock

`client/main.js`'s `DOCK` array:

```js
const DOCK = [
  { id: "notes", label: "Notes", icon: "NT", enabled: true },
  { id: "calendar", label: "Calendar", icon: "CA", enabled: true },
  { id: "mail", label: "Mail", icon: "EM", enabled: true },
  { id: "tempmail", label: "Temp Mail", icon: "TM", enabled: true },
  { id: "settings", label: "Settings", icon: "ST", enabled: true },
];
```

The `timer` tile is removed outright, not merely left disabled — Samuel's
call in the scope decision: giving up the unbuilt Phase 6 reservation
rather than growing the dock past five tiles or merging Mail into Temp
Mail's tile. **Consequence, flagged for whenever Phase 6 (the cubing
timer) is eventually specced:** the dock will be full; that phase will need
to either free a slot or the dock layout will need revisiting then, not
now.

`openMail()`/`closeMail()` follow the exact lazy-mount pattern already
established for Notes/Calendar/Settings/Tempmail: a module-level mount
node created on first open, wired into `syncOverlaysWithHash()` for
`#/mail` (closing the other four overlays, same as every existing branch),
and an `onIntent("mail")` prefetch of the folder/thread list fired on
pointer-down, the same network-backed prefetch Tempmail already does (the
only other dock app whose data isn't local IndexedDB).

### 7.2 Layout

Three-pane on desktop (folder sidebar, thread list, open thread), the
sidebar collapsing to a slide-over on mobile and the thread list going
full-width with a back button — one step beyond Notes' two-pane split
(grid-landing, back button) because a folder sidebar is a new SamuelOS UI
element this phase introduces.

- **Folder sidebar:** Inbox and Archive first (system, undeletable), then
  custom folders in `sort_order`, each with an unread count. A "+" to add a
  folder; a search field pinned above the list.
- **Thread list:** subject, snippet of the latest message, participant
  name, relative time, unread indicated by weight (matching the Console
  chassis convention already used in Tempmail's inbox pane, not a new dot
  marker), a small paperclip glyph when `has_attachments`.
- **Thread view:** every message in the thread rendered top to bottom,
  collapsed to a header line (sender, time) except the most recent and any
  unread ones, matching the collapse convention most mail clients use so a
  long thread doesn't require scrolling past messages already read. Each
  message body renders in a sandboxed iframe (My Email's existing
  approach — `sandbox` attribute, deferred remote images via
  `data-mail-src`), monospace plain-text toggle, attachment list with
  working downloads (R2-backed, unlike Tempmail's metadata-only list).
  **The srcdoc CSP fix (§7.4) lands here.**
- **Compose/reply:** to/cc/subject/body fields, a file-picker attachment
  well (upload starts immediately per file via `POST /api/mail/attachments`,
  same pattern as most webmail so a large attachment doesn't block typing
  the rest of the message), a send button that disables while the
  dispatch is in flight. Replying pre-fills to/subject and threads
  automatically (§4.3).
- **Search:** a single field in the sidebar; results render as a flat
  thread list (same row component as the folder view) regardless of which
  folder each hit's thread lives in, with the folder name shown per row
  since results can span folders.

### 7.3 Settings section

`client/ui/settings.js` gains a Mail section: the push on/off toggle
(§6), and folder management (rename/delete custom folders — creation stays
in the app itself via the sidebar's "+", to avoid two places that do the
same thing).

### 7.4 The srcdoc CSP fix

Found 2026-09-03 during the Tempmail restyle pass
([[A srcdoc iframe inherits the page CSP, so sanitised email HTML renders unstyled]]):
a `srcdoc` iframe inherits the parent document's Content-Security-Policy,
so SamuelOS's app-wide `style-src 'self'` silently drops all inline email
styling and `img-src 'self' data:` makes "load remote images" a dead
control — clicking it does nothing, with no error surfaced anywhere.

Fixed as part of this phase, for both Mail and (as a side benefit)
Tempmail's message view, since both use the same rendering approach:
serve each message's sanitized HTML body from its own response
(`GET /api/mail/messages/:id/body`, and the Tempmail equivalent) carrying
a **permissive CSP header scoped to that one response** (`style-src
'unsafe-inline'; img-src * data:`), rather than loosening the app's global
CSP. The sandboxed iframe's `src` (not `srcdoc`) points at that endpoint,
so the parent document's CSP no longer governs what the iframe renders.

---

## 8. Files

**New:**

```
src/db/mail.js               mail_* table access, thread grouping, FTS query, folder CRUD
src/api/mail.js               the session-gated routes in §5
src/api/mail-webhooks.js      Resend delivery-status webhook (Svix-verified, machine endpoint)
src/mail/ingest.js            handleMailIngest — parse, sanitize, thread-group, R2 upload, store
src/lib/mail-hmac.js          ingest signature verify (sibling to tempmail-hmac.js, own secret)
src/lib/resend.js             sendEmail + verifyResendWebhook (ported from My Email)
client/ui/mail.js             dock overlay: mount/unmount, top-level state
client/ui/mail-folders.js     folder sidebar
client/ui/mail-threads.js     thread list pane
client/ui/mail-thread.js      open thread / message view (sandboxed iframe via src, §7.4)
client/ui/mail-compose.js     compose/reply, attachment picker
client/ui/mail-search.js      search field + results
scripts/verify-mail.mjs       live harness: mint address (fixture), ingest via self-signed POST,
                               read, reply (verify threading + Resend dispatch against a stub),
                               search, folder move, delete
```

**Changed:**

```
src/index.js          + /ingest/mail machine-endpoint branch,
                       + /api/mail/webhooks/resend machine-endpoint branch,
                       + mail route block
client/main.js         DOCK: mail tile added, timer tile removed,
                        #/mail routing + overlay wiring + prefetch
client/ui/settings.js  + Mail section (push toggle, folder management)
public/app.css          folder-sidebar/thread-list/thread-view/compose rules
schema.sql              + mail_addresses, mail_folders, mail_threads, mail_messages,
                         mail_attachments, mail_settings, mail_push_subscriptions,
                         mail_search (FTS5) + its three sync triggers
wrangler.toml            + R2 bucket binding (new to SamuelOS)
docs/DEPLOY.md           + the migration (run against LIVE D1), + relay repoint steps,
                          + R2 bucket provisioning step
```

**Reused unmodified** (§9): `src/lib/sanitize.js`, `src/lib/webpush.js`.
**Not reused** (schema- or feature-specific, §9): `src/tempmail/ingest.js`,
`src/db/tempmail.js`, `src/api/tempmail.js`, `src/lib/tempmail-hmac.js`.

---

## 9. What ports from My Email, and what doesn't

Confirmed by direct comparison against SamuelOS's already-ported Phase 5a
files:

- **`src/lib/sanitize.js` — reuse SamuelOS's existing copy directly, no
  second file.** Logic-identical to My Email's own sanitizer (both an
  HTMLRewriter allowlist over the same element/attribute set); nothing
  mail-specific about it.
- **`src/lib/webpush.js` — already vendored, reuse directly.** Byte-for-byte
  identical to My Email's copy already.
- **`src/lib/resend.js` — port fresh**, SamuelOS has no equivalent yet
  (Tempmail never sends mail).
- **Tempmail's `ingest.js`/`db/tempmail.js`/`api/tempmail.js`/
  `tempmail-hmac.js` are NOT reusable** — each is shaped around ephemeral,
  address-only, no-attachment, no-thread data. Phase 5b writes its own
  siblings rather than generalizing Tempmail's, for the same reason
  `tempmail-hmac.js` itself already gives for staying separate from
  `hmac.js`: the schemes/shapes differ enough that a shared abstraction
  would cost more than it saves.
- **`postal-mime` is already a dependency** — no `package.json` change
  needed for MIME parsing.

---

## 10. Testing

Same convention as the rest of the project: no jsdom, pure logic tested
directly, DOM code verified by driving the real thing.

- `src/mail/ingest.js` — signature verify (valid/tampered/expired
  timestamp, distinct from Tempmail's secret), unknown-domain reject
  (`samuelevans.me` only), malformed-address reject, R2 upload + row
  insert, attachment extraction and R2 storage, thread-grouping (a reply
  with matching `References` joins the existing thread; a fresh message
  with no threading headers starts a new one; a malformed/garbage
  `References` header degrades to "new thread," never a crash or a false
  merge).
- `src/db/mail.js` — folder CRUD (system-folder rename/delete rejected),
  thread list pagination cursor (including the boundary row), mark-read
  cascading from thread to its messages, `unread_count`/`message_count`
  staying correct across insert/read/delete, hard delete cascading to
  attachments and their R2 keys, FTS5 search returning thread-grouped
  results and staying in sync across insert/update/delete (the trigger
  set in §3).
- `src/api/mail.js` / `src/api/mail-webhooks.js` — every session-gated
  route enumerated against the gate (matching the existing
  `gates.test.js` pattern), `/ingest/mail` and
  `/api/mail/webhooks/resend` both reachable with no session/origin
  headers (the inverse assertion, same as Tempmail's `/ingest` test),
  the webhook's rank-based status guard (a `delivered` webhook arriving
  before its `sent` webhook does not get downgraded back to `sent`).
- `src/lib/resend.js` — `sendEmail` against a stub fetch (success, network
  failure, non-OK response all map to the right thrown error), Svix
  signature verification (valid, tampered, expired skew, multiple
  space-separated signatures for rotation).
- Compose/dispatch — a compose call creates the row, calls `sendEmail`,
  and on send failure the row is left in `'sending'` rather than
  `'failed'` if the post-send bookkeeping write itself fails (My Email's
  existing safety property, ported as-is: a stuck `'sending'` row is safer
  than a `'failed'` row a Retry click could re-send twice).
- Live verification: `scripts/verify-mail.mjs` against `wrangler dev` —
  POST a self-signed message to `/ingest/mail`, confirm it threads and
  appears unread, open it (confirm read), reply (confirm the reply lands
  in the same thread and Resend's stubbed dispatch fires with correct
  `In-Reply-To`/`References`), search for it, move it to a custom folder,
  delete it and confirm its R2 objects are gone too.

---

## 11. Migration

Additive only — seven new tables plus one FTS5 virtual table (and its
three sync triggers), nothing existing touched. Run against the **live**
`samuelos-db` per `docs/DEPLOY.md`'s existing pattern. Seed `mail_folders`
with the two system rows (Inbox, Archive) as part of the same migration,
not a first-run code path — matches how Tempmail's migration needed no
seed data, adapted for the one case this phase does need it.

Also requires, once (not a `schema.sql` change): provisioning a new R2
bucket and binding it in `wrangler.toml` — SamuelOS has never needed file
storage before this phase.

Rolling back means dropping eight objects (seven tables + the FTS5 virtual
table) and the R2 binding; no other record type is affected.

---

## 12. Assumptions Samuel can overrule

1. **Thread grouping is header-only, no subject-similarity fallback**
   (§4.3) — a message with no parseable `References`/`In-Reply-To` starts
   its own thread rather than being heuristically matched to a similar
   subject line.
2. **Delete is hard delete, no Trash folder** — Archive is the only
   non-destructive "move it out of the way" option; explicit delete
   removes the thread, its messages, and their R2 objects immediately.
3. **Mail push is its own subscription table and its own toggle**,
   entirely independent of the 9 AM debrief's existing
   `push_subscriptions` — a subscribed browser can get one, the other,
   both, or neither, with no shared on/off switch.
4. **The dock's Timer slot is given up permanently by this phase's dock
   change**, not reserved or worked around — Phase 6, whenever specced,
   inherits a full five-tile dock and will need its own placement decision
   then.
5. **The srcdoc CSP rendering bug (§7.4) is fixed for both Mail and
   Tempmail in this phase**, since both use the same message-rendering
   approach and the fix is cheap once either render path is being
   rewritten.
6. **No self-service alias/address creation** — the fixed address set My
   Email already enforces carries over unchanged; adding new receiving
   addresses stays a manual/deploy-time action, not an in-app control (this
   is unlike Tempmail, where minting new ephemeral addresses is the whole
   point of the app).
7. **FTS5 is available on D1** — assumed working based on Cloudflare's
   current D1/SQLite feature set; worth a one-query spike early in the
   build to confirm before the schema and dependent code are written
   around it.
