# Deploying SamuelOS

> ## Status: steps 1, 2 and 5 are DONE (2026-08-14)
>
> - **§1 D1** — `samuelos-db` created, id `879bc299-5265-4b6c-bcef-8e1a273f4256`,
>   schema applied `--remote` (5 tables).
> - **§2 Pages** — project `samuelos` created and deployed.
>   Live at **https://samuelos.pages.dev**.
> - **§5 Secrets** — all five set as Secrets via `printf` (no trailing newline).
>   Values are in `DASHBOARD-PASTE.txt` (gitignored) — you need `TICK_SECRET`
>   again for §6, and Cloudflare will never show it to you again.
>
> **Verified live:** `GET /` 200 with `X-Robots-Tag`, `/api/health` 200,
> `robots.txt` disallow-all, and `POST /api/setup` **500** — meaning the vault
> is **not yet claimable** and the §4 race has not opened.
>
> **Next, in this order: §3 (bind D1), then §4 (claim the vault) IMMEDIATELY.**
> Binding D1 is what opens the race. Do not do §3 unless you can do §4 within
> the next minute. Then §6 pinger, §7 domain, §8 PWA.

This is a one-sitting runbook, in order. Read the whole thing before starting
rather than discovering a step out of order.

Three things in this list are **dashboard-only**, not CLI, for reasons that
won't change: pasting the pinger Worker (the Pages-scoped deploy token
cannot deploy Workers at all), attaching the custom domain (the token has no
DNS scope), and creating the D1 binding on the Pages project (Pages reads
its production bindings from the dashboard, not from `wrangler.toml`, which
only governs local `wrangler dev`). Everything else can go through the CLI.

## 0. Before you start

- `npx vitest run` — confirm the full suite is green locally.
- `npm run build` — confirms `public/_worker.js`, `public/app.js`,
  `public/sw.js` build clean.
- Have ready: a real password for the app (this is `/api/setup`'s
  `authToken`, not stored in this repo anywhere), and the values you'll use
  for `SESSION_SECRET` and `TICK_SECRET` (any long random string — generate
  with `node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"` if
  you don't already have one you prefer).

## 1. Create the D1 database

```
npx wrangler d1 create samuelos-db
```

This prints a `database_id`. You don't need to edit `wrangler.toml` with
it — the **production** binding is a dashboard step (§3).

Apply the schema to the real, remote database — note `--remote`, without it
this silently targets a local sqlite file instead. **Pass the UUID, not the
database name:**

```
npx wrangler d1 execute <database_id> --remote --file=schema.sql -y
```

**Why the UUID and not `samuelos-db`.** Passing the *name* makes wrangler
resolve it against `wrangler.toml`'s `[[d1_databases]]` block, where
`database_id = "local"` — so it builds a request to
`/d1/database/local/import` and fails with `Invalid property: databaseId =>
Invalid uuid [code: 7400]`, an error that names neither `wrangler.toml` nor
the real cause. This ran for real on 2026-08-14 and cost a round trip. An
earlier version of this runbook asserted that `database_id = "local"` is
"only ever read by local `wrangler dev`" — that is **false**, and this is
where it bites. Passing the UUID bypasses the config lookup entirely.

Confirm it worked: the output should report `num_tables: 5`.

## 2. Deploy the Pages project

Superseded: deploys now run only through `ship` (section 19), which builds,
deploys the preview branch, checks it, then deploys `main`.

If this is truly the first deployment and wrangler complains the project
doesn't exist yet, create it first, then re-run the deploy command above:

```
npx wrangler pages project create samuelos --production-branch main
```

The Pages deploy only uploads the `public/` directory it is pointed
at — not the whole repo — so `schema.sql`, `.dev.vars`, and everything else
outside `public/` stays off the public internet. Don't widen that directory
argument.

## 3. Bind D1 to the Pages project (dashboard)

Cloudflare Pages dashboard → your `samuelos` project → **Settings → Functions
→ D1 database bindings** → add a binding named exactly `DB` (matches
`env.DB` throughout `src/`) pointing at `samuelos-db`. Save, and trigger a
new deployment if the dashboard asks for one — a binding added after a
deploy doesn't retroactively apply to it.

**The binding name is `DB`. Ignore what `wrangler d1 create` suggests.** Its
output helpfully prints a `[[d1_databases]]` snippet with
`binding = "samuelos_db"` — derived from the database name, and wrong for
this app. Every `env.DB` in `src/` would be `undefined` against a binding
called `samuelos_db`, producing exactly the same 500s as having no binding
at all, so the symptom gives you no hint that the name is the problem.

**Do this before claiming the vault (§4), not after.** Without this
binding, `env.DB` is undefined server-side: `getVault(env.DB)` throws, and
both `GET /api/kdf` and `POST /api/setup` 500. First-run setup would fail
with a bare "Could not reach the server," which points at the wrong cause
entirely — the fix is this binding, not a network retry.

## 4. Claim the vault — do this immediately, before anything else

**This is the single most time-sensitive step in this whole runbook.**
Until `/api/setup` completes, the deployed app is an *unclaimed* vault: the
first `POST /api/setup` request wins, permanently, and there is no way to
undo a wrong claim short of clearing the `vault` table and starting over
(possible, see §9, but not something you want to need on day one). The
origin check (`checkOrigin`, `src/lib/http.js`) makes a claim from another
website impossible, but it does nothing to stop a human who simply has the
URL and loads it in a browser — and once this is deployed, the URL is
reachable by anyone who finds it, guesses it, or catches it in a Certificate
Transparency log.

So: the moment step 3's D1 binding goes live, open the site yourself and
complete first-run setup before doing anything else — before attaching the
custom domain, before configuring the pinger, before walking away from the
keyboard. This is the actual moment the unclaimed-vault race opens: before
the binding exists, the site can't complete setup at all (it 500s, per the
callout in §3), so there's nothing to race yet.

## 5. Set the Pages project's secrets

```
npx wrangler pages secret put SESSION_SECRET --project-name samuelos
npx wrangler pages secret put TICK_SECRET --project-name samuelos
npx wrangler pages secret put VAPID_PUBLIC_KEY --project-name samuelos
npx wrangler pages secret put VAPID_PRIVATE_KEY --project-name samuelos
npx wrangler pages secret put VAPID_SUBJECT --project-name samuelos
```

Generate the VAPID keypair locally first if you haven't: `npm run vapid`
(uses `scripts/generate-vapid.mjs`, zero dependencies) — it prints
`VAPID_PUBLIC_KEY` and the private JWK to paste in as `VAPID_PRIVATE_KEY`
(the whole printed line; it's JSON). `VAPID_SUBJECT` isn't generated — it's
a contact address the push services see if they need to reach you about
this endpoint, e.g. `mailto:you@example.com`.

**`TICK_SECRET` must be a Secret, not a Plaintext variable.** They behave
identically at runtime, which is exactly the trap: Soda City Cubing's
equivalent value was left as Plaintext, and the full value sat readable on
the dashboard's Variables page — later confirmed partially visible in an
unrelated screenshot. `wrangler pages secret put` always creates a Secret,
so using it (rather than typing the value into a Plaintext field in the
dashboard UI) sidesteps the mistake entirely. If you ever add or edit these
through the dashboard UI directly, double-check the type column says
"Secret," not "Plaintext," before moving on.

**Watch for a trailing newline.** Piping a value into `wrangler ... secret
put` from a file, `echo`, or a PowerShell pipeline can silently append a
`\r` or `\n` to the stored value, and an exact-match comparison (which is
exactly what `TICK_SECRET` gets, in `src/lib/hmac.js`'s `timingSafeEqualStr`)
then fails against an otherwise-correct value with no indication why. From
Git Bash, `printf` — not `echo` — keeps the value exact:

```
printf '%s' 'your-actual-secret-value' | npx wrangler pages secret put TICK_SECRET --project-name samuelos
```

If a tick ever starts 403ing with a signature you're sure is right, a
trailing newline on one side or the other is the first thing to suspect —
re-`printf`-pipe the secret on both the Pages project and the pinger Worker
(§6) and retest before looking anywhere else.

## 6. The pinger Worker — DONE 2026-08-22, and deployed from the CLI

**Superseded.** This section described a hand-paste into the dashboard because
the Pages-scoped token this repo automates with has no Workers scope. That is
still true of the token, but `npx wrangler login` grants `workers (write)`,
so the Worker is now deployed from source like everything else:

```
unset CLOUDFLARE_API_TOKEN     # takes precedence over OAuth and lacks the scope
cd cron-pinger   # then the Worker deploy command, run by Samuel only when the pinger changes
printf %s "$TICK_SECRET" | npx wrangler secret put TICK_SECRET
```

`cron-pinger/wrangler.toml` carries the `* * * * *` trigger and `APP_ORIGIN`
in `[vars]`; only `TICK_SECRET` is set out of band, because it is a secret.
Deploy output must show `schedule: * * * * *` — a Worker with the code up and
no trigger attached looks completely healthy and never runs.

Confirm with the heartbeat, never with the dashboard:

```
npx wrangler d1 execute <database_id> --remote -y --command   "SELECT datetime(last_tick_at/1000,'unixepoch'), last_result FROM debrief_state"
```

It should be seconds old. If `debrief_state` returns no row at all, no
authenticated tick has ever landed — check the secret matches the Pages
project's byte for byte before suspecting the cron.

The original dashboard walkthrough follows, still valid as a fallback.

## 14. Phase 5a migration (tempmail) — Not yet deployed

Additive only. Three tables and two indexes; `records` is not touched.

**This section previously hand-typed the `CREATE TABLE` statements below,
and they drifted out of sync with `schema.sql`** after Task 6b's mid-build
redesign added a required `expires_at` column to `tm_addresses` and renamed
`tm_settings.retention_days` to `default_expiry_hours`. Running the old
hand-typed statements against live D1 would have created tables that don't
match what the shipped code (`schema.sql`, `src/db/tempmail.js`) actually
expects — every address creation and every sweep would have thrown `no such
column`. Fixed by moving to the same `--file=` pattern §13's Phase 4
migration already uses, from a real, checked-in migration file
(`migrations/2026-09-02-tempmail.sql`) rather than typing SQL into this
document a second time. That file is a byte-for-byte copy of `schema.sql`'s
Phase 5a block — see its own header comment for why it can't just be
`--file=schema.sql` (schema.sql `CREATE TABLE`s the whole app with no `IF NOT
EXISTS`, so re-running it whole against a database that already has
`vault`/`records`/etc. collides) and for the manual-sync obligation that
implies if `schema.sql`'s tm_* tables ever change again.

The trap: `wrangler d1 execute samuelos-db …` resolves the database by NAME
against `wrangler.toml`, whose `database_id` is still the placeholder
`"local"`, and dies on `Invalid uuid [code: 7400]`. Pass the real UUID
instead — it is in `SamuelOS/DASHBOARD-PASTE.txt` (gitignored).

**Apply to the remote database:**

```bash
npx wrangler d1 execute <database_id> --remote --file=migrations/2026-09-02-tempmail.sql -y
```

Verify before deploying:

```bash
npx wrangler d1 execute <database_id> --remote --command "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('tm_addresses','tm_messages','tm_settings')"
```

The migration is **additive** — three new tables, no change to existing tables
— so a bad deploy cannot cost data. Rollback is `DROP TABLE tm_messages;
DROP TABLE tm_settings; DROP TABLE tm_addresses;` in that order (foreign key
order); the app degrades to "tempmail unavailable" and existing data is
unaffected.

**Do the same thing locally** before running `wrangler dev`, or tempmail
routes 500 behind a "can't reach the server" message:

```bash
npx wrangler d1 execute samuelos-db --local --file=migrations/2026-09-02-tempmail.sql
```

## 6b. Paste the pinger Worker (dashboard, the old way)

The Pages-scoped deploy token used above cannot deploy Workers — this step
genuinely cannot be scripted with the credentials this repo's automation
has. Cloudflare dashboard → Workers & Pages → **Create → Create Worker** →
name it (e.g. `samuelos-tick-pinger`) → in the editor, replace the
generated code with the full contents of `cron-pinger/src/index.js` in this
repo → **Deploy**.

Then, on that Worker's own page:

- **Settings → Variables and Secrets**:
  - `APP_ORIGIN` — Plaintext, e.g. `https://os.374585.xyz`. **No trailing
    slash.** See the callout below — this exact mistake cost real debugging
    time on a sibling project's relay.
  - `TICK_SECRET` — **Secret**, the identical value you set on the Pages
    project in step 5. Same trailing-newline caution applies here, doubly,
    because now there are two copies that both have to be exactly right.
- **Triggers → Cron Triggers → Add Cron Trigger**: `* * * * *` (every
  minute — matches `cron-pinger/wrangler.toml`'s reference copy, and
  matches `src/api/tick.js`'s assumption of roughly 1,440 ticks/day).

**If the Worker's summary page shows "No URLs enabled," that's normal, not
a problem.** URLs/routes govern *inbound* HTTP requests to a Worker; this
Worker never receives any — it only ever makes an *outbound* `fetch` to
`/api/tick` on a timer. Don't go looking for a missing route. What actually
matters is **Triggers → Cron Triggers** showing `* * * * *` — a Worker with
the code pasted in but no cron trigger attached looks completely healthy
and simply never runs, silently, forever. That specific failure mode is
exactly what took down Soda City Cubing's announcer for most of a day.

**Why `APP_ORIGIN` must have no trailing slash:** the pinger builds its
request URL as `${APP_ORIGIN}/api/tick`. A trailing slash on `APP_ORIGIN`
turns that into `.../xyz//api/tick` — a double slash, which does not equal
`/api/tick` under `src/index.js`'s exact-string route match. My Email lost
real hours to this exact class of bug on a different endpoint (`/ingest/`
instead of `/ingest`): the request still arrived, but missed the router's
exact match and fell through to the static-asset handler, which answered a
POST with a plain 405 that gave no hint the endpoint even existed. Set it
once, correctly, and it never comes up again — but it is worth typing
carefully the first time.

## 7. Attach the custom domain (dashboard, not CLI)

Cloudflare Pages dashboard → `samuelos` project → **Custom domains → Set up
a custom domain** → `os.374585.xyz`. The deploy token has no DNS scope, so
this cannot be automated from this repo either — same category of
limitation as step 6.

**Propagation is not instant.** For roughly the 15 minutes after a Pages
deploy (this one, and every one after it), the edge can still serve stale
content — expect on the order of 1 request in 20 to a brand-new route to
hit the previous build instead of the one you just shipped. If something
looks broken immediately after a deploy, wait rather than debug: reload a
few times a few minutes apart before concluding anything is actually wrong.
This applies to the custom domain going live, too — don't panic if
`os.374585.xyz` 404s or serves an old asset for the first few minutes.

## 8. Install the PWA and enable notifications

**iOS web push does not work in Safari's regular browser tab — at all.**
It requires the PWA be installed to the Home Screen first (Share → Add to
Home Screen), then opened from that home screen icon, then Settings →
Notifications → "Enable notifications" clicked from inside that installed
context. Skipping the install step doesn't produce an error; the
notification just silently never arrives, with nothing in the UI to say
why. This is an iOS platform requirement, not a SamuelOS bug — surfacing it
here so it isn't rediscovered by staring at a phone that never buzzes.

## 9. Password recovery

**There is no recovery code, and none is needed** — this is the direct,
intentional dividend of SamuelOS *not* being end-to-end encrypted (spec
§8: `docs/superpowers/specs/2026-08-10-samuelos-phase-1-design.md`). You own
the D1 database, so a forgotten password is fixed by clearing the vault row
and re-running first-run setup — the exact same claim flow as step 4, just
a second time:

```
npx wrangler d1 execute samuelos-db --remote --command "DELETE FROM vault WHERE id = 1"
```

Reload the site: it will show the first-run setup screen again (`GET
/api/kdf` reports `{setup: false}` once the vault row is gone), because
nothing else — not `records`, not `sessions`, not `debrief_state` — is
touched by this. Every task, habit, and setting you've ever saved is still
there once you set a new password.

**Do not later "harden" this away by adding a real recovery-code flow or by
encrypting the vault row.** It exists specifically *because* records are
stored as plaintext JSON rather than end-to-end encrypted (§2.3 /
§2.3a of the spec) — closing this escape hatch without understanding that
trade would just turn an ordinary forgotten-password afternoon back into a
real incident, for no security gain (see §10 below on why E2E wouldn't
have protected the password anyway).

Once you're back in, you may also want `POST /api/sessions/revoke-all`
(Settings → sign out everywhere) if you suspect anyone else had a live
session on another device.

## 10. The security posture, stated plainly

**Do not describe this app as more private than it is.** Records are
stored as plaintext JSON in D1 — the design deliberately dropped end-to-end
encryption (`docs/superpowers/specs/2026-08-10-samuelos-phase-1-design.md`
§8) because a mail inbox that can never be searched server-side was a
bigger permanent cost than the security this bought back, given that
whoever controls the Cloudflare account already controls the JavaScript
that would do any client-side encryption anyway.

Concretely:

- **The server can read everything.** Every task, habit, note, and (once
  Phase 5 lands) email is plaintext in D1, not a ciphertext blob.
- **Anyone with the app password can read everything**, from any device,
  same as any password-gated site.
- **Anyone with access to the Cloudflare account can read everything**,
  password or not — they can read the D1 tables directly.
- **A D1 leak is a real, complete data leak.** This is not a "worst case,
  low probability" caveat; it is the direct, accepted consequence of the
  §8 decision, and there is no second layer of encryption standing behind
  the password to soften it.

What this *does* protect against: a stranger who merely finds or guesses
the URL. Three-layer noindex (`<meta>`, `robots.txt`, and `X-Robots-Tag` set
**in the Worker** — see the readiness test in §11) plus TLS plus the
password gate covers that case well. It does not, and was never meant to,
cover a compromised Cloudflare account or a D1 export.

## 11. Verification checklist

Run every item below against the **live** origin, not `wrangler dev` — this
runbook (and everything before it) has only ever been checked against
local tests and a local dev server, never a real deployment.

- [ ] First-run setup completes and signs you in.
- [ ] Logging in from a second device (or a private window) with the same
      password works.
- [ ] A task or habit entry written on one device appears on the other
      after a sync pull (on load, on focus, or within the 5-minute timer).
- [ ] `curl -sI https://os.374585.xyz/ | grep -i x-robots-tag` shows
      `noindex, nofollow, noarchive` — confirms the header the readiness
      test (`tests/server/deploy-readiness.test.js`) only pins locally is
      actually present in production, not silently dropped by whatever
      served the response.
- [ ] `curl -s -o /dev/null -w '%{http_code}\n' -X POST
      https://os.374585.xyz/api/tick` returns `403` — an unsigned request
      must be rejected, exactly like it is in
      `tests/server/tick.test.js`.
- [ ] After installing the PWA to the home screen (§8) and enabling
      notifications: a real 9 AM push arrives on the phone, and its counts
      ("N overdue · N due today · N habits left") match what the app itself
      shows for that day — not a placeholder, the actual composed numbers.

Nothing above can be verified from this repo's automated test suite or from
a local dev server — they exercise the same code paths, but "the same code,
run somewhere else" is exactly the gap a runbook exists to close.

---

## 12. Phase 3 migration (Calendar) — DONE 2026-08-20

`schema.sql` is only ever applied to a **new** database (§1). An existing
one needs each later phase's tables added explicitly, and Phase 3 adds one:
`calendar_feeds`, which holds the subscribed `.ics` feed and its parsed
events. It is plaintext and it is a table rather than a record because the
Worker itself has to read the URL to fetch it, and `records.body` is opaque
to the server everywhere except `src/debrief.js`.

**The trap.** `wrangler d1 execute samuelos-db …` resolves the database by
NAME against `wrangler.toml`, whose `database_id` is still the placeholder
`"local"`, and dies on `Invalid uuid [code: 7400]`. Pass the real UUID
instead — it is in `SamuelOS/DASHBOARD-PASTE.txt` (gitignored).

```bash
npx wrangler d1 execute <the-real-uuid> --remote --command "CREATE TABLE calendar_feeds (id TEXT PRIMARY KEY, url TEXT NOT NULL, label TEXT NOT NULL DEFAULT 'Subscribed', etag TEXT, last_modified TEXT, events_json TEXT NOT NULL DEFAULT '[]', unsupported_json TEXT NOT NULL DEFAULT '[]', expanded_from TEXT, expanded_to TEXT, event_count INTEGER NOT NULL DEFAULT 0, skipped_count INTEGER NOT NULL DEFAULT 0, last_attempt_at INTEGER, last_success_at INTEGER, last_error TEXT, created_at INTEGER NOT NULL)"
```

Verify before deploying:

```bash
npx wrangler d1 execute <the-real-uuid> --remote --command "SELECT name FROM sqlite_master WHERE type='table' AND name='calendar_feeds'"
```

The migration is **additive** — a new table, no change to `records`, no
change to any existing column — so a bad deploy cannot cost data. Rollback
is `DROP TABLE calendar_feeds`; the app degrades to "no calendar
subscribed" and own events keep working, because they are records and never
touched this table.

**Do the same thing locally** before running `wrangler dev`, or
`GET /api/calendar-feed` 500s behind a "can't reach the server" message in
Settings:

```bash
npx wrangler d1 execute samuelos-db --local --command "CREATE TABLE IF NOT EXISTS calendar_feeds (...)"
```

### Phase 3 additions to the §11 checklist

- [ ] The dashboard shows **three** cards: Habits, Tasks, Calendar.
- [ ] The `CA` dock tile opens the Calendar overlay (it is no longer a
      dim placeholder).
- [ ] `curl -s -o /dev/null -w '%{http_code}\n' https://samuelos.pages.dev/api/calendar-feed`
      returns `401` — the feed routes are session-gated and deliberately
      absent from `OPEN_PATHS`.
- [ ] Settings shows a **Subscribed calendar** section reading "No calendar
      subscribed." — if it reads "Can't reach the server to check the
      calendar", the migration above did not land.
- [ ] After pasting a real feed URL: the event count is non-zero and
      "last updated" is a real timestamp, not "never successfully fetched".

## 13. Phase 4 migration (reminders) — DONE 2026-08-21

Additive only. One table and one index; `records` is not touched (verified
still at 76 rows after).

```
npx wrangler d1 execute <database_id> --remote --file=migrations/2026-08-21-reminders.sql -y
```

**Pass the UUID, not `samuelos-db`** — same trap §12 records: the name makes
wrangler resolve it against `wrangler.toml` and fail with `Invalid uuid`.

**Apply it `--local` too.** The local D1 store predates the change, so
`wrangler dev` 500s on anything touching `reminders_sent` until you do. Phase 3
lost real time to exactly this and read it as a bug in the app.

```sql
CREATE TABLE reminders_sent (
  key      TEXT    PRIMARY KEY,
  fire_at  INTEGER NOT NULL,
  sent_at  INTEGER NOT NULL
);
CREATE INDEX idx_reminders_sent_fire ON reminders_sent(fire_at);
```

### The pinger WAS the thing standing between reminders and the phone

**Resolved 2026-08-22 — see section 6.** Kept below for the reasoning.


§6 was never done, so `POST /api/tick` has never fired in production. That
meant no 9 AM brief. It now also means **no reminders at all** — they are
computed and delivered by the same minute tick.

The Cloudflare token in `Berry Hill Farm/.env` has **no Workers scope**
(verified 2026-08-21: `GET /accounts/:id/workers/scripts` → `Authentication
error`), so the pinger cannot be deployed with it. Two ways forward:

- `npx wrangler login` once, in this repo, then `cd cron-pinger && npx wrangler
  deploy` — `cron-pinger/wrangler.toml` already carries the `* * * * *`
  trigger. **`unset CLOUDFLARE_API_TOKEN` first**: it takes precedence over the
  OAuth grant and lacks the scope.
- Or the dashboard steps in §6, which still work.

Either way, the only proof that counts is the heartbeat:

```
npx wrangler d1 execute <database_id> --remote --command "SELECT last_tick_at, last_result FROM debrief_state" -y
```

A Worker with the code deployed and no cron trigger attached looks completely
healthy and never runs.

## 15. Temp Mail cutover (Phase 5a)

**Superseded 2026-12-29:** both inbound relays named in sections 15 and 16 were
replaced by one Worker, `lifeos-mail-relay`. See section 15a.

1. Set a fresh `INGEST_SECRET` as a SamuelOS secret:
   `npx wrangler pages secret put INGEST_SECRET --project-name samuelos`
2. Set `MAIL_DOMAIN=374585.xyz` as a SamuelOS secret (or plain var, matching
   how `PUBLIC_ORIGIN` is set) alongside it.
3. In the Cloudflare dashboard, open **`freehold-relay-876b028f6c2d`** (the
   Worker that has always fed Tempmail, despite its old Freehold name). Set
   `INGEST_URL` to `https://samuelos.pages.dev/ingest` (no trailing slash)
   until `os.374585.xyz` is attached to SamuelOS, and set `INGEST_SECRET` to
   the value from step 1. Its source must send `x-mail-timestamp`,
   `x-mail-signature`, `x-mail-from`, and `x-mail-to` headers; the old
   `x-freehold-*` names are rejected by SamuelOS. Deploy the Worker for the
   change to take effect.
4. In Email Routing for `374585.xyz`, first enable **Email Routing** itself.
   The catch-all can look correct while the service is off; then Cloudflare
   does not receive mail for the domain at all.
5. Enable the catch-all rule and select **Send to a Worker** ->
   `freehold-relay-876b028f6c2d`. A disabled catch-all whose action is
   **Drop** silently discards every temp-mail message.
6. Verify before relying on a real inbound message: run
   `npm run verify:tempmail` against the LIVE deployment
   (`BASE_URL=https://samuelos.pages.dev INGEST_SECRET=<value from step 1> npm run verify:tempmail`).
7. Send a real test email to any `@374585.xyz` address and confirm it
   appears in the Temp Mail dock app within a few seconds.
8. Only after step 7 succeeds: decommission the standalone
   `tempmail.374585.xyz` Pages project and its D1 database. This is
   Samuel's call, not an automated step -- do not do this as part of a
   build.

## 15a. Inbound mail relay

`mail-relay/` is the one Worker behind the Email Routing catch-all of both
`374585.xyz` (temp mail, `/ingest`) and `samuelevans.me` (personal mail,
`/ingest/mail`). It picks the endpoint from the recipient's domain. CI does not
deploy it: `ship mail-relay`.

Changing a secret without losing mail (`INGEST_SECRET` here, the same steps
work for `MAIL_INGEST_SECRET`):

1. Set the new value as the Pages secret `INGEST_SECRET_NEXT`, then redeploy
   LifeOS. Pages secrets only apply to new deployments.
2. Set the same value as `INGEST_SECRET` on `lifeos-mail-relay`. Check mail
   arrives.
3. Set it as the Pages secret `INGEST_SECRET`, delete `INGEST_SECRET_NEXT`, and
   redeploy LifeOS.

## 16. Phase 5b migration (My Email) and cutover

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

## 17. Daily debrief notification lifecycle

Apply this additive migration before deploying the daily-debrief update. It
adds one bookkeeping column only; it does not touch reminders, habits, or any
existing notification settings.

```bash
npx wrangler d1 execute <database_id> --remote --file=migrations/2026-09-11-debrief-notification-lifecycle.sql -y
```

Apply the same file locally before testing a tick with `wrangler dev`:

```bash
npx wrangler d1 execute samuelos-db --local --file=migrations/2026-09-11-debrief-notification-lifecycle.sql
```

## 18. Connected Gmail and Outlook accounts

This is separate from SamuelOS's own `samuelevans.me` Mail transport. It uses
Google and Microsoft sign-in, not mailbox passwords. No account can be added
until its provider app is registered and its credentials are configured.

1. Apply the additive `migrations/2026-09-23-mail-connected-accounts.sql` to
   the existing production D1 database. Use its **UUID**, not its name:
   `npx wrangler d1 execute <database_id> --remote --file=migrations/2026-09-23-mail-connected-accounts.sql -y`.
   For local development use `samuelos-db --local` instead.
2. Set `PUBLIC_ORIGIN` to the HTTPS origin you will actually open for sign-in.
   Register its exact callback URL, `<PUBLIC_ORIGIN>/api/mail/accounts/callback`,
   in **both** provider apps. The origin, scheme, and path must match.
3. In Google Cloud, create an OAuth web application, enable Gmail API, and
   configure its consent screen and authorized redirect URI. Give the app the
   Gmail modify and send scopes. A Google consent app left in Testing mode can
   lose its refresh token after seven days; external/public use may require
   Google's restricted-scope verification. Do not put client credentials in
   the repository.
4. In Microsoft Entra, register an app that accepts personal Microsoft
   accounts (and work/school accounts if wanted). Add the same web redirect
   URI and delegated `User.Read`, `Mail.ReadWrite`, `Mail.Send`, and
   `offline_access` permissions. Create a client secret. Microsoft only lets
   an account that belongs to a directory register apps; a personal account
   gets one by creating an Azure account first. Until the two Microsoft
   secrets are set, Settings says Outlook sign-in isn't set up.
5. Set Pages **secrets** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, and
   `MAIL_OAUTH_ENC_KEY`. The last must be a random 32-byte base64url value;
   generate locally with `node -e "console.log(crypto.randomBytes(32).toString('base64url'))"`
   and save it outside the repo. Never rotate that key without re-encrypting
   stored tokens, or all connected accounts will need to sign in again.
6. Redeploy Pages, then open SamuelOS Settings → Connected accounts and
   complete each provider sign-in yourself. The sign-in must return to the
   same browser session that started it.

The current first cut shows each provider's Inbox and Sent, an All inboxes
view, full conversations, HTML bodies, and downloads of files up to 10 MB.
It can mark read/unread, archive, move to Trash, and send plain-text mail or
replies through the selected account. The lists are limited to the last 30
days; a last-seen inbox is held in memory while the app stays open and
refreshed every 45 seconds while visible. Connected accounts do **not** yet
feed SamuelOS's Mail badge, search, or the MCP connector. Gmail's unread new
mail does send phone push notifications through the existing Mail subscription.
Connected accounts do not yet support outgoing attachments, scheduled send, or custom
folders. The All inboxes view loads the first page of each source. Reconnecting
the same Gmail or Outlook account updates its existing entry even when the email
address differs in letter case. If a provider rejects an account's sign-in, Mail
and Settings show **Sign in again from Settings** and block sending from that
account until it is reconnected; other accounts and LifeOS mail remain usable.

For Gmail phone alerts, apply the additive
`migrations/2026-09-25-mail-gmail-history.sql` to the live D1 database by UUID
before deploying this version. The already-deployed minute pinger must reach
`/api/tick`; check `debrief_state.last_tick_at` rather than assuming the Worker
is healthy. The first tick for an existing Gmail account sets its history
baseline without notifying older messages. On the phone, install SamuelOS to
the home screen, enable notifications in Settings, and leave Mail notifications
on. A live phone delivery test is still required.

Before a production update, record the current Pages deployment ID for
rollback. Rolling back the Pages deployment leaves the connected-account tables
and additive history cursor column intact and preserves tokens. Do **not** drop them
while an account is connected. Confirm the migration before deploying the
new Worker; otherwise `/api/mail/accounts` will return 500.

## Burned Temp Mail addresses

Apply `migrations/2026-10-05-tempmail-burned-addresses.sql` before deploying
code that references `tm_burned_addresses`. The additive table and deletion
trigger may stay in place after a Pages rollback. Burns made before this
migration left no address-name history to backfill.

## 19. Deploying through `ship` (2026-12-11)

Production deploys go through `ship ~/codebase/SamuelOS` on the dispatcher VM
only (`ship.json`, checks in `launch-checks.mjs`). It runs the tests, builds,
deploys the `preview` branch, launch-checks it, then deploys `main` and rolls
back automatically if production fails its check.

- The preview environment is bound to its own D1, `samuelos-preview`
  (73654365-e524-401e-9cd0-7c97e1634944), never to `samuelos-db`. The checks
  sign in there with the password in `~/.config/samuelos/preview-password`
  (VM only), add a test task, read it back on a second device, then
  tombstone it. The preview has only throwaway `INGEST_SECRET` and
  `MAIL_INGEST_SECRET` values and no R2, so mail, push and the tick do not run
  there.
- The build step runs `scripts/schema-check.mjs`, which compares `schema.sql`
  with both live databases and stops the ship on any missing table, column or
  index.
- The pinger Worker (`cron-pinger/`) is listed in `other_units`; it is checked
  through the `/api/health` heartbeat (`lastTickAt` and `deliveredOk`). The
  MCP connector Worker ships separately: `ship ~/codebase/SamuelOS/mcp`.
- Apply each new migration to both databases before shipping code that needs
  it. `wrangler.toml` names `samuelos-db` with id `local`, so run remote D1
  commands from outside the repo folder.
- Applied 2026-12-11 to both: `2026-12-11-records-type-index.sql` (the tick's
  per-minute reminder reads were full scans) and `2026-12-11-login-failures.sql`
  (the login guessing limit; without it every login answers 500).
- Applied 2026-12-11 to both: `2026-12-11-delivery-health.sql` (push and
  scheduled-mail failures behind `deliveredOk`), `2026-12-11-send-limits.sql`
  (index for the send cooldown and daily cap) and
  `2026-12-11-session-devices.sql` (device name and last seen in Active
  sessions).
- Applied 2026-12-28 to both: `2026-12-28-mail-bcc.sql` (Bcc on outbound
  mail, stored so scheduled and retried sends still include it).
