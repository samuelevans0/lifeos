import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { it, expect } from "vitest";
import worker from "../../src/index.js";

const origin = "https://os.test";
const guestOrigin = "https://wintershroud.github.io";
const host = "/api/habit-share";
const guest = "/habit-share/guest";
const summary = { day: "2026-12-19", done: 3, total: 8, streak: 4, privateNote: "do not share" };

async function call(path, { method = "POST", from = origin, data, cookie } = {}) {
  const ctx = createExecutionContext();
  const headers = { origin: from, "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const result = await worker.fetch(new Request(origin + path, { method, headers, body: JSON.stringify(data) }), env, ctx);
  await waitOnExecutionContext(ctx);
  return result;
}

it("isolates summaries, accepts an invite once, and revokes access from either side", async () => {
  expect((await call(host, { method: "GET" })).status).toBe(401);
  const setup = await call("/api/setup", { data: { authToken: "a".repeat(64), kdfSalt: "cafebabe", kdfIterations: 600000 } });
  expect(setup.status).toBe(200);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const owner = (data, method = "POST") => call(host, { method, cookie, data });
  const invite = async () => (await (await owner({ action: "invite", name: "Andrew" })).json()).code;
  const peer = (key, data, from = guestOrigin) => call(guest, { from, data: { key, ...data } });
  const key = "X".repeat(43), other = "Y".repeat(43);
  const code = await invite();
  expect((await peer(key, { action: "join", code }, "https://other.example")).status).toBe(403);
  const outcomes = await Promise.all([key, other].map(async (k) => [k, (await peer(k, { action: "join", code })).status]));
  expect(outcomes.map(([, status]) => status).sort()).toEqual([200, 404]);
  const joined = outcomes.find(([, status]) => status === 200)[0];
  expect((await owner({ action: "progress", summary })).status).toBe(200);
  const exchange = await peer(joined, { action: "exchange", summary });
  expect(exchange.headers.get("access-control-allow-origin")).toBe(guestOrigin);
  expect(await exchange.json()).toEqual({ summary: { day: summary.day, done: 3, total: 8, streak: 4 }, saved: true });
  const quickWrites = await Promise.all(Array.from({ length: 12 }, () => peer(joined, { action: "exchange", summary: { ...summary, done: 4 } })));
  for (const response of quickWrites) expect((await response.json()).saved).toBe(false);
  const [row] = await (await owner(undefined, "GET")).json();
  expect(row).toEqual({ id: expect.any(String), name: "Andrew", connected: 1, summary: { day: summary.day, done: 3, total: 8, streak: 4 } });
  await owner({ id: row.id }, "DELETE");
  expect((await peer(joined, { action: "exchange" })).status).toBe(404);
  const nextCode = await invite();
  expect((await peer(key, { action: "join", code: nextCode })).status).toBe(200);
  expect((await peer(key, { action: "leave" })).status).toBe(200);
  expect(await (await owner(undefined, "GET")).json()).toEqual([]);
});
