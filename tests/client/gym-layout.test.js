import { describe, expect, it } from "vitest";
import { setsPerRow, showsLastDone } from "../../client/ui/gym.js";

describe("Training set layout", () => {
  it("keeps up to five sets on one line", () => {
    expect([1, 2, 3, 4, 5].map(setsPerRow)).toEqual([1, 2, 3, 4, 5]);
  });

  it("splits six through twelve sets into two balanced lines", () => {
    expect([6, 7, 8, 9, 10, 11, 12].map(setsPerRow)).toEqual([3, 4, 4, 5, 5, 6, 6]);
  });

  it("keeps last-done history out of Bodyweight", () => {
    expect(showsLastDone("gym")).toBe(true);
    expect(showsLastDone("bodyweight")).toBe(false);
  });
});
