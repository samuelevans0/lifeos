// The one piece of service-worker logic worth pinning with a test:
// handlePush(event, deps) (client/sw.js), extracted so it is exercisable
// without a real ServiceWorkerGlobalScope -- same "extract the decision,
// test it directly" pattern as client/core/auth.js's screenFor and
// client/main.js's syncStatusLabel. No jsdom here, per this codebase's
// established rule; this file runs on the client project's plain-node
// environment like every other tests/client/*.test.js file.
import { describe, it, expect, vi } from "vitest";
import { handlePush } from "../../client/sw.js";

// Mirrors the real PushEvent/PushMessageData shape just enough for
// handlePush's own use of it: `event.data` present-or-absent, and a
// synchronous `.text()` (the real PushMessageData.text() is synchronous too
// -- the payload has already fully arrived by the time the push event
// fires, unlike a fetch Response body).
function fakeEvent(rawText) {
  if (rawText === undefined) return {}; // no payload attached at all
  return { data: { text: () => rawText } };
}

describe("handlePush", () => {
  it("shows the title and body from the payload", async () => {
    const showNotification = vi.fn();
    const payload = JSON.stringify({ title: "3 overdue · 2 due today", body: "4 habits left" });

    await handlePush(fakeEvent(payload), { showNotification });

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("3 overdue · 2 due today", { body: "4 habits left" });
  });

  it("falls back to a generic notification when the payload is empty", async () => {
    const showNotification = vi.fn();

    await handlePush(fakeEvent(undefined), { showNotification });

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("SamuelOS", { body: "You have an update." });
  });

  it("falls back when the payload is not valid JSON", async () => {
    const showNotification = vi.fn();

    await handlePush(fakeEvent("not valid json at all {{{"), { showNotification });

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("SamuelOS", { body: "You have an update." });
  });

  it("never throws out of handlePush", async () => {
    // An unhandled rejection in a push handler kills the notification
    // entirely -- a showNotification that itself rejects (permission
    // revoked mid-flight, a browser quirk) must not propagate.
    const showNotification = vi.fn(() => {
      throw new Error("permission revoked");
    });

    await expect(
      handlePush(fakeEvent(JSON.stringify({ title: "t", body: "b" })), { showNotification })
    ).resolves.toBeUndefined();
  });

  it("does not fetch anything", async () => {
    // The payload is self-contained; a fetch here would fail when offline
    // and is the seam a future E2E retrofit would reopen deliberately.
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const showNotification = vi.fn();

    await handlePush(fakeEvent(JSON.stringify({ title: "t", body: "b" })), { showNotification });

    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
