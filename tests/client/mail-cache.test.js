import { afterEach, expect, it, vi } from "vitest";

function fakeStorage() {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
    data,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("shows saved list previews after a full app restart without saving bodies or tokens", async () => {
  const localStorage = fakeStorage();
  vi.stubGlobal("localStorage", localStorage);
  const first = await import("../../client/ui/mail-cache.js");
  first.saveCachedInbox("all", [{
    id: "thread-1", accountId: "gmail-1", sender: "Alex", subject: "Plans",
    snippet: "See you then", lastMessageAt: 1000, token: "secret", htmlBody: "private body",
  }]);
  expect([...localStorage.data.values()][0]).not.toMatch(/secret|private body/);

  vi.resetModules();
  const reopened = await import("../../client/ui/mail-cache.js");
  expect(reopened.getCachedInbox("all")).toMatchObject([{
    id: "thread-1", accountId: "gmail-1", subject: "Plans",
  }]);
  reopened.clearCachedInboxes();
  expect(reopened.getCachedInbox("all")).toBeNull();
});

it("does not display a week-old or malformed saved preview", async () => {
  const localStorage = fakeStorage();
  vi.stubGlobal("localStorage", localStorage);
  vi.setSystemTime(new Date("2026-09-25T12:00:00Z"));
  localStorage.setItem("samuelos-mail-inboxes-v1", JSON.stringify({ all: {
    savedAt: Date.now() - 8 * 86400000, rows: [{ id: "old" }],
  } }));
  const cache = await import("../../client/ui/mail-cache.js");
  expect(cache.getCachedInbox("all")).toBeNull();
  localStorage.setItem("samuelos-mail-inboxes-v1", "broken json");
  expect(cache.getCachedInbox("all")).toBeNull();
});
