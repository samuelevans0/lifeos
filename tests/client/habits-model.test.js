// createHabitsModel(store) -- the pure-ish, store-backed model behind the
// Habits card (client/ui/habits.js). All streak math is imported from
// client/core/streak.js and never reimplemented here; these tests exercise
// the model's own contract: createdOn stamping, one entry per habit per day,
// pause/resume auditability, and the quantity-target floor streak.js relies
// on. Same freshStore-per-test pattern as tests/client/store.test.js, so
// fake-indexeddb state from one test can never leak into another.
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createHabitsModel, HabitValidationError } from "../../client/core/habits-model.js";

let dbCounter = 0;
async function freshModel(deviceId = "dev-a") {
  const db = await openDb(`test-habits-${dbCounter++}`);
  const store = createStore({ db, deviceId });
  return { model: createHabitsModel(store), store };
}

describe("add()", () => {
  it("stamps createdOn from the caller's `today`, never from `new Date()` inside the model", async () => {
    const { model, store } = await freshModel();
    // Deliberately not today's real date -- if add() ever swapped in
    // `new Date()` internally instead of using the argument, this fails.
    const id = await model.add({ name: "Read", kind: "check" }, "2031-06-15");
    const row = await store.get(id);
    expect(row.body.createdOn).toBe("2031-06-15");
  });

  it("appends with increasing order", async () => {
    const { model } = await freshModel();
    const a = await model.add({ name: "A", kind: "check" }, "2026-08-01");
    const b = await model.add({ name: "B", kind: "check" }, "2026-08-01");
    const c = await model.add({ name: "C", kind: "check" }, "2026-08-01");

    const { habits } = await model.load("2026-08-01");
    const orderOf = (id) => habits.find((h) => h.id === id).order;
    expect(orderOf(a)).toBeLessThan(orderOf(b));
    expect(orderOf(b)).toBeLessThan(orderOf(c));
  });

  // Beyond the brief's ten enumerated cases, but required by the "Four
  // rules" section and the self-review checklist ("target >= 1 enforced at
  // creation"): client/core/streak.js documents target >= 1 as an
  // assumption it relies on for quantity habits and names habit creation as
  // the place that must enforce it. Without this pinned, a target: 0 habit
  // could exist and every day would trivially "complete" at value 0.
  it("clamps a quantity habit's target up to 1 rather than letting target: 0 exist", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Push-ups", kind: "quantity", target: 0 }, "2026-08-01");
    const row = await store.get(id);
    expect(row.body.target).toBe(1);
  });
});

describe("toggle()", () => {
  it("turns a checkbox habit on, then off again", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Meditate", kind: "check" }, "2026-08-01");

    expect(await model.isDone(id, "2026-08-10")).toBe(false);
    await model.toggle(id, "2026-08-10");
    expect(await model.isDone(id, "2026-08-10")).toBe(true);
    await model.toggle(id, "2026-08-10");
    expect(await model.isDone(id, "2026-08-10")).toBe(false);
  });
});

describe("quantity habits", () => {
  it("a partial quantity records but does not complete the day", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Water", kind: "quantity", target: 8, unit: "glasses" }, "2026-08-01");

    await model.setQuantity(id, "2026-08-10", 5);
    expect(await model.quantity(id, "2026-08-10")).toBe(5);
    expect(await model.isDone(id, "2026-08-10")).toBe(false);
  });

  it("a quantity habit at target completes", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Water", kind: "quantity", target: 8 }, "2026-08-01");

    await model.setQuantity(id, "2026-08-10", 8);
    expect(await model.isDone(id, "2026-08-10")).toBe(true);
  });
});

describe("habit_entry: one record per habit per day", () => {
  it("toggling three times leaves exactly one entry, keyed entry:<habitId>:<date>", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");

    await model.toggle(id, "2026-08-10");
    await model.toggle(id, "2026-08-10");
    await model.toggle(id, "2026-08-10");

    const entries = await store.list("habit_entry");
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe(`entry:${id}:2026-08-10`);
  });
});

describe("freeze() / unfreeze()", () => {
  // An indefinite freeze is no longer expressible. The owner's reasoning:
  // the failure mode of a freeze with no end is forgetting it is on, which
  // quietly turns the streak into a number that means nothing. Every freeze
  // now carries an end date, and the UI shows it.
  //
  // The record type stays `habit_pause` -- renaming persisted data buys
  // nothing and this app has live records. Only the vocabulary changed.

  it("records a freeze with both ends", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");

    await model.freeze(id, "injury", "2026-08-05", "2026-08-09");

    const pauses = await store.list("habit_pause");
    expect(pauses).toHaveLength(1);
    expect(pauses[0].body).toEqual({
      habitId: id, reason: "injury", from: "2026-08-05", to: "2026-08-09",
    });
  });

  it("refuses a freeze with no end date", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await expect(model.freeze(id, "injury", "2026-08-05", null))
      .rejects.toBeInstanceOf(HabitValidationError);
    await expect(model.freeze(id, "injury", "2026-08-05"))
      .rejects.toBeInstanceOf(HabitValidationError);
  });

  it("refuses a freeze that ends before it starts", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await expect(model.freeze(id, "injury", "2026-08-09", "2026-08-05"))
      .rejects.toBeInstanceOf(HabitValidationError);
  });

  it("accepts a single-day freeze -- the 'just today' case", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await model.freeze(id, "", "2026-08-05", "2026-08-05");
    const [row] = await store.list("habit_pause");
    expect(row.body).toMatchObject({ from: "2026-08-05", to: "2026-08-05" });
  });

  it("writes nothing at all when the dates are refused", async () => {
    // A blocked freeze must not leave a half-written record behind, the same
    // discipline every other guard in this codebase follows.
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await expect(model.freeze(id, "x", "2026-08-09", "2026-08-05")).rejects.toThrow();
    expect(await store.list("habit_pause")).toEqual([]);
  });

  it("unfreeze() ends a RUNNING freeze early, never deleting it", async () => {
    // The old resume() looked for `to === null`. With no open-ended freezes
    // left it would have found nothing and silently done nothing -- the
    // Unfreeze button would have looked fine and been inert.
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await model.freeze(id, "injury", "2026-08-05", "2026-08-20");
    const [before] = await store.list("habit_pause");

    await model.unfreeze(id, "2026-08-09");

    const pauses = await store.list("habit_pause");
    expect(pauses).toHaveLength(1); // still there -- not deleted
    expect(pauses[0].id).toBe(before.id); // same record, updated in place
    expect(pauses[0].body.to).toBe("2026-08-09");
    expect(pauses[0].body.reason).toBe("injury"); // the "why" survives, auditable
  });

  it("unfreeze() on a day the freeze does not cover does nothing", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await model.freeze(id, "injury", "2026-08-05", "2026-08-09");

    await model.unfreeze(id, "2026-08-20");

    const [row] = await store.list("habit_pause");
    expect(row.body.to).toBe("2026-08-09"); // untouched
  });

  it("surfaces the end date on the card row, not just the fact of it", async () => {
    // The whole point of banning indefinite freezes is that you can see when
    // it lifts. A badge that only says "Frozen" would not have fixed it.
    const { model } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await model.freeze(id, "injury", "2026-08-05", "2026-08-09");

    const { habits } = await model.load("2026-08-06");
    const row = habits.find((h) => h.id === id);
    expect(row.frozen).toBe(true);
    expect(row.frozenUntil).toBe("2026-08-09");
    expect(row.freezeReason).toBe("injury");
  });

  it("stops reporting a habit frozen the day after the freeze ends", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-08-01");
    await model.freeze(id, "injury", "2026-08-05", "2026-08-09");

    const { habits } = await model.load("2026-08-10");
    const row = habits.find((h) => h.id === id);
    expect(row.frozen).toBe(false);
    expect(row.frozenUntil).toBe(null);
  });
});

describe("streaks()", () => {
  it("reports overall and per-habit numbers computed by computeStreaks, not its own arithmetic", async () => {
    const { model } = await freshModel();
    const a = await model.add({ name: "A", kind: "check" }, "2026-01-01");
    const b = await model.add({ name: "B", kind: "check" }, "2026-01-01");
    await model.toggle(a, "2026-08-09");
    await model.toggle(b, "2026-08-09");
    await model.toggle(a, "2026-08-10");
    await model.toggle(b, "2026-08-10");

    const result = await model.streaks("2026-08-10");
    expect(result.overall).toBe(2);
    expect(result.perHabit[a]).toBe(2);
    expect(result.perHabit[b]).toBe(2);
  });
});

describe("archive()", () => {
  it("excludes the habit from the overall requirement without deleting it", async () => {
    const { model, store } = await freshModel();
    const a = await model.add({ name: "A", kind: "check" }, "2026-01-01");
    const b = await model.add({ name: "B", kind: "check" }, "2026-01-01");
    // Only A is ever completed -- with B still active, overall would be 0.
    await model.toggle(a, "2026-08-09");
    await model.toggle(a, "2026-08-10");

    await model.archive(b, "2026-08-09");

    const result = await model.streaks("2026-08-10");
    // B stopped being required on 08-09, the day it was archived, so both
    // 08-09 and 08-10 count. 08-08 still holds B's miss against the run --
    // archiving is a decision about the future, not a rewrite of the past
    // (client/core/streak.js's wasLiveOn).
    expect(result.overall).toBe(2);

    const row = await store.get(b);
    expect(row).toBeDefined(); // still retrievable -- archive() never deletes
    expect(row.body.archived).toBe(true);
  });

  // Item 1 of this round, and the reason archive() takes a `today` at all.
  // Without a date on the record, computeStreaks has no way to tell "was
  // this habit required on the 9th?" from "is it archived now?", so it
  // filtered archived habits out of ALL of history -- and archiving a habit
  // you had been failing retroactively completed every day it was your only
  // miss. Same "the caller supplies today, never new Date() inside the
  // model" discipline as add()'s createdOn, and for the same reason: it is
  // what makes the streak-floor behaviour testable at all.
  it("stamps archivedOn from the caller's `today`, alongside the archived flag", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-01-01");

    await model.archive(id, "2031-06-15");

    const row = await store.get(id);
    expect(row.body.archived).toBe(true);
    expect(row.body.archivedOn).toBe("2031-06-15");
  });

  it("does not change the overall streak for any day before archivedOn", async () => {
    const { model } = await freshModel();
    const a = await model.add({ name: "A", kind: "check" }, "2026-01-01");
    const b = await model.add({ name: "B", kind: "check" }, "2026-01-01");
    for (const day of ["2026-08-06", "2026-08-07", "2026-08-08", "2026-08-09", "2026-08-10"]) {
      await model.toggle(a, day);
      // B is missed on the 7th and completed every other day.
      if (day !== "2026-08-07") await model.toggle(b, day);
    }
    const before = (await model.streaks("2026-08-10")).overall;

    await model.archive(b, "2026-08-10");

    // The run still ends at the 7th, where B was genuinely missed.
    expect(before).toBe(3);
    expect((await model.streaks("2026-08-10")).overall).toBe(3);
  });

  // Review finding (final whole-branch review, item 3 -- CRITICAL): archive()
  // had no call site anywhere in the app, so a mistyped or unwanted habit
  // held the overall streak hostage forever with no in-app remedy.
  //
  // Be precise about what this test does and does not cover. Both archive()
  // and load()'s `!h.archived` filter already existed before that finding --
  // it passes identically against the pre-fix tree. So it is a regression pin
  // on the model contract the new button depends on, NOT evidence that the
  // button exists or is wired correctly. The actual defect was the missing
  // call site in the view, and this codebase has no jsdom, so that half is
  // covered by screenshot verification rather than by any test here.
  it("removes the habit from load()'s active list -- what the card renders", async () => {
    const { model } = await freshModel();
    const a = await model.add({ name: "A", kind: "check" }, "2026-01-01");
    const b = await model.add({ name: "B", kind: "check" }, "2026-01-01");

    await model.archive(b, "2026-08-10");

    const { habits } = await model.load("2026-08-10");
    expect(habits.map((h) => h.id)).toEqual([a]);
  });
});

// Item 2 of this round. Archive was one-way: nothing in the app could undo
// it, load() filtered archived habits out, and Settings' habit section was
// built off that same load(), so an archived habit was invisible on every
// surface. The only recovery was export -> hand-edit JSON -> import. These
// pin the model half of the unarchive path; the Settings control that calls
// it is verified by screenshot, per this codebase's no-jsdom rule.
describe("unarchive()", () => {
  it("clears both archived and archivedOn, not just the flag", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Run", kind: "check" }, "2026-01-01");
    await model.archive(id, "2026-08-10");

    await model.unarchive(id);

    const row = await store.get(id);
    expect(row.body.archived).toBe(false);
    // Leaving a stale archivedOn behind would be silent and permanent: the
    // flag says "live" while the date still says "stopped applying on the
    // 10th", and a later re-archive would look like it changed nothing.
    expect(row.body.archivedOn).toBe(null);
  });

  it("puts the habit back in load()'s active list", async () => {
    const { model } = await freshModel();
    const a = await model.add({ name: "A", kind: "check" }, "2026-01-01");
    const b = await model.add({ name: "B", kind: "check" }, "2026-01-01");
    await model.archive(b, "2026-08-10");

    await model.unarchive(b);

    const { habits } = await model.load("2026-08-10");
    expect(habits.map((h) => h.id)).toEqual([a, b]);
  });

  // Archive/unarchive is a round trip, so the streak has to come back to
  // exactly where it started -- both directions of the item-1 rule at once.
  it("restores the overall streak to what it was before the archive", async () => {
    const { model } = await freshModel();
    const a = await model.add({ name: "A", kind: "check" }, "2026-01-01");
    const b = await model.add({ name: "B", kind: "check" }, "2026-01-01");
    await model.toggle(a, "2026-08-09");
    await model.toggle(a, "2026-08-10");
    const before = (await model.streaks("2026-08-10")).overall;

    await model.archive(b, "2026-08-09");
    await model.unarchive(b);

    expect((await model.streaks("2026-08-10")).overall).toBe(before);
  });

  it("is a no-op for an id that doesn't exist", async () => {
    const { model } = await freshModel();
    await expect(model.unarchive("no-such-id")).resolves.toBeUndefined();
  });
});

describe("load(): archived habits", () => {
  // Settings needs these to offer an Unarchive control at all. They are
  // deliberately a SEPARATE list from `habits` rather than a flag on it:
  // everything that reads `habits` (the card's rows, the pause list) means
  // "habits that are live right now" and must not start seeing archived
  // ones.
  it("returns archived habits separately, with the date they were archived", async () => {
    const { model } = await freshModel();
    const a = await model.add({ name: "Keep", kind: "check" }, "2026-01-01");
    const b = await model.add({ name: "Drop", kind: "check" }, "2026-01-01");
    await model.archive(b, "2026-08-04");

    const state = await model.load("2026-08-10");

    expect(state.habits.map((h) => h.id)).toEqual([a]);
    expect(state.archived).toEqual([{ id: b, name: "Drop", archivedOn: "2026-08-04" }]);
  });

  it("returns an empty archived list when nothing is archived", async () => {
    const { model } = await freshModel();
    await model.add({ name: "Keep", kind: "check" }, "2026-01-01");
    expect((await model.load("2026-08-10")).archived).toEqual([]);
  });
});

describe("rename()", () => {
  it("changes the name while preserving id, createdOn, and entry history", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Raed" /* typo */, kind: "check" }, "2026-01-01");
    await model.toggle(id, "2026-08-09");
    await model.toggle(id, "2026-08-10");
    const streaksBefore = await model.streaks("2026-08-10");

    await model.rename(id, "Read");

    const row = await store.get(id);
    expect(row.id).toBe(id); // same record, not a delete-and-recreate
    expect(row.body.name).toBe("Read");
    expect(row.body.createdOn).toBe("2026-01-01"); // streak floor untouched

    const entries = await store.list("habit_entry");
    expect(entries).toHaveLength(2); // both toggles survived the rename

    const streaksAfter = await model.streaks("2026-08-10");
    expect(streaksAfter.overall).toBe(streaksBefore.overall);
    expect(streaksAfter.perHabit[id]).toBe(streaksBefore.perHabit[id]);
  });

  it("ignores a blank name rather than persisting an empty habit name", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Read", kind: "check" }, "2026-01-01");

    await model.rename(id, "   ");

    const row = await store.get(id);
    expect(row.body.name).toBe("Read"); // unchanged
  });

  it("is a no-op for an id that doesn't exist", async () => {
    const { model } = await freshModel();
    await expect(model.rename("no-such-id", "New name")).resolves.toBeUndefined();
  });
});

describe("load(): 30-day history grid", () => {
  // Review finding: the grid classified paused-before-complete, the
  // opposite order from streak.js's own per-habit classify closure, so a
  // habit completed during a pause rendered "paused" (amber) in the grid
  // while the streak number and the checkbox both correctly counted it as
  // done -- three parts of the same card disagreeing about the same day.
  // The owner's own rule for this feature: "if the habit completed during
  // the pause, then increase the streak number." This pins the grid to
  // agree with that, matching streak.js's isComplete-before-isPaused order.
  it("renders a day completed during a pause as 'hit', not 'paused'", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Read", kind: "check" }, "2026-07-01");
    await model.freeze(id, "travel", "2026-08-05", "2026-08-09");
    // Completed on a day squarely inside the freeze.
    await model.toggle(id, "2026-08-07");

    const { habits } = await model.load("2026-08-10");
    const day = habits[0].history.find((d) => d.date === "2026-08-07");
    expect(day.status).toBe("hit");

    // A neighboring paused-but-NOT-completed day still renders "paused",
    // so this isn't just "isPaused is never checked anymore".
    const neighbor = habits[0].history.find((d) => d.date === "2026-08-06");
    expect(neighbor.status).toBe("paused");
  });
});

describe("editing a quantity habit after creation", () => {
  it("raising the goal does NOT retroactively un-complete earned days", async () => {
    // The rule Samuel set: "if a streak was counted on a day, it counts in
    // the future until the streak is broken." isComplete used to compare
    // against the habit's CURRENT target, so raising a goal from 8 to 10
    // silently wiped every past day that hit 8, and the streak with them.
    const { model } = await freshModel();
    const id = await model.add({ name: "Water", kind: "quantity", target: 8 }, "2026-08-01");
    await model.setQuantity(id, "2026-08-09", 8);
    await model.setQuantity(id, "2026-08-10", 8);
    expect((await model.streaks("2026-08-10")).perHabit[id]).toBe(2);

    await model.editHabit(id, { target: 10 }, "2026-08-11");

    // Both earned days survive the goal going up.
    expect(await model.isDone(id, "2026-08-09")).toBe(true);
    expect(await model.isDone(id, "2026-08-10")).toBe(true);
    expect((await model.streaks("2026-08-10")).perHabit[id]).toBe(2);
  });

  it("lowering the goal does NOT retroactively grant missed days", async () => {
    // The same stamp, in the other direction. Without it, dropping a goal to
    // 1 would resurrect months of misses -- exactly the streak restoration
    // Samuel ruled out by name.
    const { model } = await freshModel();
    const id = await model.add({ name: "Water", kind: "quantity", target: 8 }, "2026-08-01");
    await model.setQuantity(id, "2026-08-09", 3); // a miss at the time

    await model.editHabit(id, { target: 1 }, "2026-08-10");

    expect(await model.isDone(id, "2026-08-09")).toBe(false);
  });

  it("re-stamps TODAY, because today is not history yet", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Water", kind: "quantity", target: 8 }, "2026-08-01");
    await model.setQuantity(id, "2026-08-10", 8);
    expect(await model.isDone(id, "2026-08-10")).toBe(true);

    await model.editHabit(id, { target: 10 }, "2026-08-10");

    // 8 no longer meets today's goal of 10.
    expect(await model.isDone(id, "2026-08-10")).toBe(false);
  });

  it("updates the unit and clamps a target below 1", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ name: "Water", kind: "quantity", target: 8 }, "2026-08-01");

    await model.editHabit(id, { unit: "litres", target: 0 }, "2026-08-10");

    const row = await store.get(id);
    expect(row.body.unit).toBe("litres");
    expect(row.body.target).toBe(1); // streak.js relies on target >= 1
  });

  it("changes a checkbox to a count without rewriting past completed days", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Read", kind: "check" }, "2026-08-01");
    await model.toggle(id, "2026-08-09");
    await model.toggle(id, "2026-08-10");

    await model.editHabit(id, { kind: "quantity", target: 3, unit: "pages" }, "2026-08-10");

    expect(await model.isDone(id, "2026-08-09")).toBe(true);
    expect(await model.isDone(id, "2026-08-10")).toBe(false);
    const today = (await model.load("2026-08-10")).habits[0];
    expect(today).toMatchObject({ kind: "quantity", target: 3, unit: "pages", value: 1 });
  });

  it("changes a count to a checkbox while keeping past misses missed", async () => {
    const { model } = await freshModel();
    const id = await model.add({ name: "Water", kind: "quantity", target: 5 }, "2026-08-01");
    await model.setQuantity(id, "2026-08-09", 3);
    await model.setQuantity(id, "2026-08-10", 3);

    await model.editHabit(id, { kind: "check" }, "2026-08-10");

    expect(await model.isDone(id, "2026-08-09")).toBe(false);
    expect(await model.isDone(id, "2026-08-10")).toBe(true);
    const today = (await model.load("2026-08-10")).habits[0];
    expect(today).toMatchObject({ kind: "check", target: 1, unit: null, value: 3 });
  });
});

it("resumes today across overlapping group and individual freezes without losing yesterday", async () => {
  const { model } = await freshModel();
  const id = await model.add({ name: "Read", kind: "check" }, "2026-08-01");
  await model.freeze(id, "", "2026-08-02", "2026-08-09");
  await model.freeze("ALL", "", "2026-08-03", "2026-08-05");
  await model.resumeAll("2026-08-03");
  expect((await model.load("2026-08-03")).habits[0].frozen).toBe(false);
  expect((await model.load("2026-08-02")).habits[0].frozen).toBe(true);
});

it("uses the saved local cutoff for late check-ins without moving earlier entries", async () => {
  const { model, store } = await freshModel();
  const late = new Date(2026, 0, 1, 2, 14);
  expect(await model.readDayStart()).toBe("00:00");
  expect(model.today(late)).toBe("2026-01-01");
  const id = await model.add({ name: "Read", kind: "check" }, "2025-12-30");
  await store.put("settings", "settings", { habitDayStart: "02:15" });
  const reopened = createHabitsModel(store);
  await reopened.readDayStart();
  await reopened.toggle(id, reopened.today(late));
  expect(await model.isDone(id, "2025-12-31")).toBe(true);
  expect(reopened.today(new Date(2026, 0, 1, 2, 15))).toBe("2026-01-01");
  await store.put("settings", "settings", { habitDayStart: "25:00" });
  expect(await reopened.readDayStart()).toBe("00:00");
  expect(await model.isDone(id, reopened.today(late))).toBe(false);
});
