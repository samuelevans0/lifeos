import { expect, it, vi } from "vitest";
import { cachedDirectory, saveDirectory, clearCachedInboxes } from "../../client/ui/mail-cache.js";

it("stores only display data, expires it and clears it with mail previews", () => {
  const store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key,value), removeItem: key => store.delete(key),
  });
  vi.useFakeTimers();
  try {
    saveDirectory("accounts", [{id:"a",provider:"gmail",email:"alex@example.test",token:"secret"}]);
    saveDirectory("browse:a", [{id:"x",name:"Receipts",body:"secret"}]);
    expect([...store.values()].join("")).not.toContain("secret");
    expect(cachedDirectory("browse:a")).toEqual([{id:"x",name:"Receipts"}]);
    expect(cachedDirectory("browse:b")).toEqual([]);
    vi.advanceTimersByTime(8 * 86400000);
    expect(cachedDirectory("accounts")).toEqual([]);
    saveDirectory("personal", [{id:"archive",name:"Archive"}]);
    clearCachedInboxes();
    expect(store.size).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
