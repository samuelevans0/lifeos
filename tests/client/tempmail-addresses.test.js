import { it, expect } from "vitest";
import { addressDisplayName, sortAddressesNewestFirst, formatExpiry } from "../../client/ui/tempmail-addresses.js";

it("prefers the label over the raw local part", () => {
  expect(addressDisplayName({ localPart: "netflix", label: "Streaming" })).toBe("Streaming");
  expect(addressDisplayName({ localPart: "netflix", label: null })).toBe("netflix");
});

it("sorts newest-created first", () => {
  const rows = [{ id: "a", createdAt: 1 }, { id: "b", createdAt: 3 }, { id: "c", createdAt: 2 }];
  expect(sortAddressesNewestFirst(rows).map((r) => r.id)).toEqual(["b", "c", "a"]);
});

it("formats a countdown in the largest sensible unit, and flags urgency", () => {
  const nowSec = 1_700_000_000;
  expect(formatExpiry(nowSec + 2 * 86400, nowSec)).toEqual({ text: "expires in 2d", urgent: false });
  expect(formatExpiry(nowSec + 5 * 3600, nowSec)).toEqual({ text: "expires in 5h", urgent: false });
  expect(formatExpiry(nowSec + 45 * 60, nowSec)).toEqual({ text: "expires in 45m", urgent: true });
  expect(formatExpiry(nowSec + 30, nowSec)).toEqual({ text: "expires in 1m", urgent: true });
});

it("formats an already-expired address distinctly rather than a negative countdown", () => {
  const nowSec = 1_700_000_000;
  expect(formatExpiry(nowSec - 10, nowSec)).toEqual({ text: "expired", urgent: true });
});
