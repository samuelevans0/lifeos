// tests/client/mail-threads.test.js
import { it, expect } from "vitest";
import { relativeTime } from "../../client/ui/mail-threads.js";

it("relativeTime buckets by minute/hour/day", () => {
  const now = 1_700_000_000_000;
  expect(relativeTime(now - 30_000, now)).toBe("just now");
  expect(relativeTime(now - 5 * 60_000, now)).toBe("5m ago");
  expect(relativeTime(now - 3 * 3600_000, now)).toBe("3h ago");
  expect(relativeTime(now - 2 * 86400_000, now)).toBe("2d ago");
});
