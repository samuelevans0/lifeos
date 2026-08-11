import { env } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { composeDebrief } from "../../src/debrief.js";

// Fixture builders matching the exact record-body shapes exercised by the
// client/core unit tests this module consumes (tests/client/sort-tasks.test.js,
// tests/client/streak.test.js) -- keeping the shapes identical is the point:
// composeDebrief must agree with what the UI shows.
const task = (extra = {}) => ({
  title: "t", due: null, scheduled: null, project: null, completedAt: null, ...extra,
});
const habit = (extra = {}) => ({
  name: "h", kind: "check", target: 1, order: 0, createdOn: "2020-01-01", archived: false, ...extra,
});
const entry = (habitId, date, value = 1) => ({ habitId, date, value });
const pause = (habitId, from, to = null, reason = "x") => ({ habitId, reason, from, to });

async function seed(type, id, body, opts = {}) {
  await env.DB.prepare(
    "INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?,?,?,?,?,?)",
  )
    .bind(
      id,
      type,
      opts.updatedAt ?? 1000,
      opts.deviceId ?? "dev-a",
      opts.deleted ?? 0,
      typeof body === "string" ? body : JSON.stringify(body),
    )
    .run();
}

// 2026-08-10T16:00:00Z is noon in America/New_York -- same instant used in
// tests/client/civil.test.js, so the expected civil date ("2026-08-10") is
// already pinned by that suite.
const NOW = new Date("2026-08-10T16:00:00Z");
const TZ = "America/New_York";
const OPTS = { now: NOW, timezone: TZ, dayBoundary: "00:00" };

describe("composeDebrief", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM records").run();
  });

  it("counts overdue, due today and habits outstanding", async () => {
    await seed("task", "t1", task({ due: "2026-08-09" })); // overdue
    await seed("task", "t2", task({ due: "2026-08-10" })); // due today
    await seed("habit", "h1", habit()); // will be completed today
    await seed("habit", "h2", habit()); // left outstanding
    await seed("habit_entry", "e1", entry("h1", "2026-08-10", 1));

    const result = await composeDebrief(env.DB, OPTS);

    expect(result).not.toBeNull();
    expect(result.body).toContain("1 overdue");
    expect(result.body).toContain("1 due today");
    expect(result.body).toContain("1 habit left");
  });

  it("pluralises habits correctly", async () => {
    await seed("habit", "h1", habit());
    await seed("habit", "h2", habit());

    const result = await composeDebrief(env.DB, OPTS);

    expect(result.body).toContain("2 habits left");
  });

  it("computes against the CURRENT day, not a stored snapshot", async () => {
    // Due tomorrow relative to OPTS's civil day (2026-08-10): today it lands
    // in sort-tasks' "scheduled" bucket, which composeDebrief does not count.
    await seed("task", "t1", task({ due: "2026-08-11" }));

    const day1 = await composeDebrief(env.DB, OPTS);
    expect(day1).toBeNull();

    // Same data, one calendar day later (noon ET on the 11th): the same
    // task now reads as due today, with no write to the record in between.
    const day2 = await composeDebrief(env.DB, { ...OPTS, now: new Date("2026-08-11T16:00:00Z") });
    expect(day2.body).toContain("1 due today");
  });

  it("excludes completed tasks", async () => {
    await seed("task", "t1", task({ due: "2026-08-01", completedAt: 123 }));

    const result = await composeDebrief(env.DB, OPTS);

    expect(result).toBeNull();
  });

  it("excludes deleted (tombstoned) records", async () => {
    await seed("task", "t1", task({ due: "2026-08-01" }), { deleted: 1 });

    const result = await composeDebrief(env.DB, OPTS);

    expect(result).toBeNull();
  });

  it("excludes archived habits", async () => {
    await seed("habit", "h1", habit({ archived: true }));

    const result = await composeDebrief(env.DB, OPTS);

    expect(result).toBeNull();
  });

  it("excludes a habit not yet created (createdOn after today)", async () => {
    // OPTS's civil today is 2026-08-10. A habit created the next day did not
    // exist yet and must not be counted against the owner this morning --
    // the server-side half of the same rule streak.js already enforces
    // (computeStreaks stops a habit's walk-back at its own createdOn).
    await seed("habit", "h1", habit({ createdOn: "2026-08-11" }));

    const result = await composeDebrief(env.DB, OPTS);

    expect(result).toBeNull();
  });

  it("excludes paused habits from the outstanding count", async () => {
    await seed("habit", "h1", habit());
    await seed("habit_pause", "p1", pause("h1", "2026-08-01", "2026-08-31"));

    const result = await composeDebrief(env.DB, OPTS);

    expect(result).toBeNull();
  });

  it("respects the configured timezone when deciding what 'today' is", async () => {
    // Same instant, two timezones twelve hours apart, straddling midnight in
    // both: UTC reads it as 2026-08-10, Etc/GMT+12 (UTC-12) as 2026-08-09.
    const instant = new Date("2026-08-10T04:00:00Z");
    await seed("task", "t1", task({ due: "2026-08-10" }));
    await seed("habit", "h1", habit()); // outstanding regardless of timezone, so both bodies are non-null

    const utc = await composeDebrief(env.DB, { now: instant, timezone: "UTC", dayBoundary: "00:00" });
    const west = await composeDebrief(env.DB, { now: instant, timezone: "Etc/GMT+12", dayBoundary: "00:00" });

    expect(utc.body).toContain("1 due today");
    expect(west.body).not.toContain("due today");
    expect(utc.body).not.toBe(west.body);
  });

  it("returns null when nothing is outstanding", async () => {
    // Do not wake him at 9 AM to say there is nothing to do.
    const result = await composeDebrief(env.DB, OPTS);

    expect(result).toBeNull();
  });

  it("survives a malformed record body without throwing", async () => {
    await seed("task", "bad", "{{{");
    await seed("task", "good", task({ due: "2026-08-01" })); // overdue

    const result = await composeDebrief(env.DB, OPTS);

    expect(result).not.toBeNull();
    expect(result.body).toContain("1 overdue");
  });

  it("never returns a body longer than 120 characters", async () => {
    // composeDebrief's body is built purely from counts, not titles, so it
    // is short by construction -- this seeds every category at once with a
    // two-digit count and pins the cap as an invariant rather than a bug
    // that could silently regress if the format ever grows a new part.
    const stmts = [];
    const insert = (id, type, body) =>
      stmts.push(
        env.DB
          .prepare("INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?,?,?,?,?,?)")
          .bind(id, type, 1000, "dev-a", 0, JSON.stringify(body)),
      );
    for (let i = 0; i < 50; i++) {
      insert(`od${i}`, "task", task({ due: "2026-08-01" }));
      insert(`dt${i}`, "task", task({ due: "2026-08-10" }));
      insert(`sc${i}`, "task", task({ scheduled: "2026-08-10" }));
      insert(`hb${i}`, "habit", habit());
    }
    await env.DB.batch(stmts);

    const result = await composeDebrief(env.DB, OPTS);

    expect(result.body.length).toBeLessThanOrEqual(120);
  });
});
