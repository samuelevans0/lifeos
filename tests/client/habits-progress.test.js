import { describe, it, expect } from "vitest";
import { dayProgress, streakText } from "../../client/ui/habits.js";

describe("dayProgress", () => {
  it("counts done over asked, leaving frozen habits out", () => {
    expect(dayProgress([{ done: true }, { done: false }, { done: false, frozen: true }])).toEqual({ done: 1, total: 2 });
  });
  it("still counts a frozen habit he did anyway", () => {
    expect(dayProgress([{ done: true, frozen: true }, { done: false }])).toEqual({ done: 1, total: 2 });
  });
  it("is zero of zero with no habits", () => {
    expect(dayProgress([])).toEqual({ done: 0, total: 0 });
  });
});

describe("streakText", () => {
  it("says nothing at zero", () => {
    expect(streakText(0)).toBe("");
    expect(streakText(1)).toBe("1 day streak");
    expect(streakText(12)).toBe("12 day streak");
  });
});
