// The greeting's boundaries are the owner's own, and one of them (19:30) is
// not on an hour -- which is why greetingFor takes minutes rather than an
// hour number.
import { describe, it, expect } from "vitest";
import { greetingFor } from "../../client/ui/shell.js";

const at = (h, m = 0) => h * 60 + m;

describe("greetingFor", () => {
  it.each([
    [at(3, 0), "GM"],
    [at(7, 30), "GM"],
    [at(10, 59), "GM"],
    [at(11, 0), "Hello"],
    [at(15, 0), "Hello"],
    [at(19, 29), "Hello"],
    [at(19, 30), "GN"],
    [at(23, 59), "GN"],
    [at(0, 0), "GN"],
    [at(2, 59), "GN"],
  ])("says the right thing at %i minutes", (minutes, expected) => {
    expect(greetingFor(minutes)).toBe(expected);
  });

  it("treats the small hours as the tail of the night before, not a new morning", () => {
    // 01:00 is GN, not GM. The day starts at 03:00 -- which is what makes this
    // a deliberate choice rather than an off-by-one.
    expect(greetingFor(at(1, 0))).toBe("GN");
    expect(greetingFor(at(3, 0))).toBe("GM");
  });

  it("covers every minute of the day with exactly one greeting", () => {
    for (let m = 0; m < 24 * 60; m += 1) {
      expect(["GM", "Hello", "GN"]).toContain(greetingFor(m));
    }
  });
});
