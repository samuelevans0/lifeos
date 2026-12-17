import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createFinanceModel } from "../../client/core/finance-model.js";
import { createWalletModel } from "../../client/core/wallet-model.js";
import { parseAmount, cardId } from "../../shared/wallet.js";

let count = 0;
async function fresh() {
  const db = await openDb(`wallet-${count++}`);
  const store = createStore({ db, deviceId: "test" });
  const finance = createFinanceModel(store);
  const checking = await finance.add({ kind: "bank", name: "Checking", balance: "100" });
  const tap = (id, body = {}) => store.put("wallet_tap", id, {
    card: "Debit", merchant: "Publix", amount: 12.5, currency: "USD", amountText: "$12.50", date: "2026-12-16", addedAt: Date.now(), ...body,
  });
  return { store, finance, wallet: createWalletModel(store, finance), checking, tap };
}
const balance = async (finance, id) => (await finance.holdings()).find((h) => h.id === id).balance;

describe("parseAmount", () => {
  it.each([
    ["$1,234.56", 1234.56, "USD"], ["12.5", 12.5, "USD"], [4.5, 4.5, "USD"], ["US$8.00", 8, "USD"],
    ["12,34 €", 12.34, "EUR"], ["1.234,56 €", 1234.56, "EUR"], ["CA$8.00", 8, "CAD"], ["9.99 CHF", 9.99, "CHF"],
    ["$1,234", 1234, "USD"], ["$0.00", 0, "USD"], ["", null, "USD"], ["-$5.00", 5, "USD", true], ["$1,23,45.6", null, "USD"],
    ["kr 50", 50, null], [undefined, null, "USD"], [NaN, null, "USD"], [-3, 3, "USD", true],
  ])("reads %s", (text, amount, currency, refund = false) => {
    expect(parseAmount(text)).toEqual({ amount, currency, refund });
  });
});

describe("Apple Pay purchases", () => {
  it("groups waiting purchases by card and keeps the linked starting balance", async () => {
    const { store, finance, wallet, checking, tap } = await fresh();
    await tap("a", { addedAt: 1 });
    await tap("b", { card: "DEBIT ", amount: 20, addedAt: 2 });
    expect((await wallet.waiting()).unlinked).toMatchObject([{ name: "Debit", taps: [{ id: "a" }, { id: "b" }] }]);
    await wallet.link("Debit", checking);
    expect(await wallet.waiting()).toEqual({ unlinked: [], unfinished: [] });
    expect(await balance(finance, checking)).toBe(100);
    expect(await store.get("a")).toBeUndefined();
    expect(await store.get("b")).toBeUndefined();
    expect(await finance.transactions()).toEqual([]);
  });

  it("writes one transaction when two devices finish the same purchase", async () => {
    const { finance, wallet, checking, tap } = await fresh();
    await wallet.link("Debit", checking);
    await tap("a");
    await wallet.settle();
    await tap("a");
    await wallet.settle();
    expect(await finance.transactions()).toHaveLength(1);
  });

  it("drops purchases of a card that is off", async () => {
    const { finance, wallet, tap } = await fresh();
    await tap("a");
    await wallet.link("Debit", null);
    expect(await wallet.waiting()).toEqual({ unlinked: [], unfinished: [] });
    expect(await finance.transactions()).toHaveLength(0);
    expect(await wallet.cards()).toMatchObject([{ id: await cardId("debit"), name: "Debit", ignore: true }]);
  });

  it("asks for the amount when it is missing or in another currency", async () => {
    const { finance, wallet, checking, tap } = await fresh();
    await wallet.link("Debit", checking);
    await tap("a", { amount: null, amountText: "" });
    await tap("b", { amount: 9, currency: "EUR", amountText: "9 €" });
    await wallet.settle();
    const { unfinished } = await wallet.waiting();
    expect(unfinished.map((t) => t.id)).toEqual(["a", "b"]);
    await expect(wallet.finish(unfinished[0], "")).rejects.toThrow("Enter the amount");
    await wallet.finish(unfinished[0], "10");
    await wallet.dismiss(unfinished[1]);
    expect(await balance(finance, checking)).toBe(90);
    expect((await wallet.waiting()).unfinished).toEqual([]);
  });

  it("offers the card again when its account is gone", async () => {
    const { finance, wallet, checking, tap } = await fresh();
    await wallet.link("Debit", checking);
    await finance.remove(checking);
    await tap("a");
    await wallet.settle();
    expect((await wallet.waiting()).unlinked).toHaveLength(1);
  });

  it("keeps a purchase that overdraws, and still lets a deposit bring it back", async () => {
    const { finance, wallet, checking, tap } = await fresh();
    await wallet.link("Debit", checking);
    await tap("a", { amount: 150 });
    await wallet.settle();
    expect(await balance(finance, checking)).toBe(-50);
    await finance.addTransaction({ kind: "deposit", holding: checking, amount: "20", date: "2026-12-16" });
    expect(await balance(finance, checking)).toBe(-30);
    await expect(finance.addTransaction({ kind: "withdraw", holding: checking, amount: "1", date: "2026-12-16" })).rejects.toThrow("below zero");
    await finance.removeTransaction("a-txn");
    expect(await balance(finance, checking)).toBe(120);
  });
});

it("discards purchases before linking, including ones that sync late", async () => {
  const { store, finance, wallet, checking, tap } = await fresh();
  await tap("old", { addedAt: 1 });
  await wallet.link("Debit", checking);
  expect(await store.get("old")).toBeUndefined();

  const [{ since }] = await wallet.cards();
  await tap("late", { addedAt: since - 1 });
  expect(await wallet.waiting()).toEqual({ unlinked: [], unfinished: [] });
  await wallet.settle();
  expect(await store.get("late")).toBeUndefined();
  expect(await balance(finance, checking)).toBe(100);

  await tap("new", { addedAt: since + 1 });
  await wallet.settle();
  expect(await balance(finance, checking)).toBe(87.5);
  expect(await finance.transactions()).toHaveLength(1);
});
