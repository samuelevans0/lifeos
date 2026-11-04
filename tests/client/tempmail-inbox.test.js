import { it, expect, vi } from "vitest";
import { relativeTime } from "../../client/ui/tempmail-inbox.js";
import { createTempmailRefresher } from "../../client/ui/tempmail.js";

it("formats a recent timestamp as relative time", () => {
  const now = 1_700_000_000_000;
  expect(relativeTime(now - 30 * 1000, now)).toBe("just now");
  expect(relativeTime(now - 5 * 60 * 1000, now)).toBe("5m ago");
  expect(relativeTime(now - 3 * 60 * 60 * 1000, now)).toBe("3h ago");
  expect(relativeTime(now - 2 * 86400 * 1000, now)).toBe("2d ago");
});

it("refreshes both Temp Mail panes without overlapping requests and stops on close", async () => {
  let tick;
  const setIntervalImpl = vi.fn((fn, ms) => {
    expect(ms).toBe(10_000);
    tick = fn;
    return "timer";
  });
  const clearIntervalImpl = vi.fn();
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const refreshAddresses = vi.fn(() => pending);
  const refreshInbox = vi.fn(() => pending);
  const refresher = createTempmailRefresher({
    refreshAddresses, refreshInbox, setIntervalImpl, clearIntervalImpl,
  });

  tick();
  tick();
  expect(refreshAddresses).toHaveBeenCalledTimes(1);
  expect(refreshInbox).toHaveBeenCalledTimes(1);

  release();
  await Promise.resolve();
  await Promise.resolve();
  tick();
  expect(refreshAddresses).toHaveBeenCalledTimes(2);
  expect(refreshInbox).toHaveBeenCalledTimes(2);

  refresher.destroy();
  expect(clearIntervalImpl).toHaveBeenCalledWith("timer");
  await refresher.refresh();
  expect(refreshAddresses).toHaveBeenCalledTimes(2);
  expect(refreshInbox).toHaveBeenCalledTimes(2);
});
