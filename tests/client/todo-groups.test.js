// The To-do card's reminder grouping and row labels (client/core/todo-groups.js).
import { describe, it, expect } from "vitest";
import { reminderGroups, whenLabel } from "../../client/core/todo-groups.js";

const TODAY = "2026-11-25"; // a Wednesday

const r = (id, due, extra = {}) => ({ id, title: id, due, ...extra });

describe("reminderGroups", () => {
  it("puts overdue and today first, then the next seven days, then later", () => {
    const g = reminderGroups([
      r("later", "2026-12-03"),
      r("week-end", "2026-12-02"),
      r("tomorrow", "2026-11-26"),
      r("today", TODAY),
      r("overdue", "2026-11-20"),
    ], TODAY);
    expect(g.now.map((x) => x.id)).toEqual(["overdue", "today"]);
    expect(g.week.map((x) => x.id)).toEqual(["tomorrow", "week-end"]);
    expect(g.later.map((x) => x.id)).toEqual(["later"]);
  });

  it("drops ticked and undated reminders", () => {
    const g = reminderGroups([
      r("done", TODAY, { completedAt: 1 }),
      { id: "nodate", title: "x" },
    ], TODAY);
    expect([...g.now, ...g.week, ...g.later]).toEqual([]);
  });
});

describe("whenLabel", () => {
  it("shows the time for today and nothing for an untimed one", () => {
    expect(whenLabel(r("a", TODAY, { at: "09:30" }), TODAY)).toBe("09:30");
    expect(whenLabel(r("a", TODAY), TODAY)).toBe("");
  });

  it("shows the due date on an overdue one", () => {
    expect(whenLabel(r("a", "2026-11-20"), TODAY)).toBe("11-20");
  });

  it("names tomorrow and the weekday within a week", () => {
    expect(whenLabel(r("a", "2026-11-26", { at: "08:00" }), TODAY)).toBe("Tmrw 08:00");
    expect(whenLabel(r("a", "2026-11-28"), TODAY)).toBe("Sat");
  });

  it("falls back to the date further out", () => {
    expect(whenLabel(r("a", "2026-12-10"), TODAY)).toBe("12-10");
  });
});
