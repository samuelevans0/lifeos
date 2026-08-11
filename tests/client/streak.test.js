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
