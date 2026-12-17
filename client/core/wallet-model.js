// Apple Pay purchases that could not be logged on their own: the card is not
// linked to an account yet, or the amount was missing or in another currency.
// The Worker (src/api/wallet.js) writes them; this finishes or drops them.
import { WALLET_TAP, WALLET_CARD, cardId } from "../../shared/wallet.js";
import { currencyOf, isLiquid } from "./finance-model.js";

const fromRow = (row) => ({ id: row.id, ...row.body });

export function createWalletModel(store, finance) {
  async function cards() {
    return (await store.list(WALLET_CARD))
      .map(fromRow)
      .filter((c) => typeof c.name === "string")
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async function taps() {
    return (await store.list(WALLET_TAP))
      .map(fromRow)
      .filter((t) => typeof t.card === "string" && typeof t.date === "string")
      .sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
  }

  const keyOf = (name) => name.trim().toLowerCase();

  // The transaction's id comes from the tap's, so two devices finishing the
  // same purchase write one row.
  async function finish(tap, holding, amount) {
    await finance.recordPurchase(`${tap.id}-txn`, { holding, amount, date: tap.date, note: tap.merchant, addedAt: tap.addedAt, refund: tap.refund });
    await store.remove(tap.id);
  }

  // Clears purchases the phone reported after their card was linked or turned
  // off, but before the server knew. Earlier ones wait for the owner: today's
  // balance may already have them in it. Returns whether anything changed.
  async function settle() {
    const waiting = await taps();
    if (!waiting.length) return false;
    const byCard = new Map((await cards()).map((c) => [keyOf(c.name), c]));
    const accounts = new Map((await finance.holdings()).filter(isLiquid).map((h) => [h.id, h]));
    let changed = false;
    for (const tap of waiting) {
      const card = byCard.get(keyOf(tap.card));
      if (!card || !(tap.addedAt >= card.since)) continue;
      const account = accounts.get(card.holding);
      if (card.ignore) await store.remove(tap.id);
      else if (account && tap.amount > 0 && tap.currency === currencyOf(account)) await finish(tap, account.id, tap.amount);
      else continue;
      changed = true;
    }
    return changed;
  }

  return {
    cards,
    settle,

    // What still needs the owner: cards to link, each with its purchases, and
    // purchases on a linked card that need an amount.
    async waiting() {
      const [list, known, holdings] = await Promise.all([taps(), cards(), finance.holdings()]);
      const accounts = new Map(holdings.filter(isLiquid).map((h) => [h.id, h]));
      const byCard = new Map(known.map((c) => [keyOf(c.name), c]));
      const unlinked = new Map();
      const unfinished = [];
      for (const tap of list) {
        const account = accounts.get(byCard.get(keyOf(tap.card))?.holding);
        if (account) unfinished.push({ ...tap, account });
        else if (unlinked.has(keyOf(tap.card))) unlinked.get(keyOf(tap.card)).taps.push(tap);
        else unlinked.set(keyOf(tap.card), { name: tap.card, taps: [tap] });
      }
      return { unlinked: [...unlinked.values()], unfinished };
    },

    // holding: an account id, or null to stop logging this card. Purchases
    // already waiting stay as they are.
    async link(name, holding) {
      const since = Date.now();
      await store.put(WALLET_CARD, await cardId(name), holding ? { name: name.trim(), holding, since } : { name: name.trim(), ignore: true, since });
    },

    // Logs the purchases that need nothing more, on the account just picked.
    async logAll(taps, holding) {
      const account = (await finance.holdings()).find((h) => h.id === holding);
      for (const tap of taps) {
        if (tap.amount > 0 && tap.currency === currencyOf(account)) await finish(tap, holding, tap.amount);
      }
    },

    finish: (tap, amount) => finish(tap, tap.account.id, amount),
    dismiss: (tap) => store.remove(tap.id),
    async dismissAll(taps) {
      for (const tap of taps) await store.remove(tap.id);
    },
  };
}
