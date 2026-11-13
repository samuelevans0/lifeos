// Opt-ins for subscribed-calendar events, keyed by the event's iCalendar UID.
// Same freshStore-per-test pattern as the other model tests, so fake-indexeddb
// state from one test can never leak into another.
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createFeedReminderModel } from "../../client/core/feed-reminders.js";
import { ReminderValidationError } from "../../client/core/reminders.js";

let dbCounter = 0;
async function freshModel() {
  const db = await openDb(`test-feedrem-${dbCounter++}`);
  const store = createStore({ db, deviceId: "dev-a" });
  return { model: createFeedReminderModel(store), store };
}

describe("createFeedReminderModel", () => {
  it("stores an opt-in against a uid", async () => {
    const { model } = await freshModel();
    await model.set("uid-1", [0, 30]);
    expect(await model.byUid()).toEqual(new Map([["uid-1", [0, 30]]]));
  });

  it("upserts by uid rather than creating a second record", async () => {
    const { model } = await freshModel();
    await model.set("uid-1", [0, 30]);
    await model.set("uid-1", [10]);
    expect((await model.byUid()).get("uid-1")).toEqual([10]);
    expect(await model.list()).toHaveLength(1);
  });

  it("removes the record when the last offset is cleared", async () => {
    const { model } = await freshModel();
    await model.set("uid-1", [0]);
    await model.set("uid-1", []);
    expect(await model.list()).toEqual([]);
    expect(await model.byUid()).toEqual(new Map());
  });

  it("clearing a uid that was never set is a no-op, not an error", async () => {
    const { model } = await freshModel();
    await expect(model.set("never-seen", [])).resolves.toBeNull();
    expect(await model.list()).toEqual([]);
  });

  it("keeps opt-ins for different uids apart", async () => {
    const { model } = await freshModel();
    await model.set("uid-1", [0]);
    await model.set("uid-2", [30]);
    expect(await model.byUid()).toEqual(new Map([["uid-1", [0]], ["uid-2", [30]]]));
  });

  it("takes the unit from the caller, since only it knows if the event is all-day", async () => {
    const { model } = await freshModel();
    await model.set("uid-allday", [1, 7], { allDay: true });
    expect((await model.byUid()).get("uid-allday")).toEqual([1, 7]);
  });

  it("refuses an offset that is not on the menu for that unit", async () => {
    const { model } = await freshModel();
    await expect(model.set("uid-1", [30], { allDay: true }))
      .rejects.toBeInstanceOf(ReminderValidationError);
  });

  it("sorts and dedupes like every other reminder list", async () => {
    const { model } = await freshModel();
    await model.set("uid-1", [30, 0, 30]);
    expect((await model.byUid()).get("uid-1")).toEqual([0, 30]);
  });
});
