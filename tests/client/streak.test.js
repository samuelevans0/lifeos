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

  // Behaviour change (this round, item 1). This case previously asserted 2
  // under the name "ignores archived habits entirely" -- archived habits
  // were filtered out before the walk, so every past day they were missed
  // silently became complete. That is the hole this round closes; see the
  // "archiving must not rewrite the past" block below for why. What an
  // archived-with-no-archivedOn habit means now is documented in
  // client/core/streak.js's wasLiveOn: archived as of TODAY, so 08-09 still
  // counts b as required and still breaks there.
  it("reads a legacy archived habit with no archivedOn as archived today, not as never having existed", () => {
    const habits = [check("a", "2026-01-01"), check("b", "2026-01-01", { archived: true })];
    const entries = [done("a", "2026-08-09"), done("a", "2026-08-10")];
    // 08-10: b is no longer required (archived as of today), a is done -> counts.
    // 08-09: b was still required and was missed -> the run ends there.
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(1);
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

// The owner's original brief said it in one line: "except dont let me
// 'restore' streaks." Archiving used to be a way around that. computeStreaks
// filtered archived habits out ONCE, globally, and then walked back over all
// of history against that filtered set -- so archiving re-evaluated days
// that had already happened. Three separate ways that went wrong, all pinned
// below, plus the invariant that makes them one bug rather than three:
// nothing about a day BEFORE archivedOn may change when a habit is archived.
describe("overall streak — archiving must not rewrite the past", () => {
  const range = (habitId, from, to) => {
    const out = [];
    for (let d = from; ; d++) {
      const date = `2026-08-${String(d).padStart(2, "0")}`;
      out.push(done(habitId, date));
      if (d === to) break;
    }
    return out;
  };

  // The streak-restore case, and the reason this is the priority item:
  // archiving a habit you have been failing used to make every past day it
  // was the only miss retroactively complete. Six days of "a" alone became
  // a six-day headline number the moment "b" was archived.
  it("does not retroactively count the days a now-archived habit was missed", () => {
    const habits = [
      check("a", "2026-01-01"),
      check("b", "2026-01-01", { archived: true, archivedOn: "2026-08-10" }),
    ];
    const entries = range("a", 5, 10); // b was never once completed
    // Only today counts: b stopped being required the day it was archived,
    // and every day before that still holds b's miss against the run.
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(1);
  });

  // The opposite failure of the same bug: `earliest` was reduced over the
  // FILTERED list, so archiving the oldest habit moved the walk's floor
  // forward and truncated a run that was genuinely earned.
  it("does not shorten the window when the oldest habit is the one archived", () => {
    const habits = [
      check("old", "2026-08-01", { archived: true, archivedOn: "2026-08-10" }),
      check("new", "2026-08-08"),
    ];
    const entries = [...range("old", 1, 10), ...range("new", 8, 10)];
    // 08-01 through 08-10 were all genuinely complete; archiving "old" today
    // must not throw away the seven days before "new" existed.
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(10);
  });

  // Third face of the same bug: an empty filtered list short-circuited to 0,
  // so archiving the last habit deleted a real run outright.
  it("does not zero the streak when the last remaining habit is archived", () => {
    const habits = [check("a", "2026-08-01", { archived: true, archivedOn: "2026-08-10" })];
    const entries = range("a", 1, 10);
    // Today is neutral (nothing is required of you), exactly like a fully
    // paused day: it neither breaks the run nor extends it. The nine earned
    // days before the archive stand.
    expect(computeStreaks({ habits, entries, pauses: [], today: "2026-08-10" }).overall).toBe(9);
  });

  // The invariant underneath all three: archiving is a decision about the
  // future, so the verdict on every day before archivedOn must be
  // byte-for-byte what it was. Asserted by computing the same history twice,
  // once with the archive and once without, rather than by hard-coding a
  // number the fix could drift away from.
  it("leaves every day before archivedOn with exactly the verdict it already had", () => {
    const entries = [...range("a", 1, 10), ...range("b", 3, 10)]; // b missed 08-01 and 08-02
    const withoutArchive = [check("a", "2026-01-01"), check("b", "2026-01-01")];
    const withArchive = [
      check("a", "2026-01-01"),
      check("b", "2026-01-01", { archived: true, archivedOn: "2026-08-08" }),
    ];

    const before = computeStreaks({ habits: withoutArchive, entries, pauses: [], today: "2026-08-10" }).overall;
    const after = computeStreaks({ habits: withArchive, entries, pauses: [], today: "2026-08-10" }).overall;

    // The run ends at 08-02 for a reason that has nothing to do with the
    // archive -- b was missed that day -- and archiving b on 08-08 must not
    // reach back past its own date to erase it.
    expect(before).toBe(8);
    expect(after).toBe(8);
  });
});
