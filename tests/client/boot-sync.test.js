import { describe, it, expect, vi } from "vitest";
import { syncStatusLabel, startSyncing, reconnectAction, settleWithin } from "../../client/main.js";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";

describe("syncStatusLabel", () => {
  it("names every status that is worth naming, and stays silent when idle", () => {
    // The steady state says NOTHING. A permanent "Synced" over a dashboard
    // that is almost always synced is chrome the owner reads past, and he
    // asked for it gone. The states that mean something still speak.
    expect(syncStatusLabel("idle")).toBe("");
    expect(syncStatusLabel("syncing")).toBe("Syncing…");
    expect(syncStatusLabel("offline")).toBe("Offline");
    expect(syncStatusLabel("error")).toBe("Sync failed");
  });

  it("does not claim success for an unrecognised status", () => {
    // A default of "Synced" would tell the owner his data is safe when the
    // engine is in a state nobody anticipated. Anything but that.
    expect(syncStatusLabel("wat")).toBe("Sync unknown");
    expect(syncStatusLabel(undefined)).toBe("Sync unknown");
    // An inherited key must not resolve to a function.
    expect(syncStatusLabel("toString")).toBe("Sync unknown");
    // And an unknown status must never fall back to the SILENT idle label,
    // which would hide a broken sync behind a clean-looking header.
    expect(syncStatusLabel("wat")).not.toBe("");
  });
});

// A stand-in for whatever createSync() would have produced -- same
// { start, stop, runOnce } shape, none of the networking behind it. Lets
// these tests pin the lifecycle decision (when does sync start, what does a
// 401 do) without a fetch fake or a real IndexedDB round trip, the same
// separation client/core/auth.js's screenFor() tests use.
function fakeSync() {
  return { start: vi.fn(), stop: vi.fn(), runOnce: vi.fn() };
}

describe("startSyncing", () => {
  it("starts sync when the session is authenticated", () => {
    const sync = fakeSync();
    const result = startSyncing({ sync, screen: "shell", onSessionLost: vi.fn() });

    expect(sync.start).toHaveBeenCalledTimes(1);
    expect(result).not.toBeNull();
  });

  it("does NOT start when unauthenticated -- the owner is looking at a login form, and draining an outbox he hasn't authenticated for would 401-loop", () => {
    const sync = fakeSync();
    const result = startSyncing({ sync, screen: "login", onSessionLost: vi.fn() });

    expect(sync.start).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("does NOT start when offline at boot -- but the store stays readable, so the app is still usable", () => {
    const sync = fakeSync();
    const result = startSyncing({ sync, screen: "shell-offline", onSessionLost: vi.fn() });

    expect(sync.start).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("a 401 from a sync run stops the timer and returns the app to login", () => {
    const sync = fakeSync();
    const onSessionLost = vi.fn();
    const lifecycle = startSyncing({ sync, screen: "shell", onSessionLost });

    // No real fetch/network here: this is the exact seam client/main.js's
    // guardedFetch wrapper calls the instant it sees a 401 on any
    // /api/sync request, simulated directly rather than through a fetch
    // fake so this test pins the lifecycle decision, not the HTTP plumbing.
    lifecycle.handleUnauthorized();

    expect(sync.stop).toHaveBeenCalledTimes(1);
    expect(onSessionLost).toHaveBeenCalledTimes(1);
  });

  it("a second 401 in the same session does not fire onSessionLost twice", () => {
    // Realistic, not hypothetical: a push batch and a concurrent pull can
    // both land a 401 out of the same dead session.
    const sync = fakeSync();
    const onSessionLost = vi.fn();
    const lifecycle = startSyncing({ sync, screen: "shell", onSessionLost });

    lifecycle.handleUnauthorized();
    lifecycle.handleUnauthorized();

    expect(sync.stop).toHaveBeenCalledTimes(1);
    expect(onSessionLost).toHaveBeenCalledTimes(1);
  });

  // Each test opens its own uniquely-named database so fake-indexeddb state
  // from one test can never leak into another -- same pattern as
  // store.test.js and sync.test.js.
  let dbCounter = 0;

  it("a 401 does NOT clear IndexedDB -- the cookie expiring is not a reason to destroy local data, it is still his", async () => {
    const db = await openDb(`test-boot-sync-${dbCounter++}`);
    const store = createStore({ db, deviceId: "dev-401" });
    await store.put("task", "t1", { title: "survives a 401" });
    const before = await store.list("task");
    expect(before).toHaveLength(1);

    const sync = fakeSync();
    const lifecycle = startSyncing({ sync, screen: "shell", onSessionLost: vi.fn() });
    lifecycle.handleUnauthorized();

    // startSyncing()/handleUnauthorized() never even receive a reference to
    // the store -- this asserts the observable guarantee, not just the
    // absence of a call, in case a future edit threads one in.
    const after = await store.list("task");
    expect(after).toEqual(before);
  });
});

// "change offline to online if I gain internet while using the app, not
// waiting until I reopen the app."
//
// The prompt to re-check is a window event, but the DECISION is this: an app
// that was never offline must ignore it (the listener fires on every focus),
// and a probe that still cannot reach the server must change nothing --
// navigator.onLine reports a network interface, not a reachable server, so
// "online" fires on captive portals and hotel splash pages too.
describe("reconnectAction", () => {
  it("upgrades an offline shell once the server answers", () => {
    expect(reconnectAction(true, "shell")).toBe("shell");
  });

  it("sends him to the password screen if the session died meanwhile", () => {
    expect(reconnectAction(true, "login")).toBe("login");
  });

  it("does nothing when the server is still unreachable", () => {
    expect(reconnectAction(true, "shell-offline")).toBe("none");
  });

  it("does nothing at all when the shell is already online", () => {
    // Every branch, because this listener fires on every window focus and a
    // second sync engine stacked on a working one is the failure mode.
    expect(reconnectAction(false, "shell")).toBe("none");
    expect(reconnectAction(false, "login")).toBe("none");
    expect(reconnectAction(false, "shell-offline")).toBe("none");
  });
});

// boot() waits this long for the session check before opening the cached
// shell offline, so a weak signal never leaves the owner on a black screen.
describe("settleWithin", () => {
  it("returns the answer when it arrives in time", async () => {
    await expect(settleWithin(Promise.resolve("authenticated"), 50, null)).resolves.toBe("authenticated");
  });

  it("returns the fallback when the answer is slower than the wait", async () => {
    const slow = new Promise((resolve) => setTimeout(() => resolve("authenticated"), 200));
    await expect(settleWithin(slow, 20, null)).resolves.toBeNull();
  });
});
