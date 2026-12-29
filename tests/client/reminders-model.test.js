// A reminder is an object with a due moment that STAYS until it is ticked.
// That is the whole feature, and it is why this is a record type rather than a
// flag on something else: time passing must not clear it.
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import {
  createRemindersModel, assertValidReminder, nextDue,
  isOverdue, sectionReminders, ReminderRecordError,
} from "../../client/core/reminders-model.js";

let dbCounter = 0;
async function freshModel() {
  const db = await openDb(`test-remind-${dbCounter++}`);
  const store = createStore({ db, deviceId: "dev-a" });
  return { model: createRemindersModel(store), store };
}

const base = { title: "Wash the sleepmask", due: "2026-08-21" };

describe("validation", () => {
  it("needs a title", () => {
    expect(() => assertValidReminder({ due: "2026-08-21" })).toThrow(ReminderRecordError);
    expect(() => assertValidReminder({ title: "   ", due: "2026-08-21" })).toThrow(ReminderRecordError);
  });

  it("needs a due date -- a reminder without a moment is a task", () => {
    expect(() => assertValidReminder({ title: "x" })).toThrow(ReminderRecordError);
    expect(() => assertValidReminder({ title: "x", due: "tomorrow" })).toThrow(ReminderRecordError);
  });

  it("accepts an all-day reminder", () => {
    expect(() => assertValidReminder({ ...base })).not.toThrow();
  });

  it("refuses a time that is not a time", () => {
    expect(() => assertValidReminder({ ...base, at: "6pm" })).toThrow(ReminderRecordError);
  });

  it("refuses an alert offset that is not on the menu for its unit", () => {
    // A timed reminder takes minutes; an all-day one takes days.
    expect(() => assertValidReminder({ ...base, at: "18:00", alerts: [7] })).toThrow(ReminderRecordError);
    expect(() => assertValidReminder({ ...base, alerts: [30] })).toThrow(ReminderRecordError);
  });

  it("refuses a weekdays repeat with nothing picked", () => {
    // The Phase 1.1 shape that makes a repeating thing stop repeating forever.
    expect(() => assertValidReminder({
      ...base, repeat: { kind: "weekdays", weekdays: [] },
    })).toThrow(ReminderRecordError);
  });
});

describe("nextDue -- date-anchored, with the catch-up rule", () => {
  const every = (n, kind = "weeks") => ({ kind, n, anchor: "date" });

  it("advances from the DUE date, not from the day it was ticked", () => {
    // Ticked three days late; the next is still 14 days from when it was due.
    expect(nextDue(every(2), "2026-08-21", "2026-08-24")).toBe("2026-09-04");
  });

  it("advances normally when ticked on time", () => {
    expect(nextDue(every(2), "2026-08-21", "2026-08-21")).toBe("2026-09-04");
  });

  it("does not schedule the next occurrence in the past", () => {
    // A DAILY reminder ticked five days late. Literal date-anchoring would
    // give 2026-08-17 -- four days ago, instantly overdue -- and he would tick
    // five times to walk it through history.
    const next = nextDue(every(1, "days"), "2026-08-16", "2026-08-21");
    expect(next).toBe("2026-08-22");
  });

  it("keeps a fortnightly rule pegged to its original schedule across a miss", () => {
    // Due the 1st, ticked on the 20th. The cycle is 1st/15th/29th, so the next
    // is the 29th -- NOT the 20th plus fourteen.
    const next = nextDue(every(2), "2026-08-01", "2026-08-20");
    expect(next).toBe("2026-08-29");
  });

  it("returns null for a reminder that does not repeat", () => {
    expect(nextDue(null, "2026-08-21", "2026-08-21")).toBe(null);
  });

  it("returns null rather than spinning on a rule that yields nothing", () => {
    expect(nextDue({ kind: "weekdays", weekdays: [] }, "2026-08-21", "2026-08-21")).toBe(null);
  });

  it("honours a weekdays rule", () => {
    // Every Monday, due Monday 17th, ticked Wednesday 19th -> Monday 24th.
    const next = nextDue({ kind: "weekdays", weekdays: [1] }, "2026-08-17", "2026-08-19");
    expect(next).toBe("2026-08-24");
  });
});

describe("isOverdue", () => {
  const now = (iso) => new Date(iso).getTime();
  const NY = "America/New_York";

  it("is overdue the minute after a timed reminder was due", () => {
    const r = { ...base, due: "2026-08-21", at: "14:30" };
    expect(isOverdue(r, now("2026-08-21T18:29:00Z"), NY)).toBe(false);
    expect(isOverdue(r, now("2026-08-21T18:31:00Z"), NY)).toBe(true);
  });

  it("is overdue only once an all-day reminder's day has passed", () => {
    const r = { ...base, due: "2026-08-21" };
    // Still today in New York.
    expect(isOverdue(r, now("2026-08-21T20:00:00Z"), NY)).toBe(false);
    expect(isOverdue(r, now("2026-08-22T20:00:00Z"), NY)).toBe(true);
  });

  it("is never overdue once ticked -- that is the point", () => {
    const r = { ...base, due: "2020-01-01", at: "09:00", completedAt: 1 };
    expect(isOverdue(r, now("2026-08-21T18:00:00Z"), NY)).toBe(false);
  });

  it("does not become overdue merely because the app was closed", () => {
    // Time passing is what MAKES it overdue; it is not what clears it.
    const r = { ...base, due: "2026-08-01", at: "09:00" };
    expect(isOverdue(r, now("2027-01-01T00:00:00Z"), NY)).toBe(true);
  });
});

describe("sectionReminders", () => {
  const rows = [
    { id: "a", title: "Overdue one", due: "2026-08-19", at: "09:00" },
    { id: "b", title: "Today timed", due: "2026-08-21", at: "18:00" },
    { id: "c", title: "Today all-day", due: "2026-08-21" },
    { id: "d", title: "Later", due: "2026-08-25" },
    { id: "e", title: "Done", due: "2026-08-19", completedAt: 1 },
  ];

  it("splits overdue, today and upcoming, and drops the completed", () => {
    const out = sectionReminders(rows, "2026-08-21");
    expect(out.overdue.map((r) => r.id)).toEqual(["a"]);
    expect(out.today.map((r) => r.id)).toEqual(["c", "b"]);
    expect(out.upcoming.map((r) => r.id)).toEqual(["d"]);
  });

  it("puts all-day before timed within today, matching every other surface", () => {
    const out = sectionReminders(rows, "2026-08-21");
    expect(out.today[0].id).toBe("c");
  });
});

describe("the model", () => {
  it("round-trips a reminder", async () => {
    const { model } = await freshModel();
    const id = await model.add({ ...base, at: "18:00", alerts: [0, 30] });
    const got = await model.get(id);
    expect(got).toMatchObject({ title: "Wash the sleepmask", due: "2026-08-21", at: "18:00" });
    expect(got.alerts).toEqual([0, 30]);
    expect(got.completedAt).toBe(null);
  });

  it("complete() on a one-off sets completedAt and leaves it there", async () => {
    const { model } = await freshModel();
    const id = await model.add({ ...base });
    const outcome = await model.complete(id, "2026-08-21");
    expect(outcome).toBe("completed");
    const got = await model.get(id);
    expect(got.completedAt).toBeGreaterThan(0);
    expect(got.due).toBe("2026-08-21");
  });

  it("complete() on a repeating one puts the next occurrence back in its default place", async () => {
    const { model } = await freshModel();
    const id = await model.add({ ...base, todoOrder: 7, repeat: { kind: "days", n: 1, anchor: "date" } });
    expect((await model.get(id)).todoOrder).toBe(7);
    await model.complete(id, "2026-08-24");
    expect((await model.get(id)).todoOrder).toBeUndefined();
  });

  it("complete() on a repeating one reschedules instead of completing", async () => {
    const { model } = await freshModel();
    const id = await model.add({ ...base, repeat: { kind: "weeks", n: 2, anchor: "date" } });
    const outcome = await model.complete(id, "2026-08-24");
    expect(outcome).toBe("rescheduled");
    const got = await model.get(id);
    expect(got.completedAt).toBe(null);
    expect(got.due).toBe("2026-09-04");
  });

  it("completes a repeating reminder whose rule has run out", async () => {
    // nextDue returning null must complete it, never strand it.
    const { model } = await freshModel();
    const id = await model.add({ ...base, repeat: { kind: "weeks", n: 2, anchor: "date" } });
    await model.update(id, { repeat: { kind: "nonsense" } });
    expect(await model.complete(id, "2026-08-21")).toBe("completed");
    expect((await model.get(id)).completedAt).toBeGreaterThan(0);
  });

  it("refuses to persist a shape the validator rejects", async () => {
    const { model } = await freshModel();
    await expect(model.add({ title: "x" })).rejects.toBeInstanceOf(ReminderRecordError);
  });

  it("guards update as well as add", async () => {
    const { model } = await freshModel();
    const id = await model.add({ ...base });
    await expect(model.update(id, { due: null })).rejects.toBeInstanceOf(ReminderRecordError);
  });

  it("lists only reminders, never other record types", async () => {
    const { model, store } = await freshModel();
    await model.add({ ...base });
    await store.put("task", crypto.randomUUID(), { title: "not a reminder" });
    const all = await model.list();
    expect(all).toHaveLength(1);
    expect(all[0].title).toBe("Wash the sleepmask");
  });
});
