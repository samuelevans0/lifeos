# SamuelOS Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the SamuelOS spine — a private, end-to-end-encrypted, local-first PWA at `os.374585.xyz` with Habits, Tasks, Settings, backup/restore, and a 9 AM debrief push.

**Architecture:** Cloudflare Pages in advanced mode (`src/` bundled by esbuild to `public/_worker.js`) over D1. The browser holds the only plaintext: IndexedDB is the source of truth, every record is individually AES-256-GCM encrypted before it touches the network, and the server stores opaque ciphertext keyed by id/type/timestamp. Client source lives in `client/` and is bundled to `public/app.js` and `public/sw.js`, so the service worker is a classic script with no module-worker support question on iOS.

**Tech Stack:** Cloudflare Pages + D1 + Workers (cron pinger), vanilla ES modules bundled with esbuild, WebCrypto (PBKDF2/HKDF/AES-GCM), IndexedDB, RFC 8291 web push, vitest + `@cloudflare/vitest-pool-workers`.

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
- **`debrief_time`, `debrief_enabled` and `timezone` are the only plaintext user settings.** Everything else is encrypted. Do not add a second exception without a spec change.
- **Never add AI co-author trailers to commits.**
- Node `>=20`. `compatibility_date = "2026-06-01"`.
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
    db/vault.js                 vault row read/create/rewrap
    db/records.js               sync upsert with LWW + 100-param chunking
    db/sessions.js              session create/verify/revoke/list
    db/push.js                  subscription storage
    db/debrief.js               debrief_state read/write
    api/setup.js                POST /api/setup
    api/auth.js                 POST /api/login|logout|password, GET /api/sessions
    api/sync.js                 GET|POST /api/sync
    api/debrief.js              GET /api/debrief
    api/push.js                 POST /api/push/subscribe
    api/tick.js                 POST /api/tick  (HMAC, NOT session-gated)
  shared/                       imported by BOTH bundles
    merge.js                    PURE last-write-wins resolution
  client/                       CLIENT — bundled to public/app.js and public/sw.js
    main.js                     app entry: boot, unlock, route
    sw.js                       service worker entry
    core/crypto.js              key hierarchy, wrap/unwrap, record encrypt/decrypt
    core/idb.js                 IndexedDB wrapper
    core/store.js               local-first read/write + durable outbox
    core/sync.js                pull/push engine with backoff
    core/repeat.js              PURE next-occurrence engine
    core/streak.js              PURE streak engine
    core/sort-tasks.js          PURE five-section ordering
    core/civil.js               PURE civil-date helpers (the only place Date is touched)
    core/debrief.js             PURE projection builder + notification text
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

**Why `client/` is bundled rather than served as modules:** `core/crypto.js`, `core/civil.js`, `core/sort-tasks.js` and `core/debrief.js` are imported by *both* `main.js` and `sw.js`. Module service workers need iOS 16.4+; bundling to a classic IIFE removes that constraint entirely and keeps the source decomposed.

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
  "engines": { "node": ">=20" },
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

### Task 6: The crypto layer

**Files:**
- Create: `client/core/crypto.js`
- Test: `tests/client/crypto.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `randomBytes(n): Uint8Array`
  - `deriveMasterKey(password, saltKdf, iterations): Promise<Uint8Array>`
  - `deriveSubkey(masterKeyBytes, info): Promise<Uint8Array>`
  - `authTokenFrom(masterKeyBytes): Promise<string>` — hex, sent to the server
  - `kekFrom(masterKeyBytes): Promise<CryptoKey>`
  - `generateDek(): Promise<Uint8Array>`
  - `wrapDek(kek, dekBytes): Promise<{ iv: Uint8Array, ciphertext: Uint8Array }>`
  - `unwrapDek(kek, iv, ciphertext): Promise<Uint8Array>`
  - `importDek(dekBytes, extractable=false): Promise<CryptoKey>`
  - `encryptRecord(dekKey, obj): Promise<{ iv: Uint8Array, ciphertext: Uint8Array }>`
  - `decryptRecord(dekKey, iv, ciphertext): Promise<object>`
  - `makeVerifier(dekKey)` / `checkVerifier(dekKey, iv, ciphertext): Promise<boolean>`
  - `generateRecoveryCode(): string` — 24 chars, Crockford base32, grouped `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`
  - `toHex(bytes)` / `fromHex(hex)` / `toB64(bytes)` / `fromB64(str)`

- [ ] **Step 1: Write the failing test**

`tests/client/crypto.test.js`:

```js
import { describe, it, expect } from "vitest";
import {
  randomBytes, deriveMasterKey, deriveSubkey, authTokenFrom, kekFrom,
  generateDek, wrapDek, unwrapDek, importDek, encryptRecord, decryptRecord,
  makeVerifier, checkVerifier, generateRecoveryCode, toHex, fromHex, toB64, fromB64,
} from "../../client/core/crypto.js";

const ITER = 1000; // Tests use a low count for speed; production uses 600_000.

describe("encoding", () => {
  it("round-trips hex", () => {
    const b = randomBytes(32);
    expect(fromHex(toHex(b))).toEqual(b);
  });
  it("round-trips base64", () => {
    const b = randomBytes(40);
    expect(fromB64(toB64(b))).toEqual(b);
  });
});

describe("key derivation", () => {
  it("is deterministic for the same password and salt", async () => {
    const salt = randomBytes(16);
    const a = await deriveMasterKey("hunter2", salt, ITER);
    const b = await deriveMasterKey("hunter2", salt, ITER);
    expect(toHex(a)).toBe(toHex(b));
  });

  it("differs for a different password", async () => {
    const salt = randomBytes(16);
    const a = await deriveMasterKey("hunter2", salt, ITER);
    const b = await deriveMasterKey("hunter3", salt, ITER);
    expect(toHex(a)).not.toBe(toHex(b));
  });

  it("differs for a different salt", async () => {
    const a = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    const b = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    expect(toHex(a)).not.toBe(toHex(b));
  });

  it("SEPARATES the auth token from the wrapping key", async () => {
    const mk = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    const auth = await deriveSubkey(mk, "samuelos:auth");
    const wrap = await deriveSubkey(mk, "samuelos:wrap");
    // If these ever match, the server could derive the wrapping key from
    // what it is sent at login, and the whole design collapses.
    expect(toHex(auth)).not.toBe(toHex(wrap));
  });

  it("produces a hex auth token", async () => {
    const mk = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    expect(await authTokenFrom(mk)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("data key wrapping", () => {
  it("round-trips through the password path", async () => {
    const mk = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    const kek = await kekFrom(mk);
    const dek = await generateDek();
    const { iv, ciphertext } = await wrapDek(kek, dek);
    expect(toHex(await unwrapDek(kek, iv, ciphertext))).toBe(toHex(dek));
  });

  it("fails to unwrap with the wrong key", async () => {
    const dek = await generateDek();
    const kek1 = await kekFrom(await deriveMasterKey("right", randomBytes(16), ITER));
    const kek2 = await kekFrom(await deriveMasterKey("wrong", randomBytes(16), ITER));
    const { iv, ciphertext } = await wrapDek(kek1, dek);
    await expect(unwrapDek(kek2, iv, ciphertext)).rejects.toThrow();
  });

  it("lets a password change re-wrap the SAME data key", async () => {
    const dek = await generateDek();
    const oldKek = await kekFrom(await deriveMasterKey("old", randomBytes(16), ITER));
    const newKek = await kekFrom(await deriveMasterKey("new", randomBytes(16), ITER));

    const wrapped1 = await wrapDek(oldKek, dek);
    const recovered = await unwrapDek(oldKek, wrapped1.iv, wrapped1.ciphertext);
    const wrapped2 = await wrapDek(newKek, recovered);
    const finalDek = await unwrapDek(newKek, wrapped2.iv, wrapped2.ciphertext);

    // The data key survived the password change untouched, so no record
    // needs re-encrypting. This is the property Crossposter lacks.
    expect(toHex(finalDek)).toBe(toHex(dek));
  });

  it("supports a second wrapping under a recovery code", async () => {
    const dek = await generateDek();
    const code = generateRecoveryCode();
    const recKek = await kekFrom(await deriveMasterKey(code, randomBytes(16), ITER));
    const { iv, ciphertext } = await wrapDek(recKek, dek);
    expect(toHex(await unwrapDek(recKek, iv, ciphertext))).toBe(toHex(dek));
  });
});

describe("record encryption", () => {
  it("round-trips an object", async () => {
    const dek = await importDek(await generateDek(), false);
    const obj = { title: "Buy milk", due: "2026-08-11", notes: "semi-skimmed" };
    const { iv, ciphertext } = await encryptRecord(dek, obj);
    expect(await decryptRecord(dek, iv, ciphertext)).toEqual(obj);
  });

  it("produces a different ciphertext each time for the same plaintext", async () => {
    const dek = await importDek(await generateDek(), false);
    const a = await encryptRecord(dek, { x: 1 });
    const b = await encryptRecord(dek, { x: 1 });
    expect(toHex(a.ciphertext)).not.toBe(toHex(b.ciphertext));
  });

  it("rejects a tampered ciphertext", async () => {
    const dek = await importDek(await generateDek(), false);
    const { iv, ciphertext } = await encryptRecord(dek, { x: 1 });
    ciphertext[0] ^= 0xff;
    await expect(decryptRecord(dek, iv, ciphertext)).rejects.toThrow();
  });

  it("survives unicode", async () => {
    const dek = await importDek(await generateDek(), false);
    const obj = { title: "café ☕ 日本語" };
    const { iv, ciphertext } = await encryptRecord(dek, obj);
    expect(await decryptRecord(dek, iv, ciphertext)).toEqual(obj);
  });
});

describe("non-extractable import", () => {
  it("refuses to export a non-extractable data key", async () => {
    const key = await importDek(await generateDek(), false);
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
  });
});

describe("verifier", () => {
  it("accepts the right key", async () => {
    const dek = await importDek(await generateDek(), false);
    const v = await makeVerifier(dek);
    expect(await checkVerifier(dek, v.iv, v.ciphertext)).toBe(true);
  });
  it("rejects a different key, distinguishing wrong password from corruption", async () => {
    const a = await importDek(await generateDek(), false);
    const b = await importDek(await generateDek(), false);
    const v = await makeVerifier(a);
    expect(await checkVerifier(b, v.iv, v.ciphertext)).toBe(false);
  });
});

describe("recovery code", () => {
  it("is 24 characters in six groups of four", () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
    expect(code.replace(/-/g, "")).toHaveLength(24);
  });
  it("excludes I, L, O and U to avoid transcription errors", () => {
    for (let i = 0; i < 50; i++) {
      expect(generateRecoveryCode()).not.toMatch(/[ILOU]/);
    }
  });
  it("is different every time", () => {
    expect(generateRecoveryCode()).not.toBe(generateRecoveryCode());
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client crypto`
Expected: FAIL — cannot resolve `client/core/crypto.js`.

- [ ] **Step 3: Write the implementation**

`client/core/crypto.js`:

```js
const enc = new TextEncoder();
const dec = new TextDecoder();

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export function toB64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromB64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function deriveMasterKey(password, saltKdf, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltKdf, iterations, hash: "SHA-256" },
    base,
    256,
  );
  return new Uint8Array(bits);
}

// Two independent subkeys from one master key. The server receives the "auth"
// subkey and can never work backwards to the "wrap" subkey.
export async function deriveSubkey(masterKeyBytes, info) {
  const base = await crypto.subtle.importKey("raw", masterKeyBytes, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) },
    base,
    256,
  );
  return new Uint8Array(bits);
}

export async function authTokenFrom(masterKeyBytes) {
  return toHex(await deriveSubkey(masterKeyBytes, "samuelos:auth"));
}

export async function kekFrom(masterKeyBytes) {
  const raw = await deriveSubkey(masterKeyBytes, "samuelos:wrap");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function generateDek() {
  return randomBytes(32);
}

export async function importDek(dekBytes, extractable = false) {
  return crypto.subtle.importKey("raw", dekBytes, { name: "AES-GCM" }, extractable, ["encrypt", "decrypt"]);
}

async function seal(key, plaintextBytes) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintextBytes);
  return { iv, ciphertext: new Uint8Array(ct) };
}

async function open(key, iv, ciphertext) {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new Uint8Array(pt);
}

export async function wrapDek(kek, dekBytes) {
  return seal(kek, dekBytes);
}

export async function unwrapDek(kek, iv, ciphertext) {
  return open(kek, iv, ciphertext);
}

export async function encryptRecord(dekKey, obj) {
  return seal(dekKey, enc.encode(JSON.stringify(obj)));
}

export async function decryptRecord(dekKey, iv, ciphertext) {
  return JSON.parse(dec.decode(await open(dekKey, iv, ciphertext)));
}

const VERIFIER_CONSTANT = "samuelos:verifier:v1";

export async function makeVerifier(dekKey) {
  return seal(dekKey, enc.encode(VERIFIER_CONSTANT));
}

export async function checkVerifier(dekKey, iv, ciphertext) {
  try {
    return dec.decode(await open(dekKey, iv, ciphertext)) === VERIFIER_CONSTANT;
  } catch {
    return false;
  }
}

// Crockford base32 without I, L, O or U -- these are the characters people
// mistranscribe when copying a printed code by hand.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function generateRecoveryCode() {
  const bytes = randomBytes(24);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]);
  return chars.join("").match(/.{4}/g).join("-");
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client crypto`
Expected: PASS, 21 tests.

- [ ] **Step 5: Commit**

```bash
git add client/core/crypto.js tests/client/crypto.test.js
git commit -m "feat: E2E key hierarchy with wrapped data key and recovery code"
```

---

### Task 7: Sessions and the vault API

**Files:**
- Create: `src/lib/session.js`, `src/db/sessions.js`, `src/db/vault.js`, `src/api/setup.js`, `src/api/auth.js`
- Modify: `src/index.js` (register routes)
- Test: `tests/server/auth.test.js`

**Interfaces:**
- Consumes: `json`, `readJson`, `HttpError`, `checkOrigin` from `src/lib/http.js`.
- Produces:
  - `src/db/vault.js`: `getVault(db)`, `createVault(db, fields)`, `rewrapVault(db, fields)`, `hashAuthToken(authToken, saltHex)`, `timingSafeEqual(a, b)`
  - `src/db/sessions.js`: `createSession(db, deviceId, label, ttlMs)` returns the token; `verifySession(db, token)` returns the row or `null`; `revokeSession(db, token)`; `revokeAll(db)`; `listSessions(db)`
  - `src/lib/session.js`: `sessionCookie(token, maxAgeSec)`, `clearCookie()`, `readCookie(request)`, `requireSession(request, env)` which throws `HttpError(401)`, `SESSION_TTL_MS`
  - Routes: `GET /api/kdf`, `POST /api/setup`, `POST /api/login`, `POST /api/logout`, `GET /api/sessions`, `POST /api/sessions/revoke-all`, `POST /api/password`

- [ ] **Step 1: Write the failing test**

`tests/server/auth.test.js`:

```js
import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";

const ORIGIN = "https://os.test";

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body) headers.set("content-type", "application/json");
  if (!headers.has("origin")) headers.set("origin", ORIGIN);
  const request = new Request(`${ORIGIN}${path}`, { ...init, headers });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const cookieFrom = (res) => (res.headers.get("set-cookie") || "").split(";")[0];

const SETUP = {
  authToken: "a".repeat(64),
  kdfSalt: "AAAA", kdfIterations: 600000,
  wrappedDekPw: "BBBB", wrappedDekPwIv: "CCCC",
  recoverySalt: "DDDD", wrappedDekRecovery: "EEEE", wrappedDekRecoveryIv: "FFFF",
  verifier: "GGGG", verifierIv: "HHHH",
};

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM records").run();
});

describe("setup", () => {
  it("claims the vault and returns a session", async () => {
    const res = await call("/api/setup", { method: "POST", body: JSON.stringify(SETUP) });
    expect(res.status).toBe(200);
    expect(cookieFrom(res)).toMatch(/^sos_session=/);
  });

  it("409s a second setup attempt", async () => {
    await call("/api/setup", { method: "POST", body: JSON.stringify(SETUP) });
    const res = await call("/api/setup", { method: "POST", body: JSON.stringify(SETUP) });
    expect(res.status).toBe(409);
  });

  it("400s a setup missing a required field", async () => {
    const { verifier, ...partial } = SETUP;
    const res = await call("/api/setup", { method: "POST", body: JSON.stringify(partial) });
    expect(res.status).toBe(400);
  });

  it("reports setup:false from /api/kdf before the vault is claimed", async () => {
    const body = await (await call("/api/kdf")).json();
    expect(body.setup).toBe(false);
  });
});

describe("login", () => {
  beforeEach(async () => {
    await call("/api/setup", { method: "POST", body: JSON.stringify(SETUP) });
  });

  it("accepts the right auth token and returns the wrapped key material", async () => {
    const res = await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: SETUP.authToken }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.kdfSalt).toBe(SETUP.kdfSalt);
    expect(body.wrappedDekPw).toBe(SETUP.wrappedDekPw);
    expect(body.verifier).toBe(SETUP.verifier);
    expect(cookieFrom(res)).toMatch(/^sos_session=/);
  });

  it("NEVER returns the stored auth hash", async () => {
    const res = await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: SETUP.authToken }),
    });
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("authHash");
    expect(body.auth_hash).toBeUndefined();
  });

  it("401s a wrong auth token", async () => {
    const res = await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: "b".repeat(64) }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects a cross-origin login attempt", async () => {
    const res = await call("/api/login", {
      method: "POST",
      headers: { origin: "https://evil.test" },
      body: JSON.stringify({ authToken: SETUP.authToken }),
    });
    expect(res.status).toBe(403);
  });

  it("exposes the salts BEFORE login so the client can derive its token", async () => {
    const body = await (await call("/api/kdf")).json();
    expect(body.setup).toBe(true);
    expect(body.kdfSalt).toBe(SETUP.kdfSalt);
    expect(body.kdfIterations).toBe(600000);
    // The pre-auth endpoint must not leak anything wrapped.
    expect(body.wrappedDekPw).toBeUndefined();
    expect(body.wrappedDekRecovery).toBeUndefined();
  });
});

describe("session gate", () => {
  let cookie;
  beforeEach(async () => {
    await call("/api/setup", { method: "POST", body: JSON.stringify(SETUP) });
    cookie = cookieFrom(await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: SETUP.authToken }),
    }));
  });

  it("401s /api/sessions without a cookie", async () => {
    expect((await call("/api/sessions")).status).toBe(401);
  });

  it("200s /api/sessions with a cookie", async () => {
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
    await call("/api/setup", { method: "POST", body: JSON.stringify(SETUP) });
    cookie = cookieFrom(await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: SETUP.authToken }),
    }));
  });

  it("re-wraps WITHOUT touching any record", async () => {
    await env.DB.prepare(
      "INSERT INTO records (id, type, updated_at, device_id, deleted, iv, ciphertext) VALUES (?,?,?,?,0,?,?)",
    ).bind("r1", "task", 1000, "dev", "iv", "ct").run();

    const res = await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ authToken: "c".repeat(64), wrappedDekPw: "NEWWRAP", wrappedDekPwIv: "NEWIV" }),
    });
    expect(res.status).toBe(200);

    const row = await env.DB.prepare("SELECT ciphertext FROM records WHERE id = 'r1'").first();
    expect(row.ciphertext).toBe("ct");

    const login = await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: "c".repeat(64) }),
    });
    expect(login.status).toBe(200);
    expect((await login.json()).wrappedDekPw).toBe("NEWWRAP");
  });

  it("leaves the recovery wrapping alone", async () => {
    await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ authToken: "c".repeat(64), wrappedDekPw: "NEWWRAP", wrappedDekPwIv: "NEWIV" }),
    });
    const login = await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: "c".repeat(64) }),
    });
    expect((await login.json()).wrappedDekRecovery).toBe(SETUP.wrappedDekRecovery);
  });

  it("401s without a session", async () => {
    const res = await call("/api/password", {
      method: "POST",
      body: JSON.stringify({ authToken: "c".repeat(64), wrappedDekPw: "X", wrappedDekPwIv: "Y" }),
    });
    expect(res.status).toBe(401);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server auth`
Expected: FAIL — every route 404s.

- [ ] **Step 3: Write the implementation**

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

`src/db/vault.js`:

```js
const enc = new TextEncoder();

// The auth token is ALREADY the output of 600k PBKDF2 rounds on the client, so
// this second pass exists to blunt a database read, not to strengthen a weak
// password. The server never sees the password itself.
export async function hashAuthToken(authToken, saltHex) {
  const base = await crypto.subtle.importKey("raw", enc.encode(authToken), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(saltHex), iterations: 100000, hash: "SHA-256" },
    base,
    256,
  );
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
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

export async function createVault(db, f) {
  await db
    .prepare(
      `INSERT INTO vault (id, kdf_salt, kdf_iterations, auth_hash, auth_salt,
        recovery_auth_hash, wrapped_dek_pw, wrapped_dek_pw_iv, recovery_salt,
        wrapped_dek_recovery, wrapped_dek_recovery_iv, verifier, verifier_iv, created_at)
       VALUES (1,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      f.kdfSalt, f.kdfIterations, f.authHash, f.authSalt, f.recoveryAuthHash,
      f.wrappedDekPw, f.wrappedDekPwIv, f.recoverySalt, f.wrappedDekRecovery,
      f.wrappedDekRecoveryIv, f.verifier, f.verifierIv, Date.now(),
    )
    .run();
}

export async function rewrapVault(db, f) {
  await db
    .prepare("UPDATE vault SET auth_hash = ?, auth_salt = ?, wrapped_dek_pw = ?, wrapped_dek_pw_iv = ? WHERE id = 1")
    .bind(f.authHash, f.authSalt, f.wrappedDekPw, f.wrappedDekPwIv)
    .run();
}
```

`src/api/setup.js`:

```js
import { json, readJson, HttpError } from "../lib/http.js";
import { getVault, createVault, hashAuthToken } from "../db/vault.js";
import { createSession } from "../db/sessions.js";
import { sessionCookie, SESSION_TTL_MS } from "../lib/session.js";

const REQUIRED = [
  "authToken", "recoveryAuthToken", "kdfSalt", "kdfIterations", "wrappedDekPw", "wrappedDekPwIv",
  "recoverySalt", "wrappedDekRecovery", "wrappedDekRecoveryIv", "verifier", "verifierIv",
];

export async function handleSetup(request, env) {
  if (await getVault(env.DB)) throw new HttpError(409, "already claimed");

  const body = await readJson(request);
  for (const key of REQUIRED) {
    if (body[key] === undefined || body[key] === null || body[key] === "") {
      throw new HttpError(400, `missing ${key}`);
    }
  }

  // The recovery code is simply a second password: it gets its own auth token
  // and its own wrapping of the same data key. That keeps recovery on the
  // already-tested login path instead of needing an unauthenticated side door.
  const authSalt = crypto.randomUUID();
  await createVault(env.DB, {
    ...body,
    authSalt,
    authHash: await hashAuthToken(body.authToken, authSalt),
    recoveryAuthHash: await hashAuthToken(body.recoveryAuthToken, authSalt),
  });

  const token = await createSession(env.DB, body.deviceId, body.deviceLabel, SESSION_TTL_MS);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(token) });
}
```

`src/api/auth.js`:

```js
import { json, readJson, HttpError, checkOrigin } from "../lib/http.js";
import { getVault, rewrapVault, hashAuthToken, timingSafeEqual } from "../db/vault.js";
import { createSession, revokeSession, revokeAll, listSessions } from "../db/sessions.js";
import { sessionCookie, clearCookie, readCookie, requireSession, SESSION_TTL_MS } from "../lib/session.js";

// Pre-auth by necessity: the client needs the salt and iteration count to
// derive the auth token it is about to send. Nothing wrapped is exposed here.
export async function handleKdf(request, env) {
  const vault = await getVault(env.DB);
  if (!vault) return json({ setup: false });
  // Salts are public by construction. Nothing wrapped is exposed here.
  return json({
    setup: true,
    kdfSalt: vault.kdf_salt,
    kdfIterations: vault.kdf_iterations,
    recoverySalt: vault.recovery_salt,
  });
}

export async function handleLogin(request, env) {
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");

  const vault = await getVault(env.DB);
  if (!vault) throw new HttpError(409, "not set up");

  const body = await readJson(request);
  if (typeof body.authToken !== "string") throw new HttpError(400, "missing authToken");

  // Either the password's auth token or the recovery code's is accepted. The
  // client is told which one worked so it knows which wrapping to unwrap.
  const candidate = await hashAuthToken(body.authToken, vault.auth_salt);
  let unlockedVia = null;
  if (timingSafeEqual(candidate, vault.auth_hash)) unlockedVia = "password";
  else if (timingSafeEqual(candidate, vault.recovery_auth_hash)) unlockedVia = "recovery";
  if (!unlockedVia) throw new HttpError(401, "unauthorized");

  const token = await createSession(env.DB, body.deviceId, body.deviceLabel, SESSION_TTL_MS);
  return json(
    {
      unlockedVia,
      kdfSalt: vault.kdf_salt,
      kdfIterations: vault.kdf_iterations,
      wrappedDekPw: vault.wrapped_dek_pw,
      wrappedDekPwIv: vault.wrapped_dek_pw_iv,
      recoverySalt: vault.recovery_salt,
      wrappedDekRecovery: vault.wrapped_dek_recovery,
      wrappedDekRecoveryIv: vault.wrapped_dek_recovery_iv,
      verifier: vault.verifier,
      verifierIv: vault.verifier_iv,
    },
    200,
    { "set-cookie": sessionCookie(token) },
  );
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
  for (const key of ["authToken", "wrappedDekPw", "wrappedDekPwIv"]) {
    if (typeof body[key] !== "string" || !body[key]) throw new HttpError(400, `missing ${key}`);
  }

  const authSalt = crypto.randomUUID();
  await rewrapVault(env.DB, {
    authSalt,
    authHash: await hashAuthToken(body.authToken, authSalt),
    wrappedDekPw: body.wrappedDekPw,
    wrappedDekPwIv: body.wrappedDekPwIv,
  });

  // Deliberately touches neither the records table nor the recovery wrapping.
  return json({ ok: true });
}
```

Wire these into `route()` in `src/index.js`, matching on `request.method` and the normalised path.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project server auth`
Expected: PASS, 18 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: vault setup, login, sessions and password re-wrap"
```

---

### Task 8: Records and the sync API

**Files:**
- Create: `shared/merge.js`, `src/db/records.js`, `src/api/sync.js`
- Modify: `src/index.js`
- Test: `tests/server/sync.test.js`, `tests/client/merge.test.js`

**Interfaces:**
- Consumes: `requireSession` from `src/lib/session.js`; `json`, `readJson`, `HttpError`, `checkOrigin` from `src/lib/http.js`.
- Produces:
  - `shared/merge.js`: `incomingWins(incoming, stored): boolean`. **One implementation, imported by both bundles** — the server via `src/db/records.js` and the browser via `client/core/store.js` (Task 9). esbuild bundles both sides, so a single module serves both. If server and client ever disagreed on this rule, two devices would stop converging and nothing would report it.
  - `src/db/records.js`: `since(db, sinceMs, limit)` returning `{ rows, more }`; `upsertMany(db, rows)` returning `{ applied, rejected }`; `validateRow(row)`; `CHUNK`.
  - Wire row shape (JSON, base64 for binary): `{ id, type, updated_at, device_id, deleted, iv, ciphertext }`.
  - Routes: `GET /api/sync?since=<ms>&limit=<n>`, `POST /api/sync`.

- [ ] **Step 1: Write the failing test**

`tests/server/sync.test.js`:

```js
import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";

const ORIGIN = "https://os.test";
const SETUP = {
  authToken: "a".repeat(64), kdfSalt: "AAAA", kdfIterations: 600000,
  wrappedDekPw: "B", wrappedDekPwIv: "C", recoverySalt: "D",
  wrappedDekRecovery: "E", wrappedDekRecoveryIv: "F", verifier: "G", verifierIv: "H",
};
let cookie;

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body) headers.set("content-type", "application/json");
  if (!headers.has("origin")) headers.set("origin", ORIGIN);
  if (cookie && !headers.has("cookie")) headers.set("cookie", cookie);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const row = (id, updatedAt, extra = {}) => ({
  id, type: "task", updated_at: updatedAt, device_id: "dev-a",
  deleted: 0, iv: "aXY=", ciphertext: "Y3Q=", ...extra,
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM records").run();
  await env.DB.prepare("DELETE FROM vault").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  cookie = null;
  const res = await call("/api/setup", { method: "POST", body: JSON.stringify(SETUP) });
  cookie = (res.headers.get("set-cookie") || "").split(";")[0];
});

describe("auth gate", () => {
  it("401s GET without a session", async () => {
    expect((await call("/api/sync?since=0", { headers: { cookie: "sos_session=nope" } })).status).toBe(401);
  });
  it("401s POST without a session", async () => {
    const res = await call("/api/sync", {
      method: "POST", headers: { cookie: "sos_session=nope" }, body: JSON.stringify({ rows: [] }),
    });
    expect(res.status).toBe(401);
  });
});

describe("push and pull", () => {
  it("stores a row and reads it back", async () => {
    const post = await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [row("r1", 1000)] }) });
    expect(post.status).toBe(200);
    expect((await post.json()).applied).toBe(1);

    const body = await (await call("/api/sync?since=0")).json();
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0].id).toBe("r1");
    expect(body.rows[0].ciphertext).toBe("Y3Q=");
  });

  it("filters by since, exclusive", async () => {
    await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [row("r1", 1000), row("r2", 2000)] }) });
    const body = await (await call("/api/sync?since=1000")).json();
    expect(body.rows.map((r) => r.id)).toEqual(["r2"]);
  });

  it("round-trips a tombstone", async () => {
    await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [row("r1", 1000)] }) });
    await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [row("r1", 2000, { deleted: 1 })] }) });
    const body = await (await call("/api/sync?since=0")).json();
    expect(body.rows[0].deleted).toBe(1);
  });
});

describe("last-write-wins", () => {
  it("accepts a newer write", async () => {
    await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [row("r1", 1000)] }) });
    const res = await call("/api/sync", {
      method: "POST", body: JSON.stringify({ rows: [row("r1", 2000, { ciphertext: "TkVX" })] }),
    });
    expect((await res.json()).applied).toBe(1);
    const body = await (await call("/api/sync?since=0")).json();
    expect(body.rows[0].ciphertext).toBe("TkVX");
  });

  it("REJECTS an older write and reports the winner", async () => {
    await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [row("r1", 2000)] }) });
    const res = await call("/api/sync", {
      method: "POST", body: JSON.stringify({ rows: [row("r1", 1000, { ciphertext: "T0xE" })] }),
    });
    const body = await res.json();
    expect(body.applied).toBe(0);
    expect(body.rejected).toEqual([{ id: "r1", updated_at: 2000 }]);

    const after = await (await call("/api/sync?since=0")).json();
    expect(after.rows[0].ciphertext).toBe("Y3Q=");
  });

  it("breaks an exact timestamp tie on the LOWER device id, deterministically", async () => {
    await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [row("r1", 1000, { device_id: "dev-b" })] }) });
    const res = await call("/api/sync", {
      method: "POST",
      body: JSON.stringify({ rows: [row("r1", 1000, { device_id: "dev-a", ciphertext: "TE9TRQ==" })] }),
    });
    // "dev-a" < "dev-b", so the incoming row wins.
    expect((await res.json()).applied).toBe(1);
  });
});

describe("limits", () => {
  it("handles a batch far larger than D1's 100-parameter ceiling", async () => {
    const rows = Array.from({ length: 250 }, (_, i) => row(`r${i}`, 1000 + i));
    const res = await call("/api/sync", { method: "POST", body: JSON.stringify({ rows }) });
    expect(res.status).toBe(200);
    expect((await res.json()).applied).toBe(250);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM records").first()).n).toBe(250);
  });

  it("paginates a pull and signals more", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => row(`r${i}`, 1000 + i));
    await call("/api/sync", { method: "POST", body: JSON.stringify({ rows }) });

    const first = await (await call("/api/sync?since=0&limit=100")).json();
    expect(first.rows).toHaveLength(100);
    expect(first.more).toBe(true);

    const second = await (await call(`/api/sync?since=${first.rows[99].updated_at}&limit=100`)).json();
    expect(second.rows).toHaveLength(20);
    expect(second.more).toBe(false);
  });

  it("400s a row missing a field", async () => {
    const res = await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [{ id: "r1" }] }) });
    expect(res.status).toBe(400);
  });

  it("rejects a cross-origin POST", async () => {
    const res = await call("/api/sync", {
      method: "POST", headers: { origin: "https://evil.test" }, body: JSON.stringify({ rows: [] }),
    });
    expect(res.status).toBe(403);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server sync`
Expected: FAIL — `/api/sync` 404s.

- [ ] **Step 3: Write the implementation**

`shared/merge.js` — the single source of truth for the conflict rule:

```js
// Imported by BOTH bundles: the Worker via src/db/records.js and the browser
// via client/core/store.js. Newer wins; an exact tie goes to the LOWER
// device_id, so two devices converge on the same answer without talking to
// each other. There is deliberately only one copy of this function -- two
// copies that drifted would desynchronise the devices silently.
export function incomingWins(incoming, stored) {
  if (!stored) return true;
  if (incoming.updated_at !== stored.updated_at) return incoming.updated_at > stored.updated_at;
  return incoming.device_id < stored.device_id;
}
```

`tests/client/merge.test.js` — runs in the node project since the module is pure:

```js
import { describe, it, expect } from "vitest";
import { incomingWins } from "../../shared/merge.js";

describe("incomingWins", () => {
  it("accepts anything when nothing is stored", () => {
    expect(incomingWins({ updated_at: 1, device_id: "a" }, null)).toBe(true);
  });
  it("prefers the newer timestamp", () => {
    expect(incomingWins({ updated_at: 2, device_id: "b" }, { updated_at: 1, device_id: "a" })).toBe(true);
    expect(incomingWins({ updated_at: 1, device_id: "a" }, { updated_at: 2, device_id: "b" })).toBe(false);
  });
  it("breaks a tie on the lower device id", () => {
    expect(incomingWins({ updated_at: 1, device_id: "a" }, { updated_at: 1, device_id: "b" })).toBe(true);
    expect(incomingWins({ updated_at: 1, device_id: "b" }, { updated_at: 1, device_id: "a" })).toBe(false);
  });
  it("is symmetric: exactly one side wins a tie", () => {
    const a = { updated_at: 1, device_id: "a" };
    const b = { updated_at: 1, device_id: "b" };
    expect(incomingWins(a, b)).not.toBe(incomingWins(b, a));
  });
});
```

`src/db/records.js`:

```js
import { incomingWins } from "../../shared/merge.js";

// D1 binds at most 100 parameters PER STATEMENT. The INSERT below uses 7, so
// the ceiling only bites on IN-clauses -- hence CHUNK. Local SQLite will not
// catch a violation; production will.
export const CHUNK = 90;

export function validateRow(row) {
  if (!row || typeof row !== "object") return false;
  if (typeof row.id !== "string" || !row.id) return false;
  if (typeof row.type !== "string" || !row.type) return false;
  if (!Number.isFinite(row.updated_at)) return false;
  if (typeof row.device_id !== "string") return false;
  if (typeof row.iv !== "string" || typeof row.ciphertext !== "string") return false;
  return true;
}

export async function since(db, sinceMs, limit) {
  const { results } = await db
    .prepare(
      `SELECT id, type, updated_at, device_id, deleted, iv, ciphertext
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

  const sql = `INSERT INTO records (id, type, updated_at, device_id, deleted, iv, ciphertext)
               VALUES (?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 type = excluded.type, updated_at = excluded.updated_at,
                 device_id = excluded.device_id, deleted = excluded.deleted,
                 iv = excluded.iv, ciphertext = excluded.ciphertext`;

  for (const row of rows) {
    const stored = existing.get(row.id);
    if (!incomingWins(row, stored)) {
      rejected.push({ id: stored.id, updated_at: stored.updated_at });
      continue;
    }
    statements.push(
      db.prepare(sql).bind(
        row.id, row.type, row.updated_at, row.device_id,
        row.deleted ? 1 : 0, row.iv, row.ciphertext,
      ),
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

Register `GET /api/sync` and `POST /api/sync` in `src/index.js`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project server sync`
Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: encrypted record sync with server-side LWW and D1 chunking"
```

---

### Task 9: Client store, outbox and merge

**Files:**
- Create: `client/core/idb.js`, `client/core/store.js`
- Test: `tests/client/store.test.js`

**Interfaces:**
- Consumes: `encryptRecord`, `decryptRecord`, `toB64`, `fromB64` from `client/core/crypto.js`; **`incomingWins` from `shared/merge.js`** (built and tested in Task 8 — do not create a second copy).
- Produces:
  - `client/core/idb.js`: `openDb(name)`, `get(db, store, key)`, `put(db, store, value)`, `del(db, store, key)`, `all(db, store)`, `clear(db, store)`. Object stores: `records` (keyPath `id`), `outbox` (keyPath `id`), `meta` (keyPath `k`).
  - `client/core/store.js`: `createStore({ db, dek, deviceId, now })` returning `{ list(type), get(id), put(type, id, body), remove(id), applyRemote(rows), outbox(), clearOutbox(ids), meta(k), setMeta(k, v) }`.

- [ ] **Step 1: Write the failing test**

`tests/client/store.test.js`:

```js
import { describe, it, expect, beforeEach } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { generateDek, importDek, encryptRecord, toB64 } from "../../client/core/crypto.js";

let store, dek;

beforeEach(async () => {
  indexedDB.deleteDatabase("samuelos-test");
  const db = await openDb("samuelos-test");
  dek = await importDek(await generateDek(), false);
  store = createStore({ db, dek, deviceId: "dev-a" });
});

// incomingWins itself is tested in tests/client/merge.test.js against
// shared/merge.js. These tests exercise it only through the store.

describe("local writes", () => {
  it("reads back what it wrote", async () => {
    await store.put("task", "t1", { title: "Buy milk" });
    expect((await store.get("t1")).body.title).toBe("Buy milk");
  });

  it("lists by type only", async () => {
    await store.put("task", "t1", { title: "a" });
    await store.put("habit", "h1", { name: "b" });
    expect((await store.list("task")).map((r) => r.id)).toEqual(["t1"]);
  });

  it("queues every write in the outbox", async () => {
    await store.put("task", "t1", { title: "a" });
    await store.put("task", "t2", { title: "b" });
    expect((await store.outbox()).map((r) => r.id).sort()).toEqual(["t1", "t2"]);
  });

  it("ENCRYPTS what goes into the outbox", async () => {
    await store.put("task", "t1", { title: "SECRET" });
    const [queued] = await store.outbox();
    expect(JSON.stringify(queued)).not.toContain("SECRET");
    expect(typeof queued.ciphertext).toBe("string");
  });

  it("removes with a tombstone rather than deleting outright", async () => {
    await store.put("task", "t1", { title: "a" });
    await store.remove("t1");
    expect(await store.get("t1")).toBeUndefined();
    expect((await store.outbox()).find((r) => r.id === "t1").deleted).toBe(1);
  });

  it("drains only the ids it is told to clear", async () => {
    await store.put("task", "t1", { title: "a" });
    await store.put("task", "t2", { title: "b" });
    await store.clearOutbox(["t1"]);
    expect((await store.outbox()).map((r) => r.id)).toEqual(["t2"]);
  });
});

describe("applyRemote", () => {
  async function wire(id, updatedAt, body, deviceId = "dev-b", deleted = 0) {
    const { iv, ciphertext } = await encryptRecord(dek, body);
    return {
      id, type: "task", updated_at: updatedAt, device_id: deviceId, deleted,
      iv: toB64(iv), ciphertext: toB64(ciphertext),
    };
  }

  it("inserts a remote row", async () => {
    await store.applyRemote([await wire("t1", 5000, { title: "remote" })]);
    expect((await store.get("t1")).body.title).toBe("remote");
  });

  it("lets a newer remote row overwrite a local one", async () => {
    await store.put("task", "t1", { title: "local" });
    const local = await store.get("t1");
    await store.applyRemote([await wire("t1", local.updated_at + 1000, { title: "remote" })]);
    expect((await store.get("t1")).body.title).toBe("remote");
  });

  it("does NOT let an older remote row overwrite a local one", async () => {
    await store.put("task", "t1", { title: "local" });
    const local = await store.get("t1");
    await store.applyRemote([await wire("t1", local.updated_at - 1000, { title: "stale" })]);
    expect((await store.get("t1")).body.title).toBe("local");
  });

  it("applies a remote tombstone", async () => {
    await store.put("task", "t1", { title: "local" });
    const local = await store.get("t1");
    await store.applyRemote([await wire("t1", local.updated_at + 1000, {}, "dev-b", 1)]);
    expect(await store.get("t1")).toBeUndefined();
  });

  it("does NOT queue a remotely applied row back into the outbox", async () => {
    await store.applyRemote([await wire("t1", 5000, { title: "remote" })]);
    // Re-queueing would make every pull generate a push, forever.
    expect(await store.outbox()).toHaveLength(0);
  });

  it("survives ONE undecryptable row without losing the others", async () => {
    const good = await wire("t1", 5000, { title: "fine" });
    const bad = { ...(await wire("t2", 5000, { title: "x" })), ciphertext: toB64(new Uint8Array([1, 2, 3])) };
    await store.applyRemote([good, bad]);
    expect((await store.get("t1")).body.title).toBe("fine");
    expect((await store.get("t2")).damaged).toBe(true);
  });
});

describe("meta", () => {
  it("round-trips a cursor", async () => {
    await store.setMeta("cursor", 1234);
    expect(await store.meta("cursor")).toBe(1234);
  });
  it("returns undefined for an unset key", async () => {
    expect(await store.meta("nope")).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client store`
Expected: FAIL — cannot resolve `client/core/idb.js`.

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
import { encryptRecord, decryptRecord, toB64, fromB64 } from "./crypto.js";

export function createStore({ db, dek, deviceId, now = () => Date.now() }) {
  async function queue(record) {
    const { iv, ciphertext } = await encryptRecord(dek, record.body || {});
    await idb.put(db, "outbox", {
      id: record.id, type: record.type, updated_at: record.updated_at,
      device_id: record.device_id, deleted: record.deleted ? 1 : 0,
      iv: toB64(iv), ciphertext: toB64(ciphertext),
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
    // every pull generate a push and the two devices would ping-pong forever.
    async applyRemote(rows) {
      for (const wire of rows) {
        const stored = await idb.get(db, "records", wire.id);
        if (!incomingWins(wire, stored)) continue;

        let body = {};
        let damaged = false;
        if (!wire.deleted) {
          try {
            body = await decryptRecord(dek, fromB64(wire.iv), fromB64(wire.ciphertext));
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
Expected: PASS, 17 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: local-first store with durable outbox and damaged-record tolerance"
```

---

### Task 10: The sync engine

**Files:**
- Create: `client/core/sync.js`
- Test: `tests/client/sync.test.js`

**Interfaces:**
- Consumes: the store from Task 9.
- Produces: `createSync({ store, fetchImpl, onStatus, batchSize })` returning `{ pull(), push(), runOnce(), start(intervalMs), stop() }`. Status values: `"syncing" | "idle" | "offline" | "error"`.

- [ ] **Step 1: Write the failing test**

`tests/client/sync.test.js`:

```js
import { describe, it, expect, vi, beforeEach } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createSync } from "../../client/core/sync.js";
import { generateDek, importDek } from "../../client/core/crypto.js";

let store;

beforeEach(async () => {
  indexedDB.deleteDatabase("samuelos-sync-test");
  const db = await openDb("samuelos-sync-test");
  store = createStore({ db, dek: await importDek(await generateDek(), false), deviceId: "dev-a" });
});

function fakeFetch(handlers) {
  return vi.fn(async (url, init) => {
    const method = (init && init.method) || "GET";
    const key = `${method} ${new URL(url, "https://os.test").pathname}`;
    const handler = handlers[key];
    if (!handler) throw new Error(`unexpected ${key}`);
    return handler(url, init);
  });
}

const ok = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("push", () => {
  it("sends the outbox and clears what was applied", async () => {
    await store.put("task", "t1", { title: "a" });
    const fetchImpl = fakeFetch({ "POST /api/sync": async () => ok({ applied: 1, rejected: [] }) });

    await createSync({ store, fetchImpl }).push();

    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(await store.outbox()).toHaveLength(0);
  });

  it("clears a REJECTED row too, since the server holds the winner", async () => {
    await store.put("task", "t1", { title: "a" });
    const fetchImpl = fakeFetch({
      "POST /api/sync": async () => ok({ applied: 0, rejected: [{ id: "t1", updated_at: 9999 }] }),
    });

    await createSync({ store, fetchImpl }).push();

    // Leaving it queued would retry the same losing write forever.
    expect(await store.outbox()).toHaveLength(0);
  });

  it("KEEPS the outbox when the request fails", async () => {
    await store.put("task", "t1", { title: "a" });
    const fetchImpl = fakeFetch({ "POST /api/sync": async () => { throw new TypeError("offline"); } });

    await expect(createSync({ store, fetchImpl }).push()).rejects.toThrow();
    expect(await store.outbox()).toHaveLength(1);
  });

  it("does nothing when the outbox is empty", async () => {
    const fetchImpl = fakeFetch({});
    await createSync({ store, fetchImpl }).push();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("chunks a large outbox into several requests", async () => {
    for (let i = 0; i < 250; i++) await store.put("task", `t${i}`, { title: `${i}` });
    const fetchImpl = fakeFetch({ "POST /api/sync": async () => ok({ applied: 100, rejected: [] }) });

    await createSync({ store, fetchImpl, batchSize: 100 }).push();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

describe("pull", () => {
  const remoteRow = (id, updatedAt) => ({
    id, type: "task", updated_at: updatedAt, device_id: "dev-b", deleted: 1, iv: "", ciphertext: "",
  });

  it("advances the cursor to the newest row seen", async () => {
    const fetchImpl = fakeFetch({
      "GET /api/sync": async () => ok({ rows: [remoteRow("t1", 500)], more: false }),
    });
    await createSync({ store, fetchImpl }).pull();
    expect(await store.meta("cursor")).toBe(500);
  });

  it("follows pagination until more is false", async () => {
    let call = 0;
    const fetchImpl = fakeFetch({
      "GET /api/sync": async () => {
        call += 1;
        return ok({ rows: [remoteRow(`t${call}`, call * 100)], more: call < 3 });
      },
    });
    await createSync({ store, fetchImpl }).pull();
    expect(call).toBe(3);
    expect(await store.meta("cursor")).toBe(300);
  });

  it("starts from cursor 0 on a first run", async () => {
    const fetchImpl = fakeFetch({
      "GET /api/sync": async (url) => {
        expect(new URL(url, "https://os.test").searchParams.get("since")).toBe("0");
        return ok({ rows: [], more: false });
      },
    });
    await createSync({ store, fetchImpl }).pull();
  });

  it("does not move the cursor when the page is empty", async () => {
    await store.setMeta("cursor", 900);
    const fetchImpl = fakeFetch({ "GET /api/sync": async () => ok({ rows: [], more: false }) });
    await createSync({ store, fetchImpl }).pull();
    expect(await store.meta("cursor")).toBe(900);
  });
});

describe("status reporting", () => {
  it("reports offline rather than error on a network failure", async () => {
    await store.put("task", "t1", { title: "a" });
    const seen = [];
    const fetchImpl = fakeFetch({ "POST /api/sync": async () => { throw new TypeError("Failed to fetch"); } });

    await createSync({ store, fetchImpl, onStatus: (s) => seen.push(s) }).runOnce();
    // Showing "error" for a subway tunnel is a lie.
    expect(seen).toContain("offline");
    expect(seen).not.toContain("error");
  });

  it("reports error on a 500", async () => {
    await store.put("task", "t1", { title: "a" });
    const seen = [];
    const fetchImpl = fakeFetch({ "POST /api/sync": async () => new Response("boom", { status: 500 }) });

    await createSync({ store, fetchImpl, onStatus: (s) => seen.push(s) }).runOnce();
    expect(seen).toContain("error");
  });

  it("ends idle on success", async () => {
    const seen = [];
    const fetchImpl = fakeFetch({ "GET /api/sync": async () => ok({ rows: [], more: false }) });
    await createSync({ store, fetchImpl, onStatus: (s) => seen.push(s) }).runOnce();
    expect(seen[seen.length - 1]).toBe("idle");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client sync`
Expected: FAIL — cannot resolve `client/core/sync.js`.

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
      // is broken.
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

### Task 11: The debrief projection

Shared by the app (which writes it) and the service worker (which reads it), so it must be pure and must do its date arithmetic at *read* time.

**Files:**
- Create: `client/core/debrief.js`
- Test: `tests/client/debrief.test.js`

**Interfaces:**
- Consumes: `sectionTasks` from `client/core/sort-tasks.js`; `isComplete`, `isPaused` from `client/core/streak.js`.
- Produces:
  - `buildDebrief({ tasks, habits, entries, pauses }): object` — a compact projection with **no pre-rendered text and no baked-in "today"**.
  - `renderDebrief(blob, today): { title, body }`.

- [ ] **Step 1: Write the failing test**

`tests/client/debrief.test.js`:

```js
import { describe, it, expect } from "vitest";
import { buildDebrief, renderDebrief } from "../../client/core/debrief.js";

const task = (id, extra = {}) => ({
  id, title: id, due: null, scheduled: null, project: null, completedAt: null, ...extra,
});
const habit = (id) => ({
  id, name: id, kind: "check", target: 1, order: 0, createdOn: "2026-01-01", archived: false,
});

describe("buildDebrief", () => {
  it("drops completed tasks", () => {
    const blob = buildDebrief({
      tasks: [task("a", { due: "2026-08-10" }), task("b", { completedAt: 1, due: "2026-08-10" })],
      habits: [], entries: [], pauses: [],
    });
    expect(blob.tasks.map((t) => t.id)).toEqual(["a"]);
  });

  it("stores NO pre-rendered text", () => {
    const blob = buildDebrief({ tasks: [task("a", { due: "2026-08-10" })], habits: [], entries: [], pauses: [] });
    expect(JSON.stringify(blob)).not.toMatch(/overdue|due today/i);
  });

  it("carries a generatedAt timestamp", () => {
    expect(typeof buildDebrief({ tasks: [], habits: [], entries: [], pauses: [] }).generatedAt).toBe("number");
  });
});

describe("renderDebrief", () => {
  const blob = () =>
    buildDebrief({
      tasks: [
        task("late", { due: "2026-08-08" }),
        task("today", { due: "2026-08-10" }),
        task("soon", { due: "2026-08-11" }),
      ],
      habits: [habit("h1"), habit("h2")],
      entries: [{ habitId: "h1", date: "2026-08-10", value: 1 }],
      pauses: [],
    });

  it("reads correctly on the day the blob was built", () => {
    const { body } = renderDebrief(blob(), "2026-08-10");
    expect(body).toContain("1 overdue");
    expect(body).toContain("1 due today");
  });

  it("computes AGAINST the passed date, so a stale blob still reads correctly", () => {
    // Same blob rendered a day later: "today" has become overdue and "soon"
    // has become due today. Nothing was regenerated.
    const later = renderDebrief(blob(), "2026-08-11");
    expect(later.body).toContain("2 overdue");
    expect(later.body).toContain("1 due today");
  });

  it("counts habits still outstanding today", () => {
    expect(renderDebrief(blob(), "2026-08-10").body).toContain("1 habit left");
  });

  it("pluralises habits", () => {
    const b = buildDebrief({ tasks: [], habits: [habit("h1"), habit("h2")], entries: [], pauses: [] });
    expect(renderDebrief(b, "2026-08-10").body).toContain("2 habits left");
  });

  it("excludes paused habits from the outstanding count", () => {
    const b = buildDebrief({
      tasks: [], habits: [habit("h1"), habit("h2")], entries: [],
      pauses: [{ habitId: "h2", reason: "injury", from: "2026-08-01", to: null }],
    });
    expect(renderDebrief(b, "2026-08-10").body).toContain("1 habit left");
  });

  it("says something calm when there is nothing outstanding", () => {
    const b = buildDebrief({ tasks: [], habits: [], entries: [], pauses: [] });
    const { body } = renderDebrief(b, "2026-08-10");
    expect(body.length).toBeGreaterThan(0);
    expect(body).not.toContain("0 overdue");
  });

  it("always returns a non-empty title", () => {
    expect(renderDebrief(blob(), "2026-08-10").title.length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client debrief`
Expected: FAIL — cannot resolve `client/core/debrief.js`.

- [ ] **Step 3: Write the implementation**

`client/core/debrief.js`:

```js
import { sectionTasks } from "./sort-tasks.js";
import { isComplete, isPaused } from "./streak.js";

// A projection, NOT a rendered message. The service worker may read this blob
// days after it was written, so anything date-dependent is computed in
// renderDebrief() against the real current date rather than baked in here.
// That is what makes a stale snapshot still produce a correct notification.
export function buildDebrief({ tasks, habits, entries, pauses }) {
  return {
    tasks: tasks
      .filter((t) => !t.completedAt)
      .map((t) => ({ id: t.id, title: t.title, due: t.due || null, scheduled: t.scheduled || null })),
    habits: habits
      .filter((h) => !h.archived)
      .map((h) => ({ id: h.id, name: h.name, kind: h.kind, target: h.target, createdOn: h.createdOn })),
    entries: entries.map((e) => ({ habitId: e.habitId, date: e.date, value: e.value })),
    pauses: pauses.map((p) => ({ habitId: p.habitId, from: p.from, to: p.to || null })),
    generatedAt: Date.now(),
  };
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

export function renderDebrief(blob, today) {
  const sections = sectionTasks(
    blob.tasks.map((t) => ({ ...t, completedAt: null, project: null })),
    today,
  );

  const byKey = new Map(blob.entries.map((e) => [`${e.habitId}|${e.date}`, e]));
  const habitsLeft = blob.habits.filter(
    (h) =>
      h.createdOn <= today &&
      !isPaused(blob.pauses, h.id, today) &&
      !isComplete(h, byKey.get(`${h.id}|${today}`)),
  ).length;

  const parts = [];
  if (sections.overdue.length) parts.push(`${sections.overdue.length} overdue`);
  if (sections.dueToday.length) parts.push(`${sections.dueToday.length} due today`);
  if (sections.scheduledToday.length) parts.push(`${sections.scheduledToday.length} scheduled`);
  if (habitsLeft) parts.push(plural(habitsLeft, "habit left", "habits left"));

  return {
    title: "GM, Samuel",
    body: parts.length ? parts.join(" · ") : "Nothing outstanding. Enjoy it.",
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client debrief`
Expected: PASS, 11 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: debrief projection that stays correct when the snapshot is stale"
```

---

### Task 12: Build pipeline and app shell

**Files:**
- Create: `public/index.html`, `public/app.css`, `public/fonts/display.woff2`, `client/main.js`, `client/ui/shell.js`, `scripts/shot.mjs`
- Test: verified by screenshot, not by unit tests.

**Interfaces:**
- Consumes: nothing from earlier tasks yet — this is chrome only.
- Produces: `renderShell({ root, greeting, cards, dock, onNavigate })` from `client/ui/shell.js`, where `cards` is `[{ id, title, mount(el) }]` and `dock` is `[{ id, label, icon, enabled }]`. `greetingFor(hour): string` is exported for reuse and returns `"GM" | "GA" | "GE" | "GN"`.

- [ ] **Step 1: Install the display face**

**Samuel has chosen Space Grotesk** (SIL OFL). Fetch the Bold (700) weight as a `.woff2` and save it to `public/fonts/display.woff2`. The `@font-face` block in `app.css` below already points at that exact path.

Non-negotiable: the file is **self-hosted**. No CDN link, no Google Fonts URL, not even at build time in the shipped HTML — a cross-origin font request is blocked by this app's CSP and would silently leave the greeting rendering in the fallback sans.

Verify the file exists and is a real woff2 (starts with the magic bytes `wOF2`) before moving on. Record the version and source URL in `docs/PROGRESS.md` so it can be re-fetched.

- [ ] **Step 2: Write the build pipeline and confirm it produces the three bundles**

Run: `npm run build`
Expected: `public/_worker.js`, `public/app.js` and `public/sw.js` all exist. `client/sw.js` may be a one-line stub at this point:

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

`public/index.html` — a minimal shell with a strict CSP. **No external anything:**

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

`public/app.css` — Console tokens plus the dashboard grid. The desktop grid is content-driven so Phase 1's two cards fill the width and later phases add columns without a rewrite:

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

#root {
  height: 100dvh;
  display: grid;
  grid-template-rows: auto 1fr auto;
}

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
  display: flex;
  gap: 0.75rem;
  align-items: center;
  justify-content: center;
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

`scripts/shot.mjs` — an authenticated screenshot driver. **The shared `Websites/screenshot.js` cannot log in and would only ever capture the login form.** It must: launch puppeteer, go to the dev origin, perform first-run setup or unlock with a known test password, wait for `#root .card` to exist, then capture. Accept a hash route as `process.argv[2]` and an output path as `argv[3]`.

Invoke it with `MSYS_NO_PATHCONV=1` on Git Bash — MSYS mangles hash-route arguments into Windows paths.

- [ ] **Step 4: Verify by screenshot, at both widths**

```bash
npm run build
npx wrangler dev --port 8787
```

Then, in a second shell:

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/shell-desktop.png
```

Capture at 1440x900 and at 390x844. Confirm on the desktop shot that the page has **no** scrollbar and each card scrolls independently, and on the mobile shot that the dock is pinned. Commit both PNGs.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: app shell with greeting header, column grid and dock"
```

---

### Task 13: First-run setup and unlock

**Files:**
- Create: `client/ui/unlock.js`, `client/core/session-boot.js`
- Modify: `client/main.js`
- Test: `tests/client/session-boot.test.js`

**Interfaces:**
- Consumes: everything in `client/core/crypto.js`; `openDb` and `createStore`.
- Produces:
  - `deriveAndSetup(password, fetchImpl)` — generates the DEK and recovery code, wraps both, POSTs `/api/setup`, returns `{ dek, recoveryCode }`.
  - `deriveAndUnlock(password, fetchImpl)` — GETs `/api/kdf`, derives, POSTs `/api/login`, unwraps, checks the verifier, returns `{ dek }`. Throws `new Error("wrong-password")` or `new Error("corrupt-vault")` — distinguishable, per the spec.
  - `unlockWithRecovery(code, fetchImpl)` — same but through the recovery wrapping.
  - `stashKey(dek)` / `loadKey()` — put and get the non-extractable `CryptoKey` in IndexedDB under `meta.dek`, so the service worker can reach it in Task 19.

- [ ] **Step 1: Write the failing test**

`tests/client/session-boot.test.js`:

```js
import { describe, it, expect, beforeEach, vi } from "vitest";
import { deriveAndSetup, deriveAndUnlock, unlockWithRecovery, stashKey, loadKey } from "../../client/core/session-boot.js";

// A tiny in-memory stand-in for the server, exercising the real crypto path.
function fakeServer() {
  let vault = null;
  return {
    vault: () => vault,
    fetchImpl: vi.fn(async (url, init) => {
      const path = new URL(url, "https://os.test").pathname;
      const body = init && init.body ? JSON.parse(init.body) : {};
      const ok = (v) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });

      if (path === "/api/kdf") {
        return ok(vault
          ? {
              setup: true, kdfSalt: vault.kdfSalt, kdfIterations: vault.kdfIterations,
              recoverySalt: vault.recoverySalt,
            }
          : { setup: false });
      }
      if (path === "/api/setup") { vault = { ...body }; return ok({ ok: true }); }
      if (path === "/api/login") {
        if (!vault) return new Response("{}", { status: 401 });
        // Mirrors the server: either token is accepted.
        if (body.authToken === vault.authToken) return ok({ ...vault, unlockedVia: "password" });
        if (body.authToken === vault.recoveryAuthToken) return ok({ ...vault, unlockedVia: "recovery" });
        return new Response("{}", { status: 401 });
      }
      throw new Error(`unexpected ${path}`);
    }),
  };
}

beforeEach(() => {
  indexedDB.deleteDatabase("samuelos");
});

describe("setup", () => {
  it("returns a usable data key and a recovery code", async () => {
    const server = fakeServer();
    const { dek, recoveryCode } = await deriveAndSetup("correct horse", server.fetchImpl, { iterations: 1000 });
    expect(dek).toBeDefined();
    expect(recoveryCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
  });

  it("sends only wrapped material to the server", async () => {
    const server = fakeServer();
    await deriveAndSetup("correct horse", server.fetchImpl, { iterations: 1000 });
    const sent = JSON.stringify(server.vault());
    expect(sent).not.toContain("correct horse");
  });
});

describe("unlock", () => {
  it("round-trips: setup then unlock yields the same data key", async () => {
    const server = fakeServer();
    const first = await deriveAndSetup("correct horse", server.fetchImpl, { iterations: 1000 });
    const second = await deriveAndUnlock("correct horse", server.fetchImpl, { iterations: 1000 });

    // Prove equality by encrypting with one key and decrypting with the other.
    const { encryptRecord, decryptRecord } = await import("../../client/core/crypto.js");
    const { iv, ciphertext } = await encryptRecord(first.dek, { x: 42 });
    expect(await decryptRecord(second.dek, iv, ciphertext)).toEqual({ x: 42 });
  });

  it("throws wrong-password for a bad password", async () => {
    const server = fakeServer();
    await deriveAndSetup("correct horse", server.fetchImpl, { iterations: 1000 });
    await expect(deriveAndUnlock("wrong horse", server.fetchImpl, { iterations: 1000 }))
      .rejects.toThrow("wrong-password");
  });

  it("DISTINGUISHES a corrupt vault from a wrong password", async () => {
    const server = fakeServer();
    await deriveAndSetup("correct horse", server.fetchImpl, { iterations: 1000 });
    // Damage the verifier only; the wrapped key still unwraps cleanly.
    server.vault().verifier = "AAAA";
    await expect(deriveAndUnlock("correct horse", server.fetchImpl, { iterations: 1000 }))
      .rejects.toThrow("corrupt-vault");
  });

  it("unlocks through the recovery code", async () => {
    const server = fakeServer();
    const { recoveryCode } = await deriveAndSetup("correct horse", server.fetchImpl, { iterations: 1000 });
    const recovered = await unlockWithRecovery(recoveryCode, server.fetchImpl, { iterations: 1000 });
    expect(recovered.dek).toBeDefined();
  });

  it("rejects a wrong recovery code", async () => {
    const server = fakeServer();
    await deriveAndSetup("correct horse", server.fetchImpl, { iterations: 1000 });
    await expect(unlockWithRecovery("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF", server.fetchImpl, { iterations: 1000 }))
      .rejects.toThrow();
  });
});

describe("key stashing", () => {
  it("round-trips a non-extractable key through IndexedDB", async () => {
    const server = fakeServer();
    const { dek } = await deriveAndSetup("correct horse", server.fetchImpl, { iterations: 1000 });
    await stashKey(dek);

    const loaded = await loadKey();
    expect(loaded).toBeDefined();
    expect(loaded.extractable).toBe(false);

    const { encryptRecord, decryptRecord } = await import("../../client/core/crypto.js");
    const { iv, ciphertext } = await encryptRecord(dek, { x: 1 });
    expect(await decryptRecord(loaded, iv, ciphertext)).toEqual({ x: 1 });
  });

  it("returns undefined when nothing is stashed", async () => {
    expect(await loadKey()).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client session-boot`
Expected: FAIL — cannot resolve `client/core/session-boot.js`.

- [ ] **Step 3: Write the implementation**

`client/core/session-boot.js`:

```js
import {
  randomBytes, deriveMasterKey, authTokenFrom, kekFrom, generateDek, wrapDek, unwrapDek,
  importDek, makeVerifier, checkVerifier, generateRecoveryCode, toB64, fromB64,
} from "./crypto.js";
import { openDb, get, put } from "./idb.js";

const DEFAULT_ITERATIONS = 600000;

async function postJson(fetchImpl, path, body) {
  const res = await fetchImpl(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return res.json();
}

export async function deriveAndSetup(password, fetchImpl = fetch, opts = {}) {
  const iterations = opts.iterations || DEFAULT_ITERATIONS;

  const kdfSalt = randomBytes(16);
  const recoverySalt = randomBytes(16);
  const recoveryCode = generateRecoveryCode();

  const master = await deriveMasterKey(password, kdfSalt, iterations);
  const kek = await kekFrom(master);
  const recKek = await kekFrom(await deriveMasterKey(recoveryCode, recoverySalt, iterations));

  const dekBytes = await generateDek();
  const wrappedPw = await wrapDek(kek, dekBytes);
  const wrappedRec = await wrapDek(recKek, dekBytes);

  const dek = await importDek(dekBytes, false);
  const verifier = await makeVerifier(dek);

  const recoveryMaster = await deriveMasterKey(recoveryCode, recoverySalt, iterations);

  await postJson(fetchImpl, "/api/setup", {
    authToken: await authTokenFrom(master),
    recoveryAuthToken: await authTokenFrom(recoveryMaster),
    kdfSalt: toB64(kdfSalt),
    kdfIterations: iterations,
    wrappedDekPw: toB64(wrappedPw.ciphertext),
    wrappedDekPwIv: toB64(wrappedPw.iv),
    recoverySalt: toB64(recoverySalt),
    wrappedDekRecovery: toB64(wrappedRec.ciphertext),
    wrappedDekRecoveryIv: toB64(wrappedRec.iv),
    verifier: toB64(verifier.ciphertext),
    verifierIv: toB64(verifier.iv),
    deviceId: await deviceId(),
  });

  return { dek, recoveryCode };
}

async function fetchKdf(fetchImpl) {
  const res = await fetchImpl("/api/kdf");
  if (!res.ok) throw new Error(`kdf failed: ${res.status}`);
  return res.json();
}

// One path for both secrets. The recovery code is just a second password, so
// it logs in the same way and differs only in which wrapping it unwraps.
async function unlockWith({ secret, salt, iterations, fetchImpl, which }) {
  const master = await deriveMasterKey(secret, salt, iterations);

  let vault;
  try {
    vault = await postJson(fetchImpl, "/api/login", {
      authToken: await authTokenFrom(master),
      deviceId: await deviceId(),
    });
  } catch (err) {
    if (String(err.message).includes("401")) throw new Error("wrong-password");
    throw err;
  }

  const wrapped = which === "recovery"
    ? { ct: vault.wrappedDekRecovery, iv: vault.wrappedDekRecoveryIv }
    : { ct: vault.wrappedDekPw, iv: vault.wrappedDekPwIv };

  let dekBytes;
  try {
    dekBytes = await unwrapDek(await kekFrom(master), fromB64(wrapped.iv), fromB64(wrapped.ct));
  } catch {
    throw new Error("wrong-password");
  }

  const dek = await importDek(dekBytes, false);
  // The verifier is what separates "you typed the wrong secret" from "the
  // stored data is damaged". Without it, both look like the same failure.
  if (!(await checkVerifier(dek, fromB64(vault.verifierIv), fromB64(vault.verifier)))) {
    throw new Error("corrupt-vault");
  }
  return { dek, vault };
}

export async function deriveAndUnlock(password, fetchImpl = fetch, opts = {}) {
  const kdf = await fetchKdf(fetchImpl);
  if (!kdf.setup) throw new Error("not-set-up");
  return unlockWith({
    secret: password,
    salt: fromB64(kdf.kdfSalt),
    iterations: opts.iterations || kdf.kdfIterations,
    fetchImpl,
    which: "password",
  });
}

// After this resolves, the recovery screen MUST immediately require a new
// password and call /api/password. A vault whose only usable secret is a
// printed code is one lost sheet of paper from being gone.
export async function unlockWithRecovery(code, fetchImpl = fetch, opts = {}) {
  const kdf = await fetchKdf(fetchImpl);
  if (!kdf.setup) throw new Error("not-set-up");
  return unlockWith({
    secret: code,
    salt: fromB64(kdf.recoverySalt),
    iterations: opts.iterations || kdf.kdfIterations,
    fetchImpl,
    which: "recovery",
  });
}

export async function deviceId() {
  const db = await openDb();
  const row = await get(db, "meta", "deviceId");
  if (row) return row.v;
  const id = crypto.randomUUID();
  await put(db, "meta", { k: "deviceId", v: id });
  return id;
}

// A CryptoKey survives IndexedDB's structured clone. Storing it
// non-extractable means the service worker can USE it in Task 19 while its
// raw bytes stay unreadable, even to injected script.
export async function stashKey(dek) {
  const db = await openDb();
  await put(db, "meta", { k: "dek", v: dek });
}

export async function loadKey() {
  const db = await openDb();
  const row = await get(db, "meta", "dek");
  return row ? row.v : undefined;
}
```

**Also add to `tests/server/auth.test.js` in this task**, since the recovery branch lives on the login route built in Task 7:

```js
it("accepts the recovery auth token as a second password", async () => {
  // Setup stores both hashes; login with the recovery token returns
  // unlockedVia: "recovery".
});
it("reports unlockedVia: password for the normal token", async () => {});
it("401s a token that matches neither hash", async () => {});
it("does NOT let a password change alter the recovery auth hash", async () => {
  // /api/password rewraps only the password path. If it clobbered
  // recovery_auth_hash, the printed code would silently stop working and
  // nobody would find out until it was needed.
});
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run session-boot auth`
Expected: PASS — 9 client tests and 22 server tests (Task 7's 18 plus the four recovery cases added above).

- [ ] **Step 5: Build the unlock screen and screenshot it**

`client/ui/unlock.js` renders three states: first-run setup (password + confirm, then the recovery code with a mandatory "I have saved this" checkbox and a print button), unlock (password), and recovery (24-character code). Wire `client/main.js` to show unlock when `loadKey()` returns nothing.

```bash
npm run build
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/unlock.png
```

Verify the recovery-code screen cannot be dismissed without ticking the acknowledgement.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: first-run setup, unlock, recovery code and key stashing"
```

---

### Task 14: The Habits card

**Files:**
- Create: `client/ui/habits.js`
- Modify: `client/main.js`, `public/app.css`
- Test: `tests/client/habits-model.test.js`

**Interfaces:**
- Consumes: `computeStreaks`, `isComplete`, `isPaused` from `client/core/streak.js`; `todayCivil` from `client/core/civil.js`; the store from Task 9.
- Produces: `createHabitsModel(store, settings)` with `load()`, `toggle(habitId, today)`, `setQuantity(habitId, today, value)`, `add({ name, kind, target, unit })`, `reorder(ids)`, `pause(habitId, reason, from, to)`, `resume(habitId)`, `archive(habitId)`; and `mountHabits(el, model)`.

- [ ] **Step 1: Write the failing test**

`tests/client/habits-model.test.js`:

```js
import { describe, it, expect, beforeEach } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createHabitsModel } from "../../client/ui/habits.js";
import { generateDek, importDek } from "../../client/core/crypto.js";

let model, store;
const TODAY = "2026-08-10";

beforeEach(async () => {
  indexedDB.deleteDatabase("samuelos-habits-test");
  const db = await openDb("samuelos-habits-test");
  store = createStore({ db, dek: await importDek(await generateDek(), false), deviceId: "dev-a" });
  model = createHabitsModel(store);
});

describe("adding", () => {
  it("stamps createdOn with today so it cannot break an existing run", async () => {
    await model.add({ name: "Read", kind: "check" }, TODAY);
    const [habit] = await model.load(TODAY);
    expect(habit.body.createdOn).toBe(TODAY);
  });

  it("appends in order", async () => {
    await model.add({ name: "A", kind: "check" }, TODAY);
    await model.add({ name: "B", kind: "check" }, TODAY);
    const habits = await model.load(TODAY);
    expect(habits.map((h) => h.body.order)).toEqual([0, 1]);
  });
});

describe("completion", () => {
  it("toggles a checkbox habit on and off", async () => {
    const habit = await model.add({ name: "Read", kind: "check" }, TODAY);
    await model.toggle(habit.id, TODAY);
    expect(await model.isDone(habit.id, TODAY)).toBe(true);
    await model.toggle(habit.id, TODAY);
    expect(await model.isDone(habit.id, TODAY)).toBe(false);
  });

  it("records a partial quantity without completing", async () => {
    const habit = await model.add({ name: "Water", kind: "quantity", target: 8 }, TODAY);
    await model.setQuantity(habit.id, TODAY, 5);
    expect(await model.isDone(habit.id, TODAY)).toBe(false);
    expect(await model.quantity(habit.id, TODAY)).toBe(5);
  });

  it("completes a quantity habit at target", async () => {
    const habit = await model.add({ name: "Water", kind: "quantity", target: 8 }, TODAY);
    await model.setQuantity(habit.id, TODAY, 8);
    expect(await model.isDone(habit.id, TODAY)).toBe(true);
  });

  it("writes one entry per habit per day, not one per toggle", async () => {
    const habit = await model.add({ name: "Read", kind: "check" }, TODAY);
    await model.toggle(habit.id, TODAY);
    await model.toggle(habit.id, TODAY);
    await model.toggle(habit.id, TODAY);
    expect((await store.list("habit_entry")).length).toBe(1);
  });
});

describe("pausing", () => {
  it("records a reason", async () => {
    const habit = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await model.pause(habit.id, "sprained ankle", "2026-08-05", null);
    const [pause] = await store.list("habit_pause");
    expect(pause.body.reason).toBe("sprained ankle");
    expect(pause.body.to).toBeNull();
  });

  it("resume closes the open pause rather than deleting it", async () => {
    const habit = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await model.pause(habit.id, "ankle", "2026-08-05", null);
    await model.resume(habit.id, TODAY);
    const [pause] = await store.list("habit_pause");
    // The history of WHY a streak survived must stay auditable.
    expect(pause.body.to).toBe(TODAY);
  });
});

describe("streaks", () => {
  it("reports overall and per-habit numbers", async () => {
    const a = await model.add({ name: "A", kind: "check" }, "2026-08-08");
    await model.toggle(a.id, "2026-08-08");
    await model.toggle(a.id, "2026-08-09");
    await model.toggle(a.id, TODAY);
    const streaks = await model.streaks(TODAY);
    expect(streaks.perHabit[a.id]).toBe(3);
    expect(streaks.overall).toBe(3);
  });

  it("excludes an archived habit from the overall requirement", async () => {
    const a = await model.add({ name: "A", kind: "check" }, "2026-08-09");
    const b = await model.add({ name: "B", kind: "check" }, "2026-08-09");
    await model.toggle(a.id, "2026-08-09");
    await model.toggle(a.id, TODAY);
    await model.archive(b.id);
    expect((await model.streaks(TODAY)).overall).toBe(2);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client habits-model`
Expected: FAIL — cannot resolve `client/ui/habits.js`.

- [ ] **Step 3: Write the model and the view**

Implement `createHabitsModel(store)` with the methods above. Key rules to honour, all already covered by tests:

- `add()` stamps `createdOn` from the caller's `today`, never from `new Date()` inside the model — that is what makes the "new habit cannot break a run" rule testable.
- One `habit_entry` record per habit per day, id `entry:<habitId>:<date>` so a repeat toggle overwrites rather than appends.
- `resume()` sets `to` on the open pause instead of removing it.
- `archive()` sets `archived: true`; it never deletes, so history survives.

The view (`mountHabits`) renders, in order: the overall streak as the card's headline number, the ordered habit list with a checkbox or stepper per row and its own streak, a 30-day completion grid, and an "Add habit" control. Drag to reorder writes `order` and persists. **Escape every habit name before it reaches the DOM** — use `textContent`, never `innerHTML`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client habits-model`
Expected: PASS, 10 tests.

- [ ] **Step 5: Verify by screenshot**

Seed at least three habits — one checkbox, one quantity mid-progress, one paused — plus two weeks of entries, so the screenshot actually proves the streak number, the stepper and the pause badge all render. A seed that only inserts habits would produce a screenshot missing most of what this task exists to build.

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
- Produces: `createTasksModel(store)` with `load()`, `add(fields)`, `update(id, fields)`, `complete(id, today)`, `remove(id)`, `sections(today)`, `projects()`, `addProject(name)`; and `mountTasks(el, model)`.

- [ ] **Step 1: Write the failing test**

`tests/client/tasks-model.test.js`:

```js
import { describe, it, expect, beforeEach } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createTasksModel } from "../../client/ui/tasks.js";
import { generateDek, importDek } from "../../client/core/crypto.js";

let model, store;
const TODAY = "2026-08-10";

beforeEach(async () => {
  indexedDB.deleteDatabase("samuelos-tasks-test");
  const db = await openDb("samuelos-tasks-test");
  store = createStore({ db, dek: await importDek(await generateDek(), false), deviceId: "dev-a" });
  model = createTasksModel(store);
});

describe("completion", () => {
  it("makes a one-time task disappear from every section", async () => {
    const task = await model.add({ title: "Once", due: TODAY });
    await model.complete(task.id, TODAY);
    const s = await model.sections(TODAY);
    expect([...s.overdue, ...s.dueToday, ...s.scheduledToday, ...s.scheduled, ...s.projects]).toHaveLength(0);
  });

  it("RESCHEDULES a repeating task instead of completing it away", async () => {
    const task = await model.add({
      title: "Rent", due: "2026-08-01", repeat: { kind: "monthlyDate", anchor: "date" },
    });
    await model.complete(task.id, TODAY);
    const reloaded = await store.get(task.id);
    expect(reloaded.body.completedAt).toBeNull();
    expect(reloaded.body.due).toBe("2026-09-01");
  });

  it("anchors a completion-anchored repeat to TODAY, not to the old due date", async () => {
    const task = await model.add({
      title: "Water plants", due: "2026-08-01", repeat: { kind: "days", n: 3, anchor: "completion" },
    });
    await model.complete(task.id, TODAY);
    // Completed on the 10th, so next is the 13th -- not the 4th.
    expect((await store.get(task.id)).body.due).toBe("2026-08-13");
  });

  it("advances a scheduled date too when there is no due date", async () => {
    const task = await model.add({
      title: "Review", scheduled: "2026-08-03", repeat: { kind: "weeks", n: 1, anchor: "date" },
    });
    await model.complete(task.id, TODAY);
    expect((await store.get(task.id)).body.scheduled).toBe("2026-08-10");
  });

  it("completes a repeating task with an unrecognised rule rather than looping forever", async () => {
    const task = await model.add({ title: "Odd", due: TODAY, repeat: { kind: "fortnightly", anchor: "date" } });
    await model.complete(task.id, TODAY);
    expect((await store.get(task.id)).body.completedAt).toBeTruthy();
  });
});

describe("sections", () => {
  it("orders overdue, due today, scheduled today, scheduled, projects", async () => {
    await model.add({ title: "late", due: "2026-08-01" });
    await model.add({ title: "due", due: TODAY });
    await model.add({ title: "sched-today", scheduled: TODAY });
    await model.add({ title: "sched-later", scheduled: "2026-09-01" });
    await model.add({ title: "someday" });

    const s = await model.sections(TODAY);
    expect(s.overdue.map((t) => t.title)).toEqual(["late"]);
    expect(s.dueToday.map((t) => t.title)).toEqual(["due"]);
    expect(s.scheduledToday.map((t) => t.title)).toEqual(["sched-today"]);
    expect(s.scheduled.map((t) => t.title)).toEqual(["sched-later"]);
    expect(s.projects.map((t) => t.title)).toEqual(["someday"]);
  });
});

describe("projects as labels", () => {
  it("creates a project by naming it, with no tasks required", async () => {
    await model.addProject("House");
    expect((await model.projects()).map((p) => p.body.name)).toEqual(["House"]);
  });

  it("keeps an undated project task in the projects section", async () => {
    const p = await model.addProject("House");
    await model.add({ title: "Paint", project: p.id });
    expect((await model.sections(TODAY)).projects.map((t) => t.title)).toEqual(["Paint"]);
  });

  it("LIFTS a dated project task into its date section", async () => {
    const p = await model.addProject("House");
    await model.add({ title: "Paint", project: p.id, due: TODAY });
    const s = await model.sections(TODAY);
    expect(s.dueToday.map((t) => t.title)).toEqual(["Paint"]);
    expect(s.projects).toHaveLength(0);
  });

  it("deleting a project orphans its tasks rather than deleting them", async () => {
    const p = await model.addProject("House");
    await model.add({ title: "Paint", project: p.id });
    await model.removeProject(p.id);
    const s = await model.sections(TODAY);
    expect(s.projects.map((t) => t.title)).toEqual(["Paint"]);
    expect(s.projects[0].project).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client tasks-model`
Expected: FAIL — cannot resolve `client/ui/tasks.js`.

- [ ] **Step 3: Write the model and the view**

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

The view renders the five sections in order with a section heading each, an "Add task" button pinned to the top of the card, and an editor taking title, due, scheduled, repeat kind + interval + **anchor**, project, and notes. Dated tasks display their project as a chip. **All user text reaches the DOM through `textContent`.**

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client tasks-model`
Expected: PASS, 10 tests.

- [ ] **Step 5: Verify by screenshot**

Seed at least one task in **every** section, including a repeating one and a project-labelled one, then capture. A screenshot with three empty sections proves nothing.

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/tasks.png
```

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: tasks card with five sections, repeats and project labels"
```

---

### Task 16: Settings

**Files:**
- Create: `client/ui/settings.js`
- Modify: `src/api/settings.js` (new), `src/index.js`, `client/main.js`
- Test: `tests/server/settings.test.js`, `tests/client/settings-model.test.js`

**Interfaces:**
- Consumes: `deriveAndSetup`-adjacent helpers from `client/core/session-boot.js`; the store.
- Produces:
  - Server route `GET|POST /api/debrief-settings` reading and writing the **plaintext** `debrief_state` columns.
  - `changePassword(oldPassword, newPassword, fetchImpl)` — unwraps with the old, re-wraps with the new, POSTs `/api/password`. Never re-encrypts a record.
  - `mountSettings(el, { store, fetchImpl })`.

- [ ] **Step 1: Write the failing tests**

`tests/server/settings.test.js` must cover: the route is session-gated; a POST persists `debrief_time`, `debrief_enabled` and `timezone`; a GET reads them back; an invalid time like `"25:00"` is rejected with 400; and the defaults are `09:00`, enabled, `America/New_York`.

`tests/client/settings-model.test.js` must cover:

```js
it("changes the password without re-encrypting a single record", async () => {
  // Set up, write three task records, change the password, unlock with the
  // new one, and assert all three still decrypt AND that their ciphertext
  // bytes are byte-identical to before the change.
});

it("rejects a wrong old password", async () => { /* expect "wrong-password" */ });
```

That second assertion — ciphertext unchanged — is the whole point of the wrapped-key design and is the thing a regression would silently break.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run settings`
Expected: FAIL on both projects.

- [ ] **Step 3: Implement**

Settings screen sections: change password · re-display and print the recovery code (behind a password re-prompt) · backup export and import (wired in Task 17) · debrief time and on/off · day boundary · manage habit pauses · active sessions with "sign out everywhere".

The **debrief time writes to two places**: the encrypted `settings` record for UI, and `POST /api/debrief-settings` in plaintext so the server can fire the push. If those two ever disagree, the server's copy is what actually schedules — surface the server value in the UI, not the local one.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run settings`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: settings with password change, debrief schedule and session management"
```

---

### Task 17: Backup export and import

**Files:**
- Create: `client/ui/backup.js`
- Test: `tests/client/backup.test.js`

**Interfaces:**
- Consumes: the store; `crypto.js`.
- Produces: `exportBackup(store, { decrypted, dek, recoveryCode })` returning a JSON string; `parseBackup(text)`; `importBackup(store, parsed, { mode })` where mode is `"replace" | "merge"`, returning `{ unchanged, added, newer }`.

**No API route.** Both directions run entirely in the browser, because IndexedDB is the only place plaintext exists.

- [ ] **Step 1: Write the failing test**

`tests/client/backup.test.js` must cover:

```js
it("round-trips an encrypted export", async () => { /* export, wipe, import, assert records identical */ });
it("round-trips a decrypted export", async () => { /* same, with decrypted: true */ });
it("an encrypted export contains NO plaintext task title", async () => {
  // The whole point: this file must be safe to drop in Dropbox.
});
it("a decrypted export DOES contain the title, and says so in a warning field", async () => {});
it("replace mode wipes records absent from the file", async () => {});
it("merge mode keeps a local record that is newer than the file's", async () => {});
it("merge mode reports accurate unchanged/added/newer counts", async () => {});
it("rejects a truncated file atomically, writing nothing", async () => {
  // Validate fully BEFORE the first write.
});
it("rejects a file whose version is from the future", async () => {});
it("preserves habit history across a round trip", async () => {});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client backup`
Expected: FAIL.

- [ ] **Step 3: Implement**

File shape:

```json
{
  "format": "samuelos-backup",
  "version": 1,
  "exportedAt": 1786700000000,
  "encrypted": true,
  "recoverySalt": "<b64>",
  "records": [{ "id": "", "type": "", "updated_at": 0, "device_id": "", "deleted": 0, "iv": "", "ciphertext": "" }]
}
```

For `decrypted: true`, drop `iv`/`ciphertext`, inline `body`, set `"encrypted": false`, and add `"warning": "This file is NOT encrypted."`.

Validate the entire parsed file — format string, version, every row's shape — **before writing anything**, so a truncated file cannot leave the store half-imported.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client backup`
Expected: PASS, 10 tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: encrypted and decrypted backup export with replace/merge import"
```

---

### Task 18: Push, server side

**Files:**
- Create: `src/lib/webpush.js`, `src/db/push.js`, `src/db/debrief.js`, `src/api/push.js`, `src/api/tick.js`, `src/api/debrief.js`, `src/lib/hmac.js`, `scripts/generate-vapid.mjs`
- Modify: `src/index.js`
- Test: `tests/server/push.test.js`, `tests/server/tick.test.js`

**Interfaces:**
- Consumes: `requireSession`, `json`, `HttpError`.
- Produces: `sendPush(env, subscription, payload)`; `POST /api/push/subscribe`; `POST /api/tick`; `GET /api/debrief`.

**Vendor `src/lib/webpush.js` from Undercut** — it is the RFC 8291 implementation already proven on Samuel's iPhone. Copy the file, do not rewrite it.

- [ ] **Step 1: Write the failing tests**

`tests/server/tick.test.js` — these are the ones that matter:

```js
it("is reachable WITHOUT a session", async () => {
  // If a later refactor sweeps /api/tick behind the session gate or the
  // origin check, the cron pinger is silently 403'd and the product stops
  // working with nothing visibly broken. Undercut hit exactly this.
  const res = await call("/api/tick", { method: "POST", headers: { "x-signature": validSig(body) }, body });
  expect(res.status).not.toBe(401);
});

it("403s a bad HMAC signature", async () => {});
it("403s a missing signature header", async () => {});
it("204s when the configured time has not arrived", async () => {});
it("sends when the configured time HAS arrived", async () => {});
it("does not send twice in the same day", async () => {});
it("does not send when debrief_enabled is 0", async () => {});
it("records a failure in debrief_state.last_result rather than swallowing it", async () => {
  // An empty catch inside ctx.waitUntil is less observable than no catch.
});
it("respects the configured timezone when deciding whether the time has arrived", async () => {});
```

`tests/server/push.test.js` — subscribe is session-gated, stores endpoint/p256dh/auth, is idempotent on a repeat endpoint, and `GET /api/debrief` is session-gated and returns the stored ciphertext untouched.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run --project server tick push`
Expected: FAIL.

- [ ] **Step 3: Implement**

`/api/tick` decides using the **plaintext** `debrief_state` row: compare the current wall-clock time in `timezone` against `debrief_time`, and check `last_sent_at` falls on an earlier civil day. On a hit, load every push subscription and send an opaque payload — the body carries no content because the server has none.

Write the outcome to `debrief_state.last_result` in every branch, including failure. Never wrap the send in a bare `try {} catch {}` inside `ctx.waitUntil`.

`GET /api/debrief` returns the stored `debrief`-type record's ciphertext verbatim. The server cannot read it and must not try.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run --project server tick push`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: web push, HMAC tick endpoint and opaque debrief delivery"
```

---

### Task 19: Push client, service worker and the PWA layer

**Files:**
- Create: `client/sw.js` (replacing the stub), `public/manifest.webmanifest`, `public/icons/*`, `scripts/make-icons.mjs`
- Modify: `client/main.js`, `client/ui/settings.js`
- Test: `tests/client/sw-logic.test.js`

**Interfaces:**
- Consumes: `loadKey` from `session-boot.js`; `renderDebrief` from `core/debrief.js`; `todayCivil` from `core/civil.js`; `decryptRecord` from `core/crypto.js`.
- Produces: `handlePush(event, deps)` — extracted from the service worker so it is testable without a real SW environment. `deps` is `{ loadKey, fetchDebrief, showNotification, now, timezone, dayBoundary }`.

- [ ] **Step 1: Write the failing test**

`tests/client/sw-logic.test.js`:

```js
it("decrypts the debrief and shows a RICH notification", async () => {
  // The server sent an opaque payload; everything readable comes from the
  // locally-held key.
});

it("falls back to a bare nudge when no key is stashed", async () => {
  // Signed out: title still shows, body is generic, nothing throws.
});

it("falls back to a bare nudge when the fetch 401s", async () => {});

it("computes against NOW, so a three-day-old blob still reads correctly", async () => {
  // Build a blob dated 2026-08-07, fire the push on 2026-08-10, and assert
  // the counts reflect the 10th. This is the property that lets the snapshot
  // go stale without the notification lying.
});

it("never throws out of handlePush", async () => {
  // An unhandled rejection in a push handler kills the notification entirely.
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project client sw-logic`
Expected: FAIL.

- [ ] **Step 3: Implement**

`client/sw.js` wires `handlePush` into `self.addEventListener("push", ...)` and adds a shell cache. Three rules the cache must follow, all learned the hard way on this stack:

1. **Never cache-first the HTML shell** — that strands the installed PWA on its install-time build with no update path.
2. **Ignore all cross-origin requests** in the fetch handler. A service worker `fetch()` to another origin is blocked by CSP `connect-src`, and proxying one silently breaks the app from the second visit onward.
3. `boot()` must have an offline path, or an offline reload renders a blank page.

`public/manifest.webmanifest`: `display: "standalone"`, `background_color` and `theme_color` both `#101312`, name `SamuelOS`, icons at 192 and 512.

Settings gains an "Enable notifications" control. **Attach it as `addEventListener`, never `onclick = enablePush`** — a bare assignment of an imported binding throws at render time and blanks the whole screen, which is exactly the bug Undercut shipped and caught in review.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --project client sw-logic`
Expected: PASS, 5 tests.

- [ ] **Step 5: Verify the whole suite and screenshot the settings screen**

```bash
npx vitest run
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/settings" docs/screenshots/settings.png
```

Confirm the settings screen renders fully with the notification control present — not a blank panel.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: service worker that decrypts the debrief locally, plus the PWA layer"
```

---

### Task 20: Cron pinger, deploy runbook and go-live

**Files:**
- Create: `cron-pinger/wrangler.toml`, `cron-pinger/src/index.js`, `README.md`, `docs/DEPLOY.md`
- Test: `tests/server/deploy-readiness.test.js`

**Interfaces:**
- Consumes: `POST /api/tick` from Task 18.
- Produces: a Worker on `* * * * *` that HMAC-signs a request to `${APP_ORIGIN}/api/tick`.

- [ ] **Step 1: Write the failing test**

`tests/server/deploy-readiness.test.js` asserts the things that are cheap to check and expensive to discover live:

```js
it("serves X-Robots-Tag from the WORKER, not from _headers", async () => {
  // Pages advanced mode ignores _headers for assets served via
  // env.ASSETS.fetch, so a header set there would be unprovable and absent.
});
it("404s /api/unknown as JSON rather than serving index.html at 200", async () => {});
it("treats /api/sync/ and /api/sync identically", async () => {
  // My Email shipped a 405 because a trailing slash hit the asset fallback.
});
it("does not expose any wrapped key material from an unauthenticated route", async () => {});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --project server deploy-readiness`
Expected: FAIL on whichever guarantees are not yet true.

- [ ] **Step 3: Write the pinger and the runbook**

`cron-pinger/src/index.js` is ~30 lines: on `scheduled`, HMAC-sign a timestamped body with `TICK_SECRET` and POST it to `${APP_ORIGIN}/api/tick`. **`APP_ORIGIN` must have no trailing slash** — My Email's relay lost hours to exactly that.

`docs/DEPLOY.md` records the full sequence, and must state plainly:

- The pinger is **dashboard-pasted**, not deployed from the CLI: Pages-scoped tokens cannot deploy Workers.
- Attaching `os.374585.xyz` is a **dashboard step** — the deploy token has no DNS scope.
- `TICK_SECRET` must be set as a **Secret**, not a plaintext variable. Soda City Cubing's was left as plaintext and became dashboard-readable.
- Watch for a **trailing newline** when setting secrets via `wrangler secret put`; it silently breaks comparison.
- A cron-only Worker showing **"No URLs enabled"** is normal — routes and schedules are unrelated.
- For roughly 15 minutes after a Pages deploy, about 1 request in 20 to a brand-new route can still hit the old build. Do not debug a fresh route until propagation settles.
- iOS web push requires the PWA be **installed to the home screen**. Installed PWAs are also exempt from the 7-day storage eviction that would otherwise destroy the stashed key.

- [ ] **Step 4: Deploy and verify live**

```bash
npm run build
npx wrangler d1 create samuelos-db
npx wrangler pages deploy public --project-name samuelos --branch main --commit-dirty=true
```

Then verify on the live origin, not locally: setup completes, unlock works from a second device, a task written on one device appears on the other, `X-Robots-Tag` is present, `/api/tick` 403s without a signature, and — after Samuel installs the PWA and enables notifications — a real 9 AM push arrives with real counts in it.

**Stop and hand over to Samuel** for: creating the D1 database binding in the dashboard, pasting the pinger Worker, attaching the custom domain, and setting `TICK_SECRET`, `SESSION_SECRET` and the VAPID keys.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: cron pinger, deploy runbook and live verification"
```

---

## Verification checklist

Before declaring Phase 1 complete, all of these must be true and evidenced:

- [ ] `npx vitest run` — both projects green, no skips.
- [ ] Screenshots committed for shell (desktop + mobile), unlock, habits, tasks, settings — **every screen, not just the first.**
- [ ] A record written on the desktop appears on the phone and vice versa.
- [ ] Password change verified to leave record ciphertext byte-identical.
- [ ] Recovery code verified to unlock a vault whose password is unknown.
- [ ] Backup exported, store wiped, backup imported, data identical.
- [ ] A real 9 AM push received on the iPhone with correct counts.
- [ ] `docs/PROGRESS.md` current.
