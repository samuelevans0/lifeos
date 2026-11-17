// Finances: holdings entered by hand, valued with live prices where a
// market price exists (stocks, crypto, metals) and taken as typed where it
// does not (bank accounts, cash). Assets only, USD only.
//
// Bank accounts and cash are liquid; everything else counts as assets.
//
// Transactions are records of their own. A holding stores its starting
// balance or quantity and the current figure is that plus its transactions,
// so two devices adding entries offline both survive sync; a stored running
// balance would lose one of them under last-write-wins.
//
// Daily snapshots are records too, keyed by local date, so the history
// syncs between devices and a day's last write wins.

const HOLDING_TYPE = "finance_holding";
const SNAPSHOT_TYPE = "finance_snapshot";
const TXN_TYPE = "finance_txn";
const RECURRING_TYPE = "finance_recurring";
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

export const TXN_KINDS = {
  deposit: { label: "Deposit", liquid: true, sign: 1 },
  withdraw: { label: "Withdrawal", liquid: true, sign: -1 },
  transfer: { label: "Transfer", liquid: true, sign: -1 },
  buy: { label: "Buy", liquid: false, sign: 1 },
  sell: { label: "Sell", liquid: false, sign: -1 },
};

export const EVERY = { week: "Weekly", month: "Monthly", year: "Yearly" };

export const isLiquid = (holding) => holding.kind === "bank" || holding.kind === "cash";
const amountField = (holding) => (isLiquid(holding) ? "balance" : "quantity");
const tidy = (n) => Math.round(n * 1e8) / 1e8;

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
  let assets = 0;
  let missing = 0;
  let stale = 0;
  for (const holding of holdings) {
    const { value, source } = valueHolding(holding, prices);
    if (value === null) { missing += 1; continue; }
    if (source === "stale") stale += 1;
    net += value;
    if (isLiquid(holding)) liquid += value;
    else assets += value;
  }
  return { net: cents(net), liquid: cents(liquid), assets: cents(assets), missing, stale };
}

function cleanDate(value) {
  const text = String(value ?? "");
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const d = match && new Date(+match[1], +match[2] - 1, +match[3]);
  if (!d || d.getMonth() !== +match[2] - 1) throw new FinanceValidationError("Pick a date.");
  return text;
}

function cleanPositive(value, label) {
  const amount = cleanAmount(value, label);
  if (amount === 0) throw new FinanceValidationError("Enter more than zero.");
  return amount;
}

// byId: Map of raw holdings. Deposits, withdrawals and transfers belong to
// bank accounts and cash; buys and sells change only a priced holding's
// quantity, and the money side is left to Samuel.
export function normaliseTransaction(fields, byId, existing = {}) {
  const merged = { ...existing, ...fields };
  const kind = TXN_KINDS[merged.kind];
  if (!kind) throw new FinanceValidationError("Pick a type.");
  const from = byId.get(merged.holding);
  if (!from) throw new FinanceValidationError(kind.liquid ? "Pick an account." : "Pick a holding.");
  if (isLiquid(from) !== kind.liquid) {
    throw new FinanceValidationError(kind.liquid
      ? "Deposits, withdrawals and transfers are for bank accounts and cash."
      : "Buys and sells are for stocks, crypto and metals.");
  }
  const body = {
    holding: from.id,
    kind: merged.kind,
    amount: cleanPositive(merged.amount, kind.liquid ? "the amount" : "the quantity"),
    date: cleanDate(merged.date),
    note: cleanText(merged.note, 80, "Notes can be up to 80 characters."),
    addedAt: Number.isFinite(existing.addedAt) ? existing.addedAt : Date.now(),
  };
  if (merged.kind === "transfer") {
    const to = byId.get(merged.to);
    if (!to || !isLiquid(to)) throw new FinanceValidationError("Pick where the money goes.");
    if (to.id === from.id) throw new FinanceValidationError("Pick a different account to move it to.");
    body.to = to.id;
  }
  return body;
}

function txnDeltas(txn) {
  const out = [[txn.holding, TXN_KINDS[txn.kind].sign * txn.amount]];
  if (txn.kind === "transfer") out.push([txn.to, txn.amount]);
  return out;
}

function sumsById(txns) {
  const sums = new Map();
  for (const txn of txns) {
    for (const [id, delta] of txnDeltas(txn)) sums.set(id, (sums.get(id) ?? 0) + delta);
  }
  return sums;
}

// Current balances and quantities: each holding's starting figure plus its
// transactions.
export function applyTransactions(holdings, txns) {
  const sums = sumsById(txns);
  return holdings.map((holding) => {
    const delta = sums.get(holding.id);
    if (!delta) return holding;
    const key = amountField(holding);
    return { ...holding, [key]: tidy((holding[key] ?? 0) + delta) };
  });
}

export function normaliseRecurring(fields, byId, existing = {}) {
  const merged = { ...existing, ...fields };
  const name = cleanText(merged.name, 80, "Names can be up to 80 characters.");
  if (!name) throw new FinanceValidationError("Name it, e.g. Rent.");
  const account = byId.get(merged.holding);
  if (!account || !isLiquid(account)) throw new FinanceValidationError("Pick the account it comes out of.");
  if (!EVERY[merged.every]) throw new FinanceValidationError("Pick how often.");
  const next = cleanDate(merged.next);
  return {
    name,
    amount: cleanPositive(merged.amount, "the amount"),
    holding: account.id,
    every: merged.every,
    next,
    // The day of the month it falls on, kept so Jan 31 -> Feb 28 -> Mar 31.
    day: Number(next.slice(8)),
    addedAt: Number.isFinite(existing.addedAt) ? existing.addedAt : Date.now(),
  };
}

export function advanceDate(date, every, day) {
  const [y, m, d] = date.split("-").map(Number);
  if (every === "week") return localDate(new Date(y, m - 1, d + 7).getTime());
  const target = new Date(y, m - 1 + (every === "year" ? 12 : 1), 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day || d, last));
  return localDate(target.getTime());
}

export function localDate(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function createFinanceModel(store, { now = () => Date.now() } = {}) {
  async function rawHoldings() {
    return (await store.list(HOLDING_TYPE))
      .map(fromRow)
      .sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
  }

  // Newest first.
  async function transactions() {
    return (await store.list(TXN_TYPE))
      .map(fromRow)
      .filter((t) => TXN_KINDS[t.kind] && typeof t.holding === "string" && Number.isFinite(t.amount))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.addedAt ?? 0) - (a.addedAt ?? 0));
  }

  async function recurring() {
    return (await store.list(RECURRING_TYPE))
      .map(fromRow)
      .filter((r) => typeof r.next === "string" && Number.isFinite(r.amount))
      .sort((a, b) => a.next.localeCompare(b.next) || a.name.localeCompare(b.name));
  }

  // Refuses a change that would leave a touched holding below zero.
  function assertNotNegative(raw, txns, touched) {
    for (const holding of applyTransactions(raw, txns)) {
      if (touched.has(holding.id) && holding[amountField(holding)] < -1e-9) {
        throw new FinanceValidationError(`That would take ${displayName(holding)} below zero.`);
      }
    }
  }

  async function saveTransaction(id, fields) {
    const [raw, txns] = await Promise.all([rawHoldings(), transactions()]);
    const existing = id ? txns.find((t) => t.id === id) : null;
    if (id && !existing) return undefined;
    const body = normaliseTransaction(fields, new Map(raw.map((h) => [h.id, h])), existing ?? {});
    const touched = new Set([body.holding, body.to, existing?.holding, existing?.to].filter(Boolean));
    assertNotNegative(raw, [...txns.filter((t) => t.id !== id), body], touched);
    const txnId = id ?? crypto.randomUUID();
    await store.put(TXN_TYPE, txnId, body);
    return txnId;
  }

  async function advanceRecurring(id) {
    const row = await store.get(id);
    if (!row || row.type !== RECURRING_TYPE) return undefined;
    const r = row.body;
    await store.put(RECURRING_TYPE, id, { ...r, next: advanceDate(r.next, r.every, r.day) });
    return id;
  }

  return {
    holdings: async () => applyTransactions(...await Promise.all([rawHoldings(), transactions()])),
    transactions,
    recurring,

    async add(fields) {
      const id = crypto.randomUUID();
      await store.put(HOLDING_TYPE, id, normaliseHolding(fields));
      return id;
    },

    // fields carry the current figure as typed; what is stored is the
    // starting figure that, with the holding's transactions, gives it.
    async update(id, fields) {
      const row = await store.get(id);
      if (!row || row.type !== HOLDING_TYPE) return undefined;
      const body = normaliseHolding(fields, row.body);
      const own = (await transactions()).filter((t) => t.holding === id || t.to === id);
      if (own.length) {
        if (isLiquid(body) !== isLiquid(row.body)) {
          throw new FinanceValidationError("This has transactions, so it can't switch between an account and an investment.");
        }
        if (body.kind === "metal" && body.unit !== row.body.unit) {
          throw new FinanceValidationError("This has transactions, so its unit can't change.");
        }
        const key = amountField(body);
        body[key] = tidy(body[key] - (sumsById(own).get(id) ?? 0));
      }
      await store.put(HOLDING_TYPE, id, body);
      return id;
    },

    // A transfer's other side keeps its money: the amount moves into that
    // account's starting balance before the transfer is deleted. The
    // holding's other transactions and its recurring bills go with it.
    async remove(id) {
      const [txns, bills] = await Promise.all([transactions(), recurring()]);
      const keep = new Map();
      for (const t of txns) {
        if (t.kind !== "transfer") continue;
        if (t.holding === id) keep.set(t.to, (keep.get(t.to) ?? 0) + t.amount);
        if (t.to === id) keep.set(t.holding, (keep.get(t.holding) ?? 0) - t.amount);
      }
      for (const [other, delta] of keep) {
        const row = await store.get(other);
        if (row?.type === HOLDING_TYPE) {
          await store.put(HOLDING_TYPE, other, { ...row.body, balance: tidy((row.body.balance ?? 0) + delta) });
        }
      }
      for (const t of txns) if (t.holding === id || t.to === id) await store.remove(t.id);
      for (const r of bills) if (r.holding === id) await store.remove(r.id);
      await store.remove(id);
    },

    addTransaction: (fields) => saveTransaction(null, fields),
    updateTransaction: (id, fields) => saveTransaction(id, fields),

    async removeTransaction(id) {
      const [raw, txns] = await Promise.all([rawHoldings(), transactions()]);
      const txn = txns.find((t) => t.id === id);
      if (!txn) return;
      assertNotNegative(raw, txns.filter((t) => t.id !== id), new Set([txn.holding, txn.to].filter(Boolean)));
      await store.remove(id);
    },

    async addRecurring(fields) {
      const id = crypto.randomUUID();
      const byId = new Map((await rawHoldings()).map((h) => [h.id, h]));
      await store.put(RECURRING_TYPE, id, normaliseRecurring(fields, byId));
      return id;
    },

    async updateRecurring(id, fields) {
      const row = await store.get(id);
      if (!row || row.type !== RECURRING_TYPE) return undefined;
      const byId = new Map((await rawHoldings()).map((h) => [h.id, h]));
      await store.put(RECURRING_TYPE, id, normaliseRecurring(fields, byId, row.body));
      return id;
    },

    removeRecurring: (id) => store.remove(id),

    // Records the due payment as a withdrawal dated the day it was due, then
    // moves the bill to its next date. A refused withdrawal leaves it due.
    async payRecurring(id) {
      const row = await store.get(id);
      if (!row || row.type !== RECURRING_TYPE) return undefined;
      const r = row.body;
      await saveTransaction(null, { kind: "withdraw", holding: r.holding, amount: r.amount, date: r.next, note: r.name });
      return advanceRecurring(id);
    },

    skipRecurring: advanceRecurring,

    today: () => localDate(now()),

    async snapshots() {
      return (await store.list(SNAPSHOT_TYPE))
        .map(fromRow)
        .filter((s) => typeof s.date === "string" && Number.isFinite(s.net))
        .sort((a, b) => a.date.localeCompare(b.date));
    },

    // Records today's totals. Skipped when a holding has no price at all, so
    // a failed lookup never draws a false drop in the history, and when the
    // numbers have not changed, so opening the app does not churn sync.
    async recordSnapshot({ net, liquid, assets, missing }) {
      if (missing) return false;
      const date = localDate(now());
      const id = `finance-snapshot-${date}`;
      const existing = await store.get(id);
      const old = existing?.body;
      if (old?.net === net && old?.liquid === liquid && old?.assets === assets) return false;
      await store.put(SNAPSHOT_TYPE, id, { date, net, liquid, assets });
      return true;
    },
  };
}
