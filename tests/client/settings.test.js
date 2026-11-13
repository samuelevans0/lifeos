// Two pure, exported pieces of client/ui/settings.js worth pinning without a
// live DOM (this codebase deliberately has no jsdom -- Task 13's documented
// decision, restated in tasks.js/habits.js): IOS_NOTIFICATIONS_HINT (final
// whole-branch review, item 5 -- spec §3.6's iOS requirement previously
// appeared only in docs/DEPLOY.md, never in the app the owner actually
// opens) and withTimeout (same review item -- navigator.serviceWorker.ready
// never resolves at all when registration failed, so the "Enable
// notifications" button hung disabled forever with no message).
import { describe, it, expect } from "vitest";
import { withTimeout, IOS_NOTIFICATIONS_HINT } from "../../client/ui/settings.js";

describe("IOS_NOTIFICATIONS_HINT", () => {
  it("names installing to the Home Screen as the iOS requirement", () => {
    expect(IOS_NOTIFICATIONS_HINT).toMatch(/Home Screen/);
    expect(IOS_NOTIFICATIONS_HINT.toLowerCase()).toContain("iphone");
  });
});

describe("withTimeout", () => {
  it("resolves with the inner value when it settles before the deadline", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 50, "timed out")).resolves.toBe("ok");
  });

  it("rejects with the inner error when the inner promise rejects before the deadline", async () => {
    await expect(withTimeout(Promise.reject(new Error("boom")), 50, "timed out")).rejects.toThrow("boom");
  });

  // The exact regression this fixes: navigator.serviceWorker.ready has no
  // built-in failure mode -- if registration never completes, it just never
  // settles. Before this fix, enableNotifications() awaited it directly, so
  // the button stayed disabled forever with an empty status line. Racing it
  // against a timeout is what turns "nothing happens" into a visible error.
  it("rejects with the timeout message when the inner promise never settles", async () => {
    const neverResolves = new Promise(() => {});
    await expect(withTimeout(neverResolves, 20, "service-worker-timeout")).rejects.toThrow(
      "service-worker-timeout",
    );
  });
});
