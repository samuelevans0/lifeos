# SamuelOS Phase 5a — Tempmail absorption

Status: design, 2026-09-01. Follows Phase 1 (spine), Phase 1.1, Phase 3
(Calendar), Phase 4 (calendar polish), Phase 5/reminders (renumbered — see the
project hub), and the Notes app, all deployed and in daily use.

**This is the first of two absorptions the original phase map calls "Phase
5."** [My Email](../../../../My%20Email) is out of scope for this document —
Samuel chose to build [Tempmail](../../../../Tempmail) first, as the smaller,
receive-only port. My Email gets its own spec later, once this one has shipped
and proven the ingest/relay-repointing pattern.

Fills the dock's last disabled placeholder: `{ id: "tempmail", label: "Temp
Mail", icon: "TM", enabled: false, phase: 5 }` in `client/main.js`.

---

## 1. Scope

**In:**

- A dock app at `#/tempmail`: address management (mint, label, delete) and an
  inbox per address, message view with sanitized HTML rendering.
- A machine `/ingest` endpoint, HMAC-authenticated, that the existing
  `tempmail-relay` Worker is repointed at.
- Two new D1 tables (`tm_addresses`, `tm_messages`) plus one settings row
  (`tm_settings`) in `samuelos-db` — **not** the `records` table, and **not**
  synced through IndexedDB/outbox. Rationale in §2.
- A retention sweep riding the existing `/api/tick` cron pinger.
- A Settings section for the retention-days setting.

**Out, deliberately:**

- Any change to My Email or its standalone deployment — untouched by this
  phase.
- A dashboard card. Per the Canva layout sketch (recorded in the SamuelOS
  project hub), Temp Mail is dock-only; the dashboard's reserved "Email"
  column belongs to My Email's future phase.
- Attachment storage. Tempmail today records attachment metadata
  (filename/mime/size) but never stores the bytes — ported as-is. Temp mail
  carries codes and links, not files worth keeping.
- IMAP, forwarding, or any client other than this app.
- End-to-end encryption. Consistent with the rest of SamuelOS
  ([[2026-08-11 SamuelOS drops end-to-end encryption]]) and doubly so here:
  inbound mail is plaintext SMTP at the relay already.

---

## 2. Why this does not go through `records`

SamuelOS's spine is local-first: IndexedDB is the source of truth, mutations
write locally first and sync via LWW. That model exists to let one person
edit offline on either of two devices and have both converge without a
network round trip.

Nothing about temp mail fits that shape:

- **Messages are never created by the client.** They arrive at `/ingest` from
  the relay Worker. There is no "write offline, sync later" case — if the
  network is down, mail cannot arrive at all.
- **Messages are volume, not the kind of data SamuelOS syncs today.** A
  spam-heavy inbox could be hundreds of rows a day; pulling all of it into
  IndexedDB and re-syncing it via the generic sync engine on every device
  would be pure waste for data that gets read once and thrown away.
- **Deletion is supposed to be permanent and immediate.** The retention sweep
  and manual delete both mean "gone," not "gone until it merges with a
  tombstone on the next pull." LWW tombstones exist to stop a delete on one
  device from being resurrected by an offline edit on another — a scenario
  that cannot occur here, since nothing ever creates a message client-side.

So Temp Mail gets its own tables and a direct, session-gated API — the same
shape `calendar_feeds` already uses for Phase 3's subscribed feed, and for the
same reason: **server-owned data that the client reads, not data the client
owns and the server merely stores.**

---

## 3. Data model

```sql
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
  ingest_signature   TEXT    UNIQUE,  -- dedupes a relay retry; see src/tempmail/ingest.js
  created_at         INTEGER NOT NULL
);
CREATE INDEX idx_tm_messages_created ON tm_messages(created_at DESC, id DESC);
CREATE INDEX idx_tm_messages_address ON tm_messages(address_id);

CREATE TABLE tm_settings (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  retention_days  INTEGER NOT NULL DEFAULT 30,
  last_sweep_at   INTEGER  -- heartbeat, same reasoning as debrief_state.last_tick_at:
                            -- gates the sweep to once a day off a cron that fires every minute
);
```

Ported as-is from Tempmail's `schema.sql`, `tm_`-prefixed to sit cleanly
alongside `records`/`vault`/`sessions`/`calendar_feeds`. Two things dropped,
both because their only job was Tempmail's own now-retired auth:

- `user` — Temp Mail rides SamuelOS's session; there is no second password.
- `throttle` — existed only to rate-limit *login* attempts (`checkAndBump` in
  `src/lib/throttle.js`). Login is SamuelOS's `/api/login`, already
  rate-limited by the vault, so nothing in this phase needs a throttle table.

---

## 4. Ingest and the relay

### 4.1 `/ingest` — a machine endpoint, same shape as `/api/tick`

Not session-gated, not origin-gated — `src/index.js`'s machine-endpoint branch
(currently just `/api/tick`) gains a second exact-match entry, `/ingest`,
matched **before** both gates, same reason: the relay Worker sends no Origin
header and carries no cookie.

Auth is HMAC, ported byte-for-byte from Tempmail's `src/ingest.js` /
`relay/worker.js` pair — `HMAC-SHA256(INGEST_SECRET, "<unix-ts>.<sha256 hex of
raw MIME bytes>")`, sent as `x-mail-signature` / `x-mail-timestamp`, verified
with the same skew window (300s) and constant-time compare pattern already
established for `/api/tick` in `src/lib/hmac.js`. New module
`src/lib/tempmail-hmac.js` (kept separate from `hmac.js` rather than
generalized — the two schemes sign different things and merging them buys
nothing but a shared indirection).

Body parsing, sanitizing, truncation, snippet extraction, and the guarded
address-creation INSERT (`GUARDED_INSERT_SQL`, §"why the count check and the
insert are one round trip" in Tempmail's `src/ingest.js`) all port verbatim
into `src/tempmail/ingest.js`. `src/lib/sanitize.js` ports verbatim too — it's
built on Workers-native `HTMLRewriter`, so it carries no dependency.

`postal-mime` becomes SamuelOS's first real npm dependency
(`^2.7.5`, matching Tempmail's pinned version).

### 4.2 Repointing the relay

The existing `tempmail-relay` Worker (fed by the `374585.xyz` Email Routing
catch-all) needs no code change — it already POSTs to whatever `INGEST_URL`
names, using whatever `INGEST_SECRET` it holds. Deploy-time only:

1. Mint a fresh `INGEST_SECRET`, set as a SamuelOS secret.
2. Update `tempmail-relay`'s `INGEST_URL` → `https://os.374585.xyz/ingest`
   (no trailing slash) and `INGEST_SECRET` to match.
3. Verify with a self-signed test POST before relying on a real inbound
   message (the pattern My Email's hub already documents for exactly this
   kind of cutover).
4. Only after that's confirmed working: decommission the standalone
   `tempmail.374585.xyz` Pages deployment and its D1 database. This step is
   Samuel's call and happens after live verification, not as part of the
   build.

`MAIL_DOMAIN` stays `374585.xyz` for this phase. A later My Email phase will
need `/ingest` to also accept `samuelevans.me` — deliberately not built now
(YAGNI); §4.1's domain check is a single equality today and can grow a lookup
when that phase is designed.

---

## 5. API

All session-gated (`requireSession`), all under `/api/tempmail/`:

| Route | Purpose |
|---|---|
| `GET /api/tempmail/addresses` | List, with per-address message/unread counts (ported query from Tempmail's `routeAddresses`). |
| `POST /api/tempmail/addresses` | Mint a named address. |
| `PATCH /api/tempmail/addresses/:id` | Relabel. |
| `DELETE /api/tempmail/addresses/:id` | Delete, cascading its messages. |
| `GET /api/tempmail/inbox?address_id=&cursor=` | Cursor-paginated (created_at,id), 50/page — ported verbatim from `routeInbox`. |
| `GET /api/tempmail/messages/:id` | Full message; marks read on first read. |
| `DELETE /api/tempmail/messages/:id` | Delete. |
| `POST /api/tempmail/messages/:id/unread` | Mark unread. |
| `GET /api/tempmail/settings` | `{ retention_days }`. |
| `POST /api/tempmail/settings` | Set retention days (1-365, ported cap). |

`src/db/tempmail.js` holds the D1 access; `src/api/tempmail.js` the routes,
wired into `src/index.js` next to the other Phase-numbered route blocks.

---

## 6. Retention sweep

Rides `/api/tick` rather than Tempmail's traffic-piggyback hack (a workaround
for standalone Pages having no cron — SamuelOS already has a real one).

`handleTick` gains a third `ctx.waitUntil` opportunistic step, same shape as
`refreshStaleFeed`: check `tm_settings.last_sweep_at`, skip if swept within
the last 24h, otherwise run the sweep and stamp it. A cron firing every
minute makes the old 60-second throttle-marker dance (Tempmail's
`sweepIfDue`) unnecessary — daily is the actual cadence retention needs, and
`last_sweep_at` alone gates it.

```js
// src/db/tempmail.js
export async function sweepTempmail(db, now) {
  const { retention_days } = await getTmSettings(db);
  const cutoff = now - retention_days * 86400;
  await db.prepare("DELETE FROM tm_messages WHERE created_at < ?").bind(cutoff).run();
  await db.prepare(
    "DELETE FROM tm_addresses WHERE auto_created = 1 " +
    "AND id NOT IN (SELECT DISTINCT address_id FROM tm_messages)"
  ).run();
}
```

Wrapped in the same try/catch-and-log discipline as `refreshStaleFeed` and
`runReminders` — a sweep failure must never stop the 9 AM push.

---

## 7. Interface

Console tokens, dark only, no external requests — same discipline as every
other SamuelOS surface. The dock overlay follows Notes/Calendar's exact
mechanism: lazily-created mount node in `client/main.js`, hash-routed at
`#/tempmail`, `openTempmail()`/`closeTempmail()` wired into
`syncOverlaysWithHash()` and `onNavigate()` alongside the existing three, same
rejection-handling shape as `habitsCard()`/`openNotes()` on a failed mount.

### 7.1 Layout

Two-pane on desktop (address list left, selected address's inbox right),
single-pane-with-back on mobile — the same split Notes already established
(grid landing, back button on phone) rather than inventing a second pattern.
Preserves Tempmail's signature detail from the Console table: **tear-off
address tabs** — each address renders as a torn-edge tab rather than a plain
list row, rebuilt in SamuelOS's own CSS rather than ported wholesale.

- Address pane: label or raw local part, unread count, a "+" to mint a named
  address, tap to delete (confirm, since it cascades messages).
  Auto-created addresses (created by an inbound message to an unminted local
  part) appear the same as minted ones — the `auto_created` flag only matters
  to the sweep.
- Inbox pane: sender, subject, snippet, relative time, unread indicated by
  weight not a dot (matching the Console chassis's `--ok`/`--warn`/`--bad`
  status language, not a fourth ad hoc marker).
- Message view: sandboxed iframe for HTML bodies (same approach as My Email's
  message view — `sandbox` attribute, deferred remote images via
  `data-mail-src` swapped in on demand, never auto-loaded), monospace
  plain-text toggle, attachment list (metadata only, no download — nothing is
  stored).

### 7.2 Settings section

`client/ui/settings.js` gains a Temp Mail section: current retention days, an
editable field (1-365), and a "last swept" line for the same
observability reason `last_tick_at` and `calendar_feeds.last_error` exist —
a silently-broken sweep must be visible, not just logged.

---

## 8. Files

**New:**

```
src/db/tempmail.js          tm_addresses/tm_messages/tm_settings access, sweepTempmail()
src/api/tempmail.js         the ten routes in §5
src/tempmail/ingest.js      handleIngest — parse, sanitize, store (ported from Tempmail's src/ingest.js)
src/lib/sanitize.js         HTMLRewriter sanitizer (ported verbatim, no dependency)
src/lib/tempmail-hmac.js    ingest signature verify (ported from Tempmail's src/lib/crypto.js signIngest half)
client/ui/tempmail.js       dock overlay: mount/unmount, address+inbox state
client/ui/tempmail-addresses.js   address pane (tear-off tabs)
client/ui/tempmail-inbox.js       inbox pane
client/ui/tempmail-message.js     message view (sandboxed iframe, plain-text toggle)
scripts/verify-tempmail.mjs       live harness: mint, ingest via self-signed POST, read, delete, sweep
```

**Changed:**

```
src/index.js         + /ingest machine-endpoint branch, + tempmail route block
src/api/tick.js       + sweepIfStale() alongside refreshStaleFeed()/runReminders()
client/main.js        DOCK tempmail tile enabled, #/tempmail routing + overlay wiring
client/ui/settings.js + Temp Mail section
public/app.css         tab/inbox/message-view/settings-section rules
schema.sql             + tm_addresses, tm_messages, tm_settings
package.json           + postal-mime dependency
docs/DEPLOY.md         + the migration (run against LIVE D1), + relay repoint steps
```

---

## 9. Testing

Same convention as the rest of the project: no jsdom, pure logic tested
directly, DOM code verified by driving the real thing.

- `src/tempmail/ingest.js` — signature verify (valid, tampered, expired
  timestamp), unknown-domain reject, malformed-address reject, dedupe on
  `ingest_signature` (a relay retry is a no-op, not a duplicate row), body
  truncation at the byte boundary (no split multi-byte character), the
  guarded-insert address cap under a simulated race (same direct-SQL test
  Tempmail's `test/ingest.test.js` already proves).
- `src/db/tempmail.js` — address CRUD, cascading delete, inbox pagination
  cursor (including the boundary row), mark-read/unread, `sweepTempmail`
  (messages past cutoff gone, addresses within cutoff kept, auto-created
  orphans swept, hand-minted empty addresses survive).
- `src/api/tempmail.js` — every route session-gated (a `gates.test.js`-style
  enumeration, matching the existing pattern for calendar-feed routes), and
  `/ingest` reachable with NO session/origin headers at all (the inverse
  assertion — proving the machine-endpoint exemption is real, not just
  assumed).
- `handleTick`'s sweep step — runs once per stale day, skipped when
  `last_sweep_at` is recent, a sweep failure does not stop the debrief send
  (same shape as the existing `refreshStaleFeed` failure-isolation test).
- Live verification: `scripts/verify-tempmail.mjs` against `wrangler dev` —
  mint an address, POST a self-signed message to `/ingest` (proving the
  pipeline independent of a real relay, the same technique My Email's hub
  already uses to isolate ingest from delivery), confirm it appears in the
  inbox unread, open it (confirm read), delete it, confirm the sweep removes
  a backdated fixture row.

---

## 10. Migration

Additive only — three new tables, nothing existing touched. Run against the
**live** `samuelos-db` per `docs/DEPLOY.md`'s existing pattern (remember:
`d1 execute` resolving by database name against a placeholder
`database_id` in `wrangler.toml` fails with `Invalid uuid [code: 7400]` —
already on file from Phase 1's first deploy). Rolling back means dropping
three tables; no other record type is affected.

---

## 11. Assumptions Samuel can overrule

1. Retention default stays 30 days, cap 365 days. The 500-address cap is
   ported exactly as Tempmail has it today: it only guards *auto-created*
   addresses (the race-safe `GUARDED_INSERT_SQL` path in §4.1) — a manually
   minted address via `POST /api/tempmail/addresses` is uncapped, same as the
   original app. Not revisited here; a single owner minting addresses by hand
   was never the abuse case the cap exists for.
2. No dashboard card for Temp Mail (§1) — dock-only, as the original Canva
   sketch has it.
3. Auto-created and hand-minted addresses look identical in the address pane
   (§7.1) — the distinction only ever mattered to the sweep.
4. Sweep cadence is once a day, not once a minute, even though the cron
   fires every minute (§6).
5. `/ingest`'s domain check stays hardcoded to `374585.xyz` — extending it
   for My Email's future domain is explicitly deferred to that phase's own
   spec (§4.2).
