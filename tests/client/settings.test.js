// Two pure, exported pieces of client/ui/settings.js worth pinning without a
// live DOM (this codebase deliberately has no jsdom -- Task 13's documented
// decision, restated in tasks.js/habits.js): IOS_NOTIFICATIONS_HINT (final
// whole-branch review, item 5 -- spec §3.6's iOS requirement previously
// appeared only in docs/DEPLOY.md, never in the app the owner actually
// opens) and withTimeout (same review item -- navigator.serviceWorker.ready
// never resolves at all when registration failed, so the "Enable
// notifications" button hung disabled forever with no message).
import { describe, it, expect } from "vitest";
import { withTimeout, IOS_NOTIFICATIONS_HINT, postSubscription, saveSubscriptionForAllAlerts, formatSessionMeta } from "../../client/ui/settings.js";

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

describe("postSubscription", () => {
  it("sends the browser subscription to the requested delivery channel", async () => {
    const fetchImpl = async (path, init) => {
      expect(path).toBe("/api/mail/push/subscribe");
      expect(init).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
      expect(JSON.parse(init.body)).toEqual({ endpoint: "https://push.example/sub", keys: { p256dh: "p", auth: "a" } });
      return { ok: true };
    };

    await expect(postSubscription(fetchImpl, "/api/mail/push/subscribe", {
      toJSON: () => ({ endpoint: "https://push.example/sub", keys: { p256dh: "p", auth: "a" } }),
    })).resolves.toBeUndefined();
  });

  it("names the failed delivery channel", async () => {
    await expect(postSubscription(async () => ({ ok: false, status: 500 }), "/api/mail/push/subscribe", {}))
      .rejects.toThrow("/api/mail/push/subscribe failed: 500");
  });
});

describe("saveSubscriptionForAllAlerts", () => {
  it("registers the one installed app with both daily and mail delivery", async () => {
    const paths = [];
    const fetchImpl = async (path) => {
      paths.push(path);
      return { ok: true };
    };

    await saveSubscriptionForAllAlerts(fetchImpl, { endpoint: "https://push.example/sub" });
    expect(paths).toEqual(["/api/push/subscribe", "/api/mail/push/subscribe"]);
  });
});

describe("formatSessionMeta", () => {
  it("says This device for the current session and last seen for others", () => {
    const at = Date.UTC(2026, 11, 1, 12);
    expect(formatSessionMeta({ current: true, createdAt: at, lastSeenAt: at })).toMatch(/^This device · signed in /);
    expect(formatSessionMeta({ current: false, createdAt: at, lastSeenAt: at })).toMatch(/^Last seen .+ · signed in /);
    expect(formatSessionMeta({ current: false, createdAt: at, lastSeenAt: null })).toMatch(/^Last seen /);
  });
});
