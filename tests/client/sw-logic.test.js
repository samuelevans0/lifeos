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

  it("keeps a daily debrief visible until the app clears it", async () => {
    const showNotification = vi.fn();

    await handlePush(fakeEvent(JSON.stringify({ title: "GM, Samuel", body: "Reminders: Read", kind: "daily-debrief" })), { showNotification });

    expect(showNotification).toHaveBeenCalledWith("GM, Samuel", {
      body: "Reminders: Read", tag: "daily-debrief", requireInteraction: true,
    });
  });

  it("keeps mail in Notification Center without requesting sound or vibration", async () => {
    const showNotification = vi.fn();

    await handlePush(fakeEvent(JSON.stringify({ title: "Alex", body: "A subject", kind: "mail", badge: 4 })), { showNotification });

    expect(showNotification).toHaveBeenCalledWith("Alex", { body: "A subject", silent: true });
  });

  it("closes the daily debrief without creating another notification", async () => {
    const showNotification = vi.fn();
    const closeNotifications = vi.fn();
    const setBadge = vi.fn();

    await handlePush(fakeEvent(JSON.stringify({ kind: "clear-daily-debrief", badge: 0 })), {
      showNotification, closeNotifications, setBadge,
    });

    expect(closeNotifications).toHaveBeenCalledWith("daily-debrief");
    expect(setBadge).toHaveBeenCalledWith(0);
    expect(showNotification).not.toHaveBeenCalled();
  });

  it("keeps the outstanding count when it closes the daily debrief", async () => {
    const showNotification = vi.fn();
    const closeNotifications = vi.fn();
    const setBadge = vi.fn();

    await handlePush(fakeEvent(JSON.stringify({ kind: "clear-daily-debrief", badge: 3 })), {
      showNotification, closeNotifications, setBadge,
    });

    expect(closeNotifications).toHaveBeenCalledWith("daily-debrief");
    expect(setBadge).toHaveBeenCalledWith(3);
    expect(showNotification).not.toHaveBeenCalled();
  });

  it("falls back to a generic notification when the payload is empty", async () => {
    const showNotification = vi.fn();

    await handlePush(fakeEvent(undefined), { showNotification });

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("LifeOS", { body: "You have an update." });
  });

  it("falls back when the payload is not valid JSON", async () => {
    const showNotification = vi.fn();

    await handlePush(fakeEvent("not valid json at all {{{"), { showNotification });

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("LifeOS", { body: "You have an update." });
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

  // ---- the home-screen badge -------------------------------------------
  //
  // The count rides on the push payload so the icon is right while the app is
  // closed, which is the only state that matters for a badge.

  it("sets the badge from the payload", async () => {
    const showNotification = vi.fn();
    const setBadge = vi.fn();
    const payload = JSON.stringify({ title: "t", body: "b", badge: 3 });

    await handlePush(fakeEvent(payload), { showNotification, setBadge });

    expect(setBadge).toHaveBeenCalledWith(3);
  });

  it("passes zero through, so a cleared list clears the icon", async () => {
    const showNotification = vi.fn();
    const setBadge = vi.fn();

    await handlePush(fakeEvent(JSON.stringify({ title: "t", body: "b", badge: 0 })),
      { showNotification, setBadge });

    expect(setBadge).toHaveBeenCalledWith(0);
  });

  // undefined, not 0. A push carrying no count must LEAVE the badge alone --
  // writing 0 would wipe a real count every time any other push arrived.
  it("leaves the badge untouched when the payload carries no count", async () => {
    const showNotification = vi.fn();
    const setBadge = vi.fn();

    await handlePush(fakeEvent(JSON.stringify({ title: "t", body: "b" })),
      { showNotification, setBadge });

    expect(setBadge).not.toHaveBeenCalled();
  });

  it("ignores a nonsense count rather than passing it on", async () => {
    const showNotification = vi.fn();
    const setBadge = vi.fn();

    for (const badge of ["3", -1, 1.5, null, {}]) {
      await handlePush(fakeEvent(JSON.stringify({ title: "t", body: "b", badge })),
        { showNotification, setBadge });
    }

    expect(setBadge).not.toHaveBeenCalled();
  });

  // The badge is the smaller of the two jobs. A browser without setAppBadge,
  // or one that refuses, must not cost him the notification.
  it("still notifies when the badge cannot be set", async () => {
    const showNotification = vi.fn();
    const setBadge = vi.fn(() => Promise.reject(new Error("unsupported")));

    await handlePush(fakeEvent(JSON.stringify({ title: "t", body: "b", badge: 2 })),
      { showNotification, setBadge });

    expect(showNotification).toHaveBeenCalledTimes(1);
  });

  it("still notifies when no setBadge is supplied at all", async () => {
    const showNotification = vi.fn();

    await handlePush(fakeEvent(JSON.stringify({ title: "t", body: "b", badge: 2 })),
      { showNotification });

    expect(showNotification).toHaveBeenCalledTimes(1);
  });
});

it.each([[true, 4], [false, 0]])("honors unread email badges (%s) independently of delivery", async (badgeEnabled, count) => {
  const showNotification = vi.fn();
  const applyMailBadge = vi.fn(async () => {});
  await handlePush(fakeEvent(JSON.stringify({ kind: "mail", title: "Inbox", body: "Hi", badge: 4, badgeEnabled })),
    { showNotification, applyMailBadge });
  expect(showNotification).toHaveBeenCalledOnce();
  expect(applyMailBadge).toHaveBeenCalledWith(count);
});
