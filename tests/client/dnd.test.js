import { describe, it, expect } from "vitest";
import { neighboursAfterDrop } from "../../client/ui/dnd.js";

// The DOM half of dnd.js has no jsdom in this project (Task 13's convention),
// so what is tested here is the pure decision it makes: given a list, a moved
// row and a drop position, which two rows does it land between? Everything
// the caller does afterwards -- the fractional order, the store write -- is
// driven entirely by this answer.
describe("neighboursAfterDrop", () => {
  it("reports both neighbours for a drop in the middle", () => {
    expect(neighboursAfterDrop(["a", "b", "c"], "a", 2))
      .toEqual({ beforeId: "b", afterId: "c" });
  });

  it("reports a null before-neighbour at the top", () => {
    expect(neighboursAfterDrop(["a", "b", "c"], "c", 0))
      .toEqual({ beforeId: null, afterId: "a" });
  });

  it("reports a null after-neighbour at the bottom", () => {
    expect(neighboursAfterDrop(["a", "b", "c"], "a", 3))
      .toEqual({ beforeId: "c", afterId: null });
  });

  it("never makes the moved row its own neighbour", () => {
    // The bug this pins: computing neighbours against the ORIGINAL list lets
    // the moved row appear beside itself, and orderBetween(x, x) then throws
    // on a zero gap.
    for (let i = 0; i <= 3; i += 1) {
      const out = neighboursAfterDrop(["a", "b", "c"], "b", i);
      expect(out.beforeId).not.toBe("b");
      expect(out.afterId).not.toBe("b");
    }
  });

  it("keeps a row between the same neighbours when dropped back where it was", () => {
    expect(neighboursAfterDrop(["a", "b", "c"], "b", 1))
      .toEqual({ beforeId: "a", afterId: "c" });
  });

  it("handles a single-row list", () => {
    expect(neighboursAfterDrop(["a"], "a", 0)).toEqual({ beforeId: null, afterId: null });
  });

  it("handles a row dragged in from another list", () => {
    // movedId is not in ids: nothing to exclude, nothing to shift.
    expect(neighboursAfterDrop(["a", "b"], "x", 1))
      .toEqual({ beforeId: "a", afterId: "b" });
  });
});
