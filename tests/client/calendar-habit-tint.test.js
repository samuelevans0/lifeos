// The one bold element: each past day carries a rule showing whether the
// overall habit run held. The verdict comes from streak.js's own classifier,
// not a copy of it -- a boolean reimplementation would silently turn every
// paused day into a miss.
import { describe, it, expect } from "vitest";
import { dayTints } from "../../client/ui/calendar.js";

const TODAY = "2026-08-20";
const habit = (id, createdOn) => ({
  id, name: id, kind: "check", createdOn, archived: false,
});

describe("dayTints", () => {
  it("marks a day where every habit was done", () => {
    const tints = dayTints(["2026-08-20"], {
      habits: [habit("h1", "2026-08-01")],
      entries: [{ habitId: "h1", date: "2026-08-20", value: 1 }],
      pauses: [],
      today: TODAY,
    });
    expect(tints.get("2026-08-20")).toBe("ok");
  });

  it("marks a day where one habit was missed", () => {
    const tints = dayTints(["2026-08-20"], {
      habits: [habit("h1", "2026-08-01"), habit("h2", "2026-08-01")],
      entries: [{ habitId: "h1", date: "2026-08-20", value: 1 }],
      pauses: [],
      today: TODAY,
    });
    expect(tints.get("2026-08-20")).toBe("bad");
  });

  // A pause is neither a hit nor a miss. Tinting it either colour would be a
  // claim about a day he deliberately stepped out of.
  it("leaves a paused day untinted", () => {
    const tints = dayTints(["2026-08-20"], {
      habits: [habit("h1", "2026-08-01")],
      entries: [],
      pauses: [{ habitId: "ALL", from: "2026-08-18", to: null, reason: "away" }],
      today: TODAY,
    });
    expect(tints.get("2026-08-20")).toBeNull();
  });

  it("leaves a day before any habit existed untinted", () => {
    const tints = dayTints(["2026-07-01"], {
      habits: [habit("h1", "2026-08-01")], entries: [], pauses: [], today: TODAY,
    });
    expect(tints.get("2026-07-01")).toBeNull();
  });

  it("leaves future days untinted", () => {
    const tints = dayTints(["2026-08-21", "2099-01-01"], {
      habits: [habit("h1", "2026-08-01")], entries: [], pauses: [], today: TODAY,
    });
    expect(tints.get("2026-08-21")).toBeNull();
    expect(tints.get("2099-01-01")).toBeNull();
  });

  it("tints today itself, which is not the future", () => {
    const tints = dayTints([TODAY], {
      habits: [habit("h1", "2026-08-01")],
      entries: [{ habitId: "h1", date: TODAY, value: 1 }],
      pauses: [], today: TODAY,
    });
    expect(tints.get(TODAY)).toBe("ok");
  });

  it("returns an entry for every date it was given", () => {
    const dates = ["2026-08-18", "2026-08-19", "2026-08-20"];
    const tints = dayTints(dates, {
      habits: [], entries: [], pauses: [], today: TODAY,
    });
    expect([...tints.keys()]).toEqual(dates);
  });

  it("tints nothing at all when there are no habits", () => {
    const tints = dayTints(["2026-08-19"], {
      habits: [], entries: [], pauses: [], today: TODAY,
    });
    expect(tints.get("2026-08-19")).toBeNull();
  });
});
