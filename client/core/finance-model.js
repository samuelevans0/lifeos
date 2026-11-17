// Finances: holdings entered by hand, valued with live prices where a
// market price exists (stocks, crypto, metals) and taken as typed where it
// does not (bank accounts, cash). Assets only, USD only.
//
// Daily snapshots are records too, keyed by local date, so the history
// syncs between devices and a day's last write wins.

const HOLDING_TYPE = "finance_holding";
const SNAPSHOT_TYPE = "finance_snapshot";
const MAX_AMOUNT = 1e12;
const GRAMS_PER_TROY_OZ = 31.1034768;

export const KINDS = {
  stock: { label: "Stocks", priced: true },
  crypto: { label: "Crypto", priced: true },
  metal: { label: "Metals", priced: true },
  bank: { label: "Bank accounts", priced: false },
  cash: { label: "Cash", priced: false },
};

export const METALS = {
  gold: { label: "Gold", symbol: "GC=F" },
  silver: { label: "Silver", symbol: "SI=F" },
  platinum: { label: "Platinum", symbol: "PL=F" },
  palladium: { label: "Palladium", symbol: "PA=F" },
};

export class FinanceValidationError extends Error {}

function fromRow(row) {
  return { id: row.id, updatedAt: row.updated_at, ...row.body };
}

function cleanText(value, max, message) {
  const text = String(value ?? "").trim();
  if (text.length > max) throw new FinanceValidationError(message);
  return text;
}

function cleanAmount(value, label, { optional = false } = {}) {
  if (value === "" || value === null || value === undefined) {
    if (optional) return null;
    throw new FinanceValidationError(`Enter ${label}.`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > MAX_AMOUNT) {
    throw new FinanceValidationError(`${label[0].toUpperCase()}${label.slice(1)} must be a positive number.`);
  }
  return number;
}

function cleanSymbol(value) {
  const symbol = String(value ?? "").trim().toUpperCase().replace(/^\$/, "");
  if (!symbol) throw new FinanceValidationError("Enter a ticker symbol.");
  if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(symbol)) throw new FinanceValidationError("That ticker doesn't look right.");
  return symbol;
}

export function normaliseHolding(fields = {}, existing = {}) {
  const merged = { ...existing, ...fields };
  const kind = merged.kind;
  if (!KINDS[kind]) throw new FinanceValidationError("Pick a type.");
  const name = cleanText(merged.name, 80, "Names can be up to 80 characters.");
  const body = {
    kind,
    name,
    liquid: merged.liquid === undefined ? true : !!merged.liquid,
    addedAt: Number.isFinite(existing.addedAt) ? existing.addedAt : Date.now(),
  };
  if (kind === "stock" || kind === "crypto") {
    body.symbol = cleanSymbol(merged.symbol);
    body.quantity = cleanAmount(merged.quantity, kind === "stock" ? "the number of shares" : "the amount");
    body.manualPrice = cleanAmount(merged.manualPrice, "the price", { optional: true });
  } else if (kind === "metal") {
    if (!METALS[merged.metal]) throw new FinanceValidationError("Pick a metal.");
    body.metal = merged.metal;
    body.unit = merged.unit === "g" ? "g" : "oz";
    body.quantity = cleanAmount(merged.quantity, "the weight");
    body.manualPrice = cleanAmount(merged.manualPrice, "the price", { optional: true });
  } else {
    body.balance = cleanAmount(merged.balance, "the balance");
    if (kind === "bank" && !name) throw new FinanceValidationError("Name the account.");
  }
  return body;
}

// The symbol the price endpoint is asked for, or null when the holding has
// no market price.
export function priceSymbol(holding) {
  if (holding.kind === "stock") return holding.symbol;
  if (holding.kind === "crypto") return `${holding.symbol}-USD`;
  if (holding.kind === "metal") return METALS[holding.metal]?.symbol ?? null;
  return null;
}

export function displayName(holding) {
  if (holding.name) return holding.name;
  if (holding.kind === "metal") return METALS[holding.metal]?.label ?? "Metal";
  if (holding.kind === "cash") return "Cash";
  return holding.symbol || "Holding";
}

// prices: { [symbol]: { price, asOf, stale? } }. Metal futures quote USD per
// troy ounce; gram holdings are converted.
export function valueHolding(holding, prices = {}) {
  if (!KINDS[holding.kind]?.priced) {
    return { value: holding.balance ?? 0, unitPrice: null, source: "entered" };
  }
  const ounces = holding.kind === "metal" && holding.unit === "g"
    ? holding.quantity / GRAMS_PER_TROY_OZ
    : holding.quantity;
  if (Number.isFinite(holding.manualPrice)) {
    return { value: ounces * holding.manualPrice, unitPrice: holding.manualPrice, source: "manual" };
  }
  const quote = prices[priceSymbol(holding)];
  if (!quote || !Number.isFinite(quote.price)) return { value: null, unitPrice: null, source: "missing" };
  return {
    value: ounces * quote.price,
    unitPrice: quote.price,
    source: quote.stale ? "stale" : "live",
    asOf: quote.asOf,
  };
}

const cents = (n) => Math.round(n * 100) / 100;

export function totals(holdings, prices = {}) {
  let net = 0;
  let liquid = 0;
  let missing = 0;
  let stale = 0;
  for (const holding of holdings) {
    const { value, source } = valueHolding(holding, prices);
    if (value === null) { missing += 1; continue; }
    if (source === "stale") stale += 1;
    net += value;
    if (holding.liquid) liquid += value;
  }
  return { net: cents(net), liquid: cents(liquid), missing, stale };
}

export function localDate(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function createFinanceModel(store, { now = () => Date.now() } = {}) {
  async function holdings() {
    return (await store.list(HOLDING_TYPE))
      .map(fromRow)
      .sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
  }

  return {
    holdings,

    async add(fields) {
      const id = crypto.randomUUID();
      await store.put(HOLDING_TYPE, id, normaliseHolding(fields));
      return id;
    },

    async update(id, fields) {
      const row = await store.get(id);
      if (!row || row.type !== HOLDING_TYPE) return undefined;
      await store.put(HOLDING_TYPE, id, normaliseHolding(fields, row.body));
      return id;
    },

    remove: (id) => store.remove(id),

    async snapshots() {
      return (await store.list(SNAPSHOT_TYPE))
        .map(fromRow)
        .filter((s) => typeof s.date === "string" && Number.isFinite(s.net))
        .sort((a, b) => a.date.localeCompare(b.date));
    },

    // Records today's totals. Skipped when a holding has no price at all, so
    // a failed lookup never draws a false drop in the history, and when the
    // numbers have not changed, so opening the app does not churn sync.
    async recordSnapshot({ net, liquid, missing }) {
      if (missing) return false;
      const date = localDate(now());
      const id = `finance-snapshot-${date}`;
      const existing = await store.get(id);
      if (existing?.body?.net === net && existing?.body?.liquid === liquid) return false;
      await store.put(SNAPSHOT_TYPE, id, { date, net, liquid });
      return true;
    },
  };
}
