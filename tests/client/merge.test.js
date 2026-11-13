import { describe, it, expect } from "vitest";
import { incomingWins } from "../../shared/merge.js";

describe("incomingWins", () => {
  it("wins when nothing is stored", () => {
    expect(incomingWins({ updated_at: 1000, device_id: "dev-a" }, null)).toBe(true);
  });

  it("a newer updated_at wins over an older stored one", () => {
    const stored = { updated_at: 1000, device_id: "dev-a" };
    expect(incomingWins({ updated_at: 2000, device_id: "dev-a" }, stored)).toBe(true);
    expect(incomingWins({ updated_at: 500, device_id: "dev-a" }, stored)).toBe(false);
  });

  it("an exact timestamp tie goes to the LOWER device_id", () => {
    const stored = { updated_at: 1000, device_id: "dev-b" };
    expect(incomingWins({ updated_at: 1000, device_id: "dev-a" }, stored)).toBe(true);
    expect(incomingWins({ updated_at: 1000, device_id: "dev-c" }, stored)).toBe(false);
  });

  it("symmetry: for a tie between two rows, exactly one side wins", () => {
    const a = { updated_at: 1000, device_id: "dev-a" };
    const b = { updated_at: 1000, device_id: "dev-b" };
    // Neither both true (both think they win) nor both false (neither wins)
    // -- exactly one direction must be true, or two devices could diverge
    // forever without ever converging on the same record.
    expect(incomingWins(a, b)).not.toBe(incomingWins(b, a));
  });
});
