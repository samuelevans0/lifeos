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
const event = (extra = {}) => ({
  title: "e", notes: "", date: "2026-08-10", endDate: null,
  start: null, end: null, location: "", repeat: null, createdAt: 1000, ...extra,
});
const feedEvent = (extra = {}) => ({
  uid: "u", title: "f", location: "", notes: "",
  date: "2026-08-10", endDate: "2026-08-10", start: null, end: null, allDay: true, ...extra,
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

async function seedFeed(events) {
  await env.DB
    .prepare(
      "INSERT INTO calendar_feeds (id, url, label, events_json, event_count, created_at) VALUES (?,?,?,?,?,?)",
    )
    .bind(
      "f1", "https://fixture.test/a.ics", "Phone",
      typeof events === "string" ? events : JSON.stringify(events),
      Array.isArray(events) ? events.length : 0,
      1,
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
    await env.DB.prepare("DELETE FROM calendar_feeds").run();
  });

  // He reported seeing "From SamuelOS" above the morning brief and asked for
  // just "GM, Samuel". Nothing in this codebase writes that phrase -- the app
  // name over a notification is the browser's own attribution row, and the
  // Push API gives a page no way to set or suppress it. This pins the half we
  // DO control, so that if the phrase ever does start coming from here, the
  // suite says so rather than a person having to read a lock screen.
  it("sends a title of exactly 'GM, Samuel', with no sender prefix", async () => {
    await seed("event", "e1", event({ title: "Dentist", start: "14:30" }));
    const { title } = await composeDebrief(env.DB, OPTS);
    expect(title).toBe("GM, Samuel");
    expect(title).not.toMatch(/samuelos/i);
    expect(title).not.toMatch(/from/i);
  });

  describe("events", () => {
    it("names each one on its own line, with its time", async () => {
      await seed("event", "e1", event({ title: "Dentist", start: "14:30" }));
      await seed("event", "e2", event({ title: "Gym", start: "18:00" }));

      const result = await composeDebrief(env.DB, OPTS);

      expect(result.body).toContain("Dentist at 14:30");
      expect(result.body).toContain("Gym at 18:00");
      // Listed, never counted.
      expect(result.body).not.toMatch(/\d+ events?/);
    });

    it("is reason enough on its own to send the brief", async () => {
      await seed("event", "e1", event({ title: "Dentist", start: "14:30" }));
      expect(await composeDebrief(env.DB, OPTS)).not.toBeNull();
    });

    it("labels an all-day event as such", async () => {
      await seed("event", "e1", event({ title: "Birthday" }));
      expect((await composeDebrief(env.DB, OPTS)).body).toContain("Birthday, all day");
    });

    it("lists them in the same order the app's agenda does", async () => {
      await seed("event", "e1", event({ title: "Late", start: "18:00" }));
      await seed("event", "e2", event({ title: "Early", start: "09:00" }));
      await seed("event", "e3", event({ title: "Allday" }));

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body.indexOf("Allday")).toBeLessThan(body.indexOf("Early"));
      expect(body.indexOf("Early")).toBeLessThan(body.indexOf("Late"));
    });

    // "Every event" means every event. At 9 AM almost nothing has passed, and
    // silently dropping the 08:30 standup would make the list a lie.
    it("includes an event that has already happened today", async () => {
      await seed("event", "e1", event({ title: "Standup", start: "08:30" }));
      expect((await composeDebrief(env.DB, OPTS)).body).toContain("Standup at 08:30");
    });

    it("ignores events on other days", async () => {
      await seed("event", "e1", event({ title: "Tomorrow", date: "2026-08-11", start: "14:30" }));
      expect(await composeDebrief(env.DB, OPTS)).toBeNull();
    });

    it("expands a repeating event onto today", async () => {
      await seed("event", "e1", event({
        title: "Weekly", date: "2026-08-03", start: "14:30",
        repeat: { kind: "weeks", n: 1, anchor: "date" },
      }));

      expect((await composeDebrief(env.DB, OPTS)).body).toContain("Weekly at 14:30");
    });

    it("includes a multi-day event that spans today", async () => {
      await seed("event", "e1", event({
        title: "Trip", date: "2026-08-08", endDate: "2026-08-12",
      }));

      expect((await composeDebrief(env.DB, OPTS)).body).toContain("Trip, all day");
    });

    it("caps a very long day and says how many it left out", async () => {
      for (let i = 0; i < 12; i += 1) {
        await seed("event", `e${i}`, event({ title: `Ev${i}`, start: `1${i % 10}:00` }));
      }

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body).toMatch(/\+\d+ more/);
      expect(body.length).toBeLessThanOrEqual(600);
    });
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

  describe("the subscribed feed", () => {
    it("lists its events alongside his own", async () => {
      await seedFeed([feedEvent({ title: "Standup", start: "15:00", allDay: false })]);
      expect((await composeDebrief(env.DB, OPTS)).body).toContain("Standup at 15:00");
    });

    it("interleaves them with his own by time", async () => {
      await seed("event", "e1", event({ title: "Dentist", start: "16:00" }));
      await seedFeed([feedEvent({ title: "Standup", start: "15:00", allDay: false })]);

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body.indexOf("Standup")).toBeLessThan(body.indexOf("Dentist"));
    });

    // The title comes from whoever writes events in that calendar, and it is
    // about to go on his lock screen.
    it("collapses a title containing newlines onto one line", async () => {
      await seedFeed([feedEvent({ title: "Line one\nLine two", start: "15:00", allDay: false })]);

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body).toContain("Line one Line two");
      expect(body.split("\n").some((l) => l.includes("Line one Line two"))).toBe(true);
    });

    it("truncates an absurdly long title rather than eating the whole body", async () => {
      await seedFeed([feedEvent({ title: "x".repeat(300), start: "15:00", allDay: false })]);
      await seed("reminder", "t1", reminder({ title: "pay rent", due: "2026-08-09" }));

      const { body } = await composeDebrief(env.DB, OPTS);

      expect(body.length).toBeLessThanOrEqual(600);
      expect(body).toContain("pay rent");
    });

    it("degrades to no feed events when events_json is malformed", async () => {
      await seedFeed("{{{not json");
      await seed("reminder", "t1", reminder({ title: "pay rent", due: "2026-08-09" }));

      expect((await composeDebrief(env.DB, OPTS)).body).toContain("pay rent");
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
        insert(`od${i}`, "task", reminder({ title: `a fairly long overdue title ${i}`, due: "2026-08-01" }));
        insert(`dt${i}`, "task", reminder({ title: `a fairly long due-today title ${i}`, due: "2026-08-10" }));
        insert(`ev${i}`, "event", event({ title: `a fairly long event title ${i}`, start: "14:30" }));
      }
      await env.DB.batch(stmts);

      const result = await composeDebrief(env.DB, OPTS);

      expect(result.body.length).toBeLessThanOrEqual(600);
    });
  });
});
