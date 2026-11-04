// The number on the home-screen icon.
//
// Two rules carry the whole feature, and both are easy to get quietly wrong:
//
//   - it counts overdue and today reminders, not future reminders;
//   - zero CLEARS the badge rather than drawing a "0".
//
// The support checks matter as much as the arithmetic: setAppBadge is iOS
// 16.4+ and only once the app is on the home screen, so in Safari-as-a-tab
// and in Firefox the function is simply absent and must be a silent no-op.
import { describe, it, expect } from "vitest";
import { badgeCount } from "../../client/core/reminders-model.js";
import { applyBadge, combinedBadgeCount } from "../../client/core/badge.js";

const TODAY = "2026-08-22";
const rem = (over = {}) => ({
  id: "r", title: "A reminder", due: TODAY, at: null,
  repeat: null, alerts: [], completedAt: null, ...over,
});

describe("badgeCount", () => {
  it("counts only reminders that need attention now", () => {
    expect(badgeCount([
      rem({ id: "a", due: "2026-08-20" }),
      rem({ id: "b", due: "2026-08-21" }),
      rem({ id: "c", due: TODAY }),
      rem({ id: "d", due: "2026-08-23" }),
      rem({ id: "e", due: "2026-09-01" }),
    ], TODAY)).toBe(3);
  });

  it("does not count a ticked reminder", () => {
    expect(badgeCount([
      rem({ id: "a", due: "2026-08-20", completedAt: 1 }),
      rem({ id: "b", due: TODAY, completedAt: 1 }),
      rem({ id: "c", due: TODAY }),
    ], TODAY)).toBe(1);
  });

  it("is zero with nothing outstanding", () => {
    expect(badgeCount([], TODAY)).toBe(0);
    expect(badgeCount([rem({ due: "2026-12-25", completedAt: 1 })], TODAY)).toBe(0);
    expect(badgeCount([rem({ due: "2026-12-25" })], TODAY)).toBe(0);
  });
});

describe("applyBadge", () => {
  it("sets a positive count", async () => {
    const calls = [];
    const nav = { setAppBadge: (n) => { calls.push(["set", n]); return Promise.resolve(); },
      clearAppBadge: () => { calls.push(["clear"]); return Promise.resolve(); } };
    await applyBadge(4, nav);
    expect(calls).toEqual([["set", 4]]);
  });

  it("CLEARS on zero rather than drawing a 0", async () => {
    const calls = [];
    const nav = { setAppBadge: (n) => { calls.push(["set", n]); return Promise.resolve(); },
      clearAppBadge: () => { calls.push(["clear"]); return Promise.resolve(); } };
    await applyBadge(0, nav);
    expect(calls).toEqual([["clear"]]);
  });

  it("is a silent no-op where the API does not exist", async () => {
    await expect(applyBadge(3, {})).resolves.toBe(false);
    await expect(applyBadge(0, {})).resolves.toBe(false);
    await expect(applyBadge(3, null)).resolves.toBe(false);
  });

  it("swallows a rejection rather than surfacing it", async () => {
    const nav = { setAppBadge: () => Promise.reject(new Error("not allowed")) };
    await expect(applyBadge(2, nav)).resolves.toBe(false);
  });
});

describe("combinedBadgeCount", () => {
  it("adds actionable reminders and unread Inbox mail", () => {
    expect(combinedBadgeCount(3, 2)).toBe(5);
  });

  it("does not allow bad inputs to create a negative or fractional badge", () => {
    expect(combinedBadgeCount(-1, 2.9)).toBe(2);
    expect(combinedBadgeCount(Number.NaN, -5)).toBe(0);
  });

  it("waits until the scheduled minute for today's timed reminder", () => {
    const reminders = [rem({ id: "timed", at: "14:30" }), rem({ id: "untimed" })];
    expect(badgeCount(reminders, TODAY, Date.parse("2026-08-22T18:29:00Z"), "America/New_York")).toBe(1);
    expect(badgeCount(reminders, TODAY, Date.parse("2026-08-22T18:30:00Z"), "America/New_York")).toBe(2);
  });
});
