import { describe, it, expect } from "vitest";
import { dropsBefore, neighboursInList } from "../../client/ui/dnd.js";

// dnd.js reorders the DOM live during the gesture, so by the time a drop
// commits the row is already in its final position. The only decision left
// is "which rows is it now between", which is what the caller turns into a
// fractional order. That is this function, and it is the piece worth testing
// without a DOM (this project deliberately has no jsdom).
describe("neighboursInList", () => {
  it("reports both neighbours in the middle", () => {
    expect(neighboursInList(["a", "b", "c"], "b"))
      .toEqual({ beforeId: "a", afterId: "c" });
  });

  it("reports a null before-neighbour at the top", () => {
    expect(neighboursInList(["a", "b", "c"], "a"))
      .toEqual({ beforeId: null, afterId: "b" });
  });

  it("reports a null after-neighbour at the bottom", () => {
    expect(neighboursInList(["a", "b", "c"], "c"))
      .toEqual({ beforeId: "b", afterId: null });
  });

  it("reports both null for the only row in a list", () => {
    // orderBetween(null, null) returns 0 -- a valid first position.
    expect(neighboursInList(["a"], "a")).toEqual({ beforeId: null, afterId: null });
  });

  it("never reports the moved row as its own neighbour", () => {
    for (const id of ["a", "b", "c"]) {
      const out = neighboursInList(["a", "b", "c"], id);
      expect(out.beforeId).not.toBe(id);
      expect(out.afterId).not.toBe(id);
    }
  });

  it("returns nulls for a row that is not in the list", () => {
    // Defensive: a commit racing a re-render must not throw or invent a
    // neighbour, it must produce a position the caller can still write.
    expect(neighboursInList(["a", "b"], "gone"))
      .toEqual({ beforeId: null, afterId: null });
  });
});

describe("dropsBefore", () => {
  const box = { left: 100, top: 100, width: 80, height: 40 };

  it("uses the vertical midpoint in a one-column list", () => {
    expect(dropsBefore(box, 500, 119, false)).toBe(true);
    expect(dropsBefore(box, 0, 121, false)).toBe(false);
  });

  it("reads a grid across, then down", () => {
    expect(dropsBefore(box, 110, 130, true)).toBe(true);
    expect(dropsBefore(box, 170, 110, true)).toBe(false);
    expect(dropsBefore(box, 170, 90, true)).toBe(true);
    expect(dropsBefore(box, 110, 150, true)).toBe(false);
  });
});
