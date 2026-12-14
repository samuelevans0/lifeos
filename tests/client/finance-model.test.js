import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import {
  createFinanceModel, FinanceValidationError, normaliseHolding, priceSymbol, valueHolding, totals, advanceDate, gainOf,
} from "../../client/core/finance-model.js";

let count = 0;
async function fresh(now = () => Date.parse("2026-11-17T15:00:00")) {
  const db = await openDb(`finance-${count++}`);
  return createFinanceModel(createStore({ db, deviceId: "test" }), { now });
}

describe("finance holdings", () => {
  it("normalises each type to the fields it uses", () => {
    expect(normaliseHolding({ kind: "stock", symbol: " $aapl ", quantity: "10", balance: "5" })).toMatchObject({
      kind: "stock", symbol: "AAPL", quantity: 10, manualPrice: null,
    });
    expect(normaliseHolding({ kind: "stock", symbol: "AAPL", quantity: "1" }).balance).toBeUndefined();
    expect(normaliseHolding({ kind: "bank", name: "Checking", balance: "1200.5", symbol: "X" })).toMatchObject({
      kind: "bank", name: "Checking", balance: 1200.5,
    });
    expect(normaliseHolding({ kind: "bank", name: "Checking", balance: "1" }).symbol).toBeUndefined();
    expect(normaliseHolding({ kind: "metal", metal: "silver", unit: "g", quantity: "100" })).toMatchObject({
      metal: "silver", unit: "g", quantity: 100,
    });
  });

  it("rejects missing and negative amounts and unnamed bank accounts", () => {
    expect(() => normaliseHolding({ kind: "stock", symbol: "AAPL", quantity: "" })).toThrow(FinanceValidationError);
    expect(() => normaliseHolding({ kind: "crypto", symbol: "BTC", quantity: "-1" })).toThrow(FinanceValidationError);
    expect(() => normaliseHolding({ kind: "bank", name: "", balance: "10" })).toThrow("Name the account.");
    expect(() => normaliseHolding({ kind: "stock", symbol: "A B", quantity: "1" })).toThrow(FinanceValidationError);
    expect(() => normaliseHolding({ kind: "metal", metal: "copper", quantity: "1" })).toThrow("Pick a metal.");
  });

  it("maps holdings to the symbols the price endpoint understands", () => {
    expect(priceSymbol({ kind: "stock", symbol: "VTI" })).toBe("VTI");
    expect(priceSymbol({ kind: "crypto", symbol: "ETH" })).toBe("ETH-USD");
    expect(priceSymbol({ kind: "metal", metal: "gold" })).toBe("GC=F");
    expect(priceSymbol({ kind: "bank" })).toBeNull();
  });
});

describe("valuation", () => {
  const prices = { "GC=F": { price: 3110.348, asOf: 1 }, AAPL: { price: 200, asOf: 1, stale: true } };

  it("converts grams to troy ounces for metals", () => {
    const { value } = valueHolding({ kind: "metal", metal: "gold", unit: "g", quantity: 31.1034768 }, prices);
    expect(value).toBeCloseTo(3110.348, 6);
  });

  it("prefers a typed price over the live one and flags stale or missing prices", () => {
    expect(valueHolding({ kind: "stock", symbol: "AAPL", quantity: 2, manualPrice: 150 }, prices))
      .toMatchObject({ value: 300, source: "manual" });
    expect(valueHolding({ kind: "stock", symbol: "AAPL", quantity: 2 }, prices)).toMatchObject({ value: 400, source: "stale" });
    expect(valueHolding({ kind: "stock", symbol: "MSFT", quantity: 2 }, prices)).toMatchObject({ value: null, source: "missing" });
  });

  it("counts bank and cash as liquid, the rest as assets, and leaves unpriced holdings out and leaves unpriced holdings out instead of counting them as zero", () => {
    const holdings = [
      { kind: "bank", balance: 1000.1 },
      { kind: "cash", balance: 50 },
      { kind: "metal", metal: "gold", unit: "oz", quantity: 1 },
      { kind: "stock", symbol: "MSFT", quantity: 3 },
      { kind: "stock", symbol: "AAPL", quantity: 1 },
    ];
    expect(totals(holdings, prices)).toEqual({ net: 4360.45, liquid: 1050.1, assets: 3310.35, paid: 0, gain: 0, missing: 1, stale: 1 });
  });
});

describe("finance model storage", () => {
  it("adds, edits and removes holdings", async () => {
    const finance = await fresh();
    const id = await finance.add({ kind: "crypto", symbol: "btc", quantity: "0.5" });
    await finance.update(id, { quantity: "0.75" });
    expect(await finance.holdings()).toMatchObject([{ id, symbol: "BTC", quantity: 0.75 }]);
    await finance.remove(id);
    expect(await finance.holdings()).toEqual([]);
  });

  it("keeps one snapshot per day, skips unchanged totals and never records a total with a missing price", async () => {
    let now = Date.parse("2026-11-17T09:00:00");
    const finance = await fresh(() => now);
    expect(await finance.recordSnapshot({ net: 10, liquid: 5, missing: 1 })).toBe(false);
    expect(await finance.recordSnapshot({ net: 10, liquid: 5, missing: 0 })).toBe(true);
    expect(await finance.recordSnapshot({ net: 10, liquid: 5, missing: 0 })).toBe(false);
    now = Date.parse("2026-11-17T22:00:00");
    expect(await finance.recordSnapshot({ net: 12, liquid: 5, missing: 0 })).toBe(true);
    now = Date.parse("2026-11-18T08:00:00");
    await finance.recordSnapshot({ net: 13, liquid: 6, missing: 0 });
    expect((await finance.snapshots()).map(({ date, net, liquid }) => [date, net, liquid])).toEqual([
      ["2026-11-17", 12, 5], ["2026-11-18", 13, 6],
    ]);
  });
});

describe("finance transactions", () => {
  async function accounts() {
    const finance = await fresh();
    const checking = await finance.add({ kind: "bank", name: "Checking", balance: "1000" });
    const wallet = await finance.add({ kind: "cash", name: "Wallet", balance: "50" });
    const coin = await finance.add({ kind: "crypto", symbol: "BTC", quantity: "1" });
    const byId = async () => Object.fromEntries((await finance.holdings()).map((h) => [h.id, h]));
    return { finance, checking, wallet, coin, byId };
  }

  it("applies deposits, withdrawals, transfers, buys and sells to the current figures", async () => {
    const { finance, checking, wallet, coin, byId } = await accounts();
    await finance.addTransaction({ kind: "deposit", holding: checking, amount: "250.5", date: "2026-11-01", note: "Paycheck" });
    await finance.addTransaction({ kind: "withdraw", holding: checking, amount: "100", date: "2026-11-02" });
    await finance.addTransaction({ kind: "transfer", holding: checking, to: wallet, amount: "40", date: "2026-11-03" });
    await finance.addTransaction({ kind: "buy", holding: coin, amount: "0.25", date: "2026-11-04" });
    await finance.addTransaction({ kind: "sell", holding: coin, amount: "0.05", date: "2026-11-05" });
    const h = await byId();
    expect(h[checking].balance).toBe(1110.5);
    expect(h[wallet].balance).toBe(90);
    expect(h[coin].quantity).toBe(1.2);
    expect((await finance.transactions()).map((t) => t.kind)).toEqual(["sell", "buy", "transfer", "withdraw", "deposit"]);
  });

  it("refuses the wrong type for a holding, a transfer to itself and anything that goes below zero", async () => {
    const { finance, checking, wallet, coin } = await accounts();
    await expect(finance.addTransaction({ kind: "buy", holding: checking, amount: "1", date: "2026-11-01" })).rejects.toThrow("Buys and sells");
    await expect(finance.addTransaction({ kind: "deposit", holding: coin, amount: "1", date: "2026-11-01" })).rejects.toThrow("Deposits");
    await expect(finance.addTransaction({ kind: "transfer", holding: wallet, to: wallet, amount: "1", date: "2026-11-01" })).rejects.toThrow("different account");
    await expect(finance.addTransaction({ kind: "withdraw", holding: wallet, amount: "60", date: "2026-11-01" })).rejects.toThrow("Wallet below zero");
    await expect(finance.addTransaction({ kind: "sell", holding: coin, amount: "2", date: "2026-11-01" })).rejects.toThrow("below zero");
    await expect(finance.addTransaction({ kind: "deposit", holding: wallet, amount: "0", date: "2026-11-01" })).rejects.toThrow("more than zero");
    await expect(finance.addTransaction({ kind: "deposit", holding: wallet, amount: "5", date: "2026-02-30" })).rejects.toThrow("Pick a date.");
  });

  it("checks edits and deletes against later spending", async () => {
    const { finance, wallet, byId } = await accounts();
    const deposit = await finance.addTransaction({ kind: "deposit", holding: wallet, amount: "100", date: "2026-11-01" });
    const spend = await finance.addTransaction({ kind: "withdraw", holding: wallet, amount: "120", date: "2026-11-02" });
    await expect(finance.removeTransaction(deposit)).rejects.toThrow("below zero");
    await expect(finance.updateTransaction(deposit, { amount: "50" })).rejects.toThrow("below zero");
    await finance.updateTransaction(spend, { amount: "20", note: "Lunch" });
    expect((await byId())[wallet].balance).toBe(130);
    await finance.removeTransaction(spend);
    expect((await byId())[wallet].balance).toBe(150);
  });

  it("keeps the typed balance when a holding with transactions is edited", async () => {
    const { finance, checking, byId } = await accounts();
    await finance.addTransaction({ kind: "deposit", holding: checking, amount: "500", date: "2026-11-01" });
    await finance.update(checking, { balance: "1400" });
    expect((await byId())[checking].balance).toBe(1400);
    await finance.addTransaction({ kind: "withdraw", holding: checking, amount: "400", date: "2026-11-02" });
    expect((await byId())[checking].balance).toBe(1000);
    await expect(finance.update(checking, { kind: "stock", symbol: "VTI", quantity: "1" })).rejects.toThrow("switch");
  });

  it("removing an account keeps the money it transferred into another", async () => {
    const { finance, checking, wallet, byId } = await accounts();
    await finance.addTransaction({ kind: "transfer", holding: checking, to: wallet, amount: "30", date: "2026-11-01" });
    await finance.addRecurring({ name: "Rent", amount: "900", holding: checking, every: "month", next: "2026-12-01" });
    await finance.remove(checking);
    expect((await byId())[wallet].balance).toBe(80);
    expect(await finance.transactions()).toEqual([]);
    expect(await finance.recurring()).toEqual([]);
  });
});

describe("recurring expenses", () => {
  it("records a due bill as a withdrawal on its due date and moves it to the next one", async () => {
    const finance = await fresh(() => Date.parse("2026-11-17T12:00:00"));
    const checking = await finance.add({ kind: "bank", name: "Checking", balance: "2000" });
    const rent = await finance.addRecurring({ name: "Rent", amount: "900", holding: checking, every: "month", next: "2026-10-31" });
    await finance.payRecurring(rent);
    expect((await finance.recurring())[0]).toMatchObject({ next: "2026-11-30", day: 31 });
    expect((await finance.transactions())[0]).toMatchObject({ kind: "withdraw", amount: 900, date: "2026-10-31", note: "Rent" });
    await finance.skipRecurring(rent);
    expect((await finance.recurring())[0].next).toBe("2026-12-31");
    expect((await finance.holdings())[0].balance).toBe(1100);
    await finance.updateRecurring(rent, { amount: "1500", next: "2026-11-01" });
    await expect(finance.payRecurring(rent)).rejects.toThrow("below zero");
    expect((await finance.recurring())[0].next).toBe("2026-11-01");
  });

  it("refuses bills paid from an investment", async () => {
    const finance = await fresh();
    const coin = await finance.add({ kind: "crypto", symbol: "BTC", quantity: "1" });
    await expect(finance.addRecurring({ name: "X", amount: "1", holding: coin, every: "week", next: "2026-11-01" })).rejects.toThrow("account it comes out of");
  });

  it("advances weekly, monthly and yearly dates without drifting off month ends", () => {
    expect(advanceDate("2026-12-29", "week")).toBe("2027-01-05");
    expect(advanceDate("2027-01-31", "month", 31)).toBe("2027-02-28");
    expect(advanceDate("2027-02-28", "month", 31)).toBe("2027-03-31");
    expect(advanceDate("2028-02-29", "year", 29)).toBe("2029-02-28");
  });
});

describe("what was paid", () => {
  const prices = { "BTC-USD": { price: 50000 } };

  it("adds each buy's cost, removes a proportional share on each sell and shows the gain", async () => {
    const finance = await fresh();
    const coin = await finance.add({ kind: "crypto", symbol: "BTC", quantity: "1", cost: "30000" });
    await finance.addTransaction({ kind: "buy", holding: coin, amount: "1", cost: "40000", date: "2026-11-02" });
    await finance.addTransaction({ kind: "sell", holding: coin, amount: "0.5", date: "2026-11-03" });
    const [h] = await finance.holdings();
    expect(h).toMatchObject({ quantity: 1.5, cost: 52500 });
    expect(gainOf(h, prices)).toEqual({ gain: 22500, pct: (22500 / 52500) * 100 });
    expect(totals([h], prices)).toMatchObject({ paid: 52500, gain: 22500 });
  });

  it("shows no gain when a cost is unknown", async () => {
    const finance = await fresh();
    const coin = await finance.add({ kind: "crypto", symbol: "BTC", quantity: "1" });
    expect(gainOf((await finance.holdings())[0], prices)).toBeNull();
    const fresh0 = await finance.add({ kind: "crypto", symbol: "ETH", quantity: "0" });
    await finance.addTransaction({ kind: "buy", holding: fresh0, amount: "2", cost: "6000", date: "2026-11-02" });
    await finance.addTransaction({ kind: "buy", holding: coin, amount: "1", date: "2026-11-02" });
    const byId = Object.fromEntries((await finance.holdings()).map((h) => [h.id, h]));
    expect(byId[fresh0].cost).toBe(6000);
    expect(byId[coin].cost).toBeNull();
    expect(gainOf({ kind: "bank", balance: 5, cost: 1 })).toBeNull();
  });

  it("keeps the typed total paid when a holding with buys and sells is edited", async () => {
    const finance = await fresh();
    const coin = await finance.add({ kind: "crypto", symbol: "BTC", quantity: "2", cost: "20000" });
    await finance.addTransaction({ kind: "sell", holding: coin, amount: "1", date: "2026-11-02" });
    await finance.addTransaction({ kind: "buy", holding: coin, amount: "1", cost: "15000", date: "2026-11-03" });
    await finance.update(coin, { quantity: "2", cost: "30000" });
    expect((await finance.holdings())[0]).toMatchObject({ quantity: 2, cost: 30000 });
    await finance.update(coin, { name: "Cold wallet" });
    expect((await finance.holdings())[0]).toMatchObject({ name: "Cold wallet", cost: 30000 });
  });
});

describe("finance order", () => {
  it("keeps a dragged order within a type, through edits, and newcomers go last", async () => {
    const finance = await fresh();
    const a = await finance.add({ kind: "stock", symbol: "AAPL", quantity: "1" });
    const b = await finance.add({ kind: "stock", symbol: "MSFT", quantity: "1" });
    const c = await finance.add({ kind: "stock", symbol: "NVDA", quantity: "1" });
    const bank = await finance.add({ kind: "bank", name: "Checking", balance: "5" });
    const stocks = async () => (await finance.holdings()).filter((h) => h.kind === "stock").map((h) => h.id);
    await finance.reorder([c, a, b]);
    expect(await stocks()).toEqual([c, a, b]);
    await finance.update(a, { quantity: "2" });
    expect(await stocks()).toEqual([c, a, b]);
    const d = await finance.add({ kind: "stock", symbol: "TSLA", quantity: "1" });
    expect(await stocks()).toEqual([c, a, b, d]);
    await expect(finance.reorder([c, a])).rejects.toThrow(FinanceValidationError);
    await expect(finance.reorder([c, a, b, d, bank])).rejects.toThrow(FinanceValidationError);
  });

  it("saves the section order and fills in types it has not seen", async () => {
    const finance = await fresh();
    expect(await finance.kindOrder()).toEqual(["stock", "crypto", "metal", "bank", "cd", "cash"]);
    await finance.setKindOrder(["bank", "cash", "crypto", "stock", "metal", "cd"]);
    expect(await finance.kindOrder()).toEqual(["bank", "cash", "crypto", "stock", "metal", "cd"]);
    await expect(finance.setKindOrder(["bank"])).rejects.toThrow(FinanceValidationError);
  });
});
