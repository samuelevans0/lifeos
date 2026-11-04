import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";

const ORIGIN = "https://os.test";
const TOKEN = "a".repeat(64);

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body) headers.set("content-type", "application/json");
  if (!headers.has("origin")) headers.set("origin", ORIGIN);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const cookieFrom = (res) => (res.headers.get("set-cookie") || "").split(";")[0];
const setup = () =>
  call("/api/setup", {
    method: "POST",
    body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });

// Matches the brief's helper shape exactly: { id, type: "task", updated_at,
// device_id: "dev-a", deleted: 0, body: '{"t":1}' }, with per-call overrides.
const row = (id, updatedAt, extra = {}) => ({
  id,
  type: "task",
  updated_at: updatedAt,
  device_id: "dev-a",
  deleted: 0,
  body: '{"t":1}',
  ...extra,
});

const push = (cookie, rows, extraHeaders = {}) =>
  call("/api/sync", {
    method: "POST",
    headers: { cookie, ...extraHeaders },
    body: JSON.stringify({ rows }),
  });

const pull = (cookie, qs = "since=0") => call(`/api/sync?${qs}`, { headers: { cookie } });

describe("sync", () => {
  let cookie;

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM vault").run();
    await env.DB.prepare("DELETE FROM sessions").run();
    await env.DB.prepare("DELETE FROM records").run();
    cookie = cookieFrom(await setup());
  });

  describe("session gate", () => {
    it("401s GET /api/sync without a session", async () => {
      expect((await call("/api/sync?since=0")).status).toBe(401);
    });

    it("401s POST /api/sync without a session", async () => {
      const res = await call("/api/sync", { method: "POST", body: JSON.stringify({ rows: [] }) });
      expect(res.status).toBe(401);
    });
  });

  it("stores a row and reads it back with body intact", async () => {
    await push(cookie, [row("r1", 1000)]);

    const res = await pull(cookie);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]).toEqual(row("r1", 1000));
  });

  it("since is exclusive: a row exactly at the watermark is not returned, one after it is", async () => {
    await push(cookie, [row("r1", 1000)]);

    const atWatermark = await (await pull(cookie, "since=1000")).json();
    expect(atWatermark.rows).toHaveLength(0);

    const beforeWatermark = await (await pull(cookie, "since=999")).json();
    expect(beforeWatermark.rows).toHaveLength(1);
  });

  it("a tombstone round-trips", async () => {
    await push(cookie, [row("r1", 1000, { deleted: 1 })]);

    const data = await (await pull(cookie)).json();
    expect(data.rows[0].deleted).toBe(1);
  });

  it("a newer write is applied", async () => {
    await push(cookie, [row("r1", 1000, { body: '{"v":1}' })]);
    const res = await push(cookie, [row("r1", 2000, { body: '{"v":2}' })]);

    const applyResult = await res.json();
    expect(applyResult.applied).toBe(1);
    expect(applyResult.rejected).toEqual([]);

    const data = await (await pull(cookie)).json();
    expect(data.rows[0].updated_at).toBe(2000);
    expect(data.rows[0].body).toBe('{"v":2}');
  });

  it("an older write is REJECTED and the winner is reported as { id, updated_at }", async () => {
    await push(cookie, [row("r1", 2000, { body: '{"v":2}' })]);
    const res = await push(cookie, [row("r1", 1000, { body: '{"v":1}' })]);

    const applyResult = await res.json();
    expect(applyResult.applied).toBe(0);
    expect(applyResult.rejected).toEqual([{ id: "r1", updated_at: 2000 }]);

    // The rejected write must not have overwritten the stored winner.
    const data = await (await pull(cookie)).json();
    expect(data.rows[0].body).toBe('{"v":2}');
  });

  it("an exact timestamp tie resolves to the lower device_id (incoming dev-a beats stored dev-b)", async () => {
    await push(cookie, [row("r1", 1000, { device_id: "dev-b", body: '{"v":"b"}' })]);
    const res = await push(cookie, [row("r1", 1000, { device_id: "dev-a", body: '{"v":"a"}' })]);

    const applyResult = await res.json();
    expect(applyResult.applied).toBe(1);
    expect(applyResult.rejected).toEqual([]);

    const data = await (await pull(cookie)).json();
    expect(data.rows[0].device_id).toBe("dev-a");
    expect(data.rows[0].body).toBe('{"v":"a"}');
  });

  // This exercises the CHUNK-bounded batch path end-to-end for a batch large
  // enough to exceed D1's real 100-parameter ceiling if sent as one
  // unchunked IN-clause / INSERT batch. It does NOT prove chunking is
  // necessary: the local D1 shim used by these tests does not enforce that
  // cap, so this test would stay green even with CHUNK removed. The cap is
  // real only in production; see the comment on CHUNK in src/db/records.js.
  it("a 250-row batch succeeds (exercises the CHUNK-bounded batch path)", async () => {
    const rows = Array.from({ length: 250 }, (_, i) => row(`r${i}`, 1000 + i));
    const res = await push(cookie, rows);

    expect(res.status).toBe(200);
    const applyResult = await res.json();
    expect(applyResult.applied).toBe(250);
    expect(applyResult.rejected).toEqual([]);

    const data = await (await pull(cookie, "since=0&limit=500")).json();
    expect(data.rows).toHaveLength(250);
  });

  it("paginates: 120 rows at limit=100 gives a 100-row first page (more:true) and a 20-row second page (more:false)", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => row(`r${i}`, 1000 + i));
    await push(cookie, rows);

    const page1 = await (await pull(cookie, "since=0&limit=100")).json();
    expect(page1.rows).toHaveLength(100);
    expect(page1.more).toBe(true);

    const lastSeen = page1.rows[page1.rows.length - 1].updated_at;
    const page2 = await (await pull(cookie, `since=${lastSeen}&limit=100`)).json();
    expect(page2.rows).toHaveLength(20);
    expect(page2.more).toBe(false);
  });

  // Review finding (final whole-branch review, item 2 -- CRITICAL): the
  // pre-fix cursor was the bare updated_at of the last row on a page.
  // Whenever more rows share that exact timestamp than fit under `limit`,
  // advancing to that bare timestamp silently drops every one of them --
  // permanently, since a page 2 request of "since=<tie>" excludes anything
  // AT that timestamp too, tied row or not. This pins the real SQL fix
  // (since(), src/db/records.js) against actual D1, not just the client's
  // mock: 150 rows all sharing one updated_at, paginated at limit=100 using
  // the compound (since, sinceId) cursor, must still deliver all 150 with
  // no gaps and no duplicates.
  it("a compound (since, sinceId) cursor does not drop rows tied at one updated_at across a page boundary", async () => {
    const TIE = 5000;
    const rows = Array.from({ length: 150 }, (_, i) => row(`t${String(i).padStart(3, "0")}`, TIE));
    await push(cookie, rows);

    const page1 = await (await pull(cookie, `since=0&limit=100`)).json();
    expect(page1.rows).toHaveLength(100);
    expect(page1.more).toBe(true);
    expect(page1.rows.every((r) => r.updated_at === TIE)).toBe(true);

    const lastId = page1.rows[page1.rows.length - 1].id;
    const page2 = await (await pull(cookie, `since=${TIE}&sinceId=${lastId}&limit=100`)).json();
    expect(page2.rows).toHaveLength(50);
    expect(page2.more).toBe(false);

    const allIds = new Set([...page1.rows, ...page2.rows].map((r) => r.id));
    expect(allIds.size).toBe(150); // every row arrived exactly once, none skipped

    // The old bare-timestamp cursor, for contrast: "since=5000" with no
    // sinceId excludes every tied row, including the 50 the compound
    // cursor above correctly returns.
    const staleShape = await (await pull(cookie, `since=${TIE}&limit=100`)).json();
    expect(staleShape.rows).toHaveLength(0);
  });

  it("400s a row missing a required field, and applies none of the batch", async () => {
    const bad = row("r1", 1000);
    delete bad.type;
    const res = await push(cookie, [row("r0", 900), bad]);

    expect(res.status).toBe(400);

    // Validate-before-write: the valid row in the same batch must NOT have
    // been applied either.
    const data = await (await pull(cookie)).json();
    expect(data.rows).toHaveLength(0);
  });

  it("403s a cross-origin POST, and applies nothing", async () => {
    const res = await push(cookie, [row("r1", 1000)], { origin: "https://evil.test" });
    expect(res.status).toBe(403);

    const data = await (await pull(cookie)).json();
    expect(data.rows).toHaveLength(0);
  });

  it("never parses body: a value that is not valid JSON round-trips verbatim with a 200", async () => {
    await push(cookie, [row("r1", 1000, { body: "not valid json at all" })]);

    const res = await pull(cookie);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.rows[0].body).toBe("not valid json at all");
  });

  it("honors an explicit limit=0 instead of silently defaulting to 200", async () => {
    await push(cookie, [row("r1", 1000)]);

    const data = await (await pull(cookie, "since=0&limit=0")).json();
    expect(data.rows).toHaveLength(0);
    expect(data.more).toBe(true);
  });

  // Review finding: fetchExisting runs ONCE against the pre-batch stored
  // rows, so two rows sharing an id in the same POST body were previously
  // never compared against EACH OTHER -- only each against the same stale
  // snapshot. Both could pass incomingWins independently, and db.batch()
  // would then apply them in array order, so whichever was simply LAST in
  // the array silently won regardless of updated_at. These four tests pin
  // the fix: batch-mates sharing an id must be folded down to one winner
  // by the same incomingWins rule the DB path uses, independent of order.
  describe("intra-batch duplicate ids", () => {
    it("keeps the newer value when the older row comes LAST in the batch", async () => {
      // This is the exact shape that broke: [newer, older]. The old
      // db.batch()-order bug would have let the older, later array entry
      // win and silently persist.
      const res = await push(cookie, [
        row("r1", 200, { body: '{"v":"new"}' }),
        row("r1", 100, { body: '{"v":"old"}' }),
      ]);
      expect(res.status).toBe(200);

      const data = await (await pull(cookie)).json();
      expect(data.rows).toHaveLength(1);
      expect(data.rows[0].updated_at).toBe(200);
      expect(data.rows[0].body).toBe('{"v":"new"}');
    });

    it("keeps the newer value when the older row comes FIRST in the batch (order-independence)", async () => {
      const res = await push(cookie, [
        row("r1", 100, { body: '{"v":"old"}' }),
        row("r1", 200, { body: '{"v":"new"}' }),
      ]);
      expect(res.status).toBe(200);

      const data = await (await pull(cookie)).json();
      expect(data.rows).toHaveLength(1);
      expect(data.rows[0].updated_at).toBe(200);
      expect(data.rows[0].body).toBe('{"v":"new"}');
    });

    it("resolves an exact updated_at tie between two batch-mates by the lower device_id, same as the DB path", async () => {
      const res = await push(cookie, [
        row("r1", 1000, { device_id: "dev-b", body: '{"v":"b"}' }),
        row("r1", 1000, { device_id: "dev-a", body: '{"v":"a"}' }),
      ]);
      expect(res.status).toBe(200);

      const data = await (await pull(cookie)).json();
      expect(data.rows).toHaveLength(1);
      expect(data.rows[0].device_id).toBe("dev-a");
      expect(data.rows[0].body).toBe('{"v":"a"}');
    });

    it("reports the discarded batch-mate in rejected, same shape as a DB loser", async () => {
      const res = await push(cookie, [
        row("r1", 100, { body: '{"v":"old"}' }),
        row("r1", 200, { body: '{"v":"new"}' }),
      ]);

      const applyResult = await res.json();
      expect(applyResult.applied).toBe(1);
      expect(applyResult.rejected).toEqual([{ id: "r1", updated_at: 200 }]);
    });
  });
});
