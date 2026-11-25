import { env } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { composeDebrief } from "../../src/brief/debrief.js";

// Fixture builders matching the exact record-body shapes exercised by the
// client/core unit tests this module consumes (tests/client/sort-tasks.test.js,
// tests/client/expand.test.js) -- keeping the shapes identical is the point:
// composeDebrief must agree with what the UI shows.
const reminder = (extra = {}) => ({
  title: "t", due: null, scheduled: null, project: null, completedAt: null, ...extra,
});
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

// 2026-08-10T16:00:00Z is noon in America/New_York -- the same instant used in
// tests/client/civil.test.js, so the expected civil date ("2026-08-10") is
// already pinned by that suite.
const NOW = new Date("2026-08-10T16:00:00Z");
const TZ = "America/New_York";
const OPTS = { now: NOW, timezone: TZ, dayBoundary: "00:00" };

describe("composeDebrief", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM records").run();
  });

  // He reported seeing "From SamuelOS" above the morning brief and asked for
  // just "GM, Samuel". Nothing in this codebase writes that phrase -- the app
  // name over a notification is the browser's own attribution row, and the
  // Push API gives a page no way to set or suppress it. This pins the half we
  // DO control, so that if the phrase ever does start coming from here, the
  // suite says so rather than a person having to read a lock screen.
  it("sends a title of exactly 'GM, Samuel', with no sender prefix", async () => {
    await seed("reminder", "t1", reminder({ title: "Dentist", due: "2026-08-10" }));
    const { title } = await composeDebrief(env.DB, OPTS);
    expect(title).toBe("GM, Samuel");
    expect(title).not.toMatch(/samuelos/i);
    expect(title).not.toMatch(/from/i);
  });

  describe("reminders", () => {
    it("names overdue reminders rather than counting them", async () => {
      await seed("reminder", "t1", reminder({ title: "pay rent", due: "2026-08-09" }));
      await seed("reminder", "t2", reminder({ title: "call bank", due: "2026-08-01" }));

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body).toContain("pay rent");
      expect(body).toContain("call bank");
      expect(body).not.toMatch(/\d+ overdue/);
    });

    it("names what is due today", async () => {
      await seed("reminder", "t1", reminder({ title: "water plants", due: "2026-08-10" }));
      await seed("reminder", "t2", reminder({ title: "sweep garage", due: "2026-08-10" }));

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body).toContain("water plants");
      expect(body).toContain("sweep garage");
    });

    it("holds a timed reminder out of the brief until its minute arrives", async () => {
      await seed("reminder", "timed", reminder({ title: "Call Alex", due: "2026-08-10", at: "14:30" }));
      await seed("reminder", "untimed", reminder({ title: "Buy milk", due: "2026-08-10" }));
      const morning = await composeDebrief(env.DB, OPTS);
      expect(morning.body).toContain("Buy milk");
      expect(morning.body).not.toContain("Call Alex");
      expect(morning.badge).toBe(1);
      const afternoon = await composeDebrief(env.DB, { ...OPTS, now: new Date("2026-08-10T18:30:00Z") });
      expect(afternoon.body).toContain("Call Alex");
      expect(afternoon.badge).toBe(2);
    });

    it("keeps overdue and today under separate labels", async () => {
      await seed("reminder", "t1", reminder({ title: "old thing", due: "2026-08-01" }));
      await seed("reminder", "t2", reminder({ title: "new thing", due: "2026-08-10" }));

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body).toMatch(/Overdue:.*old thing/);
      expect(body).toMatch(/Reminders:.*new thing/);
    });

    it("computes against the CURRENT day, not a stored snapshot", async () => {
      await seed("reminder", "t1", reminder({ title: "later", due: "2026-08-11" }));

      expect(await composeDebrief(env.DB, OPTS)).toBeNull();

      const day2 = await composeDebrief(env.DB, { ...OPTS, now: new Date("2026-08-11T16:00:00Z") });
      expect(day2.body).toContain("later");
    });

    it("excludes completed tasks", async () => {
      await seed("reminder", "t1", reminder({ due: "2026-08-01", completedAt: 123 }));
      expect(await composeDebrief(env.DB, OPTS)).toBeNull();
    });

    it("excludes deleted (tombstoned) records", async () => {
      await seed("reminder", "t1", reminder({ due: "2026-08-01" }), { deleted: 1 });
      expect(await composeDebrief(env.DB, OPTS)).toBeNull();
    });

    it("caps a very long list and says how many it left out", async () => {
      for (let i = 0; i < 20; i += 1) {
        await seed("reminder", `t${i}`, reminder({ title: `overdue-${i}`, due: "2026-08-01" }));
      }

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body).toMatch(/\+\d+ more/);
    });
  });

  // Removed deliberately, at the owner's request (2026-08-20): the brief is
  // about what is scheduled, not about the streak, which the app itself shows
  // on the first card. The consequence he was told about and accepted: a day
  // where ONLY habits are outstanding now produces no push at all.
  describe("habits", () => {
    const aHabit = {
      name: "Water", kind: "check", target: 1, order: 0,
      createdOn: "2020-01-01", archived: false,
    };

    it("are not mentioned, even when outstanding", async () => {
      await seed("habit", "h1", aHabit);
      expect(await composeDebrief(env.DB, OPTS)).toBeNull();
    });

    it("add nothing when something else already triggers the brief", async () => {
      await seed("reminder", "t1", reminder({ title: "water plants", due: "2026-08-10" }));
      await seed("habit", "h1", aHabit);

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body).toContain("water plants");
      expect(body).not.toMatch(/habit/i);
    });
  });

  describe("titles", () => {
    it("collapses a title containing newlines onto one line", async () => {
      await seed("reminder", "t1", reminder({ title: "Line one\nLine two", due: "2026-08-09" }));

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body.split("\n").some((l) => l.includes("Line one Line two"))).toBe(true);
    });

    it("ignores calendar events left over from before the calendar was removed", async () => {
      await seed("event", "e1", { title: "Old meeting", date: "2026-08-10", start: "14:30" });
      expect(await composeDebrief(env.DB, OPTS)).toBeNull();
    });
  });

  describe("robustness", () => {
    it("respects the configured timezone when deciding what 'today' is", async () => {
      // Same instant, two timezones twelve hours apart, straddling midnight in
      // both: UTC reads it as 2026-08-10, Etc/GMT+12 (UTC-12) as 2026-08-09.
      const instant = new Date("2026-08-10T04:00:00Z");
      await seed("reminder", "t1", reminder({ title: "due-on-the-10th", due: "2026-08-10" }));
      await seed("reminder", "t2", reminder({ title: "due-on-the-9th", due: "2026-08-09" }));

      const utc = await composeDebrief(env.DB, { now: instant, timezone: "UTC", dayBoundary: "00:00" });
      const west = await composeDebrief(env.DB, { now: instant, timezone: "Etc/GMT+12", dayBoundary: "00:00" });

      // The same two tasks land in different buckets in each zone, which is a
      // sharper assertion than "one of them is empty": west is a day behind,
      // so the task due on the 9th is TODAY there and OVERDUE in UTC.
      expect(utc.body).toMatch(/Reminders:.*due-on-the-10th/);
      expect(utc.body).toMatch(/Overdue:.*due-on-the-9th/);
      expect(west.body).toMatch(/Reminders:.*due-on-the-9th/);
      expect(west.body).not.toContain("due-on-the-10th");
      expect(utc.body).not.toBe(west.body);
    });

    it("returns null when nothing is outstanding", async () => {
      // Do not wake him at 9 AM to say there is nothing to do.
      expect(await composeDebrief(env.DB, OPTS)).toBeNull();
    });

    it("survives a malformed record body without throwing", async () => {
      await seed("reminder", "bad", "{{{");
      await seed("reminder", "good", reminder({ title: "pay rent", due: "2026-08-01" }));

      const result = await composeDebrief(env.DB, OPTS);

      expect(result).not.toBeNull();
      expect(result.body).toContain("pay rent");
    });

    it("never returns a body longer than 600 characters", async () => {
      // Now that the body carries TITLES this is a real cap, not one that held
      // by construction the way a body of counts did.
      const stmts = [];
      const insert = (id, type, body) =>
        stmts.push(
          env.DB
            .prepare("INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?,?,?,?,?,?)")
            .bind(id, type, 1000, "dev-a", 0, JSON.stringify(body)),
        );
      for (let i = 0; i < 50; i++) {
        insert(`od${i}`, "reminder", reminder({ title: `a fairly long overdue title ${i} ${"x".repeat(40)}`, due: "2026-08-01" }));
        insert(`dt${i}`, "reminder", reminder({ title: `a fairly long due-today title ${i} ${"x".repeat(40)}`, due: "2026-08-10" }));
      }
      await env.DB.batch(stmts);

      const result = await composeDebrief(env.DB, OPTS);

      expect(result.body.length).toBeLessThanOrEqual(600);
    });
  });
});
