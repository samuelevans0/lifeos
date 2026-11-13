import { it, expect } from "vitest";
import { relativeTime } from "../../client/ui/tempmail-inbox.js";

it("formats a recent timestamp as relative time", () => {
  const now = 1_700_000_000_000;
  expect(relativeTime(now - 30 * 1000, now)).toBe("just now");
  expect(relativeTime(now - 5 * 60 * 1000, now)).toBe("5m ago");
  expect(relativeTime(now - 3 * 60 * 60 * 1000, now)).toBe("3h ago");
  expect(relativeTime(now - 2 * 86400 * 1000, now)).toBe("2d ago");
});
