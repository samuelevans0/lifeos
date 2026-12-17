import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import worker from "../../src/index.js";
import { HOURLY_LIMIT, REPEAT_MS } from "../../src/api/wallet.js";
import { cardId } from "../../shared/wallet.js";

const ORIGIN = "https://os.test";

async function call(path, init = {}, testEnv = env) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, init), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

let cookie;
const app = (method, extra = {}) => call("/api/wallet/key", { method, headers: { origin: ORIGIN, cookie, ...extra } });
// As the phone sends it: no Origin, no cookie.
const pay = (key, fields = {}, testEnv) => call("/api/wallet", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ key, amount: "$12.50", merchant: "Publix", card: "Debit", ...fields }),
}, testEnv);
const connect = async () => (await (await app("POST")).json()).key;
const rows = async (type) => (await env.DB.prepare("SELECT * FROM records WHERE type = ? AND deleted = 0").bind(type).all()).results
  .map((r) => ({ ...r, body: JSON.parse(r.body) }));
const put = (id, type, body, at = 1000) => env.DB
  .prepare("INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?, ?, ?, 'd', 0, ?)")
  .bind(id, type, at, JSON.stringify(body)).run();
async function link(extra = {}, holding = {}) {
  await put("acct", "finance_holding", { kind: "bank", name: "Checking", balance: 100, ...holding });
  await put(await cardId("Debit"), "wallet_card", { name: "Debit", holding: "acct", ...extra });
}

beforeEach(async () => {
  for (const t of ["vault", "sessions", "records", "wallet_state", "wallet_seen", "debrief_state"]) await env.DB.prepare(`DELETE FROM ${t}`).run();
  const res = await call("/api/setup", {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ authToken: "a".repeat(64), kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });
  cookie = res.headers.get("set-cookie").split(";")[0];
});
afterEach(() => vi.useRealTimers());

describe("the key", () => {
  it("needs a session and the app's own origin to make, see or remove", async () => {
    for (const method of ["GET", "POST", "DELETE"]) {
      expect((await call("/api/wallet/key", { method, headers: { origin: ORIGIN } })).status).toBe(401);
    }
    expect((await app("POST", { origin: "https://evil.test" })).status).toBe(403);
  });

  it("is stored only as a hash and shown only once", async () => {
    const key = await connect();
    const row = await env.DB.prepare("SELECT * FROM wallet_state").first();
    expect(JSON.stringify(row)).not.toContain(key);
    expect(await (await app("GET")).json()).toEqual({ connected: true, createdAt: expect.any(Number), lastUsedAt: null });
  });

  it("stops working when replaced or disconnected", async () => {
    const old = await connect();
    const key = await connect();
    expect((await pay(old)).status).toBe(401);
    expect((await pay(key)).status).toBe(200);
    await app("DELETE");
    expect((await pay(key, { merchant: "Aldi" })).status).toBe(401);
  });
});

describe("POST /api/wallet", () => {
  it("refuses a missing, malformed or wrong key and writes nothing", async () => {
    await connect();
    for (const key of [undefined, "", "x", 5, "a".repeat(43), { $ne: 1 }]) expect((await pay(key)).status).toBe(401);
    for (const body of ["", "[]", "null", "{", "x".repeat(5000)]) expect((await call("/api/wallet", { method: "POST", body })).status).toBe(400);
    expect((await call("/api/wallet")).status).toBe(405);
    expect(await rows("wallet_tap")).toEqual([]);
    expect(await env.DB.prepare("SELECT count FROM wallet_state").first("count")).toBe(0);
  });

  it("refuses every key when none was ever made", async () => {
    expect((await pay("a".repeat(43))).status).toBe(401);
  });

  it("lowers the linked account, dated in the owner's timezone", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-17T03:30:00Z"), toFake: ["Date"] });
    await link();
    const res = await pay(await connect());
    expect(await res.text()).toBe("Logged $12.50 at Publix.");
    expect(await rows("finance_txn")).toMatchObject([{ body: { holding: "acct", kind: "withdraw", amount: 12.5, date: "2026-12-16", note: "Publix" } }]);
    expect(await rows("wallet_tap")).toEqual([]);
  });

  it("keeps a purchase on an unknown card for Finances to ask about", async () => {
    await pay(await connect());
    expect(await rows("wallet_tap")).toMatchObject([{ body: { card: "Debit", merchant: "Publix", amount: 12.5, currency: "USD", amountText: "$12.50" } }]);
  });

  it.each([
    ["no amount", { amount: "" }, {}], ["another currency", { amount: "12,50 €" }, {}], ["an account in another currency", {}, { currency: "EUR" }],
    ["an account that is now an investment", {}, { kind: "stock" }],
  ])("keeps a purchase with %s for Finances to ask about", async (_name, fields, holding) => {
    await link({}, holding);
    await pay(await connect(), fields);
    expect(await rows("finance_txn")).toEqual([]);
    expect(await rows("wallet_tap")).toHaveLength(1);
  });

  it("skips a card that is off and a zero charge", async () => {
    await link({ ignore: true });
    const key = await connect();
    expect((await pay(key)).status).toBe(200);
    expect((await pay(key, { card: "Other", amount: "$0.00" })).status).toBe(200);
    expect([...await rows("finance_txn"), ...await rows("wallet_tap")]).toEqual([]);
  });

  it("logs one purchase once when it is reported 15 times at the same moment", async () => {
    await link();
    const key = await connect();
    await Promise.all(Array.from({ length: 15 }, () => pay(key)));
    expect(await rows("finance_txn")).toHaveLength(1);
  });

  it("recognizes the same purchase when its amount is formatted differently", async () => {
    await link();
    const key = await connect();
    await pay(key, { amount: "$12.50" });
    await pay(key, { amount: "US$12.5" });
    expect(await rows("finance_txn")).toHaveLength(1);
  });

  it("logs the same purchase again after a minute", async () => {
    await link();
    const key = await connect();
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    await pay(key);
    vi.setSystemTime(Date.now() + REPEAT_MS + 1);
    await pay(key);
    expect(await rows("finance_txn")).toHaveLength(2);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM wallet_seen").first("n")).toBe(1);
  });

  it("lets no more than the hourly limit through, even in parallel", async () => {
    await link();
    const key = await connect();
    await env.DB.prepare("UPDATE wallet_state SET count = ?, window_start = ?").bind(HOURLY_LIMIT - 5, Date.now()).run();
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => pay(key, { amount: `$${i + 1}.00` })));
    expect(answers.filter((r) => r.status === 200)).toHaveLength(5);
    expect(answers.find((r) => r.status === 429).headers.get("retry-after")).toBeTruthy();
    expect(await rows("finance_txn")).toHaveLength(5);
    expect(await env.DB.prepare("SELECT count FROM wallet_state").first("count")).toBe(HOURLY_LIMIT);
  });

  it("sorts after every stored row, so a device ahead on the clock still pulls it", async () => {
    await put("ahead", "task", {}, Date.now() + 60000);
    await pay(await connect());
    const [tap] = await rows("wallet_tap");
    expect(tap.updated_at).toBeGreaterThan(Date.now() + 59000);
  });

  it("says so and logs nothing when the database fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...env, DB: { prepare() { throw new Error("down"); } } };
    const res = await pay("a".repeat(43), {}, broken);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Not logged. Add it in Finances.");
  });
});
