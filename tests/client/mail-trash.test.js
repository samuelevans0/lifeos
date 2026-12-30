import { afterEach, expect, it, vi } from "vitest";
import { clearCachedInboxes, getCachedInbox, saveCachedInbox } from "../../client/ui/mail-cache.js";
import { trashThreads, withoutTrashed } from "../../client/ui/mail-trash.js";

afterEach(() => { clearCachedInboxes(); vi.useRealTimers(); vi.restoreAllMocks(); });

const gmail = (id) => ({ id, native: false, accountId: "g1" });
const native = (id) => ({ id, native: true, accountId: null });

it("hides mail at once and keeps it hidden from lists requested before the move finished", async () => {
  vi.useFakeTimers();
  saveCachedInbox("all", [gmail("a"), gmail("b"), native("a")]);
  const before = Date.now();
  let finish;
  const done = trashThreads(() => new Promise((resolve) => { finish = resolve; }), [gmail("a")]);
  expect(getCachedInbox("all")).toMatchObject([gmail("b"), native("a")]);
  expect(withoutTrashed([gmail("a"), gmail("b"), native("a")], Date.now())).toEqual([gmail("b"), native("a")]);
  finish(Response.json({ ok: true }));
  expect(await done).toEqual([]);
  expect(withoutTrashed([gmail("a")], before)).toEqual([]);
  vi.advanceTimersByTime(60_000);
  // Put back into the inbox later, it shows again.
  expect(withoutTrashed([gmail("a")], Date.now())).toEqual([gmail("a")]);
});

it("never sends the request that can delete forever, and outlives a closed page", async () => {
  const fetchImpl = vi.fn(async () => Response.json({ ok: true }));
  await trashThreads(fetchImpl, [native("n 1"), gmail("c")]);
  expect(fetchImpl.mock.calls.map(([path, init]) => [path, init.method, JSON.parse(init.body), init.keepalive])).toEqual([
    ["/api/mail/threads/n%201", "PATCH", { folderId: "trash" }, true],
    ["/api/mail/accounts/g1/action", "POST", { threadId: "c", action: "trash" }, true],
  ]);
});

it("retries a brief failure without giving the mail back", async () => {
  vi.useFakeTimers();
  const fetchImpl = vi.fn(async () => Response.json({ ok: true }))
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response("", { status: 503 }));
  const done = trashThreads(fetchImpl, [gmail("d")]);
  await vi.runAllTimersAsync();
  expect(await done).toEqual([]);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it("reports only the mail that could not be moved and lets lists show it again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fetchImpl = vi.fn(async (_path, init) => new Response("{}", { status: init.body.includes('"e"') ? 409 : 200 }));
  expect(await trashThreads(fetchImpl, [gmail("e"), gmail("f")])).toEqual([gmail("e")]);
  expect(withoutTrashed([gmail("e"), gmail("f")], Date.now())).toEqual([gmail("e")]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
