# SamuelOS Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the SamuelOS spine — a private, password-gated, local-first PWA at `os.374585.xyz` with Habits, Tasks, Settings, backup/restore, and a 9 AM debrief push.

**Architecture:** Cloudflare Pages in advanced mode (`src/` bundled by esbuild to `public/_worker.js`) over D1. Local-first: IndexedDB is the source of truth in the browser, mutations write locally and instantly, then sync to D1 as plaintext JSON records with last-write-wins. Client source lives in `client/` and is bundled to `public/app.js` and `public/sw.js`, so the service worker is a classic script with no module-worker support question on iOS.

**Tech Stack:** Cloudflare Pages + D1 + Workers (cron pinger), vanilla ES modules bundled with esbuild, WebCrypto PBKDF2 for server-side password hashing, IndexedDB, RFC 8291 web push, vitest + `@cloudflare/vitest-pool-workers`.

> **Amended 2026-08-11.** Tasks 1–5 were built and reviewed under the original end-to-end-encrypted design and are unaffected — they are pure date/logic modules. **E2E was then dropped** (spec §8 records the full reasoning). Tasks 6 onward below are the rewritten versions. If you are reading a task numbered 6+ that mentions a DEK, wrapped keys, a recovery code, or ciphertext, you are reading a stale copy.

**Spec:** `docs/superpowers/specs/2026-08-10-samuelos-phase-1-design.md` — read it before Task 1.

## Global Constraints

Every task's requirements implicitly include this section.

- **Zero runtime dependencies in the browser.** No framework, no library. `devDependencies` only.
- **No external font, script, stylesheet, image, or data request, ever.** Everything self-hosted. A service worker `fetch()` to a cross-origin URL is blocked by CSP `connect-src` regardless of `script-src` — this broke CubingClubs for months.
- **Dark only.** Console tokens: ground `#101312`, panel `#181c1a`, line `#2a302c`, ink `#d6dbd2`, dim `#7d857c`, ok `#8fd460`, bad `#ff6b57`, warn `#ffb454`. Mono for all data, system sans for prose.
- **The UI must not look AI-generated.** No centered-hero clichés, no convergent-default fonts as identity, no generic three-column filler.
- **D1 binds a maximum of 100 parameters per statement.** Every batch write chunks. Local SQLite will not catch a violation; production will.
- **The last-write-wins rule has exactly one implementation**, `shared/merge.js`, imported by both bundles. Never write a second copy.
- **Civil dates, never timestamps, for all date logic.** Due dates, scheduled dates, habit entry dates and repeat rules are `YYYY-MM-DD` strings manipulated as strings/integers. No `Date` arithmetic in local time anywhere in `repeat.js`, `streak.js` or `sort-tasks.js`. This is what keeps DST out of the streak engine.
- **No end-to-end encryption** (decided 2026-08-11, reversing the original design — spec §8). Records are plaintext JSON in a `body` column. The password is hashed **server-side** with PBKDF2-SHA256 at 600k iterations.
- **The record `body` is OPAQUE to the server.** Server code stores and returns whole records; it never queries inside a body — no `json_extract` in a `WHERE`, no server-side filtering or search on contents. **Exactly one documented exception:** the debrief composer (`src/debrief.js`). This is what keeps a future E2E retrofit to two serialization points instead of a rewrite (spec §2.3a).
- **Never add AI co-author trailers to commits.**
- **Never commit a bracketed placeholder** (`<hash>`, `[fix-sha]`) where a commit SHA belongs. Write the real SHA or omit the line. Three tasks have already needed fix rounds for this.
- Node `>=22`. `compatibility_date = "2026-06-01"`.
- Keep `docs/PROGRESS.md` updated at the end of every task.

## File Structure

```
SamuelOS/
  wrangler.toml                 Pages advanced-mode config, D1 binding DB
  package.json                  scripts: dev, test, build, deploy:pages, vapid
  vitest.config.js              two projects: "server" (workers pool), "client" (node)
  schema.sql                    vault, records, sessions, push_subscriptions, debrief_state
  .dev.vars                     gitignored local secrets
  src/                          SERVER — bundled to public/_worker.js
    index.js                    router + noindex headers + static fallthrough
    lib/http.js                 json(), readJson(), HttpError, checkOrigin()
    lib/session.js              cookie sessions
    lib/hmac.js                 tick signature verification
    lib/webpush.js              vendored RFC 8291 sender
    db/vault.js                 vault row read/create/update; password hashing
    db/records.js               sync upsert with LWW + 100-param chunking
    db/sessions.js              session create/verify/revoke/list
    db/push.js                  subscription storage
    db/debrief.js               debrief_state read/write
    debrief.js                  composes the notification text from records
                                  — THE ONLY server code that reads inside a body
    api/setup.js                POST /api/setup
    api/auth.js                 POST /api/login|logout|password, GET /api/sessions
    api/sync.js                 GET|POST /api/sync
    api/settings.js             GET|POST /api/debrief-settings
    api/push.js                 POST /api/push/subscribe
    api/tick.js                 POST /api/tick  (HMAC, NOT session-gated)
  shared/                       imported by BOTH bundles
    merge.js                    PURE last-write-wins resolution
  client/                       CLIENT — bundled to public/app.js and public/sw.js
    main.js                     app entry: boot, unlock, route
    sw.js                       service worker entry
    core/idb.js                 IndexedDB wrapper
    core/store.js               local-first read/write + durable outbox
    core/sync.js                pull/push engine with backoff
    core/repeat.js              PURE next-occurrence engine
    core/streak.js              PURE streak engine
    core/sort-tasks.js          PURE five-section ordering
    core/civil.js               PURE civil-date helpers (the only place Date is touched)
    ui/login.js                 first-run setup + login screen
    ui/shell.js                 greeting, column grid, dock
    ui/habits.js                habits card
    ui/tasks.js                 tasks card
    ui/settings.js              settings screen
    ui/backup.js                export/import
  public/
    index.html  app.css  manifest.webmanifest  icons/
    app.js  sw.js  _worker.js   GENERATED by esbuild — never edit
  cron-pinger/                  separate Worker, dashboard-pasted
  scripts/
    generate-vapid.mjs  shot.mjs  make-icons.mjs
  tests/
    server/setup.js  server/*.test.js
    client/setup.js  client/*.test.js
```

**Why `client/` is bundled rather than served as modules:** the service worker is a classic script, so it cannot use `import`. Bundling to an IIFE sidesteps the iOS 16.4+ module-service-worker requirement entirely while keeping the source decomposed.

**Why `src/debrief.js` imports from `client/core/`:** the notification is composed from the same `sort-tasks` and `streak` logic the UI uses. Those modules are pure and side-effect-free, esbuild bundles them into the Worker, and duplicating them server-side would guarantee the two drift. It is the same reasoning as `shared/merge.js`.

---

### Task 1: Scaffold, schema, and a health endpoint

**Files:**
- Create: `package.json`, `wrangler.toml`, `vitest.config.js`, `schema.sql`, `.dev.vars.example`, `src/index.js`, `src/lib/http.js`, `docs/PROGRESS.md`
- Create: `tests/server/setup.js`, `tests/client/setup.js`, `tests/server/health.test.js`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: nothing.
- Produces: `json(data, status?, headers?)`, `readJson(request, maxBytes?)`, `HttpError(status, message)`, `checkOrigin(request)` from `src/lib/http.js`. The D1 binding is `DB`. `GET /api/health` returns `{ ok: true }`.

- [ ] **Step 1: Write the failing test**

`tests/server/health.test.js`:

```js
import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import worker from "../../src/index.js";

async function call(path, init) {
  const request = new Request(`https://os.test${path}`, init);
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe("health", () => {
  it("returns ok", async () => {
    const res = await call("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("noindexes every response", async () => {
    const res = await call("/api/health");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  });

  it("404s an unknown api path as json, not html", async () => {
    const res = await call("/api/nope");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("has the schema applied", async () => {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM records").first();
    expect(row.n).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server`
Expected: FAIL — cannot resolve `../../src/index.js`.

- [ ] **Step 3: Write the scaffold**

`package.json`:

```json
{
  "name": "samuelos",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22" },
  "scripts": {
    "dev": "wrangler dev",
    "test": "vitest run",
    "build:worker": "esbuild src/index.js --bundle --format=esm --outfile=public/_worker.js",
    "build:app": "esbuild client/main.js --bundle --format=iife --outfile=public/app.js",
    "build:sw": "esbuild client/sw.js --bundle --format=iife --outfile=public/sw.js",
    "build": "npm run build:worker && npm run build:app && npm run build:sw",
    "deploy:pages": "npm run build && wrangler pages deploy public --project-name samuelos --branch main --commit-dirty=true",
    "vapid": "node scripts/generate-vapid.mjs"
  },
  "devDependencies": {
    "@cloudflare/vitest-pool-workers": "^0.18.0",
    "esbuild": "^0.25.0",
    "fake-indexeddb": "^6.0.0",
    "vitest": "^4.1.9",
    "wrangler": "^4.107.0"
  }
}
```

`wrangler.toml`:

```toml
name = "samuelos"
main = "src/index.js"
compatibility_date = "2026-06-01"

[assets]
directory = "./public"
binding = "ASSETS"

[[d1_databases]]
binding = "DB"
database_name = "samuelos-db"
database_id = "local"
```

`schema.sql` — copy the five `CREATE TABLE` statements and the index from spec §2.4 verbatim, including `debrief_state`'s plaintext `debrief_time`, `debrief_enabled` and `timezone` columns.

`vitest.config.js`:

```js
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.toml" },
            miniflare: {
              bindings: {
                SESSION_SECRET: "test-session-secret",
                TICK_SECRET: "test-tick-secret",
                PUBLIC_ORIGIN: "https://os.test",
                VAPID_PUBLIC_KEY: "test-vapid-public",
                VAPID_PRIVATE_KEY: "{}",
                VAPID_SUBJECT: "mailto:push@os.test",
              },
            },
          }),
        ],
        test: {
          name: "server",
          include: ["tests/server/**/*.test.js"],
          setupFiles: ["./tests/server/setup.js"],
        },
      },
      {
        test: {
          name: "client",
          include: ["tests/client/**/*.test.js"],
          environment: "node",
          setupFiles: ["./tests/client/setup.js"],
        },
      },
    ],
  },
});
```

`tests/server/setup.js` — **must use Vite's `?raw` import, never `node:fs`.** Setup files run inside the workerd sandbox with no host disk access:

```js
import { env } from "cloudflare:test";
import { beforeAll } from "vitest";
import sql from "../../schema.sql?raw";

beforeAll(async () => {
  for (const stmt of sql.split(";")) {
    const trimmed = stmt.trim();
    if (trimmed) await env.DB.prepare(trimmed).run();
  }
});
```

`tests/client/setup.js`:

```js
import "fake-indexeddb/auto";
```

`src/lib/http.js`:

```js
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers });
}

export async function readJson(request, maxBytes = 1024 * 1024) {
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, "payload too large");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid json");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new HttpError(400, "invalid json");
  }
  return data;
}

export function checkOrigin(request) {
  const origin = request.headers.get("origin");
  return !!origin && origin === new URL(request.url).origin;
}
```

`src/index.js`:

```js
import { json, HttpError } from "./lib/http.js";

const NOINDEX = "noindex, nofollow, noarchive";

function withHeaders(response) {
  const r = new Response(response.body, response);
  r.headers.set("X-Robots-Tag", NOINDEX);
  r.headers.set("X-Content-Type-Options", "nosniff");
  r.headers.set("Referrer-Policy", "no-referrer");
  return r;
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/api/health") return json({ ok: true });

  if (path.startsWith("/api/")) throw new HttpError(404, "not found");

  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return withHeaders(await route(request, env, ctx));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof HttpError ? err.message : "internal error";
      if (status === 500) console.error("unhandled", err);
      return withHeaders(json({ error: message }, status));
    }
  },
};
```

**Note the trailing-slash strip.** My Email shipped a bug where the relay POSTed to `/ingest/` and hit the asset fallback as a 405. Routes are slash-tolerant here from day one.

`docs/PROGRESS.md` — create with a "Build log" heading and a Task 1 entry.

Append to `.gitignore`: `.dev.vars`, `public/_worker.js`, `public/app.js`, `public/sw.js`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project server`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: scaffold SamuelOS with schema, router and health endpoint"
```

---

### Task 2: Civil-date helpers

Every later date decision depends on this module, and it is the only file permitted to touch `Date` for calendar math.

**Files:**
- Create: `client/core/civil.js`
- Test: `tests/client/civil.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `todayCivil(now: Date, timezone: string, dayBoundary: string): string` — the `YYYY-MM-DD` civil day that `now` belongs to, respecting a non-midnight boundary such as `"03:00"`.
  - `addDays(iso: string, n: number): string`
  - `diffDays(aIso: string, bIso: string): number` — `a - b` in whole days.
  - `weekdayOf(iso: string): number` — 0=Sunday .. 6=Saturday.
  - `daysInMonth(year: number, month: number): number` — month is 1-12.
  - `compare(aIso, bIso): number` — -1 / 0 / 1.

- [ ] **Step 1: Write the failing test**

`tests/client/civil.test.js`:

```js
import { describe, it, expect } from "vitest";
import { todayCivil, addDays, diffDays, weekdayOf, daysInMonth, compare } from "../../client/core/civil.js";

describe("addDays / diffDays", () => {
  it("crosses a month boundary", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
  });
  it("crosses a year boundary", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("goes backwards", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("handles a leap day", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
  it("diffs across a DST spring-forward without losing a day", () => {
    expect(diffDays("2026-03-09", "2026-03-08")).toBe(1);
  });
  it("diffs across a DST fall-back without gaining a day", () => {
    expect(diffDays("2026-11-02", "2026-11-01")).toBe(1);
  });
  it("diffs a long span", () => {
    expect(diffDays("2027-01-01", "2026-01-01")).toBe(365);
  });
});

describe("weekdayOf", () => {
  it("knows 2026-08-10 is a Monday", () => {
    expect(weekdayOf("2026-08-10")).toBe(1);
  });
  it("is unaffected by DST", () => {
    expect(weekdayOf("2026-03-08")).toBe(0);
    expect(weekdayOf("2026-03-09")).toBe(1);
  });
});

describe("daysInMonth", () => {
  it("February in a common year", () => expect(daysInMonth(2026, 2)).toBe(28));
  it("February in a leap year", () => expect(daysInMonth(2028, 2)).toBe(29));
  it("February in 2100, not a leap year", () => expect(daysInMonth(2100, 2)).toBe(28));
  it("February in 2000, a leap year", () => expect(daysInMonth(2000, 2)).toBe(29));
  it("April", () => expect(daysInMonth(2026, 4)).toBe(30));
});

describe("todayCivil", () => {
  const TZ = "America/New_York";

  it("returns the local date at midday", () => {
    expect(todayCivil(new Date("2026-08-10T16:00:00Z"), TZ, "00:00")).toBe("2026-08-10");
  });

  it("uses local time, not UTC, late in the evening", () => {
    // 2026-08-11T01:30Z is 2026-08-10 21:30 in New York.
    expect(todayCivil(new Date("2026-08-11T01:30:00Z"), TZ, "00:00")).toBe("2026-08-10");
  });

  it("counts 01:00 local as the previous day under an 03:00 boundary", () => {
    // 2026-08-11T05:00Z is 2026-08-11 01:00 in New York, before the 03:00 boundary.
    expect(todayCivil(new Date("2026-08-11T05:00:00Z"), TZ, "03:00")).toBe("2026-08-10");
  });

  it("counts 04:00 local as the current day under an 03:00 boundary", () => {
    expect(todayCivil(new Date("2026-08-11T08:00:00Z"), TZ, "03:00")).toBe("2026-08-11");
  });

  it("is stable across the spring-forward transition", () => {
    // 2026-03-08 02:00 EST does not exist; 06:30Z is 01:30 EST, still the 8th.
    expect(todayCivil(new Date("2026-03-08T06:30:00Z"), TZ, "00:00")).toBe("2026-03-08");
    // 07:30Z is 03:30 EDT, still the 8th.
    expect(todayCivil(new Date("2026-03-08T07:30:00Z"), TZ, "00:00")).toBe("2026-03-08");
  });

  it("is stable across the fall-back transition, where 01:30 local happens twice", () => {
    expect(todayCivil(new Date("2026-11-01T05:30:00Z"), TZ, "00:00")).toBe("2026-11-01");
    expect(todayCivil(new Date("2026-11-01T06:30:00Z"), TZ, "00:00")).toBe("2026-11-01");
  });
});

describe("compare", () => {
  it("orders dates", () => {
    expect(compare("2026-01-01", "2026-01-02")).toBe(-1);
    expect(compare("2026-01-02", "2026-01-01")).toBe(1);
    expect(compare("2026-01-01", "2026-01-01")).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client civil`
Expected: FAIL — cannot resolve `client/core/civil.js`.

- [ ] **Step 3: Write the implementation**

`client/core/civil.js`:

```js
// Civil dates are "YYYY-MM-DD" strings. Nothing in this module returns a Date,
// and nothing outside this module may do calendar arithmetic. Keeping Date
// confined here is what keeps DST out of the streak and repeat engines.

const DAY_MS = 86400000;

function toParts(iso) {
  return [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
}

function pad(n) {
  return String(n).padStart(2, "0");
}

export function daysInMonth(year, month) {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

// Days since 1970-01-01 for a civil date. Howard Hinnant's days_from_civil.
function toEpochDay(iso) {
  const [y, m, d] = toParts(iso);
  const yAdj = m <= 2 ? y - 1 : y;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function fromEpochDay(z) {
  let zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return `${pad(m <= 2 ? y + 1 : y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
}

export function addDays(iso, n) {
  return fromEpochDay(toEpochDay(iso) + n);
}

export function diffDays(aIso, bIso) {
  return toEpochDay(aIso) - toEpochDay(bIso);
}

export function weekdayOf(iso) {
  // 1970-01-01 was a Thursday (4).
  return (((toEpochDay(iso) + 4) % 7) + 7) % 7;
}

export function compare(aIso, bIso) {
  return aIso < bIso ? -1 : aIso > bIso ? 1 : 0;
}

// The wall-clock date and time in `timezone` at instant `now`, as
// { date: "YYYY-MM-DD", minutes: <minutes since local midnight> }.
function wallClock(now, timezone) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(now)) parts[p.type] = p.value;
  const hour = parts.hour === "24" ? 0 : Number(parts.hour);
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: hour * 60 + Number(parts.minute),
  };
}

export function todayCivil(now, timezone, dayBoundary = "00:00") {
  const { date, minutes } = wallClock(now, timezone);
  const boundary = Number(dayBoundary.slice(0, 2)) * 60 + Number(dayBoundary.slice(3, 5));
  return minutes < boundary ? addDays(date, -1) : date;
}
```

Using `Intl.DateTimeFormat` for the wall clock is deliberate: it is the only DST-correct way to get local time in a named zone, and it is available in workerd, Node and every browser target. Deriving the offset by hand is where this class of bug lives.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client civil`
Expected: PASS, 21 tests.

- [ ] **Step 5: Commit**

```bash
git add client/core/civil.js tests/client/civil.test.js
git commit -m "feat: civil-date helpers, the only module permitted to touch Date"
```

---

### Task 3: The repeat engine

**Files:**
- Create: `client/core/repeat.js`
- Test: `tests/client/repeat.test.js`

**Interfaces:**
- Consumes: `addDays`, `weekdayOf`, `daysInMonth`, `compare` from `client/core/civil.js`.
- Produces: `nextOccurrence(rule: RepeatRule, fromIso: string): string | null`, where `RepeatRule` is `{ kind, n?, weekdays?, nth?, anchor }` with `kind` one of `"days" | "weekdays" | "weeks" | "monthlyDate" | "monthlyNth" | "yearly"`. Returns `null` for an unrecognised kind. `anchor` is not read here — the *caller* decides whether `fromIso` is the previous due date or the completion date.

- [ ] **Step 1: Write the failing test**

`tests/client/repeat.test.js`:

```js
import { describe, it, expect } from "vitest";
import { nextOccurrence } from "../../client/core/repeat.js";

describe("days", () => {
  it("adds n days", () => {
    expect(nextOccurrence({ kind: "days", n: 3 }, "2026-08-10")).toBe("2026-08-13");
  });
  it("crosses a month end", () => {
    expect(nextOccurrence({ kind: "days", n: 5 }, "2026-01-29")).toBe("2026-02-03");
  });
  it("treats a missing or zero n as 1", () => {
    expect(nextOccurrence({ kind: "days" }, "2026-08-10")).toBe("2026-08-11");
    expect(nextOccurrence({ kind: "days", n: 0 }, "2026-08-10")).toBe("2026-08-11");
  });
});

describe("weekdays", () => {
  it("finds the next listed weekday", () => {
    // 2026-08-10 is a Monday; next listed is Wednesday.
    expect(nextOccurrence({ kind: "weekdays", weekdays: [1, 3, 5] }, "2026-08-10")).toBe("2026-08-12");
  });
  it("wraps to next week when the current day is the last listed", () => {
    // Friday 2026-08-14 -> Monday 2026-08-17.
    expect(nextOccurrence({ kind: "weekdays", weekdays: [1, 3, 5] }, "2026-08-14")).toBe("2026-08-17");
  });
  it("handles a single listed weekday as a weekly repeat", () => {
    expect(nextOccurrence({ kind: "weekdays", weekdays: [0] }, "2026-08-09")).toBe("2026-08-16");
  });
  it("returns null when the list is empty", () => {
    expect(nextOccurrence({ kind: "weekdays", weekdays: [] }, "2026-08-10")).toBeNull();
  });
});

describe("weeks", () => {
  it("adds n weeks", () => {
    expect(nextOccurrence({ kind: "weeks", n: 2 }, "2026-08-10")).toBe("2026-08-24");
  });
});

describe("monthlyDate", () => {
  it("keeps the same day of month", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2026-08-10")).toBe("2026-09-10");
  });
  it("CLAMPS the 31st into February rather than overflowing into March", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2026-01-31")).toBe("2026-02-28");
  });
  it("clamps the 31st into a 30-day month", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2026-08-31")).toBe("2026-09-30");
  });
  it("clamps the 30th into February of a leap year", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2028-01-30")).toBe("2028-02-29");
  });
  it("crosses a year boundary", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2026-12-15")).toBe("2027-01-15");
  });
});

describe("monthlyNth", () => {
  it("finds the 2nd Tuesday of next month", () => {
    // From 2026-08-11 (2nd Tuesday of August) to 2026-09-08.
    expect(nextOccurrence({ kind: "monthlyNth", nth: 2, weekdays: [2] }, "2026-08-11")).toBe("2026-09-08");
  });
  it("SKIPS a month that has no 5th Tuesday", () => {
    // 2026-09-29 is the 5th Tuesday of September. October 2026 has only four
    // Tuesdays, so the next 5th Tuesday is 2026-12-29.
    expect(nextOccurrence({ kind: "monthlyNth", nth: 5, weekdays: [2] }, "2026-09-29")).toBe("2026-12-29");
  });
  it("finds the 1st Sunday of next month", () => {
    expect(nextOccurrence({ kind: "monthlyNth", nth: 1, weekdays: [0] }, "2026-08-02")).toBe("2026-09-06");
  });
  it("returns null when no weekday is given", () => {
    expect(nextOccurrence({ kind: "monthlyNth", nth: 1, weekdays: [] }, "2026-08-10")).toBeNull();
  });
});

describe("yearly", () => {
  it("adds a year", () => {
    expect(nextOccurrence({ kind: "yearly" }, "2026-08-10")).toBe("2027-08-10");
  });
  it("clamps 29 February into a common year", () => {
    expect(nextOccurrence({ kind: "yearly" }, "2028-02-29")).toBe("2029-02-28");
  });
});

describe("unknown", () => {
  it("returns null rather than throwing", () => {
    expect(nextOccurrence({ kind: "fortnightly" }, "2026-08-10")).toBeNull();
    expect(nextOccurrence(null, "2026-08-10")).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client repeat`
Expected: FAIL — cannot resolve `client/core/repeat.js`.

- [ ] **Step 3: Write the implementation**

`client/core/repeat.js`:

```js
import { addDays, weekdayOf, daysInMonth } from "./civil.js";

function pad(n) {
  return String(n).padStart(2, "0");
}

function build(y, m, d) {
  return `${String(y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
}

function shiftMonths(iso, count) {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  const total = (y * 12 + (m - 1)) + count;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  // Clamp, never overflow: 31 Jan + 1 month is 28/29 Feb, not 2/3 March.
  return build(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

// The date of the nth `weekday` in the given month, or null if it does not exist.
function nthWeekdayOfMonth(year, month, weekday, nth) {
  const first = build(year, month, 1);
  const offset = (weekday - weekdayOf(first) + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return day <= daysInMonth(year, month) ? build(year, month, day) : null;
}

export function nextOccurrence(rule, fromIso) {
  if (!rule || typeof rule !== "object") return null;
  const n = Number(rule.n) > 0 ? Number(rule.n) : 1;

  switch (rule.kind) {
    case "days":
      return addDays(fromIso, n);

    case "weeks":
      return addDays(fromIso, n * 7);

    case "weekdays": {
      const days = Array.isArray(rule.weekdays) ? [...new Set(rule.weekdays)].sort((a, b) => a - b) : [];
      if (days.length === 0) return null;
      for (let i = 1; i <= 7; i++) {
        const candidate = addDays(fromIso, i);
        if (days.includes(weekdayOf(candidate))) return candidate;
      }
      return null;
    }

    case "monthlyDate":
      return shiftMonths(fromIso, n);

    case "monthlyNth": {
      const weekday = Array.isArray(rule.weekdays) ? rule.weekdays[0] : undefined;
      const nth = Number(rule.nth) > 0 ? Number(rule.nth) : 1;
      if (weekday === undefined) return null;
      let y = Number(fromIso.slice(0, 4));
      let m = Number(fromIso.slice(5, 7));
      // Search forward up to four years so a 5th-weekday rule that skips
      // several months still resolves instead of returning null.
      for (let i = 0; i < 48; i++) {
        m += n;
        while (m > 12) { m -= 12; y += 1; }
        const hit = nthWeekdayOfMonth(y, m, weekday, nth);
        if (hit) return hit;
      }
      return null;
    }

    case "yearly": {
      const y = Number(fromIso.slice(0, 4)) + n;
      const m = Number(fromIso.slice(5, 7));
      const d = Number(fromIso.slice(8, 10));
      return build(y, m, Math.min(d, daysInMonth(y, m)));
    }

    default:
      return null;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client repeat`
Expected: PASS, 20 tests.

- [ ] **Step 5: Commit**

```bash
git add client/core/repeat.js tests/client/repeat.test.js
git commit -m "feat: repeat engine with month clamping and nth-weekday skipping"
```

---

### Task 4: The streak engine

The spec calls this out as one of the two places bugs concentrate. Its tests were written against the *rules*, not against an implementation.

**Files:**
- Create: `client/core/streak.js`
- Test: `tests/client/streak.test.js`

**Interfaces:**
- Consumes: `addDays`, `compare` from `client/core/civil.js`.
- Produces: `computeStreaks({ habits, entries, pauses, today }): { overall: number, perHabit: Record<string, number> }` and `isPaused(pauses, habitId, dateIso): boolean` and `isComplete(habit, entry): boolean`.
  - `habits`: `[{ id, name, kind, target, order, createdOn, archived }]`
  - `entries`: `[{ habitId, date, value }]`
  - `pauses`: `[{ habitId, reason, from, to }]` where `habitId` may be the literal `"ALL"` and `to` may be `null` for open-ended.
  - `today`: civil date string.

- [ ] **Step 1: Write the failing test**

`tests/client/streak.test.js`:

```js
import { describe, it, expect } from "vitest";
import { computeStreaks, isPaused, isComplete } from "../../client/core/streak.js";

const check = (id, createdOn, extra = {}) => ({
  id, name: id, kind: "check", target: 1, order: 0, createdOn, archived: false, ...extra,
});
const qty = (id, createdOn, target) => ({
  id, name: id, kind: "quantity", target, order: 0, createdOn, archived: false,
});
const done = (habitId, date, value = 1) => ({ habitId, date, value });

describe("isComplete", () => {
  it("counts a ticked checkbox", () => {
    expect(isComplete(check("a", "2026-01-01"), done("a", "2026-08-10"))).toBe(true);
  });
  it("rejects a missing entry", () => {
    expect(isComplete(check("a", "2026-01-01"), undefined)).toBe(false);
  });
  it("counts a quantity habit at target", () => {
    expect(isComplete(qty("a", "2026-01-01", 8), done("a", "2026-08-10", 8))).toBe(true);
  });
  it("counts a quantity habit over target", () => {
    expect(isComplete(qty("a", "2026-01-01", 8), done("a", "2026-08-10", 11))).toBe(true);
  });
  it("REJECTS a partial quantity", () => {
    expect(isComplete(qty("a", "2026-01-01", 8), done("a", "2026-08-10", 5))).toBe(false);
  });
});

describe("isPaused", () => {
  const pauses = [
    { habitId: "a", reason: "injury", from: "2026-08-01", to: "2026-08-05" },
    { habitId: "b", reason: "open", from: "2026-08-03", to: null },
    { habitId: "ALL", reason: "holiday", from: "2026-07-01", to: "2026-07-07" },
  ];
  it("is true inside a closed range, inclusive of both ends", () => {
    expect(isPaused(pauses, "a", "2026-08-01")).toBe(true);
    expect(isPaused(pauses, "a", "2026-08-03")).toBe(true);
    expect(isPaused(pauses, "a", "2026-08-05")).toBe(true);
  });
  it("is false outside a closed range", () => {
    expect(isPaused(pauses, "a", "2026-07-31")).toBe(false);
    expect(isPaused(pauses, "a", "2026-08-06")).toBe(false);
  });
  it("is true forever inside an open-ended pause", () => {
    expect(isPaused(pauses, "b", "2029-01-01")).toBe(true);
  });
  it("applies an ALL pause to every habit", () => {
    expect(isPaused(pauses, "zzz", "2026-07-04")).toBe(true);
  });
  it("does not apply one habit's pause to another", () => {
    expect(isPaused(pauses, "b", "2026-08-01")).toBe(false);
  });
});

describe("per-habit streak", () => {
  it("counts consecutive completed days ending today", () => {
    const habits = [check("a", "2026-01-01")];
    const entries = [done("a", "2026-08-08"), done("a", "2026-08-09"), done("a", "2026-08-10")];
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).perHabit.a).toBe(3);
  });

  it("does not break when today is merely not done yet", () => {
    const habits = [check("a", "2026-01-01")];
    const entries = [done("a", "2026-08-08"), done("a", "2026-08-09")];
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).perHabit.a).toBe(2);
  });

  it("breaks when both today and yesterday are missed", () => {
    const habits = [check("a", "2026-01-01")];
    const entries = [done("a", "2026-08-07"), done("a", "2026-08-08")];
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).perHabit.a).toBe(0);
  });

  it("does not break across a pause that spans the gap, and does not inflate either", () => {
    const habits = [check("a", "2026-01-01")];
    const entries = [done("a", "2026-08-05"), done("a", "2026-08-09"), done("a", "2026-08-10")];
    const pauses = [{ habitId: "a", reason: "flu", from: "2026-08-06", to: "2026-08-08" }];
    // Three completions. The paused days bridge the gap without being counted:
    // a pause stops the streak going down, it does not push it up.
    expect(computeStreaks({ habits, entries, pauses, today: "2026-08-10" }).perHabit.a).toBe(3);
  });

  it("INCREMENTS for a completion logged during a pause", () => {
    const habits = [check("a", "2026-01-01")];
    const entries = [done("a", "2026-08-08"), done("a", "2026-08-09"), done("a", "2026-08-10")];
    const pauses = [{ habitId: "a", reason: "travel", from: "2026-08-09", to: "2026-08-10" }];
    // 3 completions, all counted, none skipped.
    expect(computeStreaks({ habits, entries, pauses, today: "2026-08-10" }).perHabit.a).toBe(3);
  });

  it("stops at createdOn rather than running off the start of time", () => {
    const habits = [check("a", "2026-08-08")];
    const entries = [done("a", "2026-08-08"), done("a", "2026-08-09"), done("a", "2026-08-10")];
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).perHabit.a).toBe(3);
  });
});

describe("overall streak — all habits, no exceptions", () => {
  it("counts a day only when every habit is complete", () => {
    const habits = [check("a", "2026-01-01"), check("b", "2026-01-01")];
    const entries = [
      done("a", "2026-08-09"), done("b", "2026-08-09"),
      done("a", "2026-08-10"), done("b", "2026-08-10"),
    ];
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(2);
  });

  it("breaks the whole run when one habit is missed on a completed day", () => {
    const habits = [check("a", "2026-01-01"), check("b", "2026-01-01")];
    const entries = [
      done("a", "2026-08-08"), done("b", "2026-08-08"),
      done("a", "2026-08-09"), // b missed
      done("a", "2026-08-10"), done("b", "2026-08-10"),
    ];
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(1);
  });

  it("does NOT count a newly added habit against earlier days", () => {
    const habits = [check("a", "2026-08-01"), check("b", "2026-08-10")];
    const entries = [
      done("a", "2026-08-08"), done("a", "2026-08-09"),
      done("a", "2026-08-10"), done("b", "2026-08-10"),
    ];
    // b did not exist on the 8th or 9th, so those days are still complete.
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(3);
  });

  it("drops a paused habit out of the all-habits requirement", () => {
    const habits = [check("a", "2026-01-01"), check("b", "2026-01-01")];
    const entries = [done("a", "2026-08-09"), done("a", "2026-08-10")];
    const pauses = [{ habitId: "b", reason: "injury", from: "2026-08-01", to: null }];
    expect(computeStreaks({ habits, entries, pauses, today: "2026-08-10" }).overall).toBe(2);
  });

  it("treats a fully-paused day as neutral: it does not break the run, nor extend it", () => {
    const habits = [check("a", "2026-01-01")];
    const entries = [done("a", "2026-08-10")];
    const pauses = [{ habitId: "ALL", reason: "holiday", from: "2026-08-08", to: "2026-08-09" }];
    // 08-10 counts. 08-09 and 08-08 are skipped, not counted. 08-07 has an
    // unpaused, uncompleted habit, so that is where the run ends.
    expect(computeStreaks({ habits, entries, pauses, today: "2026-08-10" }).overall).toBe(1);
  });

  it("ignores archived habits entirely", () => {
    const habits = [check("a", "2026-01-01"), check("b", "2026-01-01", { archived: true })];
    const entries = [done("a", "2026-08-09"), done("a", "2026-08-10")];
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(2);
  });

  it("is 0 with no habits at all", () => {
    expect(computeStreaks({ habits: [], entries: [], pauses: [], today: "2026-08-10" }).overall).toBe(0);
  });

  it("does not break merely because today is incomplete", () => {
    const habits = [check("a", "2026-01-01")];
    const entries = [done("a", "2026-08-08"), done("a", "2026-08-09")];
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(2);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client streak`
Expected: FAIL — cannot resolve `client/core/streak.js`.

- [ ] **Step 3: Write the implementation**

`client/core/streak.js`:

```js
import { addDays, compare } from "./civil.js";

const MAX_LOOKBACK_DAYS = 3650;

export function isComplete(habit, entry) {
  if (!entry) return false;
  const value = Number(entry.value) || 0;
  if (habit.kind === "quantity") return value >= (Number(habit.target) || 1);
  return value >= 1;
}

export function isPaused(pauses, habitId, dateIso) {
  for (const p of pauses) {
    if (p.habitId !== "ALL" && p.habitId !== habitId) continue;
    if (compare(dateIso, p.from) < 0) continue;
    if (p.to && compare(dateIso, p.to) > 0) continue;
    return true;
  }
  return false;
}

function indexEntries(entries) {
  const byKey = new Map();
  for (const e of entries) byKey.set(`${e.habitId}|${e.date}`, e);
  return byKey;
}

// Walk backwards from `today`. `classify(date)` returns one of three verdicts,
// and the three-way split is the whole subtlety of this module:
//
//   "count"  the day was earned -- add it to the streak
//   "skip"   the day is neutral (paused) -- bridge over it without adding
//   "break"  the run ends here
//
// A two-way boolean cannot express this. Treating a paused day as `true`
// inflates the streak by the length of every pause; treating it as `false`
// breaks the run a pause exists to protect.
//
// Today is special: a day that is merely "not done yet" must not end the run,
// so a "break" verdict on today is tolerated and the walk continues to
// yesterday.
function walkBack(today, earliest, classify) {
  let streak = classify(today) === "count" ? 1 : 0;
  let cursor = addDays(today, -1);

  for (let i = 0; i < MAX_LOOKBACK_DAYS; i++) {
    if (earliest && compare(cursor, earliest) < 0) break;
    const verdict = classify(cursor);
    if (verdict === "break") break;
    if (verdict === "count") streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

export function computeStreaks({ habits, entries, pauses, today }) {
  const live = habits.filter((h) => !h.archived);
  const byKey = indexEntries(entries);
  const perHabit = {};

  for (const habit of live) {
    perHabit[habit.id] = walkBack(today, habit.createdOn, (date) => {
      if (compare(date, habit.createdOn) < 0) return "break";
      if (isComplete(habit, byKey.get(`${habit.id}|${date}`))) return "count";
      return isPaused(pauses, habit.id, date) ? "skip" : "break";
    });
  }

  if (live.length === 0) return { overall: 0, perHabit };

  const earliest = live.reduce(
    (min, h) => (compare(h.createdOn, min) < 0 ? h.createdOn : min),
    live[0].createdOn,
  );

  const overall = walkBack(today, earliest, (date) => {
    const required = live.filter(
      (h) => compare(date, h.createdOn) >= 0 && !isPaused(pauses, h.id, date),
    );
    // Nothing was required of you that day, so it is neutral rather than
    // earned. That is what a pause is for.
    if (required.length === 0) return "skip";
    return required.every((h) => isComplete(h, byKey.get(`${h.id}|${date}`))) ? "count" : "break";
  });

  return { overall, perHabit };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client streak`
Expected: PASS, 24 tests.

If a pause-related case fails, the bug is almost certainly in `walkBack`'s three-way verdict, not in `isPaused`. Read the comment above `walkBack` before changing anything: an earlier draft of this module used a boolean and silently inflated every streak by the length of each pause.

- [ ] **Step 5: Commit**

```bash
git add client/core/streak.js tests/client/streak.test.js
git commit -m "feat: streak engine with all-habits overall rule and pause semantics"
```

---

### Task 5: Task sectioning

**Files:**
- Create: `client/core/sort-tasks.js`
- Test: `tests/client/sort-tasks.test.js`

**Interfaces:**
- Consumes: `compare` from `client/core/civil.js`.
- Produces: `sectionTasks(tasks, today): { overdue, dueToday, scheduledToday, scheduled, projects }` — five arrays. A task appears in exactly one section. `tasks` are `{ id, title, due, scheduled, project, completedAt }`; completed tasks are excluded entirely.

- [ ] **Step 1: Write the failing test**

`tests/client/sort-tasks.test.js`:

```js
import { describe, it, expect } from "vitest";
import { sectionTasks } from "../../client/core/sort-tasks.js";

const t = (id, extra = {}) => ({
  id, title: id, due: null, scheduled: null, project: null, completedAt: null, ...extra,
});
const ids = (arr) => arr.map((x) => x.id);
const TODAY = "2026-08-10";

describe("sectionTasks", () => {
  it("puts a past due date in overdue", () => {
    const out = sectionTasks([t("a", { due: "2026-08-09" })], TODAY);
    expect(ids(out.overdue)).toEqual(["a"]);
  });

  it("puts today's due date in dueToday", () => {
    const out = sectionTasks([t("a", { due: TODAY })], TODAY);
    expect(ids(out.dueToday)).toEqual(["a"]);
  });

  it("puts today's scheduled date in scheduledToday", () => {
    const out = sectionTasks([t("a", { scheduled: TODAY })], TODAY);
    expect(ids(out.scheduledToday)).toEqual(["a"]);
  });

  it("puts a future scheduled date in scheduled", () => {
    const out = sectionTasks([t("a", { scheduled: "2026-08-20" })], TODAY);
    expect(ids(out.scheduled)).toEqual(["a"]);
  });

  it("NEVER makes a past scheduled date overdue -- it rolls forward to scheduledToday", () => {
    const out = sectionTasks([t("a", { scheduled: "2026-08-01" })], TODAY);
    expect(ids(out.overdue)).toEqual([]);
    expect(ids(out.scheduledToday)).toEqual(["a"]);
  });

  it("lets due beat scheduled when a task has both", () => {
    const out = sectionTasks([t("a", { due: "2026-08-09", scheduled: "2026-08-20" })], TODAY);
    expect(ids(out.overdue)).toEqual(["a"]);
    expect(ids(out.scheduled)).toEqual([]);
  });

  it("puts a future due date with no scheduled date in scheduled", () => {
    const out = sectionTasks([t("a", { due: "2026-08-20" })], TODAY);
    expect(ids(out.scheduled)).toEqual(["a"]);
  });

  it("puts an undated task with a project in projects", () => {
    const out = sectionTasks([t("a", { project: "p1" })], TODAY);
    expect(ids(out.projects)).toEqual(["a"]);
  });

  it("puts an undated task with NO project in projects too", () => {
    const out = sectionTasks([t("a")], TODAY);
    expect(ids(out.projects)).toEqual(["a"]);
  });

  it("lifts a dated project task out of projects into its date section", () => {
    const out = sectionTasks([t("a", { project: "p1", due: TODAY })], TODAY);
    expect(ids(out.dueToday)).toEqual(["a"]);
    expect(ids(out.projects)).toEqual([]);
  });

  it("excludes completed tasks from every section", () => {
    const out = sectionTasks([t("a", { due: "2026-08-01", completedAt: 123 })], TODAY);
    expect(ids(out.overdue)).toEqual([]);
    expect(ids(out.projects)).toEqual([]);
  });

  it("sorts overdue oldest first", () => {
    const out = sectionTasks(
      [t("new", { due: "2026-08-09" }), t("old", { due: "2026-08-01" })],
      TODAY,
    );
    expect(ids(out.overdue)).toEqual(["old", "new"]);
  });

  it("sorts scheduled soonest first", () => {
    const out = sectionTasks(
      [t("far", { scheduled: "2026-09-01" }), t("near", { scheduled: "2026-08-12" })],
      TODAY,
    );
    expect(ids(out.scheduled)).toEqual(["near", "far"]);
  });

  it("places each task in exactly one section", () => {
    const tasks = [
      t("a", { due: "2026-08-01" }), t("b", { due: TODAY }),
      t("c", { scheduled: TODAY }), t("d", { scheduled: "2026-09-01" }), t("e"),
    ];
    const out = sectionTasks(tasks, TODAY);
    const total = out.overdue.length + out.dueToday.length + out.scheduledToday.length
      + out.scheduled.length + out.projects.length;
    expect(total).toBe(5);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client sort-tasks`
Expected: FAIL — cannot resolve `client/core/sort-tasks.js`.

- [ ] **Step 3: Write the implementation**

`client/core/sort-tasks.js`:

```js
import { compare } from "./civil.js";

export function sectionTasks(tasks, today) {
  const out = { overdue: [], dueToday: [], scheduledToday: [], scheduled: [], projects: [] };

  for (const task of tasks) {
    if (task.completedAt) continue;

    // A due date is a deadline and outranks a scheduled date.
    if (task.due) {
      const c = compare(task.due, today);
      if (c < 0) { out.overdue.push(task); continue; }
      if (c === 0) { out.dueToday.push(task); continue; }
    }

    // A scheduled date never goes overdue: a past one rolls forward to today.
    if (task.scheduled) {
      out[compare(task.scheduled, today) <= 0 ? "scheduledToday" : "scheduled"].push(task);
      continue;
    }

    // A future due date with nothing scheduled is upcoming work.
    if (task.due) { out.scheduled.push(task); continue; }

    out.projects.push(task);
  }

  const by = (key) => (a, b) => compare(a[key] || "", b[key] || "");
  out.overdue.sort(by("due"));
  out.dueToday.sort(by("due"));
  out.scheduled.sort((a, b) => compare(a.scheduled || a.due || "", b.scheduled || b.due || ""));

  return out;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client sort-tasks`
Expected: PASS, 14 tests.

- [ ] **Step 5: Commit**

```bash
git add client/core/sort-tasks.js tests/client/sort-tasks.test.js
git commit -m "feat: five-section task ordering"
```

---


### Task 6: Trim the crypto layer and simplify the schema

This task **removes** work that Tasks 1 and 6 previously landed. That is expected — the E2E decision was reversed on 2026-08-11 (spec §8). Delete confidently; git history keeps the old version.

**Files:**
- Modify: `client/core/crypto.js` (drastic trim), `tests/client/crypto.test.js` (trim to match), `schema.sql`
- Modify: `tests/server/health.test.js` if it asserts on schema shape
- Modify: `docs/PROGRESS.md`

**Interfaces:**
- Consumes: nothing.
- Produces, from `client/core/crypto.js` — **only these three**:
  - `randomBytes(n): Uint8Array`
  - `toHex(bytes): string`
  - `deriveAuthToken(password: string, saltHex: string, iterations: number): Promise<string>` — 64-char lowercase hex.

  Everything else in that file is deleted: `deriveMasterKey`, `deriveSubkey`, `authTokenFrom`, `kekFrom`, `generateDek`, `wrapDek`, `unwrapDek`, `importDek`, `encryptRecord`, `decryptRecord`, `makeVerifier`, `checkVerifier`, `generateRecoveryCode`, `fromHex`, `toB64`, `fromB64`, `seal`, `open`.

#### Why a client-side KDF survives even though E2E is gone

This is the one non-obvious part of the task, so do not "simplify" it away.

The password is **not** sent to the server and slow-hashed there, because **Cloudflare Workers enforce a per-invocation CPU limit** (10ms on the free plan). A 600,000-iteration PBKDF2 costs hundreds of milliseconds and would fail the login request outright. Server-side slow KDFs are simply not available in this runtime.

So the work stays where the CPU is free:

```
client:  authToken = PBKDF2-SHA256(password, kdf_salt, 600_000)   -> 64 hex chars
server:  password_hash = SHA-256(auth_salt || authToken)          -> single pass, microseconds
```

This is sound, and it is the same shape Bitwarden uses. If the database leaks, an attacker holding `password_hash` must still do the full 600k PBKDF2 **per password guess** before they can compute a candidate `authToken`. The fast server-side hash costs them nothing, but it also protects nothing they could otherwise reach — the expensive step is already spent.

What is *gone* is everything downstream of the master key: there is no data-encryption key, no wrapping, no recovery code, no verifier, and records are no longer encrypted.

- [ ] **Step 1: Rewrite `schema.sql`**

Replace the `vault` and `records` tables. Leave `sessions`, `push_subscriptions` and `debrief_state` exactly as they are.

```sql
CREATE TABLE vault (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash   TEXT    NOT NULL,
  password_salt   TEXT    NOT NULL,
  kdf_salt        TEXT    NOT NULL,
  kdf_iterations  INTEGER NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE TABLE records (
  id          TEXT    PRIMARY KEY,   -- client-generated UUIDv7
  type        TEXT    NOT NULL,      -- task | habit | habit_entry | habit_pause | project | settings
  updated_at  INTEGER NOT NULL,      -- ms epoch, client clock
  device_id   TEXT    NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0,
  body        TEXT    NOT NULL       -- JSON. OPAQUE to the server except src/debrief.js
);
CREATE INDEX idx_records_updated ON records(updated_at);
```

Two salts, deliberately distinct: `kdf_salt` is public (the client fetches it before login to derive its token) and `password_salt` is only ever used server-side. Do not collapse them into one.

Delete the `-- PLAINTEXT, see note` comments on `debrief_state` — every column is plaintext now, so singling those two out is misleading.

- [ ] **Step 2: Trim the test file first, and watch it fail**

Cut `tests/client/crypto.test.js` down to cover only the three surviving exports. Keep these behaviours and delete the rest:

```js
import { describe, it, expect } from "vitest";
import { randomBytes, toHex, deriveAuthToken } from "../../client/core/crypto.js";

const ITER = 1000; // Production uses 600_000; tests use a low count for speed.
const SALT = "0123456789abcdef";

describe("randomBytes / toHex", () => {
  it("returns the requested length", () => {
    expect(randomBytes(32)).toHaveLength(32);
  });
  it("hex-encodes with two chars per byte, zero-padded", () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe("000fff");
  });
  it("does not repeat", () => {
    expect(toHex(randomBytes(32))).not.toBe(toHex(randomBytes(32)));
  });
});

describe("deriveAuthToken", () => {
  it("returns 64 lowercase hex chars", async () => {
    expect(await deriveAuthToken("hunter2", SALT, ITER)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic for the same password, salt and iteration count", async () => {
    const a = await deriveAuthToken("hunter2", SALT, ITER);
    const b = await deriveAuthToken("hunter2", SALT, ITER);
    expect(a).toBe(b);
  });

  it("differs for a different password", async () => {
    const a = await deriveAuthToken("hunter2", SALT, ITER);
    const b = await deriveAuthToken("hunter3", SALT, ITER);
    expect(a).not.toBe(b);
  });

  it("differs for a different salt", async () => {
    const a = await deriveAuthToken("hunter2", SALT, ITER);
    const b = await deriveAuthToken("hunter2", "fedcba9876543210", ITER);
    expect(a).not.toBe(b);
  });

  it("differs for a different iteration count", async () => {
    // Guards against the count being silently ignored, which would make the
    // 600k production value cosmetic.
    const a = await deriveAuthToken("hunter2", SALT, 1000);
    const b = await deriveAuthToken("hunter2", SALT, 2000);
    expect(a).not.toBe(b);
  });

  it("handles a unicode password", async () => {
    expect(await deriveAuthToken("café ☕ 日本語", SALT, ITER)).toMatch(/^[0-9a-f]{64}$/);
  });
});
```

Run: `npx vitest run --project client crypto`
Expected: FAIL — the deleted exports are still imported by the old assertions until you finish trimming, and `deriveAuthToken` does not exist yet.

- [ ] **Step 3: Trim `client/core/crypto.js`**

```js
// Password hashing only. There is no end-to-end encryption in SamuelOS
// (spec section 8) -- records are stored as plaintext JSON.
//
// The 600k-iteration PBKDF2 runs HERE, in the browser, rather than on the
// server, because Cloudflare Workers enforce a per-invocation CPU limit that a
// slow KDF would blow. The server fast-hashes the result; the expensive work is
// still spent once per password guess by anyone attacking a leaked database.

const enc = new TextEncoder();

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function deriveAuthToken(password, saltHex, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(saltHex), iterations, hash: "SHA-256" },
    base,
    256,
  );
  return toHex(new Uint8Array(bits));
}
```

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run`
Expected: PASS. Task 1's server tests must still pass against the rewritten schema — if `tests/server/health.test.js` asserted on a dropped column, update that assertion.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor: drop E2E, trim crypto to password hashing, simplify schema"
```

---

### Task 7: Vault, sessions, and the auth API

**Files:**
- Create: `src/lib/session.js`, `src/db/sessions.js`, `src/db/vault.js`, `src/api/setup.js`, `src/api/auth.js`
- Modify: `src/index.js`
- Test: `tests/server/auth.test.js`

**Interfaces:**
- Consumes: `json`, `readJson`, `HttpError`, `checkOrigin` from `src/lib/http.js`.
- Produces:
  - `src/db/vault.js`: `getVault(db)`, `createVault(db, {kdfSalt, kdfIterations, authToken})`, `setPassword(db, authToken)`, `verifyAuthToken(db, authToken): Promise<boolean>`, `hashAuthToken(authToken, saltHex)`, `timingSafeEqual(a, b)`
  - `src/db/sessions.js`: `createSession(db, deviceId, label, ttlMs)` → token; `verifySession(db, token)` → row or `null`; `revokeSession`, `revokeAll`, `listSessions`
  - `src/lib/session.js`: `sessionCookie(token, maxAgeSec)`, `clearCookie()`, `readCookie(request)`, `requireSession(request, env)` throwing `HttpError(401)`, `SESSION_TTL_MS`
  - Routes: `GET /api/kdf`, `POST /api/setup`, `POST /api/login`, `POST /api/logout`, `GET /api/sessions`, `POST /api/sessions/revoke-all`, `POST /api/password`

- [ ] **Step 1: Write the failing test**

`tests/server/auth.test.js`:

```js
import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";

const ORIGIN = "https://os.test";
const TOKEN = "a".repeat(64);
const TOKEN2 = "b".repeat(64);

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body) headers.set("content-type", "application/json");
  if (!headers.has("origin")) headers.set("origin", ORIGIN);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const cookieFrom = (res) => (res.headers.get("set-cookie") || "").split(";")[0];
const setup = (authToken = TOKEN) =>
  call("/api/setup", {
    method: "POST",
    body: JSON.stringify({ authToken, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM records").run();
});

describe("kdf discovery", () => {
  it("reports setup:false before the vault is claimed", async () => {
    expect((await (await call("/api/kdf")).json()).setup).toBe(false);
  });

  it("returns the salt and iteration count after setup", async () => {
    await setup();
    const body = await (await call("/api/kdf")).json();
    expect(body).toEqual({ setup: true, kdfSalt: "cafebabe", kdfIterations: 600000 });
  });

  it("NEVER exposes the stored password hash", async () => {
    await setup();
    const text = await (await call("/api/kdf")).text();
    expect(text).not.toMatch(/password_hash|passwordHash/);
  });
});

describe("setup", () => {
  it("claims the vault and returns a session cookie", async () => {
    const res = await setup();
    expect(res.status).toBe(200);
    expect(cookieFrom(res)).toMatch(/^sos_session=/);
  });

  it("409s a second setup attempt", async () => {
    await setup();
    expect((await setup()).status).toBe(409);
  });

  it("400s a setup missing the auth token", async () => {
    const res = await call("/api/setup", {
      method: "POST",
      body: JSON.stringify({ kdfSalt: "cafebabe", kdfIterations: 600000 }),
    });
    expect(res.status).toBe(400);
  });

  it("stores neither the auth token nor anything password-derived in the clear", async () => {
    await setup();
    const row = await env.DB.prepare("SELECT * FROM vault WHERE id = 1").first();
    expect(row.password_hash).not.toBe(TOKEN);
    expect(JSON.stringify(row)).not.toContain(TOKEN);
  });
});

describe("login", () => {
  // NOT `beforeEach(setup)` -- vitest passes a TestContext as the first
  // argument, which would land in `authToken` and defeat its default value.
  beforeEach(() => setup());

  it("accepts the right token and sets a session", async () => {
    const res = await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) });
    expect(res.status).toBe(200);
    expect(cookieFrom(res)).toMatch(/^sos_session=/);
  });

  it("401s a wrong token", async () => {
    const res = await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN2 }) });
    expect(res.status).toBe(401);
  });

  it("rejects a cross-origin login", async () => {
    const res = await call("/api/login", {
      method: "POST",
      headers: { origin: "https://evil.test" },
      body: JSON.stringify({ authToken: TOKEN }),
    });
    expect(res.status).toBe(403);
  });

  it("returns no body content beyond ok", async () => {
    const body = await (await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: TOKEN }),
    })).json();
    expect(body).toEqual({ ok: true });
  });
});

describe("session gate", () => {
  let cookie;
  beforeEach(async () => {
    await setup();
    cookie = cookieFrom(await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) }));
  });

  it("401s /api/sessions without a cookie", async () => {
    expect((await call("/api/sessions")).status).toBe(401);
  });

  it("200s with a cookie", async () => {
    const res = await call("/api/sessions", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect((await res.json()).sessions.length).toBeGreaterThanOrEqual(1);
  });

  it("401s after logout", async () => {
    await call("/api/logout", { method: "POST", headers: { cookie } });
    expect((await call("/api/sessions", { headers: { cookie } })).status).toBe(401);
  });

  it("401s an expired session", async () => {
    await env.DB.prepare("UPDATE sessions SET expires_at = 1").run();
    expect((await call("/api/sessions", { headers: { cookie } })).status).toBe(401);
  });

  it("401s a forged token", async () => {
    expect((await call("/api/sessions", { headers: { cookie: "sos_session=deadbeef" } })).status).toBe(401);
  });

  it("revoke-all kills every session", async () => {
    await call("/api/sessions/revoke-all", { method: "POST", headers: { cookie } });
    expect((await call("/api/sessions", { headers: { cookie } })).status).toBe(401);
  });
});

describe("password change", () => {
  let cookie;
  beforeEach(async () => {
    await setup();
    cookie = cookieFrom(await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) }));
  });

  it("requires the current token and switches to the new one", async () => {
    const res = await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ currentAuthToken: TOKEN, newAuthToken: TOKEN2 }),
    });
    expect(res.status).toBe(200);

    expect((await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN2 }) })).status).toBe(200);
    expect((await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) })).status).toBe(401);
  });

  it("403s when the current token is wrong, and does NOT change the password", async () => {
    const res = await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ currentAuthToken: TOKEN2, newAuthToken: TOKEN2 }),
    });
    expect(res.status).toBe(403);
    expect((await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) })).status).toBe(200);
  });

  it("leaves every record untouched", async () => {
    await env.DB.prepare(
      "INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?,?,?,?,0,?)",
    ).bind("r1", "task", 1000, "dev", '{"title":"keep me"}').run();

    await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ currentAuthToken: TOKEN, newAuthToken: TOKEN2 }),
    });

    const row = await env.DB.prepare("SELECT body FROM records WHERE id = 'r1'").first();
    expect(row.body).toBe('{"title":"keep me"}');
  });

  it("401s without a session", async () => {
    const res = await call("/api/password", {
      method: "POST",
      body: JSON.stringify({ currentAuthToken: TOKEN, newAuthToken: TOKEN2 }),
    });
    expect(res.status).toBe(401);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server auth`
Expected: FAIL — every route 404s.

- [ ] **Step 3: Write the implementation**

`src/db/vault.js`:

```js
const enc = new TextEncoder();

// A SINGLE SHA-256 pass, deliberately. The client has already spent 600,000
// PBKDF2 iterations turning the password into this token, and Cloudflare
// Workers enforce a per-invocation CPU limit that a second slow KDF would
// blow. An attacker holding a leaked password_hash still has to redo the full
// 600k per password guess before they can compute a candidate token, so the
// expensive work is not skipped -- it has simply already been paid.
export async function hashAuthToken(authToken, saltHex) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`${saltHex}:${authToken}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function getVault(db) {
  return db.prepare("SELECT * FROM vault WHERE id = 1").first();
}

export async function createVault(db, { kdfSalt, kdfIterations, authToken }) {
  const passwordSalt = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO vault (id, password_hash, password_salt, kdf_salt, kdf_iterations, created_at)
       VALUES (1,?,?,?,?,?)`,
    )
    .bind(await hashAuthToken(authToken, passwordSalt), passwordSalt, kdfSalt, kdfIterations, Date.now())
    .run();
}

export async function verifyAuthToken(db, authToken) {
  const vault = await getVault(db);
  if (!vault) return false;
  const candidate = await hashAuthToken(authToken, vault.password_salt);
  return timingSafeEqual(candidate, vault.password_hash);
}

export async function setPassword(db, authToken) {
  const passwordSalt = crypto.randomUUID();
  await db
    .prepare("UPDATE vault SET password_hash = ?, password_salt = ? WHERE id = 1")
    .bind(await hashAuthToken(authToken, passwordSalt), passwordSalt)
    .run();
}
```

`src/db/sessions.js`:

```js
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(db, deviceId, label, ttlMs) {
  const token = randomToken();
  const now = Date.now();
  await db
    .prepare("INSERT INTO sessions (token, device_id, label, created_at, expires_at) VALUES (?,?,?,?,?)")
    .bind(token, deviceId || "unknown", label || null, now, now + ttlMs)
    .run();
  return token;
}

export async function verifySession(db, token) {
  const row = await db.prepare("SELECT * FROM sessions WHERE token = ?").bind(token).first();
  if (!row) return null;
  if (row.expires_at <= Date.now()) return null;
  return row;
}

export async function revokeSession(db, token) {
  await db.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
}

export async function revokeAll(db) {
  await db.prepare("DELETE FROM sessions").run();
}

export async function listSessions(db) {
  const { results } = await db
    .prepare("SELECT device_id, label, created_at, expires_at FROM sessions ORDER BY created_at DESC")
    .all();
  return results;
}
```

`src/lib/session.js`:

```js
import { HttpError } from "./http.js";
import { verifySession } from "../db/sessions.js";

const COOKIE = "sos_session";
export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export function sessionCookie(token, maxAgeSec = SESSION_TTL_MS / 1000) {
  return `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;
}

export function clearCookie() {
  return `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

export function readCookie(request) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=");
  }
  return null;
}

export async function requireSession(request, env) {
  const token = readCookie(request);
  if (!token) throw new HttpError(401, "unauthorized");
  const session = await verifySession(env.DB, token);
  if (!session) throw new HttpError(401, "unauthorized");
  return session;
}
```

`src/api/setup.js`:

```js
import { json, readJson, HttpError, checkOrigin } from "../lib/http.js";
import { getVault, createVault } from "../db/vault.js";
import { createSession } from "../db/sessions.js";
import { sessionCookie, SESSION_TTL_MS } from "../lib/session.js";

export async function handleSetup(request, env) {
  // Origin-checked despite being pre-auth. `readJson` parses the body
  // regardless of Content-Type, so a cross-origin page could send a
  // preflight-free "simple" request and CLAIM THE VAULT before the owner ever
  // runs setup -- permanently, since every later attempt 409s.
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");
  if (await getVault(env.DB)) throw new HttpError(409, "already claimed");

  const body = await readJson(request);
  for (const key of ["authToken", "kdfSalt", "kdfIterations"]) {
    if (body[key] === undefined || body[key] === null || body[key] === "") {
      throw new HttpError(400, `missing ${key}`);
    }
  }

  await createVault(env.DB, body);
  const token = await createSession(env.DB, body.deviceId, body.deviceLabel, SESSION_TTL_MS);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(token) });
}
```

`src/api/auth.js`:

```js
import { json, readJson, HttpError, checkOrigin } from "../lib/http.js";
import { getVault, verifyAuthToken, setPassword } from "../db/vault.js";
import { createSession, revokeSession, revokeAll, listSessions } from "../db/sessions.js";
import { sessionCookie, clearCookie, readCookie, requireSession, SESSION_TTL_MS } from "../lib/session.js";

// Pre-auth by necessity: the client needs the salt and iteration count to
// derive the token it is about to send. Both are public values.
export async function handleKdf(request, env) {
  const vault = await getVault(env.DB);
  if (!vault) return json({ setup: false });
  return json({ setup: true, kdfSalt: vault.kdf_salt, kdfIterations: vault.kdf_iterations });
}

export async function handleLogin(request, env) {
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");

  const body = await readJson(request);
  if (typeof body.authToken !== "string") throw new HttpError(400, "missing authToken");
  if (!(await verifyAuthToken(env.DB, body.authToken))) throw new HttpError(401, "unauthorized");

  const token = await createSession(env.DB, body.deviceId, body.deviceLabel, SESSION_TTL_MS);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(token) });
}

export async function handleLogout(request, env) {
  const token = readCookie(request);
  if (token) await revokeSession(env.DB, token);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

export async function handleSessions(request, env) {
  await requireSession(request, env);
  return json({ sessions: await listSessions(env.DB) });
}

export async function handleRevokeAll(request, env) {
  await requireSession(request, env);
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");
  await revokeAll(env.DB);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

export async function handlePassword(request, env) {
  await requireSession(request, env);
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");

  const body = await readJson(request);
  for (const key of ["currentAuthToken", "newAuthToken"]) {
    if (typeof body[key] !== "string" || !body[key]) throw new HttpError(400, `missing ${key}`);
  }

  // A live session is not enough to change the password -- an unattended
  // logged-in browser must not be able to lock the owner out.
  if (!(await verifyAuthToken(env.DB, body.currentAuthToken))) throw new HttpError(403, "wrong password");

  await setPassword(env.DB, body.newAuthToken);
  return json({ ok: true });
}
```

Wire all routes into `route()` in `src/index.js`, matching on method and normalised path.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project server auth`
Expected: PASS, 21 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: vault, sessions, login and password change"
```

---

### Task 8: Records and the sync API

**Files:**
- Create: `shared/merge.js`, `src/db/records.js`, `src/api/sync.js`
- Modify: `src/index.js`
- Test: `tests/server/sync.test.js`, `tests/client/merge.test.js`

**Interfaces:**
- Consumes: `requireSession`, `json`, `readJson`, `HttpError`, `checkOrigin`.
- Produces:
  - `shared/merge.js`: `incomingWins(incoming, stored): boolean` — **one implementation, imported by both bundles.**
  - `src/db/records.js`: `since(db, sinceMs, limit)` → `{ rows, more }`; `upsertMany(db, rows)` → `{ applied, rejected }`; `validateRow(row)`; `CHUNK`
  - Wire row shape: `{ id, type, updated_at, device_id, deleted, body }` where `body` is a **JSON string**.
  - Routes: `GET /api/sync?since=&limit=`, `POST /api/sync`

This is the original Task 8 with `iv` + `ciphertext` replaced by a single `body` string. Everything else — the LWW rule, the device-id tiebreak, the `CHUNK = 90` guard on IN-clauses, the pagination contract — is unchanged.

- [ ] **Step 1: Write the failing tests**

`tests/client/merge.test.js` — four cases: nothing stored wins; newer timestamp wins; exact tie goes to the LOWER `device_id`; and symmetry (exactly one side of a tie wins).

`tests/server/sync.test.js` — write a case for each of the following. Use a helper `row(id, updatedAt, extra)` producing `{ id, type: "task", updated_at, device_id: "dev-a", deleted: 0, body: '{"t":1}' }`, and log in via `/api/setup` in `beforeEach` to get a session cookie:

- 401 on GET and on POST without a session
- stores a row and reads it back with `body` intact
- `since` is exclusive
- a tombstone round-trips (`deleted: 1`)
- a newer write is applied
- an older write is REJECTED and the winner reported as `{ id, updated_at }`
- an exact timestamp tie resolves to the lower `device_id` (incoming `dev-a` beats stored `dev-b`)
- **a 250-row batch succeeds** — proves the D1 100-parameter ceiling is chunked
- pagination: 120 rows, `limit=100`, first page `more: true`, second page 20 rows `more: false`
- 400 on a row missing a field
- 403 on a cross-origin POST
- **the server never parses `body`** — store a row whose `body` is the string `not valid json at all`, and assert `GET /api/sync` returns it verbatim with a 200. The sync layer is a dumb pipe; only `src/debrief.js` may look inside.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run sync merge`
Expected: FAIL — modules do not exist.

- [ ] **Step 3: Write the implementation**

`shared/merge.js`:

```js
// Imported by BOTH bundles: the Worker via src/db/records.js and the browser
// via client/core/store.js. Newer wins; an exact tie goes to the LOWER
// device_id, so two devices converge on the same answer without talking to
// each other. There is deliberately only one copy of this function.
export function incomingWins(incoming, stored) {
  if (!stored) return true;
  if (incoming.updated_at !== stored.updated_at) return incoming.updated_at > stored.updated_at;
  return incoming.device_id < stored.device_id;
}
```

`src/db/records.js`:

```js
import { incomingWins } from "../../shared/merge.js";

// D1 binds at most 100 parameters PER STATEMENT. The INSERT below uses 6, so
// the ceiling only bites on IN-clauses -- hence CHUNK. Local SQLite will not
// catch a violation; production will.
export const CHUNK = 90;

export function validateRow(row) {
  if (!row || typeof row !== "object") return false;
  if (typeof row.id !== "string" || !row.id) return false;
  if (typeof row.type !== "string" || !row.type) return false;
  if (!Number.isFinite(row.updated_at)) return false;
  if (typeof row.device_id !== "string") return false;
  // Deliberately NOT parsed. The body is opaque here (spec 2.3a).
  if (typeof row.body !== "string") return false;
  return true;
}

export async function since(db, sinceMs, limit) {
  const { results } = await db
    .prepare(
      `SELECT id, type, updated_at, device_id, deleted, body
         FROM records WHERE updated_at > ? ORDER BY updated_at ASC, id ASC LIMIT ?`,
    )
    .bind(sinceMs, limit + 1)
    .all();

  const more = results.length > limit;
  return { rows: more ? results.slice(0, limit) : results, more };
}

async function fetchExisting(db, ids) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const { results } = await db
      .prepare(`SELECT id, updated_at, device_id FROM records WHERE id IN (${slice.map(() => "?").join(",")})`)
      .bind(...slice)
      .all();
    for (const r of results) found.set(r.id, r);
  }
  return found;
}

export async function upsertMany(db, rows) {
  if (rows.length === 0) return { applied: 0, rejected: [] };

  const existing = await fetchExisting(db, rows.map((r) => r.id));
  const rejected = [];
  const statements = [];

  const sql = `INSERT INTO records (id, type, updated_at, device_id, deleted, body)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 type = excluded.type, updated_at = excluded.updated_at,
                 device_id = excluded.device_id, deleted = excluded.deleted,
                 body = excluded.body`;

  for (const row of rows) {
    const stored = existing.get(row.id);
    if (!incomingWins(row, stored)) {
      rejected.push({ id: stored.id, updated_at: stored.updated_at });
      continue;
    }
    statements.push(
      db.prepare(sql).bind(row.id, row.type, row.updated_at, row.device_id, row.deleted ? 1 : 0, row.body),
    );
  }

  for (let i = 0; i < statements.length; i += CHUNK) {
    await db.batch(statements.slice(i, i + CHUNK));
  }

  return { applied: statements.length, rejected };
}
```

`src/api/sync.js`:

```js
import { json, readJson, HttpError, checkOrigin } from "../lib/http.js";
import { requireSession } from "../lib/session.js";
import { since, upsertMany, validateRow } from "../db/records.js";

const MAX_LIMIT = 500;

export async function handleSyncPull(request, env) {
  await requireSession(request, env);
  const url = new URL(request.url);
  const sinceMs = Number(url.searchParams.get("since")) || 0;
  const limit = Math.min(Number(url.searchParams.get("limit")) || 200, MAX_LIMIT);
  return json(await since(env.DB, sinceMs, limit));
}

export async function handleSyncPush(request, env) {
  await requireSession(request, env);
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");

  const body = await readJson(request, 8 * 1024 * 1024);
  if (!Array.isArray(body.rows)) throw new HttpError(400, "rows must be an array");
  for (const row of body.rows) if (!validateRow(row)) throw new HttpError(400, "malformed row");

  return json(await upsertMany(env.DB, body.rows));
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run sync merge`
Expected: PASS — 4 client, 13 server.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: record sync with server-side LWW and D1 chunking"
```

---

### Task 9: Client store and outbox

**Files:**
- Create: `client/core/idb.js`, `client/core/store.js`
- Test: `tests/client/store.test.js`

**Interfaces:**
- Consumes: `incomingWins` from `shared/merge.js`.
- Produces:
  - `client/core/idb.js`: `openDb(name)`, `get`, `put`, `del`, `all`, `clear`. Object stores: `records` (keyPath `id`), `outbox` (keyPath `id`), `meta` (keyPath `k`).
  - `client/core/store.js`: `createStore({ db, deviceId, now })` → `{ list(type), get(id), put(type, id, body), remove(id), applyRemote(rows), outbox(), clearOutbox(ids), meta(k), setMeta(k, v) }`

Identical to the original Task 9 except that `put` no longer encrypts and `applyRemote` no longer decrypts — `body` is `JSON.stringify`'d on the way out and `JSON.parse`'d on the way in. **Note there is no `dek` parameter any more.**

- [ ] **Step 1: Write the failing test**

Cover, in `tests/client/store.test.js`:

- writes read back; `list(type)` filters by type; tombstoned records are excluded from `get` and `list`
- every write queues into the outbox
- **the queued row's `body` is a JSON string, not an object** — the sync API sends it verbatim
- `remove` writes a tombstone with `deleted: 1` rather than deleting the row
- `clearOutbox(ids)` drains only the named ids
- `applyRemote` inserts a remote row; a newer remote row overwrites a local one; an **older** remote row does not; a remote tombstone removes it
- `applyRemote` does **not** re-queue what it just applied — otherwise every pull generates a push and the two devices ping-pong forever
- **one malformed `body` does not lose the others**: apply a batch where one row's `body` is `"{{{"` and assert the good row is stored while the bad one is marked `damaged: true` rather than throwing. One bad record must never blank the dashboard.
- `meta` round-trips a cursor and returns `undefined` for an unset key

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client store`
Expected: FAIL — modules do not exist.

- [ ] **Step 3: Write the implementation**

`client/core/idb.js`:

```js
export function openDb(name = "samuelos") {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("records")) db.createObjectStore("records", { keyPath: "id" });
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "k" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.onerror = () => reject(tx.error);
    if (req) req.onsuccess = () => resolve(req.result);
    else tx.oncomplete = () => resolve();
  });
}

export const get = (db, store, key) => run(db, store, "readonly", (s) => s.get(key));
export const put = (db, store, value) => run(db, store, "readwrite", (s) => s.put(value));
export const del = (db, store, key) => run(db, store, "readwrite", (s) => s.delete(key));
export const all = (db, store) => run(db, store, "readonly", (s) => s.getAll());
export const clear = (db, store) => run(db, store, "readwrite", (s) => s.clear());
```

`client/core/store.js`:

```js
import * as idb from "./idb.js";
import { incomingWins } from "../../shared/merge.js";

export function createStore({ db, deviceId, now = () => Date.now() }) {
  async function queue(record) {
    await idb.put(db, "outbox", {
      id: record.id,
      type: record.type,
      updated_at: record.updated_at,
      device_id: record.device_id,
      deleted: record.deleted ? 1 : 0,
      body: JSON.stringify(record.body || {}),
    });
  }

  return {
    async list(type) {
      const rows = await idb.all(db, "records");
      return rows.filter((r) => r.type === type && !r.deleted);
    },

    async get(id) {
      const row = await idb.get(db, "records", id);
      return row && !row.deleted ? row : undefined;
    },

    async put(type, id, body) {
      const record = { id, type, body, updated_at: now(), device_id: deviceId, deleted: 0 };
      await idb.put(db, "records", record);
      await queue(record);
      return record;
    },

    async remove(id) {
      const existing = await idb.get(db, "records", id);
      const record = {
        id, type: existing ? existing.type : "task", body: {},
        updated_at: now(), device_id: deviceId, deleted: 1,
      };
      await idb.put(db, "records", record);
      await queue(record);
    },

    // Applies WITHOUT queueing: re-queueing a row that just arrived would make
    // every pull generate a push, forever.
    async applyRemote(rows) {
      for (const wire of rows) {
        const stored = await idb.get(db, "records", wire.id);
        if (!incomingWins(wire, stored)) continue;

        let body = {};
        let damaged = false;
        if (!wire.deleted) {
          try {
            body = JSON.parse(wire.body);
          } catch {
            // One unreadable record must never blank the app. Mark and continue.
            damaged = true;
          }
        }

        await idb.put(db, "records", {
          id: wire.id, type: wire.type, body, damaged,
          updated_at: wire.updated_at, device_id: wire.device_id,
          deleted: wire.deleted ? 1 : 0,
        });
      }
    },

    outbox: () => idb.all(db, "outbox"),

    async clearOutbox(ids) {
      for (const id of ids) await idb.del(db, "outbox", id);
    },

    async meta(k) {
      const row = await idb.get(db, "meta", k);
      return row ? row.v : undefined;
    },

    setMeta: (k, v) => idb.put(db, "meta", { k, v }),
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client store`
Expected: PASS, 14 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: local-first store with durable outbox"
```

---

### Task 10: The sync engine

Unchanged from the original plan — the engine never cared what was in `body`.

**Files:**
- Create: `client/core/sync.js`
- Test: `tests/client/sync.test.js`

**Interfaces:**
- Consumes: the store from Task 9.
- Produces: `createSync({ store, fetchImpl, onStatus, batchSize })` → `{ pull(), push(), runOnce(), start(intervalMs), stop() }`. Status values: `"syncing" | "idle" | "offline" | "error"`.

- [ ] **Step 1: Write the failing test**

`tests/client/sync.test.js` — twelve cases:

**push:** sends the outbox and clears what was applied · clears a **rejected** row too, since the server holds the winner and retrying can never win · **keeps** the outbox when the request throws · does nothing when the outbox is empty · chunks 250 queued rows into three requests at `batchSize: 100`

**pull:** advances the cursor to the newest row seen · follows pagination until `more` is false · starts from cursor 0 on a first run · does not move the cursor when the page is empty

**status:** reports `"offline"` (not `"error"`) when `fetch` throws a `TypeError` — showing an error for a subway tunnel is a lie · reports `"error"` on a 500 · ends `"idle"` on success

Use a `vi.fn()` fake `fetchImpl` keyed on `METHOD /path`; never touch the network.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client sync`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write the implementation**

`client/core/sync.js`:

```js
export function createSync({ store, fetchImpl = fetch, onStatus = () => {}, batchSize = 100 }) {
  let timer = null;
  let running = false;

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  async function push() {
    const queued = await store.outbox();
    if (queued.length === 0) return;

    for (let i = 0; i < queued.length; i += batchSize) {
      const batch = queued.slice(i, i + batchSize);
      const res = await fetchImpl("/api/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rows: batch }),
      });
      if (!res.ok) throw new Error(`sync push failed: ${res.status}`);
      await res.json();

      // Clear rejected rows as well as applied ones: a rejection means the
      // server already holds a newer version, so a retry can never win.
      await store.clearOutbox(batch.map((r) => r.id));
    }
  }

  async function pull() {
    let cursor = (await store.meta("cursor")) || 0;

    for (;;) {
      const res = await fetchImpl(`/api/sync?since=${cursor}&limit=${batchSize}`);
      if (!res.ok) throw new Error(`sync pull failed: ${res.status}`);
      const body = await res.json();

      if (body.rows.length > 0) {
        await store.applyRemote(body.rows);
        cursor = body.rows[body.rows.length - 1].updated_at;
        await store.setMeta("cursor", cursor);
      }
      if (!body.more || body.rows.length === 0) break;
    }
  }

  async function runOnce() {
    if (running) return;
    running = true;
    onStatus("syncing");
    try {
      await push();
      await pull();
      onStatus("idle");
    } catch (err) {
      // A TypeError from fetch means the network is gone, not that the server
      // is broken. Showing "error" for a subway tunnel is a lie.
      onStatus(err instanceof TypeError ? "offline" : "error");
    } finally {
      running = false;
    }
  }

  return {
    push,
    pull,
    runOnce,
    stop,
    start(intervalMs = 5 * 60 * 1000) {
      stop();
      timer = setInterval(runOnce, intervalMs);
      return runOnce();
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client sync`
Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: sync engine with pagination, chunked push and honest offline status"
```

---

### Task 11: The server-side debrief composer

**Files:**
- Create: `src/debrief.js`
- Test: `tests/server/debrief.test.js`

**Interfaces:**
- Consumes: `sectionTasks` from `client/core/sort-tasks.js`; `isComplete`, `isPaused` from `client/core/streak.js`; `todayCivil` from `client/core/civil.js`.
- Produces: `composeDebrief(db, { now, timezone, dayBoundary }): Promise<{ title, body } | null>` — returns `null` when there is nothing worth waking him for.

**This module is the single documented exception to the "`body` is opaque to the server" rule** (spec §2.3a). Say so in a header comment, and keep every `JSON.parse` of a record body inside this file. If a later task needs to read record contents server-side, that is a spec change, not a convenience.

- [ ] **Step 1: Write the failing test**

`tests/server/debrief.test.js`, seeding rows directly into D1:

```js
it("counts overdue, due today and habits outstanding", async () => {
  // 1 overdue task, 1 due today, 2 habits of which 1 is done
  // -> body contains "1 overdue", "1 due today", "1 habit left"
});

it("pluralises habits correctly", async () => { /* "2 habits left" */ });

it("computes against the CURRENT day, not a stored snapshot", async () => {
  // A task due tomorrow renders as "due today" when composed a day later,
  // with no data change in between.
});

it("excludes completed tasks", async () => {});
it("excludes deleted (tombstoned) records", async () => {});
it("excludes archived habits", async () => {});
it("excludes paused habits from the outstanding count", async () => {});
it("respects the configured timezone when deciding what 'today' is", async () => {
  // Same instant, two timezones, different civil day -> different counts.
});
it("returns null when nothing is outstanding", async () => {
  // Do not wake him at 9 AM to say there is nothing to do.
});
it("survives a malformed record body without throwing", async () => {
  // A row whose body is "{{{" is skipped; the rest still compose.
});
it("never returns a body longer than 120 characters", async () => {
  // Notification text is truncated by the OS; keep it short by construction.
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server debrief`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write the implementation**

```js
// THE ONLY server-side code permitted to read inside a record body.
// See spec section 2.3a: everywhere else the server treats `body` as opaque,
// which is what keeps a future end-to-end-encryption retrofit cheap. If this
// file grows a second responsibility, split it rather than relaxing that rule.

import { sectionTasks } from "../client/core/sort-tasks.js";
import { isComplete, isPaused } from "../client/core/streak.js";
import { todayCivil } from "../client/core/civil.js";

const MAX_BODY = 120;

async function loadByType(db, type) {
  const { results } = await db
    .prepare("SELECT id, body FROM records WHERE type = ? AND deleted = 0")
    .bind(type)
    .all();

  const out = [];
  for (const row of results) {
    try {
      out.push({ id: row.id, ...JSON.parse(row.body) });
    } catch {
      // A malformed row must not stop the notification going out.
    }
  }
  return out;
}

export async function composeDebrief(db, { now, timezone, dayBoundary = "00:00" }) {
  const today = todayCivil(now, timezone, dayBoundary);

  const [tasks, habits, entries, pauses] = await Promise.all([
    loadByType(db, "task"),
    loadByType(db, "habit"),
    loadByType(db, "habit_entry"),
    loadByType(db, "habit_pause"),
  ]);

  const sections = sectionTasks(tasks, today);

  const byKey = new Map(entries.map((e) => [`${e.habitId}|${e.date}`, e]));
  const habitsLeft = habits.filter(
    (h) =>
      !h.archived &&
      h.createdOn <= today &&
      !isPaused(pauses, h.id, today) &&
      !isComplete(h, byKey.get(`${h.id}|${today}`)),
  ).length;

  const parts = [];
  if (sections.overdue.length) parts.push(`${sections.overdue.length} overdue`);
  if (sections.dueToday.length) parts.push(`${sections.dueToday.length} due today`);
  if (sections.scheduledToday.length) parts.push(`${sections.scheduledToday.length} scheduled`);
  if (habitsLeft) parts.push(`${habitsLeft} habit${habitsLeft === 1 ? "" : "s"} left`);

  // Nothing outstanding is not worth a notification.
  if (parts.length === 0) return null;

  return { title: "GM, Samuel", body: parts.join(" · ").slice(0, MAX_BODY) };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project server debrief`
Expected: PASS, 11 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: server-side debrief composer"
```

---

### Task 12: Build pipeline and app shell

**Files:**
- Create: `public/index.html`, `public/app.css`, `public/fonts/display.woff2`, `client/main.js`, `client/ui/shell.js`, `scripts/shot.mjs`
- Test: verified by screenshot, not unit tests.

**Interfaces:**
- Produces: `renderShell({ root, name, cards, dock, onNavigate, now })` and `greetingFor(hour): "GM" | "GA" | "GE" | "GN"` from `client/ui/shell.js`. `cards` is `[{ id, title, mount(el) }]`; `dock` is `[{ id, label, icon, enabled }]`.

- [ ] **Step 1: Install the display face**

**Samuel chose Space Grotesk** (SIL OFL). Fetch the Bold (700) weight as `.woff2` and save to `public/fonts/display.woff2`. The `@font-face` in `app.css` points at that exact path.

Non-negotiable: **self-hosted**. No CDN link, no Google Fonts URL. A cross-origin font request is blocked by this app's CSP and would silently leave the greeting in the fallback sans — which looks fine locally and wrong in production.

Verify the file starts with the magic bytes `wOF2` before moving on. Record the version and source URL in `docs/PROGRESS.md` so it can be re-fetched.

- [ ] **Step 2: Write the build pipeline and confirm three bundles**

Run: `npm run build`
Expected: `public/_worker.js`, `public/app.js`, `public/sw.js` all exist. `client/sw.js` may be a stub at this point:

```js
// Replaced in Task 19.
self.addEventListener("install", () => self.skipWaiting());
```

- [ ] **Step 3: Write the shell**

`client/ui/shell.js`:

```js
export function greetingFor(hour) {
  if (hour < 12) return "GM";
  if (hour < 17) return "GA";
  if (hour < 21) return "GE";
  return "GN";
}

export function renderShell({ root, name, cards, dock, onNavigate, now = new Date() }) {
  root.textContent = "";

  const header = document.createElement("header");
  header.className = "greeting";
  header.textContent = `${greetingFor(now.getHours())}, ${name}`;

  const grid = document.createElement("main");
  grid.className = "grid";
  grid.style.setProperty("--cards", String(cards.length));

  for (const card of cards) {
    const section = document.createElement("section");
    section.className = "card";
    section.dataset.card = card.id;

    const h = document.createElement("h2");
    h.textContent = card.title;

    const body = document.createElement("div");
    body.className = "card-body";

    section.append(h, body);
    grid.append(section);
    card.mount(body);
  }

  const bar = document.createElement("nav");
  bar.className = "dock";
  for (const tile of dock) {
    const button = document.createElement("button");
    button.className = "tile";
    button.type = "button";
    button.dataset.app = tile.id;
    button.disabled = !tile.enabled;
    button.setAttribute("aria-label", tile.label);
    button.textContent = tile.icon;
    if (tile.enabled) button.addEventListener("click", () => onNavigate(tile.id));
    bar.append(button);
  }

  root.append(header, grid, bar);
}
```

`public/index.html` — minimal shell with a strict CSP, no external anything:

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="theme-color" content="#101312">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'">
<title>SamuelOS</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="/app.css">
</head>
<body>
<div id="root"></div>
<script src="/app.js"></script>
</body>
</html>
```

`public/app.css` — Console tokens plus a content-driven dashboard grid, so Phase 1's two cards fill the width and later phases add columns without a rewrite:

```css
:root {
  --bg: #101312; --panel: #181c1a; --line: #2a302c;
  --ink: #d6dbd2; --dim: #7d857c;
  --ok: #8fd460; --bad: #ff6b57; --warn: #ffb454;
  --accent: #7fd4c1;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --sans: system-ui, -apple-system, "Segoe UI", sans-serif;
  --dock-h: 4.5rem;
}

@font-face {
  font-family: "SamuelOS Display";
  src: url("/fonts/display.woff2") format("woff2");
  font-weight: 700;
  font-display: block;
}

* { box-sizing: border-box; margin: 0; }
html, body { height: 100%; }

body {
  background: var(--bg);
  color: var(--ink);
  font-family: var(--sans);
  -webkit-font-smoothing: antialiased;
}

#root { height: 100dvh; display: grid; grid-template-rows: auto 1fr auto; }

.greeting {
  font-family: "SamuelOS Display", var(--sans);
  font-weight: 700;
  font-size: clamp(2rem, 6vw, 4.5rem);
  letter-spacing: -0.02em;
  padding: clamp(1rem, 3vh, 2.5rem) 1.25rem 0.75rem;
  text-align: center;
}

.grid {
  display: grid;
  gap: 0.75rem;
  padding: 0 0.75rem 0.75rem;
  min-height: 0;
  grid-template-columns: repeat(var(--cards, 2), minmax(0, 1fr));
}

.card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 0.5rem;
  display: grid;
  grid-template-rows: auto 1fr;
  min-height: 0;
}

.card > h2 {
  font-family: var(--mono);
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.18em;
  color: var(--dim);
  padding: 0.85rem 1rem 0.6rem;
}

/* Cards scroll internally; the page itself never scrolls on desktop. */
.card-body { overflow-y: auto; padding: 0 1rem 1rem; min-height: 0; }

.dock {
  height: var(--dock-h);
  border-top: 2px solid var(--ink);
  display: flex; gap: 0.75rem;
  align-items: center; justify-content: center;
  padding-bottom: env(safe-area-inset-bottom);
}

.tile {
  width: 2.75rem; height: 2.75rem;
  border-radius: 0.5rem;
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--ink);
  font-size: 1.1rem;
  cursor: pointer;
}
.tile:disabled { opacity: 0.35; cursor: default; }
.tile:not(:disabled):hover { border-color: var(--accent); }

@media (max-width: 860px) {
  /* Mobile: one column, the page scrolls, the dock stays pinned. */
  #root { height: auto; min-height: 100dvh; }
  .grid { grid-template-columns: 1fr; }
  .card { min-height: 60vh; }
  .card-body { overflow-y: visible; }
  .dock { position: sticky; bottom: 0; background: var(--bg); }
}
```

`scripts/shot.mjs` — an **authenticated** screenshot driver. The shared `Websites/screenshot.js` cannot log in and would only ever capture the login form. It must launch puppeteer, hit the dev origin, run first-run setup or login with a known test password, wait for `#root .card`, then capture. Accept a hash route as `argv[2]` and an output path as `argv[3]`.

Invoke with `MSYS_NO_PATHCONV=1` on Git Bash — MSYS mangles hash-route arguments into Windows paths.

- [ ] **Step 4: Verify by screenshot at both widths**

```bash
npm run build
npx wrangler dev --port 8787
```

Then in a second shell:

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/shell-desktop.png
```

Capture at 1440x900 and 390x844. Confirm the desktop shot has **no page scrollbar** and each card scrolls independently; confirm the mobile shot pins the dock. Commit both PNGs.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: app shell with greeting header, column grid and dock"
```

---

### Task 13: First-run setup and login

Much smaller than the E2E version it replaces: no data key, no recovery code, no verifier, no key stashing.

**Files:**
- Create: `client/ui/login.js`, `client/core/auth.js`
- Modify: `client/main.js`
- Test: `tests/client/auth.test.js`

**Interfaces:**
- Consumes: `deriveAuthToken`, `randomBytes`, `toHex` from `client/core/crypto.js`.
- Produces:
  - `client/core/auth.js`: `checkSetup(fetchImpl)` → `{ setup, kdfSalt, kdfIterations }`; `setupVault(password, fetchImpl)`; `login(password, fetchImpl)`; `changePassword(current, next, fetchImpl)`; `logout(fetchImpl)`. All throw `new Error("wrong-password")` on 401/403.
  - `client/ui/login.js`: `mountLogin(el, { onAuthenticated, fetchImpl })` rendering either first-run setup (password + confirm) or login (password), chosen by `checkSetup`.

- [ ] **Step 1: Write the failing test**

`tests/client/auth.test.js`, against an in-memory fake server that exercises the real derivation:

```js
it("setup generates a random kdf salt and sends 600000 iterations", async () => {
  // Assert the POSTed body has a 16-byte-hex salt and kdfIterations === 600000.
});
it("setup never sends the raw password", async () => {
  // The single most important assertion in this file.
});
it("login derives the same token as setup for the same password", async () => {});
it("login with a wrong password throws wrong-password", async () => {});
it("login fetches the salt from /api/kdf rather than assuming one", async () => {});
it("changePassword sends both the current and the new token", async () => {});
it("changePassword never sends either raw password", async () => {});
it("uses the server's stated iteration count, not a hardcoded one", async () => {
  // If the server ever raises 600k, the client must follow without a rebuild.
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client auth`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write the implementation**

`client/core/auth.js`:

```js
import { deriveAuthToken, randomBytes, toHex } from "./crypto.js";

const ITERATIONS = 600000;

async function postJson(fetchImpl, path, body) {
  const res = await fetchImpl(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 401 || res.status === 403) throw new Error("wrong-password");
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return res.json();
}

export async function checkSetup(fetchImpl = fetch) {
  const res = await fetchImpl("/api/kdf");
  if (!res.ok) throw new Error(`kdf failed: ${res.status}`);
  return res.json();
}

export async function setupVault(password, fetchImpl = fetch) {
  const kdfSalt = toHex(randomBytes(16));
  const authToken = await deriveAuthToken(password, kdfSalt, ITERATIONS);
  return postJson(fetchImpl, "/api/setup", {
    authToken, kdfSalt, kdfIterations: ITERATIONS, deviceId: await deviceId(),
  });
}

export async function login(password, fetchImpl = fetch) {
  const kdf = await checkSetup(fetchImpl);
  if (!kdf.setup) throw new Error("not-set-up");
  // Use the server's stated iteration count so raising it later needs no
  // client rebuild.
  const authToken = await deriveAuthToken(password, kdf.kdfSalt, kdf.kdfIterations);
  return postJson(fetchImpl, "/api/login", { authToken, deviceId: await deviceId() });
}

export async function changePassword(currentPassword, newPassword, fetchImpl = fetch) {
  const kdf = await checkSetup(fetchImpl);
  return postJson(fetchImpl, "/api/password", {
    currentAuthToken: await deriveAuthToken(currentPassword, kdf.kdfSalt, kdf.kdfIterations),
    newAuthToken: await deriveAuthToken(newPassword, kdf.kdfSalt, kdf.kdfIterations),
  });
}

export async function logout(fetchImpl = fetch) {
  return postJson(fetchImpl, "/api/logout", {});
}

export async function deviceId() {
  const { openDb, get, put } = await import("./idb.js");
  const db = await openDb();
  const row = await get(db, "meta", "deviceId");
  if (row) return row.v;
  const id = crypto.randomUUID();
  await put(db, "meta", { k: "deviceId", v: id });
  return id;
}
```

Note the password change keeps the **same** `kdf_salt` — only the server-side `password_salt` rotates. That is deliberate: rotating `kdf_salt` would require re-deriving on every device before they could log in again.

`client/ui/login.js` renders one of two states from `checkSetup()`: first-run (password + confirm, minimum 12 characters, mismatch blocked) or login (password only). Show a clear error on `wrong-password`. On success call `onAuthenticated()`.

Wire `client/main.js`: call `checkSetup`, mount login if unauthenticated, mount the shell once a session exists. Treat a 401 from any API call as "session expired" and return to the login screen without wiping local data.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client auth`
Expected: PASS, 8 tests.

- [ ] **Step 5: Screenshot both states and commit**

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/login.png
git add -A
git commit -m "feat: first-run setup and login"
```

---

### Task 14: The Habits card

**Files:**
- Create: `client/ui/habits.js`
- Modify: `client/main.js`, `public/app.css`
- Test: `tests/client/habits-model.test.js`

**Interfaces:**
- Consumes: `computeStreaks`, `isComplete`, `isPaused` from `client/core/streak.js`; `todayCivil` from `client/core/civil.js`; the store.
- Produces: `createHabitsModel(store)` with `load(today)`, `isDone(id, today)`, `quantity(id, today)`, `toggle(id, today)`, `setQuantity(id, today, value)`, `add({name, kind, target, unit}, today)`, `reorder(ids)`, `pause(id, reason, from, to)`, `resume(id, today)`, `archive(id)`, `streaks(today)`; and `mountHabits(el, model)`.

- [ ] **Step 1: Write the failing test**

`tests/client/habits-model.test.js` — ten cases:

- `add()` stamps `createdOn` from the **caller's** `today`, never `new Date()` inside the model — that is what makes "a new habit cannot break an existing run" testable
- `add()` appends with increasing `order`
- toggle a checkbox habit on and off
- a partial quantity records but does not complete
- a quantity habit at target completes
- **one `habit_entry` per habit per day, not one per toggle** — toggling three times leaves exactly one entry (id `entry:<habitId>:<date>`, so a repeat overwrites)
- `pause()` records the reason and a null `to` for open-ended
- `resume()` **closes** the open pause by setting `to`, rather than deleting it — the history of why a streak survived must stay auditable
- `streaks()` reports overall and per-habit numbers
- `archive()` excludes the habit from the overall requirement without deleting it

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client habits-model`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write the model and view**

Honour, in `createHabitsModel(store)`:

- `add()` takes `today` as an argument and stamps `createdOn` from it.
- Entry ids are `entry:<habitId>:<date>` so a repeat toggle overwrites rather than appends.
- `resume()` sets `to` on the open pause; it never removes it.
- `archive()` sets `archived: true`; it never deletes.
- **Quantity habits must be created with `target >= 1`** — `client/core/streak.js` documents that assumption and this model is what enforces it. Reject or clamp at creation.

`mountHabits(el, model)` renders: the overall streak as the card's headline number; the ordered habit list with a checkbox or stepper per row plus its own streak; a compact 30-day completion grid; and an "Add habit" control. Drag to reorder persists `order`.

**Escape every habit name before it reaches the DOM — use `textContent`, never `innerHTML`.**

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client habits-model`
Expected: PASS, 10 tests.

- [ ] **Step 5: Verify by screenshot**

Seed **three habits — one checkbox, one quantity mid-progress, one paused — plus two weeks of entries**, so the screenshot actually proves the streak number, the stepper and the pause badge all render. A seed that only inserts habits produces a screenshot missing most of what this task exists to build.

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/habits.png
```

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: habits card with streaks, quantities, pauses and reordering"
```

---

### Task 15: The Tasks card

**Files:**
- Create: `client/ui/tasks.js`
- Modify: `client/main.js`, `public/app.css`
- Test: `tests/client/tasks-model.test.js`

**Interfaces:**
- Consumes: `sectionTasks` from `client/core/sort-tasks.js`; `nextOccurrence` from `client/core/repeat.js`; the store.
- Produces: `createTasksModel(store)` with `load()`, `add(fields)`, `update(id, fields)`, `complete(id, today)`, `remove(id)`, `sections(today)`, `projects()`, `addProject(name)`, `removeProject(id)`; and `mountTasks(el, model)`.

- [ ] **Step 1: Write the failing test**

`tests/client/tasks-model.test.js` — ten cases:

**completion:** a one-time task disappears from every section · a repeating task is **rescheduled**, not completed away (`completedAt` stays null, `due` advances) · a **completion-anchored** repeat anchors to `today`, not to the old due date (completed 08-10 with `{kind:"days", n:3}` → `2026-08-13`, not `2026-08-04`) · a scheduled date advances too when there is no due date · a repeating task with an **unrecognised** rule completes rather than looping forever

**sections:** the five sections order correctly with one task in each

**projects as labels:** a project is created by naming it, with no tasks required · an undated project task stays in `projects` · a **dated** project task is lifted into its date section · deleting a project **orphans** its tasks rather than deleting them

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client tasks-model`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write the model and view**

The one piece of real logic is `complete()`:

```js
export async function completeTask(store, task, today) {
  const body = task.body;
  if (!body.repeat) {
    return store.put("task", task.id, { ...body, completedAt: Date.now() });
  }

  const anchorDate = body.repeat.anchor === "completion" ? today : (body.due || body.scheduled || today);
  const next = nextOccurrence(body.repeat, anchorDate);

  // An unrecognised rule must complete the task, not loop or strand it.
  if (!next) return store.put("task", task.id, { ...body, completedAt: Date.now() });

  return store.put("task", task.id, {
    ...body,
    completedAt: null,
    due: body.due ? next : null,
    scheduled: body.scheduled ? next : null,
  });
}
```

The view renders the five sections in order with a heading each, an "Add task" button pinned to the top of the card, and an editor taking title, due, scheduled, repeat kind + interval + **anchor**, project and notes. Dated tasks show their project as a chip.

**Ordering within a section** (deferred here from Task 5): `scheduledToday` and `projects` arrive unsorted. Sort them explicitly in the view — `scheduledToday` by title, `projects` grouped by project name then title — so the list is stable rather than dependent on insertion order.

**All user text reaches the DOM through `textContent`.**

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client tasks-model`
Expected: PASS, 10 tests.

- [ ] **Step 5: Verify by screenshot**

Seed at least one task in **every** section, including a repeating one and a project-labelled one. A screenshot with three empty sections proves nothing.

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/tasks.png
```

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: tasks card with five sections, repeats and project labels"
```

---

### Task 15A: Wire the sync engine into the running app

**Added 2026-08-11, mid-build.** Task 10 built `client/core/sync.js` and tested it thoroughly, but **no task ever called it from application code.** `grep -rn "createSync" client/ --include=*.js` returns only its own definition. The app is currently local-only: records are written to IndexedDB and queued in the outbox, and nothing ever reaches the server after login.

That makes inert every property the build has spent tasks defending — the LWW tiebreak, `shared/merge.js` having exactly one implementation, tombstones, the D1 chunking, the rejected-row contract. This task connects them.

**Files:**
- Modify: `client/main.js`, `client/ui/shell.js`, `public/app.css`
- Test: `tests/client/boot-sync.test.js`

**Interfaces:**
- Consumes: `createSync` from `client/core/sync.js`; `createStore`; `screenFor` and `checkSession` from `client/core/auth.js`.
- Produces: `syncStatusLabel(status): string` — a pure exported function mapping `"syncing" | "idle" | "offline" | "error"` to the text shown in the shell.

- [ ] **Step 1: Write the failing test**

`tests/client/boot-sync.test.js`. Keep it pure — no DOM, no jsdom. Test the wiring decisions, not the mounting:

```js
import { describe, it, expect } from "vitest";
import { syncStatusLabel } from "../../client/main.js";

describe("syncStatusLabel", () => {
  it("names each status", () => {
    expect(syncStatusLabel("syncing")).toBe("Syncing…");
    expect(syncStatusLabel("idle")).toBe("Synced");
    expect(syncStatusLabel("offline")).toBe("Offline");
    expect(syncStatusLabel("error")).toBe("Sync failed");
  });

  it("does not claim success for an unrecognised status", () => {
    // A default of "Synced" would tell the owner his data is safe when the
    // engine is in a state nobody anticipated. Anything but that.
    expect(syncStatusLabel("wat")).not.toBe("Synced");
    expect(syncStatusLabel(undefined)).not.toBe("Synced");
  });
});
```

Then, in the same file, tests for the sync lifecycle using a fake sync object (`{ start, stop, runOnce }` as `vi.fn()`s) and the real `startSyncing` helper you are about to write:

- **sync starts when the session is authenticated** — `start()` called once
- **sync does NOT start when unauthenticated** — the owner is looking at a login form; pushing an outbox he has not authenticated for would 401 in a loop
- **sync does NOT start when offline at boot** — but the store is still readable, so the app is usable
- **a 401 from a sync run returns the app to login** and calls `stop()`, so it does not keep retrying against a dead session
- **a 401 does NOT clear IndexedDB** — assert the store's `list()` still returns its rows afterwards

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client boot-sync`
Expected: FAIL — `syncStatusLabel` and `startSyncing` do not exist.

- [ ] **Step 3: Implement**

In `client/main.js`:

```js
import { createSync } from "./core/sync.js";

const SYNC_LABELS = {
  syncing: "Syncing…",
  idle: "Synced",
  offline: "Offline",
  error: "Sync failed",
};

// Never defaults to "Synced": telling the owner his data is safe when the
// engine is in an unanticipated state is the one wrong answer here.
export function syncStatusLabel(status) {
  return SYNC_LABELS[status] || "Sync unknown";
}

// Extracted so the lifecycle is testable without a DOM. `deps` supplies the
// sync object and the callbacks so tests can drive it with fakes.
export function startSyncing({ sync, screen, onStatus, onSessionLost }) {
  if (screen !== "shell") return null;   // not authenticated, or offline at boot

  sync.start(5 * 60 * 1000);

  // A 401 mid-session means the cookie expired. Stop retrying and send the
  // owner back to login -- but never touch IndexedDB. His data is still his.
  return sync;
}
```

Wire it into `boot()`: after `screenFor` returns `"shell"`, create the sync engine over the same store the cards use, pass `onStatus` through to a shell indicator, and register a `visibilitychange`/`focus` listener that calls `runOnce()` when the tab regains focus.

**Handle the mid-session 401.** `createSync`'s `onStatus` reports `"error"` for a non-ok response but does not distinguish a 401. Give `createSync` an `onUnauthorized` callback, or inspect the status where the fetch happens — either is fine, but the behaviour must be: stop the timer, mount the login screen, **leave IndexedDB untouched.** Say in your report which you chose.

In `client/ui/shell.js`, render the status as a small muted line near the greeting, reusing the `.offline-banner` treatment rather than inventing a second style.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client boot-sync`, then the full `npx vitest run`.

- [ ] **Step 5: Verify two devices actually converge**

This is the point of the whole task, so prove it rather than assuming.

With `wrangler dev` running, write a script under `scripts/` that opens **two separate IndexedDB databases** (simulating two devices with different `deviceId`s) over the same dev server, writes a habit on one, syncs both, and asserts the record appears on the other. Commit the script; it is the only end-to-end proof the sync path works.

Report what it printed.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: wire the sync engine into boot with a status indicator"
```

---

### Task 15B: Adopt the global origin and session gate

**Added 2026-08-11, mid-build, after a security finding.** Task 7's review caught that `/api/setup` had no `checkOrigin`, allowing a cross-origin page to permanently claim an unclaimed vault. It was fixed — but only that one handler.

SamuelOS checks origin **per handler**, which is why a handler could be missed. Its three sibling projects in this repo family ([[My Email]], Tempmail, [[Undercut]]) all apply the check **globally in the router**, making the omission structurally impossible. Undercut has the most evolved shape and is the model here:

```js
// Machine endpoints: own auth, no origin check, no session.
if (path.startsWith("/api/poll/")) { ... return early ... }

const method = request.method;
if (method !== "GET" && method !== "HEAD" && !checkOrigin(request)) {
  return json({ error: "origin check failed" }, 403);
}

if (!OPEN_PREFIXES.some((p) => path.startsWith(p))) {
  await requireSession(request, env);
}
```

Do this **now**, before Tasks 16, 18 and 20 add more routes. Every route added after this inherits both gates for free; every route added before it needs remembering.

**Files:**
- Modify: `src/index.js`, `src/api/auth.js`, `src/api/setup.js`, `src/api/sync.js`
- Test: `tests/server/gates.test.js`

- [ ] **Step 1: Write the failing test**

`tests/server/gates.test.js` — tests the *router*, not individual handlers, because the whole point is that the guarantee is structural:

- **every non-GET route rejects a cross-origin request with 403** — enumerate the routes explicitly rather than sampling: `/api/setup`, `/api/login`, `/api/logout`, `/api/password`, `/api/sessions/revoke-all`, `/api/sync`
- **GET routes are not origin-gated** — `/api/kdf` and `/api/sync` (GET) still work without an `Origin` header, since a browser navigation and a same-origin `fetch` differ here and blocking GETs would break the app
- **every route except the open set requires a session** — enumerate: `/api/sync` (both verbs), `/api/sessions`, `/api/password` all 401 without a cookie
- **the open set is exactly `/api/health`, `/api/kdf`, `/api/setup`, `/api/login`, `/api/logout`** — assert each is reachable without a cookie. A route silently joining this list later is the regression to catch.
- **a machine-endpoint prefix is exempt from BOTH gates** — Task 18 adds `/api/tick`, called by a Worker with no `Origin` header and no session. Add the prefix branch now with a stub that 404s, and assert the stub is reached (not 403'd, not 401'd) with no origin and no cookie. **Without this, Task 18's pinger would be silently 403'd and the morning push would stop working with nothing visibly broken** — the exact failure Undercut's build hit.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server gates`
Expected: FAIL — the machine-endpoint branch does not exist, and several routes are gated per-handler rather than centrally.

- [ ] **Step 3: Implement**

Restructure `route()` in `src/index.js` in exactly this order:

1. `/api/health` — open, returns immediately
2. **machine endpoints** (`/api/tick` prefix) — own auth, both gates skipped, returns immediately
3. **origin gate** — all non-GET/HEAD requests
4. **session gate** — everything not in `OPEN_PREFIXES`
5. route dispatch
6. static asset fallthrough

Then **delete the now-redundant per-handler `checkOrigin` calls** from `handleLogin`, `handleSetup`, `handlePassword` and `handleRevokeAll`, and the per-handler `requireSession` calls that the central gate now covers. Leaving both would not be wrong, but it would re-establish the belief that each handler is responsible for its own gating — which is the belief that produced the original hole.

Declare `OPEN_PREFIXES` as a single exported const so the test can assert against the same list the router uses, rather than a copy that can drift.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run --project server` — the existing auth and sync suites must stay green. If a per-handler test now fails because the central gate returns a different status than the handler did, **fix the test to expect the central behaviour** and say so in your report; that is a genuine behaviour change, not a regression.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor: central origin and session gates in the router"
```

---

### Task 16: Settings

**Files:**
- Create: `client/ui/settings.js`, `src/api/settings.js`
- Modify: `src/index.js`, `client/main.js`
- Test: `tests/server/settings.test.js`

**Interfaces:**
- Produces: `GET|POST /api/debrief-settings` reading and writing `debrief_state`; `mountSettings(el, { store, fetchImpl })`.

- [ ] **Step 1: Write the failing test**

`tests/server/settings.test.js` — eight cases: the route is session-gated on both verbs · POST persists `debriefTime`, `debriefEnabled` and `timezone` · GET reads them back · defaults are `09:00`, enabled, `America/New_York` · an invalid time (`"25:00"`, `"9:00"`, `"abc"`) is rejected 400 · an unknown IANA zone is rejected 400 · a cross-origin POST is 403 · POST is idempotent.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server settings`
Expected: FAIL — route 404s.

- [ ] **Step 3: Implement**

Settings screen sections: **change password** (current + new + confirm, via `changePassword` from Task 13) · **debrief time and on/off** · **day boundary** · **manage habit pauses** · **backup export/import** (wired in Task 17) · **active sessions with "sign out everywhere"**.

The debrief time writes to **two** places: the encrypted-free `settings` record for UI state, and `POST /api/debrief-settings` for the server that actually fires the push. If they disagree, **the server's copy is what fires** — surface the server value in the UI, not the local one.

Validate the time server-side with a strict `^([01]\d|2[0-3]):[0-5]\d$`, and validate the timezone by attempting `Intl.DateTimeFormat(undefined, { timeZone })` and catching.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project server settings`
Expected: PASS, 8 tests.

- [ ] **Step 5: Screenshot and commit**

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/settings" docs/screenshots/settings.png
git add -A
git commit -m "feat: settings with password change, debrief schedule and sessions"
```

---

### Task 17: Backup export and import

**Files:**
- Create: `client/ui/backup.js`
- Test: `tests/client/backup.test.js`

**Interfaces:**
- Produces: `exportBackup(store)` → JSON string; `parseBackup(text)`; `importBackup(store, parsed, { mode })` where mode is `"replace" | "merge"`, returning `{ unchanged, added, newer }`.

**No API route** — both directions run in the browser against IndexedDB, which already holds the complete dataset.

- [ ] **Step 1: Write the failing test**

`tests/client/backup.test.js` — nine cases:

- round-trips: export, wipe the store, import, records identical
- the export contains readable task titles, and the UI copy says so — **this file is not encrypted** and where it is stored matters
- `replace` mode wipes records absent from the file
- `merge` mode keeps a local record newer than the file's, using the same LWW rule as sync
- `merge` reports accurate `unchanged` / `added` / `newer` counts
- **a truncated file is rejected atomically, writing nothing** — validate the whole file before the first write
- a file with a future `version` is rejected
- a file with the wrong `format` string is rejected
- habit history (`habit_entry`, `habit_pause`) survives a round trip

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client backup`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement**

File shape:

```json
{
  "format": "samuelos-backup",
  "version": 1,
  "exportedAt": 1786700000000,
  "records": [
    { "id": "", "type": "", "updated_at": 0, "device_id": "", "deleted": 0, "body": {} }
  ]
}
```

Validate `format`, `version` and every row's shape **before writing anything**, so a truncated file cannot leave the store half-imported. Import shows a count summary before committing.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client backup`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: backup export and replace/merge import"
```

---

### Task 18: Push, server side

**Files:**
- Create: `src/lib/webpush.js`, `src/lib/hmac.js`, `src/db/push.js`, `src/db/debrief.js`, `src/api/push.js`, `src/api/tick.js`, `scripts/generate-vapid.mjs`
- Modify: `src/index.js`
- Test: `tests/server/push.test.js`, `tests/server/tick.test.js`

**Interfaces:**
- Produces: `sendPush(env, subscription, payload)`; `POST /api/push/subscribe`; `POST /api/tick`.

**Vendor `src/lib/webpush.js` from Undercut** (`Websites/Undercut/src/lib/webpush.js`) — it is the RFC 8291 implementation already proven against Samuel's iPhone. Copy it; do not rewrite it.

- [ ] **Step 1: Write the failing tests**

`tests/server/tick.test.js` — the ones that matter:

```js
it("is reachable WITHOUT a session", async () => {
  // If a later refactor sweeps /api/tick behind the session gate or the origin
  // check, the cron pinger is silently 403'd and the product stops working
  // with nothing visibly broken. Undercut hit exactly this.
});
it("403s a bad HMAC signature", async () => {});
it("403s a missing signature header", async () => {});
it("204s when the configured time has not arrived", async () => {});
it("sends when the configured time HAS arrived", async () => {});
it("does not send twice on the same civil day", async () => {});
it("does not send when debrief_enabled is 0", async () => {});
it("does not send when composeDebrief returns null", async () => {
  // Nothing outstanding is not worth a 9 AM notification.
});
it("records a failure in debrief_state.last_result rather than swallowing it", async () => {
  // An empty catch inside ctx.waitUntil is less observable than no catch.
});
it("respects the configured timezone when deciding whether the time has arrived", async () => {});
it("puts the rendered title and body in the push payload", async () => {
  // The service worker does no computation; everything it displays comes
  // from here.
});
```

`tests/server/push.test.js` — subscribe is session-gated; stores `endpoint`/`p256dh`/`auth`; is idempotent on a repeated endpoint; 400s a malformed subscription.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run --project server tick push`
Expected: FAIL.

- [ ] **Step 3: Implement**

`/api/tick` reads `debrief_state`, compares the current wall-clock time in `timezone` against `debrief_time`, and checks `last_sent_at` falls on an earlier civil day. On a hit it calls `composeDebrief` (Task 11) and, if that returns non-null, sends the rendered payload to every stored subscription.

Write the outcome to `debrief_state.last_result` in **every** branch including failure. Never wrap the send in a bare `try {} catch {}` inside `ctx.waitUntil`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run --project server tick push`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: web push, HMAC tick endpoint and 9 AM debrief delivery"
```

---

### Task 19: Service worker and the PWA layer

Much simpler than the E2E version: the worker decrypts nothing and computes nothing. It displays what the payload carries.

**Files:**
- Create: `client/sw.js` (replacing the stub), `public/manifest.webmanifest`, `public/icons/*`, `scripts/make-icons.mjs`
- Modify: `client/main.js`, `client/ui/settings.js`
- Test: `tests/client/sw-logic.test.js`

**Interfaces:**
- Produces: `handlePush(event, deps)` — extracted from the service worker so it is testable without a real SW environment. `deps` is `{ showNotification }`.

- [ ] **Step 1: Write the failing test**

`tests/client/sw-logic.test.js` — five cases:

```js
it("shows the title and body from the payload", async () => {});
it("falls back to a generic notification when the payload is empty", async () => {});
it("falls back when the payload is not valid JSON", async () => {});
it("never throws out of handlePush", async () => {
  // An unhandled rejection in a push handler kills the notification entirely.
});
it("does not fetch anything", async () => {
  // The payload is self-contained; a fetch here would fail when offline and
  // is the seam a future E2E retrofit would reopen deliberately.
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client sw-logic`
Expected: FAIL.

- [ ] **Step 3: Implement**

`client/sw.js` wires `handlePush` into `self.addEventListener("push", ...)` and adds a shell cache. Three rules the cache must follow, each learned the hard way on this stack:

1. **Never cache-first the HTML shell** — that strands the installed PWA on its install-time build with no update path.
2. **Ignore all cross-origin requests** in the fetch handler. A service worker `fetch()` to another origin is blocked by CSP `connect-src`, and proxying one silently broke CubingClubs from the second visit onward.
3. `boot()` must have an offline path, or an offline reload renders a blank page.

`public/manifest.webmanifest`: `display: "standalone"`, `background_color` and `theme_color` both `#101312`, name `SamuelOS`, icons at 192 and 512.

Settings gains an "Enable notifications" control. **Attach it with `addEventListener`, never `onclick = enablePush`** — a bare assignment of an imported binding throws at *render* time and blanks the whole screen, which is the bug Undercut shipped and caught in review.

- [ ] **Step 4: Run test and verify the whole suite**

```bash
npx vitest run
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/settings" docs/screenshots/settings.png
```

Confirm the settings screen renders fully with the notification control present — not a blank panel.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: service worker and PWA layer"
```

---

### Task 20: Cron pinger, deploy runbook and go-live

**Files:**
- Create: `cron-pinger/wrangler.toml`, `cron-pinger/src/index.js`, `README.md`, `docs/DEPLOY.md`
- Test: `tests/server/deploy-readiness.test.js`

- [ ] **Step 1: Write the failing test**

`tests/server/deploy-readiness.test.js` — the guarantees that are cheap to check and expensive to discover live:

```js
it("serves X-Robots-Tag from the WORKER, not from _headers", async () => {
  // Pages advanced mode ignores _headers for assets served via
  // env.ASSETS.fetch, so a header set there would be silently absent.
});
it("404s /api/unknown as JSON rather than serving index.html at 200", async () => {});
it("treats /api/sync/ and /api/sync identically", async () => {
  // My Email shipped a 405 because a trailing slash hit the asset fallback.
});
it("requires a session on every /api route except /api/kdf, /api/setup, /api/login and /api/tick", async () => {
  // Enumerate the routes explicitly rather than sampling.
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server deploy-readiness`
Expected: FAIL on whichever guarantees are not yet true.

- [ ] **Step 3: Write the pinger and the runbook**

`cron-pinger/src/index.js` is ~30 lines: on `scheduled`, HMAC-sign a timestamped body with `TICK_SECRET` and POST it to `${APP_ORIGIN}/api/tick`. **`APP_ORIGIN` must have no trailing slash** — My Email's relay lost hours to exactly that.

`docs/DEPLOY.md` must state plainly:

- The pinger is **dashboard-pasted**, not CLI-deployed: Pages-scoped tokens cannot deploy Workers.
- Attaching `os.374585.xyz` is a **dashboard step** — the deploy token has no DNS scope.
- `TICK_SECRET` must be a **Secret**, not a plaintext variable. Soda City Cubing's was left plaintext and became dashboard-readable.
- Watch for a **trailing newline** when setting secrets via `wrangler secret put`; it silently breaks comparison.
- A cron-only Worker showing **"No URLs enabled"** is normal — routes and schedules are unrelated.
- For ~15 minutes after a Pages deploy, roughly 1 request in 20 to a brand-new route can still hit the old build. Do not debug a fresh route until propagation settles.
- iOS web push requires the PWA be **installed to the home screen**.
- **Password recovery:** a forgotten password is fixed by updating the vault row directly. Document the exact `wrangler d1 execute` command. This escape hatch exists because SamuelOS is not end-to-end encrypted (spec §8) — state that explicitly so nobody "hardens" it away.
- **The security posture, in plain words:** the server can read everything; anyone with the password or the Cloudflare account can read everything; a D1 leak is a real data leak. Do not overclaim.

- [ ] **Step 4: Deploy and verify live**

```bash
npm run build
npx wrangler d1 create samuelos-db
npx wrangler pages deploy public --project-name samuelos --branch main --commit-dirty=true
```

Verify on the live origin, not locally: setup completes · login works from a second device · a task written on one device appears on the other · `X-Robots-Tag` present · `/api/tick` 403s without a signature · after Samuel installs the PWA and enables notifications, a real 9 AM push arrives with real counts.

**Stop and hand over to Samuel** for: creating the D1 binding in the dashboard, pasting the pinger Worker, attaching the custom domain, and setting `TICK_SECRET`, `SESSION_SECRET` and the VAPID keys.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: cron pinger, deploy runbook and live verification"
```

---

## Verification checklist

Before declaring Phase 1 complete, all of these must be true and evidenced:

- [ ] `npx vitest run` — both projects green, no skips.
- [ ] Screenshots committed for shell (desktop + mobile), login, habits, tasks, settings — **every screen, not just the first.**
- [ ] A record written on the desktop appears on the phone and vice versa.
- [ ] Password change verified to leave every record body untouched.
- [ ] Backup exported, store wiped, backup imported, data identical.
- [ ] A real 9 AM push received on the iPhone with correct counts.
- [ ] **`grep -rn "json_extract\|JSON.parse" src/` returns hits only in `src/debrief.js` and `src/lib/http.js`** — the body-is-opaque rule holds, and a future E2E retrofit stays cheap. `http.js`'s hit is `readJson` parsing the request *envelope* (the `{ rows: [...] }` wrapper) to reach the rows; the rows' `body` fields stay strings and are never parsed. Any third file appearing here is a spec violation.
- [ ] `docs/PROGRESS.md` current; no bracketed placeholders anywhere.
