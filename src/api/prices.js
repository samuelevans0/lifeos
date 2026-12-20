// GET /api/prices?symbols=AAPL,BTC-USD,GC=F -- latest USD prices for the
// Finances app. The server sees only ticker symbols, never holdings or
// quantities, so record bodies stay opaque here (spec 2.3a).
//
// Yahoo's chart endpoint covers stocks, crypto (BTC-USD) and metal futures
// (GC=F etc.) with one request per symbol. Each answer is kept in the edge
// cache for 15 minutes, so reopening the app does not hit Yahoo again;
// ?fresh=1 (the Refresh prices button) skips the cached copy.
//
// Metals are asked for by their futures symbols, but valued at the spot
// price from gold-api.com, falling back to the futures price if it fails.
import { json, HttpError } from "../lib/http.js";

const SYMBOL = /^[A-Z0-9^][A-Z0-9.=^-]{0,19}$/;
const MAX_SYMBOLS = 40;
const TTL_SECONDS = 15 * 60;

function cacheKey(symbol) {
  return new Request(`https://prices.samuelos.internal/v1/${encodeURIComponent(symbol)}`);
}

const YAHOO_HEADERS = { "user-agent": "Mozilla/5.0", accept: "application/json" };

// Yahoo lists coins whose ticker is shared by others under a numbered id
// (Daddy Tate is DADDY31830-USD; DADDY-USD is a different coin). Its search
// answers "DADDY" and "DADDY-USD" differently, so both are asked and merged,
// keeping the plain pair and numbered ids for that exact ticker, best first.
export async function searchCoins(ticker, fetchImpl = fetch) {
  const exact = new RegExp(`^${ticker}\\d*-USD$`);
  const lists = await Promise.all([ticker, `${ticker}-USD`].map(async (q) => {
    try {
      const res = await fetchImpl(
        `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0`,
        { headers: YAHOO_HEADERS },
      );
      return res.ok ? (await res.json())?.quotes ?? [] : [];
    } catch {
      return [];
    }
  }));
  const coins = new Map();
  for (const q of lists.flat()) {
    if (q?.quoteType !== "CRYPTOCURRENCY" || !exact.test(q.symbol) || coins.has(q.symbol)) continue;
    coins.set(q.symbol, String(q.shortname || q.longname || q.symbol).replace(/ USD$/, ""));
  }
  return [...coins].map(([symbol, name]) => ({ symbol, name }));
}

const SPOT = { "GC=F": "XAU", "SI=F": "XAG", "PL=F": "XPT", "PA=F": "XPD" };

async function fetchSpot(metal, fetchImpl) {
  try {
    const res = await fetchImpl(`https://api.gold-api.com/price/${metal}`);
    if (!res.ok) return null;
    const body = await res.json();
    if (body?.currency !== "USD" || !Number.isFinite(body.price) || body.price <= 0) return null;
    const asOf = Date.parse(body.updatedAt);
    return { price: body.price, name: `${body.name || metal} spot`, asOf: Number.isFinite(asOf) ? asOf : Date.now() };
  } catch {
    return null;
  }
}

export async function fetchQuote(symbol, { fetchImpl = fetch } = {}) {
  if (SPOT[symbol]) {
    const spot = await fetchSpot(SPOT[symbol], fetchImpl);
    if (spot) return spot;
  }
  const quote = await fetchChart(symbol, fetchImpl);
  if (quote.error !== "not found" || !/^[A-Z0-9]+-USD$/.test(symbol)) return quote;
  // A coin saved before ids were picked (TRUMP-USD) takes the top numbered
  // match for its ticker.
  const listed = (await searchCoins(symbol.slice(0, -4), fetchImpl)).find((c) => c.symbol !== symbol);
  return listed ? fetchChart(listed.symbol, fetchImpl) : quote;
}

async function fetchChart(symbol, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=5m`,
      { headers: YAHOO_HEADERS },
    );
  } catch {
    return { error: "unavailable" };
  }
  if (res.status === 404) return { error: "not found" };
  if (!res.ok) return { error: "unavailable" };
  let meta, chart;
  try { chart = (await res.json())?.chart?.result?.[0]; meta = chart?.meta; }
  catch { return { error: "unavailable" }; }
  if (!meta || !Number.isFinite(meta.regularMarketPrice)) return { error: "not found" };
  // USDEUR=X quotes euros per dollar to more places than EURUSD=X quotes
  // dollars per euro (KRWUSD=X is 0.0008, 6% off), so it is asked for and
  // turned into dollars per unit.
  const pair = /^USD([A-Z]{3})=X$/.exec(symbol);
  if (pair) {
    if (meta.currency !== pair[1] || meta.regularMarketPrice <= 0) return { error: "not found" };
    return {
      price: 1 / meta.regularMarketPrice,
      name: pair[1],
      asOf: Number.isFinite(meta.regularMarketTime) ? meta.regularMarketTime * 1000 : Date.now(),
    };
  }
  if (meta.currency && meta.currency !== "USD") return { error: "not USD" };
  const cutoff = Date.now() - 86400000;
  const closes = chart.indicators?.quote?.[0]?.close;
  const i = chart.timestamp?.findLastIndex((t, i) => (t + 300) * 1000 <= cutoff && Number.isFinite(closes?.[i]));
  return {
    ...(i >= 0 ? { dayPrice: closes[i] } : {}),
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
  const fresh = url.searchParams.get("fresh") === "1";
  const prices = {};
  const errors = {};
  await Promise.all(symbols.map(async (symbol) => {
    const key = cacheKey(symbol);
    const hit = cache && !fresh && await cache.match(key);
    const quote = hit ? await hit.json() : await fetchQuote(symbol, { fetchImpl });
    if (quote.error) { errors[symbol] = quote.error; return; }
    prices[symbol] = quote;
    if (!hit && cache) {
      await cache.put(key, Response.json(quote, { headers: { "cache-control": `max-age=${TTL_SECONDS}` } }));
    }
  }));
  return json({ prices, errors }, 200, { "cache-control": "no-store" });
}

// GET /api/coins?ticker=DADDY -- the coins Yahoo lists under that ticker, so
// the app can ask which one is meant. The plain pair is included when Yahoo
// prices it even if search left it out. Cached for a day.
const COIN_TICKER = /^[A-Z0-9]{1,12}$/;
const COINS_TTL_SECONDS = 24 * 60 * 60;

export async function handleCoins(request, env, url, { fetchImpl = fetch, cache = globalThis.caches?.default } = {}) {
  const ticker = String(url.searchParams.get("ticker") || "").trim().toUpperCase();
  if (!COIN_TICKER.test(ticker)) throw new HttpError(400, "invalid ticker");
  const key = new Request(`https://prices.samuelos.internal/coins/v1/${ticker}`);
  const hit = cache && await cache.match(key);
  if (hit) return json(await hit.json(), 200, { "cache-control": "no-store" });
  const [found, plain] = await Promise.all([searchCoins(ticker, fetchImpl), fetchChart(`${ticker}-USD`, fetchImpl)]);
  const coins = found.slice();
  if (!plain.error && !coins.some((c) => c.symbol === `${ticker}-USD`)) {
    coins.push({ symbol: `${ticker}-USD`, name: String(plain.name).replace(/ USD$/, "") });
  }
  const body = { coins: coins.map((c) => ({ id: c.symbol.slice(0, -4), name: c.name })) };
  if (cache && coins.length) {
    await cache.put(key, Response.json(body, { headers: { "cache-control": `max-age=${COINS_TTL_SECONDS}` } }));
  }
  return json(body, 200, { "cache-control": "no-store" });
}
