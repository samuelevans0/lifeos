import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import worker from "../../src/index.js";
import { generateVapidKeys } from "../../src/lib/webpush.js";
import { getFeed, saveFeed, recordAttempt } from "../../src/db/calendar.js";

vi.mock("../../src/lib/resend.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, sendEmail: vi.fn() };
});
import { sendEmail } from "../../src/lib/resend.js";

// Deliberately mirrors gates.test.js's call() -- NOT auth.test.js's/settings.test.js's --
// because it must NOT default an Origin header. /api/tick sits ahead of both
// the origin gate and the session gate (src/index.js), and the whole point of
// several tests below is proving that placement stays true.
const ORIGIN = "https://os.test";
const enc = new TextEncoder();

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

// Independent re-implementation of the tick signature scheme (see
// src/lib/hmac.js's header comment for the contract), standing in for the
// Task 20 cron pinger that doesn't exist yet. Deliberately does NOT import
// anything from src/lib/hmac.js -- if that module signed and verified with
// mismatched logic, importing its own signer here would hide the bug.
async function signTick(secret, tsSec) {
  const body = JSON.stringify({ ts: tsSec });
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { body, signature: hex };
}

async function tick({ secret = env.TICK_SECRET, tsSec, omitSignature = false, badSignature = false } = {}) {
  const nowSec = tsSec ?? Math.floor(Date.now() / 1000);
  const { body, signature } = await signTick(secret, nowSec);
  const headers = {};
  if (!omitSignature) headers["x-tick-signature"] = badSignature ? `${signature.slice(0, -1)}0` : signature;
  return call("/api/tick", { method: "POST", body, headers });
}

async function setDebriefState(overrides = {}) {
  const s = {
    debrief_time: "09:00",
    debrief_enabled: 1,
    timezone: "America/New_York",
    last_sent_at: null,
    last_result: null,
    ...overrides,
  };
  await env.DB.prepare(
    `INSERT INTO debrief_state (id, debrief_time, debrief_enabled, timezone, last_sent_at, last_result)
     VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       debrief_time = excluded.debrief_time, debrief_enabled = excluded.debrief_enabled,
       timezone = excluded.timezone, last_sent_at = excluded.last_sent_at, last_result = excluded.last_result`,
  )
    .bind(s.debrief_time, s.debrief_enabled, s.timezone, s.last_sent_at, s.last_result)
    .run();
}

async function debriefStateRow() {
  return env.DB.prepare("SELECT last_sent_at, last_cleared_day, last_result, last_tick_at FROM debrief_state WHERE id = 1").first();
}

const task = (extra = {}) => ({
  title: "t", due: null, scheduled: null, project: null, completedAt: null, ...extra,
});

async function seedReminder({ id = "t1", due, completedAt = null } = {}) {
  await env.DB.prepare(
    "INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?,?,?,?,?,?)",
  )
    .bind(id, "reminder", 1000, "dev-a", 0, JSON.stringify({
      title: "t", notes: "", due, at: null,
      repeat: null, alerts: [], completedAt, createdAt: 1000,
    }))
    .run();
}

async function seedOverdueReminder(id = "t1") {
  await seedReminder({ id, due: "2000-01-01" });
}

async function seedUnreadInboxMail(count = 1) {
  await env.DB.prepare(
    "INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES (?,?,?,?,?,?,?,?)"
  ).bind("mail-1", "Unread", "inbox", "mail-key-1", 1, count, count, 1).run();
}

// --- RFC 8291 receiver side, independent of src/lib/webpush.js, so this test
// proves the wire payload really decrypts to the rendered debrief rather than
// re-using the vendored encryptor to "verify" itself. ---

function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function concatBytes(...arrays) {
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}
async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}
async function hkdf(salt, ikm, info, len) {
  const prk = await hmac(salt, ikm);
  const t = await hmac(prk, concatBytes(info, new Uint8Array([1])));
  return t.slice(0, len);
}

async function makeTestSubscription() {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const uaPublicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    endpoint: "https://push.example.test/sub1",
    p256dh: bytesToB64url(uaPublicBytes),
    auth: bytesToB64url(authBytes),
    privateKey: keyPair.privateKey,
    uaPublicBytes,
    authBytes,
  };
}

async function decryptPushBody(bodyBytes, sub) {
  const salt = bodyBytes.slice(0, 16);
  const idlen = bodyBytes[20];
  const asPublicBytes = bodyBytes.slice(21, 21 + idlen);
  const ciphertext = bodyBytes.slice(21 + idlen);

  const asKey = await crypto.subtle.importKey("raw", asPublicBytes, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, sub.privateKey, 256),
  );

  const keyInfo = concatBytes(enc.encode("WebPush: info\0"), sub.uaPublicBytes, asPublicBytes);
  const ikm = await hkdf(sub.authBytes, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, ciphertext));
  const plaintext = padded.slice(0, -1); // strips the single 0x02 delimiter byte
  return JSON.parse(new TextDecoder().decode(plaintext));
}

describe("/api/tick", () => {
  // vitest.config.js binds VAPID_PRIVATE_KEY to the placeholder string "{}"
  // -- not real key material, just enough for tests that never reach
  // sendPush. The tests below that DO send need a real ECDSA keypair for
  // vapidAuthHeader (src/lib/webpush.js) to sign with, so generate one once
  // and install it on the shared `env` binding object.
  beforeAll(async () => {
    const { publicKey, privateJwk } = await generateVapidKeys();
    env.VAPID_PUBLIC_KEY = publicKey;
    env.VAPID_PRIVATE_KEY = JSON.stringify(privateJwk);
  });

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM debrief_state").run();
    await env.DB.prepare("DELETE FROM push_subscriptions").run();
    await env.DB.prepare("DELETE FROM records").run();
    await env.DB.prepare("DELETE FROM reminders_sent").run();
    await env.DB.prepare("DELETE FROM tm_messages").run();
    await env.DB.prepare("DELETE FROM tm_addresses").run();
    await env.DB.prepare("DELETE FROM tm_settings").run();
    await env.DB.prepare("DELETE FROM mail_threads").run();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is reachable WITHOUT a session or an Origin header", async () => {
    // 2026-08-12T12:00:00Z is 08:00 EDT -- before the 09:00 default, so this
    // resolves via the ordinary "not due yet" 204 path. The point isn't the
    // 204; it's that neither gate intercepted the request first.
    vi.setSystemTime(new Date("2026-08-12T12:00:00Z"));
    await setDebriefState();

    const res = await tick();

    expect(res.status).toBe(204);
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
  });

  it("403s a bad HMAC signature", async () => {
    vi.setSystemTime(new Date("2026-08-12T12:00:00Z"));
    await setDebriefState();

    const res = await tick({ badSignature: true });

    expect(res.status).toBe(403);
  });

  it("403s a missing signature header", async () => {
    vi.setSystemTime(new Date("2026-08-12T12:00:00Z"));
    await setDebriefState();

    const res = await tick({ omitSignature: true });

    expect(res.status).toBe(403);
  });

  it("writes an unconditional heartbeat (last_tick_at) even when nothing else happens", async () => {
    // Disabled: no last_result write (see src/api/tick.js's comment), but
    // the heartbeat must still land -- it's the one field that proves a
    // tick reached the server AT ALL, independent of what it decided.
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z"));
    await setDebriefState({ debrief_enabled: 0 });

    await tick();

    const row = await debriefStateRow();
    expect(row.last_tick_at).toBe(Date.now());
  });

  it("updates the heartbeat on every authenticated tick, not just the first", async () => {
    vi.setSystemTime(new Date("2026-08-12T12:00:00Z"));
    await setDebriefState();
    await tick();
    const first = (await debriefStateRow()).last_tick_at;

    vi.setSystemTime(new Date("2026-08-12T12:01:00Z"));
    await tick();
    const second = (await debriefStateRow()).last_tick_at;

    expect(second).toBeGreaterThan(first);
  });

  it("does NOT update last_tick_at when the signature is invalid", async () => {
    // The heartbeat proves a REAL tick arrived -- an attacker (or a
    // misconfigured pinger sending the wrong secret) hitting the endpoint
    // must not be able to make it look alive.
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z"));
    await setDebriefState(); // creates the row, last_tick_at still unset

    const res = await tick({ badSignature: true });

    expect(res.status).toBe(403);
    const row = await debriefStateRow();
    expect(row.last_tick_at).toBeNull();
  });

  it("204s when the configured time has not arrived", async () => {
    vi.setSystemTime(new Date("2026-08-12T12:00:00Z")); // 08:00 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder(); // something WOULD be due to send, if it weren't too early

    const res = await tick();

    expect(res.status).toBe(204);
  });

  it("sends when the configured time HAS arrived", async () => {
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder();
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();

    let captured = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        captured = init.body;
        return new Response("", { status: 201 });
      }),
    );

    const res = await tick();

    expect(res.status).not.toBe(204);
    expect(captured).not.toBeNull();

    const row = await debriefStateRow();
    expect(row.last_sent_at).toBe(Date.now());
    expect(row.last_result).toContain("sent");
  });

  it("does not send twice on the same civil day", async () => {
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder();
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();
    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    await tick(); // first tick of the day: sends

    vi.setSystemTime(new Date("2026-08-12T14:00:00Z")); // 10:00 EDT, same civil day
    const res2 = await tick();

    expect(res2.status).toBe(204);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does not send when debrief_enabled is 0", async () => {
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_enabled: 0 });
    await seedOverdueReminder();
    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    const res = await tick();

    expect(res.status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not send when composeDebrief returns null", async () => {
    // Nothing outstanding is not worth a 9 AM notification. A subscription
    // IS seeded here, deliberately -- without one, the new
    // zero-subscriptions branch would short-circuit before composeDebrief
    // is ever called, and this test would stop proving what its name says.
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState(); // no records seeded at all
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();
    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    const res = await tick();

    expect(res.status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();
    // Marks the day handled -- recomposing later today can't change the
    // answer without the underlying data changing.
    const row = await debriefStateRow();
    expect(row.last_sent_at).toBe(Date.now());
    expect(row.last_result).toBe("empty");
  });

  it("records a failure in debrief_state.last_result rather than swallowing it", async () => {
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder();
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();
    // The push service itself rejects the delivery -- an empty catch here
    // would leave last_result exactly as it was before this tick, with no
    // trace that anything went wrong.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));

    await tick();

    const row = await debriefStateRow();
    expect(row.last_result).toContain("failed");
    // A total failure must not mark today as handled -- see the dedicated
    // "total failure" test below for the retry this makes possible.
    expect(row.last_sent_at).toBeNull();
  });

  it("a partial success marks the day as sent", async () => {
    // Two subscriptions: one succeeds, one is rejected by the push
    // service. At least one delivery happened, so the owner has been
    // notified -- the day should be marked handled even though it wasn't
    // a clean sweep.
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder();
    const subOk = await makeTestSubscription();
    const subFail = await makeTestSubscription();
    subFail.endpoint = "https://push.example.test/sub-fail";
    await env.DB.batch([
      env.DB
        .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
        .bind("s1", subOk.endpoint, subOk.p256dh, subOk.auth, 1000),
      env.DB
        .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
        .bind("s2", subFail.endpoint, subFail.p256dh, subFail.auth, 1000),
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => new Response("", { status: String(url).includes("sub-fail") ? 500 : 201 })),
    );

    await tick();

    const row = await debriefStateRow();
    expect(row.last_result).toContain("partial");
    expect(row.last_sent_at).toBe(Date.now());
  });

  // This test and the two below it are a deliberate pair (well, trio): a
  // GENUINE delivery failure (subscriptions exist, every send rejected)
  // must retry, while zero registered subscriptions -- a stable state, not
  // a transient one -- must NOT. Keeping both in the suite is what stops a
  // future refactor from collapsing "nothing was delivered" back into one
  // undifferentiated case.
  it("a total failure (subscriptions exist, all rejected) does not mark the day, so a later tick retries", async () => {
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder();
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();
    const fetchSpy = vi.fn(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", fetchSpy);

    await tick(); // 09:05: total failure, day left unmarked

    let row = await debriefStateRow();
    expect(row.last_sent_at).toBeNull();
    expect(row.last_result).toBe("failed:0/1 delivered");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-08-12T13:10:00Z")); // 09:10, still 08/12
    await tick(); // retries, since last_sent_at was never set

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    row = await debriefStateRow();
    expect(row.last_sent_at).toBeNull(); // still failing, still unmarked
  });

  it("zero registered subscriptions marks the day handled and does NOT retry -- a stable state, not a transient failure", async () => {
    // This is the app's normal condition on day one: before the owner
    // installs the PWA and enables notifications, push_subscriptions is
    // empty. Composing (and retrying every minute) cannot produce a
    // different result without an intervening subscribe, unlike the
    // genuinely retryable delivery failure above -- so last_result must
    // read differently too ("no-subscriptions" vs. "failed:0/N delivered"),
    // since it's the owner's only window into why nothing arrived.
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder(); // something WOULD be composed, if there were anywhere to send it
    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    const res = await tick();

    expect(res.status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();
    const row = await debriefStateRow();
    expect(row.last_sent_at).toBe(Date.now());
    expect(row.last_result).toBe("no-subscriptions");
    expect(row.last_result).not.toBe("failed:0/1 delivered"); // must read differently from a real failure

    // A later tick the SAME day does not retry -- still zero calls.
    vi.setSystemTime(new Date("2026-08-12T13:10:00Z"));
    await tick();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not call composeDebrief at all when zero subscriptions are registered", async () => {
    // Proven by absence of a failure, not by spying on an ES module import:
    // if composeDebrief ran, this mocked `records` query would throw. A
    // clean "no-subscriptions" result means composeDebrief -- and its full
    // sort/streak pass over every task and habit -- was never reached, not
    // merely that its result was discarded afterward.
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder(); // present, so a reached composeDebrief would have something to throw over
    const realPrepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (typeof sql === "string" && sql.includes("FROM records")) {
        throw new Error("composeDebrief ran despite zero registered subscriptions");
      }
      return realPrepare(sql);
    });

    const res = await tick();

    expect(res.status).toBe(204);
    const row = await debriefStateRow();
    expect(row.last_result).toBe("no-subscriptions");
  });

  it("records a failure in last_result when reading/composing throws, rather than propagating with nothing recorded", async () => {
    // Simulates "a D1 hiccup" reaching composeDebrief specifically --
    // getDebriefState and the heartbeat both touch debrief_state, not
    // records, so they're deliberately left untouched here: this isolates
    // the read/compose step the fix wraps, without also breaking the
    // heartbeat write that happens before it. A subscription is seeded so
    // the zero-subscriptions check (which runs BEFORE composeDebrief) lets
    // execution through to the mocked throw instead of short-circuiting.
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder();
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();
    const realPrepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (typeof sql === "string" && sql.includes("FROM records")) {
        return {
          bind: () => ({
            all: () => {
              throw new Error("simulated D1 failure");
            },
          }),
        };
      }
      return realPrepare(sql);
    });

    const res = await tick();

    // Not an HttpError src/api/tick.js constructed itself -- the ORIGINAL
    // error propagates (re-thrown after recording), so src/index.js's
    // generic 500 path handles it, exactly like any other unexpected bug.
    expect(res.status).toBe(500);
    const row = await debriefStateRow();
    expect(row.last_result).toContain("failed");
    // The heartbeat, written before this exception, must still be intact --
    // proving Important 1 and Important 2 compose correctly, not just each
    // in isolation.
    expect(row.last_tick_at).toBe(Date.now());
  });

  it("respects the configured timezone when deciding whether the time has arrived", async () => {
    // Same instant, two zones: 12:30 UTC is past 09:00 in UTC itself, but
    // still well before 09:00 in Etc/GMT+12 (UTC-12). A subscription is
    // seeded so the "arrived" case proceeds all the way to a real send
    // (status 200) rather than being ambiguous with the new
    // zero-subscriptions 204 path.
    vi.setSystemTime(new Date("2026-08-12T12:30:00Z"));
    await seedOverdueReminder();
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 201 })));

    await setDebriefState({ timezone: "Etc/GMT+12", debrief_time: "09:00" });
    const notYet = await tick();
    expect(notYet.status).toBe(204);

    await setDebriefState({ timezone: "UTC", debrief_time: "09:00", last_sent_at: null, last_result: null });
    const arrived = await tick();
    expect(arrived.status).not.toBe(204);
  });

  it("puts the rendered title and body in the push payload", async () => {
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder(); // composeDebrief -> body names it: "Overdue: t"
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();

    let captured = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        captured = new Uint8Array(init.body);
        return new Response("", { status: 201 });
      }),
    );

    await tick();

    const payload = await decryptPushBody(captured, sub);
    expect(payload.title).toBe("GM, Samuel");
    // Phase 3: the brief NAMES what is outstanding rather than counting it.
    expect(payload.body).toContain("Overdue: t");
    expect(payload.body).not.toMatch(/\d+ overdue/);
  });

  it("closes the daily debrief after every reminder is cleared", async () => {
    vi.setSystemTime(new Date("2026-08-12T14:00:00Z")); // 10:00 EDT
    await setDebriefState({ last_sent_at: new Date("2026-08-12T13:00:00Z").getTime() });
    await seedUnreadInboxMail(2);
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();

    let captured = null;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      captured = new Uint8Array(init.body);
      return new Response("", { status: 201 });
    }));

    await tick();

    expect(await decryptPushBody(captured, sub)).toEqual({ kind: "clear-daily-debrief", badge: 2 });
    expect((await debriefStateRow()).last_cleared_day).toBe("2026-08-12");
  });

  it("closes the daily debrief and clears the icon when only a later reminder remains", async () => {
    vi.setSystemTime(new Date("2026-08-12T14:00:00Z")); // 10:00 EDT
    await setDebriefState({ last_sent_at: new Date("2026-08-12T13:00:00Z").getTime() });
    await seedReminder({ id: "later", due: "2026-08-13" });
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();

    let captured = null;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      captured = new Uint8Array(init.body);
      return new Response("", { status: 201 });
    }));

    await tick();

    expect(await decryptPushBody(captured, sub)).toEqual({ kind: "clear-daily-debrief", badge: 0 });
    expect((await debriefStateRow()).last_cleared_day).toBe("2026-08-12");
  });

  it("closes yesterday's daily debrief on the midnight tick", async () => {
    vi.setSystemTime(new Date("2026-08-13T04:00:00Z")); // 00:00 EDT
    await setDebriefState({ last_sent_at: new Date("2026-08-12T13:00:00Z").getTime() });
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();

    let captured = null;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      captured = new Uint8Array(init.body);
      return new Response("", { status: 201 });
    }));

    await tick();

    expect(await decryptPushBody(captured, sub)).toEqual({ kind: "clear-daily-debrief", badge: 0 });
    expect((await debriefStateRow()).last_cleared_day).toBe("2026-08-12");
  });

  // --- Phase 5a: the tick also runs the temp-mail expiry sweep. ---
  it("sweeps an expired temp-mail address on every tick, without needing to wait a day", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('a1','old',1,1,?)").bind(nowSec - 10).run();
    await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','a1','old',1)").run();

    await tick();

    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first();
    expect(n.n).toBe(0);
  });

  it("leaves an unexpired temp-mail address untouched", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('a1','fresh',1,1,?)").bind(nowSec + 10000).run();

    await tick();

    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first();
    expect(n.n).toBe(1);
  });
});

// --- Phase 3: the tick also keeps the subscribed calendar warm. ---
// A top-level describe rather than a nested one, so it runs on real timers
// and controls its own state. The feed refresh rides ctx.waitUntil, and
// call()'s waitOnExecutionContext is what makes it complete before these
// assertions run.
describe("calendar feed refresh on tick", () => {
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
  const ICS = [
    "BEGIN:VCALENDAR", "VERSION:2.0",
    "BEGIN:VEVENT", "UID:c@x", "SUMMARY:From the feed",
    `DTSTART;VALUE=DATE:${soon}`, "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM calendar_feeds").run();
    await env.DB.prepare("DELETE FROM debrief_state").run();
    await env.DB.prepare("DELETE FROM push_subscriptions").run();
    // Disabled, so the tick takes its shortest path and these tests are about
    // the feed rather than about push.
    await setDebriefState({ debrief_enabled: 0 });
    await saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Sub", createdAt: 1 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refreshes a feed whose last attempt is over 30 minutes old", async () => {
    await recordAttempt(env.DB, { id: "f1", atMs: Date.now() - 40 * 60 * 1000 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(ICS, { status: 200 })));

    const res = await tick();
    expect(res.status).toBe(204);

    const feed = await getFeed(env.DB);
    expect(feed.eventCount).toBe(1);
    expect(feed.events[0].title).toBe("From the feed");
    expect(feed.lastError).toBeNull();
  });

  it("refreshes a feed that has never been fetched at all", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(ICS, { status: 200 })));
    await tick();
    expect((await getFeed(env.DB)).eventCount).toBe(1);
  });

  it("leaves a recently-fetched feed alone", async () => {
    const recent = Date.now() - 60000;
    await recordAttempt(env.DB, { id: "f1", atMs: recent });

    let called = false;
    vi.stubGlobal("fetch", vi.fn(async () => {
      called = true;
      return new Response(ICS, { status: 200 });
    }));

    await tick();

    expect(called).toBe(false);
    expect((await getFeed(env.DB)).lastAttemptAt).toBe(recent);
  });

  // The tick's real job is the 9 AM push. A calendar feed that throws must
  // never be able to stop it, or to stop the heartbeat that proves a pinger
  // is alive.
  it("still completes the tick, and still records the heartbeat, when the feed throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("connection reset"); }));

    const res = await tick();
    expect(res.status).toBe(204);

    const row = await debriefStateRow();
    expect(row.last_tick_at).toBeTruthy();
    expect((await getFeed(env.DB)).lastError).toContain("connection reset");
  });

  it("does nothing at all when no calendar is subscribed", async () => {
    await env.DB.prepare("DELETE FROM calendar_feeds").run();
    let called = false;
    vi.stubGlobal("fetch", vi.fn(async () => { called = true; return new Response(ICS); }));

    const res = await tick();

    expect(res.status).toBe(204);
    expect(called).toBe(false);
  });

  // --- reminders -----------------------------------------------------------
  //
  // The whole correctness question for this feature is PLACEMENT. handleTick
  // returns 204 early in four places -- disabled, before debrief_time, already
  // sent today, no subscriptions -- and reminders must fire through every one
  // of them. Each test below deliberately picks a moment that hits one of
  // those early returns.

});

describe("tempmail sweep on tick", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM calendar_feeds").run();
    await env.DB.prepare("DELETE FROM debrief_state").run();
    await env.DB.prepare("DELETE FROM push_subscriptions").run();
    await env.DB.prepare("DELETE FROM records").run();
    // Disabled, so the tick takes its shortest path -- these tests are about
    // sweepTempmailOnTick's failure isolation, not about the debrief itself
    // (one test below re-enables it to prove the two compose correctly).
    await setDebriefState({ debrief_enabled: 0 });
    // A sibling describe block, not nested inside "/api/tick" above -- it
    // does not inherit that describe's own beforeEach, so vi.setSystemTime
    // needs fake timers turned on here too.
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Same failure-isolation shape as "still completes the tick, and still
  // records the heartbeat, when the feed throws" above: sweepTempmail is
  // opportunistic housekeeping (src/api/tick.js's sweepTempmailOnTick), and a
  // bug in it must never be able to stop the tick -- including the 9 AM push
  // this same tick is also responsible for -- or the heartbeat that proves a
  // pinger is alive.
  it("still completes the tick, and still records the heartbeat, when the sweep throws", async () => {
    const realPrepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (typeof sql === "string" && sql.includes("tm_addresses")) {
        throw new Error("simulated D1 failure during sweep");
      }
      return realPrepare(sql);
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await tick();

    expect(res.status).toBe(204);
    const row = await debriefStateRow();
    expect(row.last_tick_at).toBeTruthy();
    expect(errSpy).toHaveBeenCalledWith(
      "tempmail sweep failed during tick:", "simulated D1 failure during sweep",
    );
  });

  // Proves failure isolation composes with the rest of the tick's real job,
  // not just in isolation: a thrown sweep must not prevent the debrief send
  // from running when one is actually due. Mirrors "puts the rendered title
  // and body in the push payload" above (seedOverdueReminder + a real
  // subscription + a mocked push fetch is what gets composeDebrief to
  // produce something and handleTick to reach the send path).
  it("still sends the debrief when the sweep throws", async () => {
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_enabled: 1, debrief_time: "09:00", timezone: "America/New_York" });
    await seedOverdueReminder();
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();
    const realPrepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (typeof sql === "string" && sql.includes("tm_addresses")) {
        throw new Error("simulated D1 failure during sweep");
      }
      return realPrepare(sql);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    const res = await tick();

    expect(res.status).not.toBe(204);
    expect(res.status).not.toBe(500);
    expect(fetchSpy).toHaveBeenCalled();
    const row = await debriefStateRow();
    expect(row.last_result).toContain("sent");
  });
});

describe("reminders", () => {
  // Its own setup, because these tests are about a pass that runs on EVERY
  // tick regardless of the brief's state -- so they each pick a moment that
  // trips one of handleTick's four early 204 returns, and none of them can
  // share the /api/tick suite's assumptions about the clock.
  beforeAll(async () => {
    const { publicKey, privateJwk } = await generateVapidKeys();
    env.VAPID_PUBLIC_KEY = publicKey;
    env.VAPID_PRIVATE_KEY = JSON.stringify(privateJwk);
  });

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM debrief_state").run();
    await env.DB.prepare("DELETE FROM push_subscriptions").run();
    await env.DB.prepare("DELETE FROM records").run();
    await env.DB.prepare("DELETE FROM reminders_sent").run();
    await env.DB.prepare("DELETE FROM calendar_feeds").run();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  // Seeds a REMINDER -- the thing this suite is about. A reminder always
  // alerts at its own due moment, so `alerts` is left empty here and the zero
  // offset is added by src/brief/reminders.js.
  async function seedReminderEvent({ id = "r1", date, start, reminders = [] }) {
    await env.DB
      .prepare("INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?,?,?,?,?,?)")
      .bind(id, "reminder", 1000, "dev-a", 0, JSON.stringify({
        title: "Dentist", notes: "", due: date, at: start,
        repeat: null, alerts: reminders.filter((n) => n !== 0), completedAt: null, createdAt: 1000,
      }))
      .run();
  }

  async function subscribe() {
    const sub = await makeTestSubscription();
    await env.DB
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)")
      .bind("s1", sub.endpoint, sub.p256dh, sub.auth, 1000)
      .run();
    return sub;
  }

  async function sentKeys() {
    const { results } = await env.DB.prepare("SELECT key FROM reminders_sent").all();
    return results.map((r) => r.key);
  }

  it("fires on a tick that is BEFORE debrief_time and returns 204", async () => {
    // 08:00 EDT. The brief has not run and will not; the reminder must not
    // care. This is the early return that would swallow reminders entirely
    // if the waitUntil were hung off the wrong line.
    vi.setSystemTime(new Date("2026-08-12T12:00:00Z"));
    await setDebriefState({ debrief_time: "09:00" });
    await seedReminderEvent({ date: "2026-08-12", start: "08:00", reminders: [0] });
    const sub = await subscribe();

    let captured = null;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      captured = new Uint8Array(init.body);
      return new Response("", { status: 201 });
    }));

    const res = await tick();

    expect(res.status).toBe(204);
    expect(captured).not.toBeNull();
    const payload = await decryptPushBody(captured, sub);
    expect(payload.title).toBe("Dentist");
    expect(payload.body).toBe("now · 08:00");
    expect(await sentKeys()).toEqual(["r1|2026-08-12|0"]);
  });

  it("fires even when the morning brief is switched off entirely", async () => {
    // Turning off the 9 AM brief must not silently turn off every reminder
    // he has set -- they are separate features sharing a timer.
    vi.setSystemTime(new Date("2026-08-12T18:00:00Z")); // 14:00 EDT
    await setDebriefState({ debrief_enabled: 0 });
    await seedReminderEvent({ date: "2026-08-12", start: "14:00", reminders: [0] });
    await subscribe();

    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    await tick();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await sentKeys()).toEqual(["r1|2026-08-12|0"]);
  });

  it("fires on an afternoon tick after the brief has already gone out", async () => {
    vi.setSystemTime(new Date("2026-08-12T18:00:00Z")); // 14:00 EDT
    await setDebriefState({ last_sent_at: new Date("2026-08-12T13:00:00Z").getTime() });
    await seedReminderEvent({ date: "2026-08-12", start: "14:00", reminders: [0] });
    await subscribe();

    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    await tick();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does not send the same reminder twice across two ticks", async () => {
    vi.setSystemTime(new Date("2026-08-12T18:00:00Z"));
    await setDebriefState({ debrief_enabled: 0 });
    await seedReminderEvent({ date: "2026-08-12", start: "14:00", reminders: [0] });
    await subscribe();

    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    await tick();
    // A minute later, still inside the grace window -- which is exactly the
    // case reminders_sent exists for.
    vi.setSystemTime(new Date("2026-08-12T18:01:00Z"));
    await tick();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await sentKeys()).toEqual(["r1|2026-08-12|0"]);
  });

  it("records a stale reminder WITHOUT sending it", async () => {
    // Forty minutes late, as a pinger recovering from an outage would be.
    // "now" about something that started half an hour ago is worse than the
    // silence was -- but it still has to be recorded, or every subsequent
    // tick reconsiders it.
    vi.setSystemTime(new Date("2026-08-12T18:40:00Z"));
    await setDebriefState({ debrief_enabled: 0 });
    await seedReminderEvent({ date: "2026-08-12", start: "14:00", reminders: [0] });
    await subscribe();

    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    await tick();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await sentKeys()).toEqual(["r1|2026-08-12|0"]);
  });

  it("does not fire before the reminder is due", async () => {
    vi.setSystemTime(new Date("2026-08-12T12:00:00Z")); // 08:00 EDT
    await setDebriefState({ debrief_enabled: 0 });
    await seedReminderEvent({ date: "2026-08-12", start: "14:00", reminders: [0] });
    await subscribe();

    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    await tick();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await sentKeys()).toEqual([]);
  });

  it("still sends the morning brief when the reminder pass throws", async () => {
    // A bug in reminders must never cost him the 9 AM push -- the same rule
    // refreshStaleFeed follows.
    vi.setSystemTime(new Date("2026-08-12T13:05:00Z")); // 09:05 EDT
    await setDebriefState({ debrief_time: "09:00" });
    await seedOverdueReminder();
    // A record whose body is not JSON at all. loadRemindables skips it; the
    // point is that nothing downstream of it is disturbed either.
    await env.DB
      .prepare("INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?,?,?,?,?,?)")
      .bind("broken", "event", 1000, "dev-a", 0, "{not json")
      .run();
    const sub = await subscribe();

    let captured = null;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      captured = new Uint8Array(init.body);
      return new Response("", { status: 201 });
    }));

    const res = await tick();

    expect(res.status).not.toBe(204);
    const payload = await decryptPushBody(captured, sub);
    expect(payload.title).toBe("GM, Samuel");

    const row = await debriefStateRow();
    expect(row.last_result).toContain("sent");
  });

  it("marks a reminder handled when there is nowhere to send it", async () => {
    // Zero subscriptions is a STABLE state, not a transient failure -- the
    // same reasoning handleTick's own zero-subscriptions branch gives.
    // Retrying it 1,440 times a day cannot produce a different answer.
    vi.setSystemTime(new Date("2026-08-12T18:00:00Z"));
    await setDebriefState({ debrief_enabled: 0 });
    await seedReminderEvent({ date: "2026-08-12", start: "14:00", reminders: [0] });

    const fetchSpy = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    await tick();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await sentKeys()).toEqual(["r1|2026-08-12|0"]);
  });
});

describe("scheduled mail dispatch on tick", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM calendar_feeds").run();
    await env.DB.prepare("DELETE FROM debrief_state").run();
    await env.DB.prepare("DELETE FROM push_subscriptions").run();
    await env.DB.prepare("DELETE FROM mail_messages").run();
    await env.DB.prepare("DELETE FROM mail_threads").run();
    await env.DB.prepare("DELETE FROM mail_folders").run();
    await env.DB.prepare(
      "INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('sent','Sent',1,1,1)"
    ).run();
    // Disabled, same reasoning as the tempmail-sweep describe above: these
    // tests are about dispatchScheduledMailOnTick's own behavior, not the
    // debrief send it happens to share a timer with.
    await setDebriefState({ debrief_enabled: 0 });
    sendEmail.mockReset();
  });

  async function seedScheduled(id, scheduledAt) {
    await env.DB.prepare(
      "INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES (?, 's', 'sent', ?, 1, 1, 0, 1)"
    ).bind(`t-${id}`, `k-${id}`).run();
    await env.DB.prepare(
      `INSERT INTO mail_messages (id, thread_id, direction, from_addr, to_addrs, subject, text_body, status, scheduled_at, created_at)
       VALUES (?, ?, 'out', 'me@x.test', '["them@x.test"]', 's', 't', NULL, ?, 1)`
    ).bind(id, `t-${id}`, scheduledAt).run();
  }

  it("sends a scheduled message once its time has arrived", async () => {
    sendEmail.mockResolvedValue({ id: "rs_due" });
    await seedScheduled("m-due", Math.floor(Date.now() / 1000) - 10);

    await tick();

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const row = await env.DB.prepare("SELECT status, resend_id FROM mail_messages WHERE id = 'm-due'").first();
    expect(row.status).toBe("sent");
    expect(row.resend_id).toBe("rs_due");
  });

  it("leaves a message scheduled for the future untouched", async () => {
    await seedScheduled("m-future", Math.floor(Date.now() / 1000) + 3600);

    await tick();

    expect(sendEmail).not.toHaveBeenCalled();
    const row = await env.DB.prepare("SELECT status FROM mail_messages WHERE id = 'm-future'").first();
    expect(row.status).toBeNull();
  });

  // Same failure-isolation shape as the tempmail sweep and calendar refresh:
  // one message's send failure must not stop the rest of the tick, or a
  // second due message from still going out.
  it("keeps dispatching the rest when one scheduled send fails", async () => {
    sendEmail
      .mockRejectedValueOnce(new Error("simulated provider failure"))
      .mockResolvedValueOnce({ id: "rs_ok" });
    const due = Math.floor(Date.now() / 1000) - 10;
    await seedScheduled("m-bad", due);
    await seedScheduled("m-good", due);

    const res = await tick();

    expect(res.status).not.toBe(500);
    const rows = await env.DB.prepare("SELECT id, status FROM mail_messages ORDER BY id").all();
    const byId = Object.fromEntries(rows.results.map((r) => [r.id, r.status]));
    expect(byId["m-good"]).toBe("sent");
    expect(byId["m-bad"]).toBe("failed");
  });
});
