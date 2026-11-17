import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import {
  createFinanceModel, FinanceValidationError, normaliseHolding, priceSymbol, valueHolding, totals,
} from "../../client/core/finance-model.js";

let count = 0;
async function fresh(now = () => Date.parse("2026-11-17T15:00:00")) {
  const db = await openDb(`finance-${count++}`);
  return createFinanceModel(createStore({ db, deviceId: "test" }), { now });
}

describe("finance holdings", () => {
  it("normalises each type to the fields it uses", () => {
    expect(normaliseHolding({ kind: "stock", symbol: " $aapl ", quantity: "10", balance: "5" })).toMatchObject({
      kind: "stock", symbol: "AAPL", quantity: 10, manualPrice: null, liquid: true,
    });
    expect(normaliseHolding({ kind: "stock", symbol: "AAPL", quantity: "1" }).balance).toBeUndefined();
    expect(normaliseHolding({ kind: "bank", name: "Checking", balance: "1200.5", symbol: "X" })).toMatchObject({
      kind: "bank", name: "Checking", balance: 1200.5,
    });
    expect(normaliseHolding({ kind: "bank", name: "Checking", balance: "1" }).symbol).toBeUndefined();
    expect(normaliseHolding({ kind: "metal", metal: "silver", unit: "g", quantity: "100", liquid: false })).toMatchObject({
      metal: "silver", unit: "g", quantity: 100, liquid: false,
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

  it("splits liquid from net and leaves unpriced holdings out instead of counting them as zero", () => {
    const holdings = [
      { kind: "bank", balance: 1000.1, liquid: true },
      { kind: "cash", balance: 50, liquid: true },
      { kind: "metal", metal: "gold", unit: "oz", quantity: 1, liquid: false },
      { kind: "stock", symbol: "MSFT", quantity: 3, liquid: true },
      { kind: "stock", symbol: "AAPL", quantity: 1, liquid: true },
    ];
    expect(totals(holdings, prices)).toEqual({ net: 4360.45, liquid: 1250.1, missing: 1, stale: 1 });
  });
});

describe("finance model storage", () => {
  it("adds, edits and removes holdings", async () => {
    const finance = await fresh();
    const id = await finance.add({ kind: "crypto", symbol: "btc", quantity: "0.5" });
    await finance.update(id, { quantity: "0.75", liquid: false });
    expect(await finance.holdings()).toMatchObject([{ id, symbol: "BTC", quantity: 0.75, liquid: false }]);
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
