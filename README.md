# SamuelOS

A private, single-user dashboard and personal OS webapp, meant to run at
`os.374585.xyz`: Habits, Tasks, backup/restore, and a 9 AM morning debrief
push, with a dock reserved for the phases that follow (Notes, Calendar,
Temp Mail, a cubing timer). Phase 1 is the spine — one dashboard, one
generic `records` table, and the sync/auth/push machinery every later phase
builds on, rather than a single-purpose tasks app.

Local-first: IndexedDB in the browser is the source of truth, mutations
write and render instantly, and a durable outbox drains to the server when
online. The server is a Cloudflare Pages Worker (advanced mode) plus D1;
there is no build step beyond bundling, and **zero runtime dependencies** —
nothing in `public/app.js`, `public/sw.js`, or `public/_worker.js` is
fetched from a CDN or `npm install`ed into the shipped bundle.

**This project has never been deployed.** Everything below describes how it
runs locally today. Going live — and the several steps that are the owner's
alone to run — is `docs/DEPLOY.md`'s job, not this file's.

## Running it locally

Requires Node ≥22.

```
npm install
cp .dev.vars.example .dev.vars   # fill in real values -- .dev.vars is gitignored
npm run build
npm run dev                       # wrangler dev
```

`npm run vapid` (`scripts/generate-vapid.mjs`) generates a fresh VAPID
keypair for `.dev.vars`'s `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` if you don't
already have one — needed only to test the push flow locally, not to run
the rest of the app.

### Tests

```
npx vitest run
```

Two Vitest projects (`vitest.config.js`): **server** runs against
`@cloudflare/vitest-pool-workers` (real D1, real Workers runtime
semantics), **client** runs on plain Node with no DOM environment — this
codebase's UI is verified by screenshot
(`node scripts/shot.mjs "/path" out.png`, see that script's own comments),
not jsdom.

## What's here

```
src/          server -- bundled to public/_worker.js
client/       browser + service worker -- bundled to public/app.js, public/sw.js
shared/       imported by both bundles (last-write-wins merge logic)
public/       static assets; app.js/sw.js/_worker.js are generated, never hand-edited
cron-pinger/  a separate Worker, pasted into the dashboard by hand -- see docs/DEPLOY.md
scripts/      VAPID keygen, icon generation, the screenshot helper, sync verification
tests/        server/ (Workers pool) and client/ (plain Node) suites
docs/         PROGRESS.md (build log) and DEPLOY.md (the go-live runbook)
```

`schema.sql` is the whole D1 schema: `vault` (one row, the password), the
generic `records` table every record type shares, `sessions`,
`push_subscriptions`, and `debrief_state` (the 9 AM schedule, duplicated out
of the encrypted-in-spirit settings record so the cron tick can read it
without deserializing anything).

## Why there's a separate `cron-pinger/`

Cloudflare Pages projects cannot have cron triggers — only standalone
Workers can. So the 9 AM debrief has no scheduler of its own inside this
repo's main deploy: `cron-pinger/` is a second, tiny Worker (HMAC-signs a
timestamped body, POSTs it to `/api/tick` once a minute) that is pasted into
the Cloudflare dashboard by hand rather than deployed by `wrangler`, because
the Pages-scoped token used for the rest of this repo cannot deploy Workers
at all. Full steps, including why, are in `docs/DEPLOY.md`.

## The security posture, stated plainly

**Records are stored as plaintext JSON, not end-to-end encrypted.** That
was a deliberate, reconsidered decision (rationale in
`docs/superpowers/specs/2026-08-10-samuelos-phase-1-design.md`, §8): a
future mail inbox (Phase 5) that could never be searched server-side was
judged a bigger permanent cost than the security E2E would have bought
back, especially since whoever controls the Cloudflare account already
controls the JavaScript that would do any client-side encryption anyway.

What that means concretely:

- **The server can read everything** — every task, habit, and note is
  plaintext in D1, not a ciphertext blob only the browser can open.
- **Anyone with the app password can read everything**, from any device.
- **Anyone with access to the Cloudflare account can read everything**,
  password or not, by reading the D1 tables directly.
- **A database leak is a real, complete data leak** — not a worst-case
  caveat, but the direct, accepted consequence of not encrypting end to
  end.

What this app's password, 90-day session cookie, three-layer noindex
(`<meta>`, `robots.txt`, and `X-Robots-Tag` — set **in the Worker**, since
Cloudflare Pages advanced mode ignores a `public/_headers` file for assets
served through `env.ASSETS.fetch`), and TLS actually protect against: a
stranger who merely finds or guesses the URL. That's a real, useful
guarantee — it is just a different, narrower one than "nobody but you can
ever read this data," and this file says so rather than implying otherwise.

The direct dividend of that trade-off: **there is no recovery code, and
none is needed.** A forgotten password is fixed by clearing the vault row
and re-running first-run setup — every task, habit, and setting is
untouched, because nothing about them depends on the password at all. The
exact command is in `docs/DEPLOY.md`.

## Design decisions worth knowing before touching the code

- **`body` (the JSON in every `records` row) is opaque to the server**,
  with exactly one documented exception: `src/debrief.js`, which composes
  the 9 AM push text. Nothing else server-side queries inside a record —
  no `json_extract` in a `WHERE` clause, no server-side search. This is
  what keeps a later end-to-end-encryption retrofit a two-file change
  instead of a rewrite (§2.3a of the design doc); don't let a future route
  start reaching into bodies without reading that section first.
- **Origin and session checks are gated centrally in `src/index.js`'s
  router**, not per-handler — a lesson from an earlier build in this
  project family where a per-handler check got missed on exactly one
  route. Every new route inherits both gates by construction. The session
  gate applies only to `path.startsWith("/api/")`; the static shell itself
  is intentionally reachable without a session, or the login screen could
  never load in the first place (see `tests/server/deploy-readiness.test.js`
  for the regression this pins).
- **Conflict resolution is last-write-wins per record**, on `updated_at`
  with `device_id` as a deterministic tiebreak — correct-enough for one
  owner editing one device at a time, not a CRDT, and not meant to be.
