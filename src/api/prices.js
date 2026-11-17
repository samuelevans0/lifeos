// GET /api/prices?symbols=AAPL,BTC-USD,GC=F -- latest USD prices for the
// Finances app. The server sees only ticker symbols, never holdings or
// quantities, so record bodies stay opaque here (spec 2.3a).
//
// Yahoo's chart endpoint covers stocks, crypto (BTC-USD) and metal futures
// (GC=F etc.) with one request per symbol. Each answer is kept in the edge
// cache for 15 minutes, so reopening the app does not hit Yahoo again.
import { json, HttpError } from "../lib/http.js";

const SYMBOL = /^[A-Z0-9^][A-Z0-9.=^-]{0,19}$/;
const MAX_SYMBOLS = 40;
const TTL_SECONDS = 15 * 60;

function cacheKey(symbol) {
  return new Request(`https://prices.samuelos.internal/v1/${encodeURIComponent(symbol)}`);
}

export async function fetchQuote(symbol, { fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`,
      { headers: { "user-agent": "Mozilla/5.0", accept: "application/json" } },
    );
  } catch {
    return { error: "unavailable" };
  }
  if (res.status === 404) return { error: "not found" };
  if (!res.ok) return { error: "unavailable" };
  let meta;
  try { meta = (await res.json())?.chart?.result?.[0]?.meta; }
  catch { return { error: "unavailable" }; }
  if (!meta || !Number.isFinite(meta.regularMarketPrice)) return { error: "not found" };
  if (meta.currency && meta.currency !== "USD") return { error: "not USD" };
  return {
    price: meta.regularMarketPrice,
    name: meta.shortName || meta.longName || symbol,
    asOf: Number.isFinite(meta.regularMarketTime) ? meta.regularMarketTime * 1000 : Date.now(),
  };
}

export function parseSymbols(raw) {
  const symbols = [...new Set(String(raw || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (!symbols.length) throw new HttpError(400, "symbols required");
  if (symbols.length > MAX_SYMBOLS) throw new HttpError(400, "too many symbols");
  if (symbols.some((s) => !SYMBOL.test(s))) throw new HttpError(400, "invalid symbol");
  return symbols;
}

export async function handlePrices(request, env, url, { fetchImpl = fetch, cache = globalThis.caches?.default } = {}) {
  const symbols = parseSymbols(url.searchParams.get("symbols"));
  const prices = {};
  const errors = {};
  await Promise.all(symbols.map(async (symbol) => {
    const key = cacheKey(symbol);
    const hit = cache && await cache.match(key);
    const quote = hit ? await hit.json() : await fetchQuote(symbol, { fetchImpl });
    if (quote.error) { errors[symbol] = quote.error; return; }
    prices[symbol] = quote;
    if (!hit && cache) {
      await cache.put(key, Response.json(quote, { headers: { "cache-control": `max-age=${TTL_SECONDS}` } }));
    }
  }));
  return json({ prices, errors }, 200, { "cache-control": "no-store" });
}
