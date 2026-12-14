import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createFinanceModel, FinanceValidationError, totals } from "../../client/core/finance-model.js";

let count = 0;
async function fresh(now) {
  const db = await openDb(`finance-cd-${count++}`);
  return createFinanceModel(createStore({ db, deviceId: "test" }), { now });
}
const byId = (list, id) => list.filter((h) => h.id === id)[0];

describe("illiquid accounts, CDs and interest", () => {
  it("leaves an illiquid account out of Liquid and Assets but in net worth", () => {
    const t = totals([
      { kind: "bank", name: "Checking", balance: 100 },
      { kind: "bank", name: "HSA", balance: 50, illiquid: true },
      { kind: "cd", balance: 1000 },
    ]);
    expect(t).toMatchObject({ net: 1150, liquid: 100, assets: 1000, paid: 0, gain: 0 });
  });

  it("grows a CD from its rate until maturity and pays it out", async () => {
    let clock = Date.parse("2026-01-01T12:00:00");
    const model = await fresh(() => clock);
    const checking = await model.add({ kind: "bank", name: "Checking", balance: "0" });
    const cd = await model.add({
      kind: "cd", name: "Ally", principal: "1000", rate: "5", opened: "2026-01-01", matures: "2027-01-01", payTo: checking,
    });
    clock = Date.parse("2026-07-02T12:00:00");
    const mid = byId(await model.holdings(), cd).balance;
    expect(mid).toBeGreaterThan(1024);
    expect(mid).toBeLessThan(1025);
    expect(await model.settle()).toBe(false);
    clock = Date.parse("2027-02-01T12:00:00");
    expect(await model.settle()).toBe(true);
    const after = await model.holdings();
    expect(byId(after, cd)).toBeUndefined();
    expect(byId(after, checking).balance).toBe(1050);
    expect(await model.settle()).toBe(false);
  });

  it("restarts a CD's growth from a typed current value", async () => {
    const clock = Date.parse("2026-06-01T12:00:00");
    const model = await fresh(() => clock);
    const checking = await model.add({ kind: "bank", name: "Checking", balance: "0" });
    const cd = await model.add({
      kind: "cd", principal: "1000", rate: "4", opened: "2026-01-01", matures: "2028-01-01", payTo: checking, current: "1100",
    });
    expect(byId(await model.holdings(), cd).balance).toBe(1100);
    await model.update(cd, { name: "Renamed", current: "" });
    expect(byId(await model.holdings(), cd)).toMatchObject({ name: "Renamed", balance: 1100 });
  });

  it("takes a CD with no opening date or starting value and grows it from the day it was added", async () => {
    let clock = Date.parse("2026-03-01T12:00:00");
    const model = await fresh(() => clock);
    const checking = await model.add({ kind: "bank", name: "Checking", balance: "0" });
    await expect(model.add({ kind: "cd", rate: "5", matures: "2027-03-01", payTo: checking }))
      .rejects.toThrow("starting value or the current value");
    const cd = await model.add({ kind: "cd", rate: "5", matures: "2027-03-01", payTo: checking, current: "3000" });
    expect(byId(await model.holdings(), cd).balance).toBe(3000);
    clock = Date.parse("2027-04-01T12:00:00");
    await model.settle();
    expect(byId(await model.holdings(), checking).balance).toBe(3150);
  });

  it("refuses a CD without a valid account and an account a CD pays into", async () => {
    const model = await fresh(() => Date.parse("2026-03-01T12:00:00"));
    const stock = await model.add({ kind: "stock", symbol: "AAPL", quantity: "1" });
    await expect(model.add({ kind: "cd", principal: "1", rate: "1", opened: "2026-01-01", matures: "2027-01-01", payTo: stock }))
      .rejects.toThrow("Pick the account it pays into.");
    await expect(model.add({ kind: "cd", principal: "1", rate: "1", opened: "2026-01-01", matures: "2025-01-01", payTo: stock }))
      .rejects.toThrow("mature after");
    const checking = await model.add({ kind: "bank", name: "Checking", balance: "0" });
    const cd = await model.add({ kind: "cd", principal: "1", rate: "1", opened: "2026-01-01", matures: "2027-01-01", payTo: checking });
    await expect(model.remove(checking)).rejects.toThrow("A CD pays into this account");
    await expect(model.addTransaction({ kind: "buy", holding: cd, amount: "1", date: "2026-01-02" }))
      .rejects.toThrow(FinanceValidationError);
  });

  it("credits monthly interest from the month after the APY was set, once", async () => {
    let clock = Date.parse("2026-01-15T12:00:00");
    const model = await fresh(() => clock);
    const savings = await model.add({ kind: "bank", name: "Savings", balance: "1200", apy: "12.6825" });
    clock = Date.parse("2026-02-20T12:00:00");
    expect(await model.settle()).toBe(false);
    await model.addTransaction({ kind: "deposit", holding: savings, amount: "800", date: "2026-02-10" });
    clock = Date.parse("2026-04-03T12:00:00");
    expect(await model.settle()).toBe(true);
    const interest = (await model.transactions()).filter((t) => t.note === "Interest").sort((a, b) => a.date.localeCompare(b.date));
    // About 1% a month on 2000, then on 2020.
    expect(interest.map((t) => [t.date, t.amount])).toEqual([["2026-03-01", 20], ["2026-04-01", 20.2]]);
    expect(await model.settle()).toBe(false);
    await model.removeTransaction(interest[1].id);
    expect(await model.settle()).toBe(false);
    await model.update(savings, { apy: "" });
    clock = Date.parse("2026-08-03T12:00:00");
    expect(await model.settle()).toBe(false);
  });
});

describe("other currencies", () => {
  it("values non-USD accounts at the live rate and keeps them out of totals until a rate arrives", async () => {
    const { valueHolding, priceSymbol, normaliseHolding } = await import("../../client/core/finance-model.js");
    const eur = normaliseHolding({ kind: "bank", name: "Euro", balance: "100", currency: "eur" });
    expect(eur.currency).toBe("EUR");
    expect(priceSymbol(eur)).toBe("USDEUR=X");
    expect(priceSymbol({ kind: "bank", name: "Checking", balance: 1 })).toBeNull();
    expect(valueHolding(eur, { "USDEUR=X": { price: 1.08, asOf: 1 } })).toMatchObject({ value: 108, source: "live" });
    expect(valueHolding(eur, {})).toMatchObject({ value: null, source: "missing" });
    expect(totals([eur, { kind: "cash", balance: 5 }], { "USDEUR=X": { price: 1.1 } })).toMatchObject({ net: 115, liquid: 115 });
    expect(() => normaliseHolding({ kind: "cash", balance: "1", currency: "XYZ" })).toThrow("Pick a currency.");
    expect(normaliseHolding({ kind: "stock", symbol: "AAPL", quantity: "1", currency: "EUR" }).currency).toBeUndefined();
  });

  it("refuses transfers and CD payouts across currencies", async () => {
    const model = await fresh(() => Date.parse("2026-03-01T12:00:00"));
    const usd = await model.add({ kind: "bank", name: "Checking", balance: "100" });
    const eur = await model.add({ kind: "bank", name: "Euro", balance: "100", currency: "EUR" });
    await expect(model.addTransaction({ kind: "transfer", holding: usd, to: eur, amount: "10", date: "2026-03-01" }))
      .rejects.toThrow("same currency");
    await expect(model.add({ kind: "cd", principal: "1", rate: "1", matures: "2027-01-01", payTo: eur }))
      .rejects.toThrow("same currency");
    await model.addTransaction({ kind: "deposit", holding: eur, amount: "10", date: "2026-03-01" });
    await expect(model.update(eur, { currency: "GBP" })).rejects.toThrow("currency can't change");
  });
});
