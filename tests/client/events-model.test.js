// Same freshStore-per-test pattern as tests/client/tasks-model.test.js, so
// fake-indexeddb state from one test can never leak into another.
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createEventsModel, EventValidationError, assertValidEvent } from "../../client/core/events-model.js";

let dbCounter = 0;
async function freshModel(deviceId = "dev-a") {
  const db = await openDb(`test-events-${dbCounter++}`);
  const store = createStore({ db, deviceId });
  return { model: createEventsModel(store), store };
}

describe("add / list / update / remove", () => {
  it("round-trips an event", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Dentist", date: "2026-08-20", start: "14:30", end: "15:15" });

    const all = await model.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id, title: "Dentist", date: "2026-08-20", start: "14:30" });
  });

  it("defaults the optional fields rather than storing undefined", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "All day", date: "2026-08-20" });
    const got = await model.get(id);
    expect(got).toMatchObject({ notes: "", location: "", start: null, end: null, endDate: null, repeat: null });
  });

  it("updates in place without losing untouched fields", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Dentist", date: "2026-08-20", location: "Main St" });
    await model.update(id, { title: "Dentist (moved)" });
    const got = await model.get(id);
    expect(got.title).toBe("Dentist (moved)");
    expect(got.location).toBe("Main St");
  });

  it("removes an event", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Gone", date: "2026-08-20" });
    await model.remove(id);
    expect(await model.list()).toEqual([]);
  });

  it("writes only records of type event", async () => {
    const { model, store } = await freshModel();
    await model.add({ title: "X", date: "2026-08-20" });
    expect(await store.list("event")).toHaveLength(1);
    expect(await store.list("task")).toHaveLength(0);
  });

  it("queues the write to the outbox so it syncs", async () => {
    const { model, store } = await freshModel();
    await model.add({ title: "X", date: "2026-08-20" });
    const outbox = await store.outbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].type).toBe("event");
  });
});

describe("validation", () => {
  const bad = async (fields) => {
    const { model } = await freshModel();
    await expect(model.add(fields)).rejects.toBeInstanceOf(EventValidationError);
  };

  it("rejects a missing title", () => bad({ title: "  ", date: "2026-08-20" }));
  it("rejects a missing date", () => bad({ title: "X", date: null }));
  it("rejects a malformed date", () => bad({ title: "X", date: "20/08/2026" }));
  it("rejects an end before a start on the same day", () =>
    bad({ title: "X", date: "2026-08-20", start: "15:00", end: "14:00" }));
  it("rejects an endDate before the date", () =>
    bad({ title: "X", date: "2026-08-20", endDate: "2026-08-19" }));
  it("rejects an end time with no start time", () =>
    bad({ title: "X", date: "2026-08-20", end: "14:00" }));
  it("rejects a repeating multi-day event", () =>
    bad({ title: "X", date: "2026-08-20", endDate: "2026-08-22", repeat: { kind: "days", n: 1 } }));
  it("rejects a weekdays rule with no days, the Phase 1.1 shape", () =>
    bad({ title: "X", date: "2026-08-20", repeat: { kind: "weekdays", weekdays: [] } }));

  it("allows a start with no end", async () => {
    const { model } = await freshModel();
    await expect(model.add({ title: "X", date: "2026-08-20", start: "14:00" })).resolves.toBeTruthy();
  });

  it("allows an event that ends on the day it starts", async () => {
    const { model } = await freshModel();
    await expect(
      model.add({ title: "X", date: "2026-08-20", endDate: "2026-08-20" }),
    ).resolves.toBeTruthy();
  });

  it("guards update as well as add", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "X", date: "2026-08-20", start: "09:00", end: "10:00" });
    await expect(model.update(id, { end: "08:00" })).rejects.toBeInstanceOf(EventValidationError);
  });
});

// ALERTS -- when to nudge before an event starts. Renamed from `reminders` in
// Phase 5, when a reminder became a record type of its own. The model's guard
// is what makes a bad shape unpersistable by ANY caller, including a future
// import path; the form's guard is only what the owner happens to see.
describe("alert validation", () => {
  const timed = { title: "x", date: "2026-08-21", start: "09:00" };

  it("refuses an offset that is not on the menu", () => {
    expect(() => assertValidEvent({ ...timed, alerts: [7] }))
      .toThrow(EventValidationError);
  });

  it("refuses a minutes offset on an all-day event", () => {
    expect(() => assertValidEvent({ title: "x", date: "2026-08-21", start: null, alerts: [30] }))
      .toThrow(EventValidationError);
  });

  it("accepts an all-day offset on an all-day event", () => {
    expect(() => assertValidEvent({ title: "x", date: "2026-08-21", start: null, alerts: [1] }))
      .not.toThrow();
  });

  it("accepts an empty alert list, and an absent one", () => {
    expect(() => assertValidEvent({ ...timed, alerts: [] })).not.toThrow();
    expect(() => assertValidEvent(timed)).not.toThrow();
  });

  it("refuses something that is not a list", () => {
    expect(() => assertValidEvent({ ...timed, alerts: 30 }))
      .toThrow(EventValidationError);
  });

  it("stores alerts sorted and deduped", async () => {
    const { model } = await freshModel();
    const id = await model.add({ ...timed, alerts: [30, 0, 30] });
    expect((await model.get(id)).alerts).toEqual([0, 30]);
  });

  it("drops a minutes offset when the event is edited to all-day", async () => {
    // Rather than refusing the edit: the checkbox is the owner's decision and
    // the reminder is a detail hanging off it. Blocking here would mean the
    // only way to make an event all-day is to clear its reminders first.
    const { model } = await freshModel();
    const id = await model.add({ ...timed, alerts: [30] });
    await model.update(id, { start: null, end: null, alerts: [1] });
    expect((await model.get(id)).alerts).toEqual([1]);
  });
});
