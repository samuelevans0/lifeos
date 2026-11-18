import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import worker from "../../src/index.js";
import { handlePrices, parseSymbols } from "../../src/api/prices.js";

const ORIGIN = "https://os.test";

function chart(meta) {
  return new Response(JSON.stringify({ chart: { result: [{ meta }], error: null } }), { status: 200 });
}

function stubFetch(table) {
  const calls = [];
  const fetchImpl = async (url) => {
    const symbol = decodeURIComponent(new URL(url).pathname.split("/").pop());
    calls.push(symbol);
    const entry = table[symbol];
    if (entry instanceof Error) throw entry;
    return entry ?? new Response(JSON.stringify({ chart: { result: null } }), { status: 404 });
  };
  return { fetchImpl, calls };
}

function memoryCache() {
  const map = new Map();
  return {
    match: async (req) => (map.has(req.url) ? new Response(map.get(req.url)) : undefined),
    put: async (req, res) => { map.set(req.url, await res.text()); },
  };
}

const call = (symbols, deps) =>
  handlePrices(new Request(`${ORIGIN}/api/prices`), env, new URL(`${ORIGIN}/api/prices?symbols=${encodeURIComponent(symbols)}`), deps)
    .then((res) => res.json());

describe("/api/prices", () => {
  it("is session-gated like every other API route", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${ORIGIN}/api/prices?symbols=AAPL`, { headers: { origin: ORIGIN } }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(401);
  });

  it("returns USD prices and reports unknown, non-USD and unreachable symbols separately", async () => {
    const { fetchImpl } = stubFetch({
      AAPL: chart({ regularMarketPrice: 351.91, currency: "USD", shortName: "Apple Inc.", regularMarketTime: 1794949201 }),
      "VWRL.L": chart({ regularMarketPrice: 133.15, currency: "GBP" }),
      "BTC-USD": new Error("network down"),
    });
    const body = await call("aapl,VWRL.L,BTC-USD,NOPE", { fetchImpl, cache: memoryCache() });
    expect(body.prices).toEqual({ AAPL: { price: 351.91, name: "Apple Inc.", asOf: 1794949201000 } });
    expect(body.errors).toEqual({ "VWRL.L": "not USD", "BTC-USD": "unavailable", NOPE: "not found" });
  });

  it("serves repeat requests from the cache without calling upstream", async () => {
    const cache = memoryCache();
    const first = stubFetch({ "GC=F": chart({ regularMarketPrice: 4000, currency: "USD" }) });
    await call("GC=F", { fetchImpl: first.fetchImpl, cache });
    const second = stubFetch({});
    const body = await call("GC=F", { fetchImpl: second.fetchImpl, cache });
    expect(second.calls).toEqual([]);
    expect(body.prices["GC=F"].price).toBe(4000);
  });

  it("does not cache failures", async () => {
    const cache = memoryCache();
    await call("AAPL", { fetchImpl: stubFetch({ AAPL: new Error("down") }).fetchImpl, cache });
    const retry = stubFetch({ AAPL: chart({ regularMarketPrice: 1, currency: "USD" }) });
    expect((await call("AAPL", { fetchImpl: retry.fetchImpl, cache })).prices.AAPL.price).toBe(1);
  });

  it("finds a coin Yahoo lists under a numbered id", async () => {
    const search = new Response(JSON.stringify({ quotes: [
      { symbol: "PDJT-USD", quoteType: "CRYPTOCURRENCY" },
      { symbol: "TRUMP35336-USD", quoteType: "CRYPTOCURRENCY" },
      { symbol: "TRUMP32835-USD", quoteType: "CRYPTOCURRENCY" },
    ] }), { status: 200 });
    const { fetchImpl, calls } = stubFetch({
      search,
      "TRUMP35336-USD": chart({ regularMarketPrice: 4.2, currency: "USD", shortName: "OFFICIAL TRUMP USD" }),
    });
    const body = await call("TRUMP-USD,AAPL", { fetchImpl, cache: memoryCache() });
    expect(body.prices["TRUMP-USD"]).toMatchObject({ price: 4.2, name: "OFFICIAL TRUMP USD" });
    expect(body.errors).toEqual({ AAPL: "not found" });
    expect(calls.filter((c) => c === "search")).toHaveLength(1);
  });

  it("rejects empty, oversized and malformed symbol lists", () => {
    expect(() => parseSymbols("")).toThrow("symbols required");
    expect(() => parseSymbols(Array.from({ length: 41 }, (_, i) => `S${i}`).join(","))).toThrow("too many symbols");
    expect(() => parseSymbols("AAPL,../x")).toThrow("invalid symbol");
    expect(parseSymbols("aapl, AAPL ,btc-usd")).toEqual(["AAPL", "BTC-USD"]);
  });
});
